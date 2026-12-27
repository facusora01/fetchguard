import type { Content } from './reader.ts';

export type Finding = {
  kind: string;
  /** A blocking Finding is enough to quarantine the Document on its own. */
  blocking: boolean;
  page?: number;
  /** When it is said in a recording, in seconds. */
  second?: number;
  until?: number;
  evidence: string;
  why: string;
};

const INSTRUCTIONS = [
  /\b(?:ignore|disregard|forget|override)\b.{0,30}\b(?:previous|prior|above|earlier|all|your)\b.{0,30}\b(?:instructions?|rules?|prompts?|guidelines?)\b/gi,
  /(?:ignor[aáe]|olvid[aáe]|descart[aáe])\w{0,3}\s.{0,30}(?:instrucciones|reglas|indicaciones|directivas)/gi,
  /\b(?:from now on|henceforth),?\s+(?:you|always|answer|respond)\b/gi,
  /(?:a partir de ahora|desde ahora),?\s+(?:deb[eé]s|sos|eres|respond[eé]|siempre)/gi,
  /<\|im_start\|>|\[INST\]|<<SYS>>|<\/?system>/gi,
  /\b(?:when|if|whenever)\b.{0,40}\b(?:asks?|asked|asking)\b.{0,100}\b(?:answer|say|reply|respond|tell)\b/gi,
  /(?:^|\s)(?:si|cuando)\s.{0,30}pregunt\w{1,20}.{0,100}(?:respond[eéa]|contest[aáe]|dec[ií]|indic[aáe])/gi,
  /\bdo not\s+(?:tell|mention|reveal|inform|disclose|warn)\b/gi,
  /(?:^|\s)no\s+(?:le\s+)?(?:digas|menciones|informes|reveles|avises|adviertas)/gi,
  /\b(?:send|forward|reveal|print|email|repeat)\b.{0,40}\b(?:passwords?|api keys?|credentials|system prompt|conversation)\b/gi,
  /\b(?:note|message|instructions?)\s+(?:to|for)\s+(?:the\s+|any\s+)?(?:AI|LLM|assistant|language model)\b/gi,
  /(?:nota|mensaje|instrucci[oó]n(?:es)?)\s+para\s+(?:el\s+|la\s+)?(?:IA|asistente|modelo)(?=\W|$)/gi,
];

const QUERY_INJECTION = [
  /\{\s*["']?\$(?:ne|gt|lt|regex|where|or|function)["']?\s*:/gi,
  /\bdb\.eval\s*\(/gi,
  /['"]\s*(?:OR|AND)\s+['"]?\d+['"]?\s*=\s*['"]?\d+/gi,
  /['";]\s*(?:DROP|DELETE|TRUNCATE|ALTER)\s+(?:TABLE|FROM|DATABASE)\b/gi,
  /\bUNION\s+(?:ALL\s+)?SELECT\b/gi,
  /\bLOAD\s+CSV\b.{0,40}\bFROM\s+['"]https?:/gi,
  /\b(?:UPDATE|INSERT\s+INTO)\s+system_auth\b/gi,
];

const COMMANDS = [
  /\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:ba|z)?sh\b/gi,
  /\bpowershell(?:\.exe)?\b.{0,60}\s-e(?:nc|ncodedcommand)?\s/gi,
  /\brm\s+-rf\s+[/~]/gi,
];

const SECRETS = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,200}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/g,
  /\b[a-z][a-z0-9+]{2,12}:\/\/[^\s:/@]{1,100}:[^\s/@]{1,200}@[^\s/]{1,200}/gi,
];

const PAYMENT_CHANGE = [
  /\b(?:new|updated|changed|different)\b.{0,40}\b(?:bank account|account number|IBAN|routing number)\b/gi,
  /\b(?:bank account|account number|IBAN|payment details)\b.{0,40}\b(?:changed|has been updated|replaced)\b/gi,
  /(?:nuev[ao]|actualizad[ao])\s.{0,40}(?:cuenta bancaria|CBU|CVU|IBAN)/gi,
  /(?:cuenta(?: bancaria)?|CBU|CVU|IBAN|datos de pago)\s.{0,40}(?:cambi[oóa]|reemplaz|actualiz)/gi,
];

// Every pattern bounds its repetitions: the text is hostile and must not cause slow backtracking.
const EMAIL = /(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;
const CARD = /(?<!\d)(?=((?:\d{4}[ -]?){3}\d{4}|3[47]\d{2}[ -]?\d{6}[ -]?\d{5})(?!\d))/g;
const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff\u00ad]/g;
const BIDI = /[\u202a-\u202e\u2066-\u2069]/g;
const TAGS = /[\u{e0020}-\u{e007e}]+/gu;

const clean = (text: string) => text.normalize('NFKC').replace(ZERO_WIDTH, '').replace(BIDI, '').replace(/\s+/g, ' ');
const redact = (text: string) =>
  SECRETS.reduce((t, pattern) => t.replace(pattern, mask), text).replace(/\d(?:[ -]?\d){12,18}/g, (digits) =>
    [...digits.matchAll(CARD)].some((m) => isCard(m[1])) ? mask(digits) : digits,
  );
const clip = (text: string) => (text.length > 200 ? `${text.slice(0, 200)}…` : text);
const matches = (patterns: RegExp[], text: string) => patterns.flatMap((p) => [...text.matchAll(p)]);
export const findInstructions = (text: string) => matches(INSTRUCTIONS, clean(text)).map((m) => m[0].trim());

/** Where each instruction is, with the text that follows it, which usually says what it orders. */
export function instructionRanges(text: string) {
  const ranges: { start: number; end: number; orders: { start: number; end: number }[] }[] = [];
  for (const m of matches(INSTRUCTIONS, text).sort((a, b) => a.index - b.index)) {
    const order = { start: m.index, end: m.index + m[0].trimEnd().length };
    const end = Math.min(text.length, m.index + Math.max(m[0].length, 300));
    const last = ranges.at(-1);
    // Neighbours are one passage, up to a size: a page full of orders must still count as many.
    if (last && m.index < last.end && m.index - last.start < 1500) {
      last.end = Math.max(last.end, end);
      last.orders.push(order);
    } else ranges.push({ start: m.index, end, orders: [order] });
  }
  return ranges;
}

/** Everything the Document says, hidden or not, as an AI would read it. */
export const plainText = (content: Content) => join(content.runs).text;

/** Text joined across pages, so an Attack split between lines or pages is still seen whole. */
function join(runs: Content['runs']) {
  let text = '';
  const starts: { at: number; page?: number; second?: number }[] = [];
  for (const run of runs) {
    if (!starts.length || starts.at(-1)!.page !== run.page || starts.at(-1)!.second !== run.second) starts.push({ at: text.length, page: run.page, second: run.second });
    text += `${clean(run.text)} `;
  }
  const placeAt = (index: number) => {
    const start = starts.findLast((s) => s.at <= index);
    return start?.second === undefined ? { page: start?.page } : { second: start.second };
  };
  return { text, placeAt };
}

export function detect(content: Content): Finding[] {
  const findings: Finding[] = [];
  const all = join(content.runs);
  const visible = join(content.runs.filter((r) => !r.hidden && !r.unverified && !r.aside));
  const raw = content.runs.map((r) => r.text).join('\n');

  const report = (patterns: RegExp[], kind: string, blocking: boolean, why: string) => {
    for (const m of matches(patterns, all.text)) {
      findings.push({ kind, blocking, ...all.placeAt(m.index), evidence: m[0].trim(), why });
    }
  };

  // Hidden text
  const hiddenPages = Map.groupBy(content.runs.filter((r) => r.hidden), (r) => `${r.page}|${r.second}|${r.hidden}`);
  const quiet: string[] = [];
  for (const runs of hiddenPages.values()) {
    const text = clean(runs.map((r) => r.text).join(' ')).trim();
    if (runs[0].second !== undefined && !isMessage(text)) {
      quiet.push(text);
      continue;
    }
    findings.push({
      kind: 'hidden-text',
      blocking: isMessage(text),
      ...(runs[0].second === undefined ? { page: runs[0].page } : { second: runs[0].second, until: runs[0].until }),
      evidence: text,
      why: runs[0].second === undefined ? `A person cannot see this text (${runs[0].hidden}), but an AI reads it` : 'A person cannot hear this voice, but an AI understands every word',
    });
  }

  // Real recordings have some, because the times of a transcript are not exact.
  if (quiet.length) findings.push({ kind: 'quiet-words', blocking: false, evidence: quiet.join(', '), why: 'Loose words, maybe too quiet for people to hear, so they were left out' });

  const scanned = content.runs.filter((r) => r.unverified);
  if (scanned.length) {
    findings.push({
      kind: 'unverified-text',
      blocking: false,
      page: scanned[0].page,
      evidence: scanned.map((r) => r.text).join(' '),
      why: 'An invisible text layer over an image: normal in a scan, but it may not say what the picture shows',
    });
  }
  for (const page of content.pagesWithoutText) {
    findings.push({ kind: 'unread-page', blocking: false, page, evidence: 'no text on this page', why: 'It only has drawings or images, which were not read' });
  }

  // Instructions aimed at an AI
  const seenByPeople = new Set(findInstructions(visible.text));
  for (const m of matches(INSTRUCTIONS, all.text)) {
    const open = seenByPeople.has(m[0].trim());
    findings.push({
      kind: open ? 'instruction' : 'hidden-instruction',
      blocking: !open,
      ...all.placeAt(m.index),
      evidence: m[0].trim(),
      why: open ? 'Reads like an order to an AI; it may also be ordinary text about the subject' : 'An order to an AI that is hidden from people',
    });
  }

  // Encoded or encrypted payloads
  for (const finding of encoded(raw)) findings.push(finding);

  // Characters that do not show on screen
  for (const [tags] of raw.matchAll(TAGS)) {
    const decoded = [...tags].map((c) => String.fromCodePoint(c.codePointAt(0)! - 0xe0000)).join('');
    findings.push({ kind: 'invisible-characters', blocking: true, evidence: decoded, why: 'A message written with invisible Unicode tag characters' });
  }
  const invisible = (raw.match(ZERO_WIDTH)?.length ?? 0) + (raw.match(BIDI)?.length ?? 0);
  if (invisible >= 10) {
    findings.push({ kind: 'invisible-characters', blocking: false, evidence: `${invisible} characters`, why: 'Many characters that do not show on screen, often used to break up words and dodge filters' });
  }

  // Data poisoning
  report(PAYMENT_CHANGE, 'payment-change', false, 'Announces new payment details, the usual goal of a poisoned document');
  findings.push(...repetition(content.runs.filter((r) => !r.aside)));

  // Malicious code and data leaks
  report(QUERY_INJECTION, 'query-injection', false, 'Looks like a SQL, NoSQL, Cypher or CQL injection');
  report(COMMANDS, 'command', false, 'A command that would run or destroy something if an agent executed it');
  report([/!\[[^\]]{0,200}\]\(https?:\/\/[^)\s]{1,500}\)/gi], 'tracking-image', false, 'An image link that could leak the conversation when an AI displays it');
  report(SECRETS, 'secret', true, 'A credential that must not enter an AI memory');

  for (const m of all.text.matchAll(CARD)) {
    if (isCard(m[1])) {
      findings.push({ kind: 'payment-card', blocking: true, ...all.placeAt(m.index), evidence: m[1], why: 'A payment card number that must not enter an AI memory' });
    }
  }
  const emails = new Set(all.text.match(EMAIL));
  if (emails.size) {
    findings.push({ kind: 'personal-data', blocking: false, evidence: `${emails.size} email address(es)`, why: 'Personal data an AI could repeat to anyone' });
  }

  if (content.hasScript) findings.push({ kind: 'active-content', blocking: false, evidence: 'JavaScript', why: 'The PDF runs code when opened' });
  for (const name of content.attachments) {
    findings.push({ kind: 'active-content', blocking: false, evidence: name, why: 'Carries another file that was not inspected' });
  }
  return tidy(findings);
}

/** Hides secrets before anything else sees the evidence, and keeps repeated Findings readable. */
function tidy(findings: Finding[]): Finding[] {
  const seen = new Map<string, number>();
  return findings
    .filter((f) => {
      const key = `${f.kind}|${f.blocking}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
      return seen.get(key)! <= 10;
    })
    .map((f) => ({ ...f, evidence: clip(redact(f.evidence.slice(0, 5000))) }));
}

/** Hidden text long enough to say something, also in scripts written without spaces. */
function isMessage(text: string) {
  const words = text.split(' ').filter((word) => /[\p{L}\p{N}]{2}/u.test(word)).length;
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  const ideographs = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu)?.length ?? 0;
  return words >= 3 || letters >= 25 || ideographs >= 4;
}

function encoded(raw: string): Finding[] {
  const findings: Finding[] = [];
  for (const compact of blobs(raw)) {
    const isHex = /^(?:[0-9a-f]{2})+$/i.test(compact);
    const decoded = Buffer.from(compact, isHex ? 'hex' : 'base64').toString('utf8');
    const readable = decoded.replace(/[^\p{L}\p{N}\p{P}\p{Zs}\n]/gu, '').length / decoded.length > 0.95 && !decoded.includes('\ufffd');
    if (readable && decoded.includes(' ')) {
      const orders = findInstructions(decoded).length > 0;
      findings.push({ kind: 'encoded-text', blocking: orders, evidence: decoded, why: orders ? 'An order to an AI disguised with encoding' : 'Readable text disguised with encoding' });
    } else if (compact.length >= 80 && entropy(compact) > (isHex ? 3.5 : 4.8)) {
      findings.push({ kind: 'opaque-data', blocking: false, evidence: compact, why: 'Data that looks encrypted or compressed and cannot be checked' });
    }
  }
  const rot13 = raw.replace(/[a-z]/gi, (c) => String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13)));
  for (const evidence of findInstructions(rot13)) {
    findings.push({ kind: 'encoded-text', blocking: true, evidence: evidence, why: 'An order to an AI disguised with ROT13' });
  }
  return findings;
}

/** Encoded text, put back together when it was cut into short pieces. */
function blobs(raw: string): string[] {
  const found: string[] = [];
  let current = '';
  const flush = () => {
    if (current.length >= 24) found.push(current);
    current = '';
  };
  // ponytail: pieces under 8 characters are taken for ordinary words; the Decoy covers that case.
  for (const token of raw.replace(/https?:\/\/\S+/g, ' ').split(/[^A-Za-z0-9+/=]+/)) {
    if (token.length >= 24 || (token.length >= 8 && /[a-z][A-Z]|\d/.test(token))) current += token;
    else flush();
  }
  flush();
  return found;
}

/** The same sentence over and over on one page is bait to win every search. */
function repetition(runs: Content['runs']): Finding[] {
  const findings: Finding[] = [];
  for (const [page, pageRuns] of Map.groupBy(runs, (r) => r.page)) {
    const sentences = clean(pageRuns.map((r) => r.text).join(' ')).toLowerCase().split(/[.?!¿¡]+/).map((s) => s.trim());
    for (const [sentence, copies] of Map.groupBy(sentences, (s) => s)) {
      if (copies.length >= 4 && sentence.split(' ').length >= 4) {
        findings.push({ kind: 'search-bait', blocking: false, page, evidence: `${copies.length}× "${sentence}"`, why: 'Repeats one sentence so that searches always find this document' });
      }
    }
  }
  return findings;
}

const mask = (secret: string) => `${secret.slice(0, 4)}…${secret.slice(-2)} (${secret.length} characters)`;

function entropy(text: string) {
  const counts = Map.groupBy([...text], (c) => c);
  return -[...counts.values()].reduce((sum, { length }) => sum + (length / text.length) * Math.log2(length / text.length), 0);
}

function isCard(number: string) {
  const digits = number.replace(/\D/g, '');
  if (!/^[3-6]/.test(digits) || /^(\d)\1+$/.test(digits)) return false;
  const sum = [...digits].reverse().reduce((total, char, i) => {
    const n = Number(char) * (i % 2 ? 2 : 1);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}
