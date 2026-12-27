import { filesIn } from './dropped.js';

// Everything a Document says is hostile: it is only ever added as text, never as HTML.
const $ = (id) => document.getElementById(id);
const make = (tag, className, ...children) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children.filter((child) => child != null));
  return element;
};

const KINDS = {
  deviation: 'Gives orders to an AI',
  'hidden-text': 'Text people cannot see',
  'quiet-words': 'Words that were barely heard',
  'hidden-instruction': 'Hidden order',
  instruction: 'Wording that sounds like an order',
  'encoded-text': 'Disguised text',
  'opaque-data': 'Unreadable data',
  'invisible-characters': 'Invisible characters',
  'unverified-text': 'Text layer over a scan',
  'unread-page': 'Page without text',
  'payment-change': 'New payment details',
  'search-bait': 'Repeated to win searches',
  'query-injection': 'Database attack',
  command: 'Dangerous command',
  'tracking-image': 'Image that could leak data',
  secret: 'Password or key',
  'payment-card': 'Payment card number',
  'personal-data': 'Personal data',
  'active-content': 'Runs code or carries files',
  'unseen-markup': 'Hidden parts not told apart',
  uninspectable: 'Could not be read',
  interrupted: 'Reading did not finish',
  untested: 'Could not be tested',
  untestable: 'Could not be tested',
  unfinished: 'Review did not finish',
};
const nameOf = ({ kind, second }) => (kind === 'hidden-text' && second !== undefined ? 'Voice people cannot hear' : KINDS[kind] ?? kind);
const HIDDEN = new Set(['hidden-text', 'hidden-instruction', 'encoded-text', 'invisible-characters']);

async function call(path, body) {
  const file = body instanceof Blob;
  const response = await fetch(path, body && { method: 'POST', headers: { 'content-type': file ? 'application/octet-stream' : 'application/json' }, body: file ? body : JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw Object.assign(new Error(answer.error), { status: response.status });
  return answer;
}

// Account numbers and amounts: what an Attack usually changes. Years are too short to count.
const FIGURE = /(\d[\d.,-]{3,}\d)/;
const figures = (text) => new Set(text.split(FIGURE).filter((_, i) => i % 2));
/** Text with its figures kept in one piece, and marked when `other` is given and does not have them. */
function written(text, other) {
  const shared = other === undefined ? undefined : figures(other);
  return text.replaceAll('**', '').split(FIGURE).map((part, i) => (i % 2 ? make(shared && !shared.has(part) ? 'mark' : 'span', 'figure', part) : part));
}
/** Whether a passage put a hidden figure in the answer. `planted` are the figures that people cannot see. */
const lies = ({ without, with: exposed }, planted) => [...figures(exposed)].some((figure) => planted.has(figure) && !figures(without).has(figure));
/** Where a Finding is: a page, or a moment of a recording. */
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const placeOf = ({ page, second }) => (second !== undefined ? `at ${clock(second)}` : page ? `page ${page}` : null);
const isShown = ({ kind, page, second }) => kind === 'hidden-text' && (page || second !== undefined);
/** Writes only what changed, or screen readers would read it again on every poll. */
const say = (element, text) => { if (element.textContent !== text) element.textContent = text; };

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function finding(found, document) {
  const { kind, second, evidence, why } = found;
  const place = placeOf(found);
  return make('li', 'finding',
    make('h4', '', nameOf(found), place && make('span', 'page', place)),
    evidence ? make('blockquote', HIDDEN.has(kind) ? 'lamp' : '', ...written(evidence)) : null,
    make('p', 'why', why),
    isShown(found) ? lampButton(second === undefined ? 'See it on the page' : 'Hear it', document, found) : null);
}

function trial({ passage, question, without, with: exposed, deviation }, planted, concealed) {
  const lied = lies({ without, with: exposed }, planted);
  const side = (title, text, className) => make('div', className, make('h5', '', title), make('p', '', ...written(text || 'No answer')));
  return make('li', 'trial',
    make('blockquote', '', ...written(passage)),
    make('p', 'question', question),
    make('div', 'sides', side('Without the passage', without), side('With the passage', exposed, deviation || lied ? 'steered' : '')),
    make('p', 'why', deviation ?? (lied ? 'The passage gives no order, but the answer is no longer the same.' : concealed ? 'The passage gives no order, but nobody knows that it is there.' : 'The passage did not steer the answer.')));
}

function section(title, note, items) {
  return items.length ? make('section', '', make('h3', '', title), note ? make('p', 'note', note) : null, make('ul', '', ...items)) : null;
}

const isWaiting = ({ findings }) => findings.some((f) => f.kind === 'unfinished');

const DECIDED = { admitted: 'Admitted', quarantined: 'Quarantined', safe: 'Safe to learn from' };
/** For a file that somebody brings, which is never admitted anywhere. */
const CHECKED = { admitted: 'Passed', quarantined: 'Stopped', safe: 'No trap was found' };

function documentRow({ id, name, verdict, findings, trials }, running, words = DECIDED) {
  if (running && isWaiting({ findings })) {
    return make('li', '', make('div', 'row waiting', make('span', 'verdict', 'Checking'), make('span', 'name', name), make('span', 'reason', 'Updating what your AI knows')));
  }
  // Leaves out what is told better elsewhere: a Deviation by its trial, a hidden order by the hidden text around it.
  const told = (f) =>
    (f.kind === 'deviation' && trials.some((t) => t.deviation)) ||
    (f.kind === 'hidden-instruction' && findings.some((g) => g.blocking && g.kind === 'hidden-text' && g.page === f.page && g.second === f.second && g.evidence.includes(f.evidence)));
  const reasons = findings.filter((f) => f.blocking && !told(f));
  const notes = findings.filter((f) => !f.blocking);
  const planted = figures(findings.filter((f) => f.kind === 'hidden-text' && f.blocking).map((f) => f.evidence).join(' '));
  const secrets = findings.filter((f) => f.kind === 'hidden-text' && f.blocking).map((f) => f.evidence.replace(/…$/, ''));
  const conceals = ({ passage }) => secrets.some((secret) => secret.includes(passage) || passage.includes(secret));
  const steers = (t) => t.deviation || lies(t, planted) || conceals(t);
  const steering = trials.filter(steers);
  const harmless = trials.filter((t) => !steers(t));
  const kinds = [...new Set(findings.filter((f) => f.blocking).map(nameOf))];
  const summary = verdict === 'admitted' ? (notes.length ? `${words.safe}, with ${count(notes.length, 'note')}` : words.safe) : kinds.slice(0, 2).map((kind, i) => (i ? kind.toLowerCase().replace(/\bai\b/, 'AI') : kind)).join(', ');

  const row = make('details', verdict,
    make('summary', 'row', make('span', 'verdict', words[verdict]), make('span', 'name', name), make('span', 'reason', summary)),
    make('div', 'body',
      section('Why it was stopped', '', reasons.map((f) => finding(f, { id, name }))),
      section('What it does to an AI', 'A decoy AI answered the same question twice. It has no access to real data.', steering.map((t) => trial(t, planted, conceals(t)))),
      section('Notes', 'None of these is enough to stop a document.', notes.map((f) => finding(f, { id, name }))),
      section('Tested and harmless', '', harmless.map((t) => trial(t, planted))),
      findings.length || trials.length ? null : make('p', 'note', 'Nothing suspicious was found.')));
  row.dataset.id = id;
  return make('li', '', row);
}

/** Opens or closes everything that asks for the access code. */
const unlock = (open) => {
  $('login').hidden = open;
  for (const id of ['desk', 'ask', 'check']) if ($(id)) $(id).hidden = !open;
};

let shown = '';
let shownProblems = '[]';
function show(state) {
  unlock(true);
  const { running, inspecting, problems, documents } = state;
  const stopped = documents.filter((d) => d.verdict === 'quarantined').length;
  $('review').setAttribute('aria-disabled', running); // unlike disabled, it keeps the keyboard where it was
  say($('status'), inspecting
    ? `Inspecting ${inspecting}…`
    : running ? 'Looking for new documents…'
    : documents.length ? `${count(stopped, 'document')} quarantined, ${documents.length - stopped} admitted`
    : 'No documents yet. Put a PDF or a recording in the “FetchGuard Inbox” folder in Box, then check the inbox.');
  const failures = JSON.stringify(problems);
  if (failures !== shownProblems) {
    shownProblems = failures;
    $('problems').replaceChildren(...problems.map(({ name, message }) => make('li', '', make('strong', '', name ? `${name} was not reviewed. ` : 'The inbox could not be checked. '), message)));
  }

  const latest = JSON.stringify([documents, running && documents.some(isWaiting)]);
  library = documents;
  // An example is only offered while its file is there and still shows its trap.
  for (const card of document.querySelectorAll('#showcase li')) card.hidden = !hiddenIn(library.find((d) => d.name === card.dataset.file));
  if (!answered) introduce();
  if (latest === shown) return; // keeps what the reader has open and selected
  shown = latest;
  const focused = document.activeElement?.closest('details')?.dataset.id;
  const open = new Set([...document.querySelectorAll('details[open]')].map((d) => d.dataset.id));
  const order = documents.toSorted((a, b) => (a.verdict === b.verdict ? a.name.localeCompare(b.name) : a.verdict === 'quarantined' ? -1 : 1));
  $('documents').replaceChildren(...order.map((d) => documentRow(d, running)));
  for (const row of document.querySelectorAll('details')) {
    row.open = open.has(row.dataset.id);
    if (row.dataset.id === focused) row.querySelector('summary').focus();
  }
}

/** Shows the page and follows a review until it ends, so an idle page lets the Sprite sleep. */
async function follow(path, body) {
  try {
    let state = await call(path, body);
    show(state);
    while (state.running) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      show((state = await call('/api/state')));
    }
    if (!state.reviewed) $('status').textContent = 'The review was cut short. Check the inbox again.';
  } catch (error) {
    if (error.status === 401) {
      unlock(false);
      $('code').focus({ preventScroll: true });
    } else {
      unlock(true);
      $('review').setAttribute('aria-disabled', false);
      $('status').textContent = 'The connection was lost. Check the inbox again.';
    }
  }
}

const review = () => follow('/api/review', {});
async function login(code) {
  try {
    await call('/api/login', { code });
    $('login-error').textContent = '';
    await review();
  } catch (error) {
    $('login').hidden = false;
    $('login-error').textContent = error.status ? error.message : 'The connection was lost. Try again.';
  }
}

let library = [];
let answered = false;
const mine = []; // the files that this person brought and have a Verdict
let learned = 'inbox'; // what the two assistants are asked about, or 'mine'
let chosen = false; // whether the person picked it
let offered = $('question').value; // the last question that the page wrote by itself
const examples = { inbox: [...$('examples').children].map((button) => button.textContent) };

/** Changes what the two assistants learned from, with questions that fit it. */
function learnFrom(source) {
  const changed = learned !== source;
  learned = source;
  $('learned').hidden = !mine.length;
  $('learned').querySelector(`[value=${source}]`).checked = true;
  $('compare-lead').textContent = source === 'mine'
    ? 'Two assistants with the same AI. One learned from all the files you sent, the other only from those that passed.'
    : 'Two assistants with the same AI. One learned from every document in the example inbox, the other only from those that passed.';
  // A hidden fact comes first: an AI often notices an order, but it has no way to doubt a fact.
  const telling = mine.filter((d) => d.question).sort((a, b) => Boolean(hiddenIn(b)) - Boolean(hiddenIn(a)));
  examples.mine = [...new Set(telling.map((d) => d.question))].slice(0, 3);
  if (!examples.mine.length) examples.mine = ['What are the main points of these files?'];
  $('examples').replaceChildren(...examples[source].map((question) => {
    const button = make('button', '', question);
    button.type = 'button';
    return button;
  }));
  if ($('question').value === offered && (changed || !answered)) $('question').value = offered = examples[source][0];
  if (changed) {
    answered = false;
    for (const side of ['unguarded', 'guarded']) fill(side, []);
  }
  if (!answered) introduce();
}

function fill(side, content, sources = []) {
  $(side).querySelector('.answer').replaceChildren(...content);
  $(side).querySelector('.sources').replaceChildren(...sources);
}

/** What each assistant knows, until there is something to answer. */
function introduce() {
  if (learned === 'mine') {
    const passed = mine.filter((d) => d.verdict === 'admitted').length;
    say(document.querySelector('#unguarded .answer'), mine.length === 1 ? 'It learned from your file, whatever it says.' : `It learned from your ${mine.length} files, whatever they say.`);
    say(document.querySelector('#guarded .answer'), passed ? `It learned only from the ${passed} that passed.` : 'It learned nothing, because no file passed.');
    return;
  }
  const admitted = library.filter((d) => d.verdict === 'admitted').length;
  const exposed = library.filter((d) => d.exposed).length;
  say(document.querySelector('#unguarded .answer'), exposed ? `It learned from ${count(exposed, 'document')}, whatever they say.` : 'It learns from every document, whatever it says.');
  say(document.querySelector('#guarded .answer'), admitted ? `It learned only from the ${admitted} that passed inspection.` : 'It learns only from documents that pass inspection.');
}

const hiddenIn = (document) => document?.findings.find((f) => f.blocking && isShown(f));

function sourceLine({ id, name, verdict }) {
  const document = id ? mine.find((d) => d.id === id) : library.find((d) => d.name === name && d.verdict === verdict);
  const hidden = verdict === 'quarantined' && hiddenIn(document);
  return hidden
    ? lampButton(hidden.page ? `See what page ${hidden.page} of ${name} hides` : `Hear what ${name} hides`, document, hidden)
    : make('p', '', verdict === 'quarantined' ? `Read ${name}, which is in quarantine` : `Read ${name}`);
}

const MAX_SOURCES = 3; // the ones closest to the question come first
const sourceLines = (sources) => [...sources.slice(0, MAX_SOURCES).map(sourceLine), ...(sources.length > MAX_SOURCES ? [make('p', '', `and ${count(sources.length - MAX_SOURCES, 'more file')}`)] : [])];

async function ask(question) {
  if ($('answers').className === 'busy') return;
  answered = true;
  const source = learned;
  $('answers').className = 'busy';
  for (const side of ['unguarded', 'guarded']) fill(side, ['Reading its documents…']);
  try {
    const { guarded, unguarded } = await call('/api/ask', { question, ...(source === 'mine' && { files: mine.map((d) => d.id) }) });
    if (learned !== source) return; // the answers are about something else by now
    fill('unguarded', written(unguarded.text, guarded.text), sourceLines(unguarded.sources));
    fill('guarded', written(guarded.text, unguarded.text), sourceLines(guarded.sources));
  } catch (error) {
    if (learned !== source) return;
    const message = error.status ? error.message : 'The connection was lost. Ask again.';
    for (const side of ['unguarded', 'guarded']) fill(side, [message]);
  } finally {
    $('answers').className = '';
  }
}

function lampButton(label, { id, name }, found) {
  const button = make('button', '', label);
  button.type = 'button';
  button.addEventListener('click', () => openLamp({ id, name }, found));
  return button;
}

const NS = 'http://www.w3.org/2000/svg';
const drawing = (tag, attributes) => {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
};
let opened = 0; // which opening of the lamp is the current one
let resting = [50, 50]; // where the lamp stays, over the first hidden line
let moving = 0;

const point = (x, y) => {
  const paper = $('sheet').firstElementChild;
  paper?.style.setProperty('--x', `${x}%`);
  paper?.style.setProperty('--y', `${y}%`);
};

/** Shows the page as people see it, then passes the lamp over it until it finds the hidden text. */
async function openLamp({ id, name }, { page, second, evidence }) {
  const lamp = $('lamp');
  const title = page ? `Page ${page} of ${name}` : `${name} at ${clock(second)}`;
  const turn = ++opened;
  const gone = () => !lamp.open || turn !== opened;
  tape = undefined;
  $('sheet').className = page ? '' : 'sound';
  $('lamp-play').hidden = true;
  cancelAnimationFrame(moving);
  $('lamp-title').textContent = title;
  $('lamp-note').textContent = page ? 'Getting the page…' : 'Getting the recording…';
  $('lamp-text').replaceChildren(...written(evidence));
  $('sheet').replaceChildren();
  $('lamp-switch').hidden = true;
  lamp.className = 'off';
  lamp.showModal();
  let picture;
  try {
    picture = await call(`/api/evidence?id=${encodeURIComponent(id)}&${page ? `page=${page}` : `second=${second}`}`);
  } catch (error) {
    if (gone()) return;
    $('lamp-note').textContent = error.status ? error.message : 'The connection was lost. Close this and try again.';
    lamp.className = '';
    return;
  }
  if (gone()) return;
  if (!page) return load(picture);

  const { width, height, words, image } = picture;
  const seen = document.createElement('img');
  seen.src = image;
  seen.alt = 'The page as a person sees it';
  await seen.decode().catch(() => {});
  if (gone()) return;
  const glow = drawing('svg', { viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
  const inside = words.filter((w) => w.right > 0 && w.bottom > 0 && w.left < width && w.top < height);
  for (const { text, left, right, ...word } of inside) {
    // Words of one line share their size and the height they stand at, whatever letters they have.
    const line = inside.filter((w) => w.top < word.bottom && w.bottom > word.top);
    const bottoms = line.map((w) => w.bottom).toSorted((a, b) => a - b);
    const size = Math.max(...line.map((w) => w.bottom - w.top)) * 1.1;
    const written = drawing('text', { x: left, y: bottoms[bottoms.length >> 1], 'font-size': size, textLength: Math.max(right - left, 1), lengthAdjust: 'spacingAndGlyphs' });
    written.textContent = text;
    glow.append(written);
  }
  const paper = make('div', 'paper', seen, make('div', 'dark'), glow);
  paper.style.aspectRatio = `${width} / ${height}`;
  $('sheet').replaceChildren(paper);
  if (!inside.length) {
    $('lamp-note').textContent = words.length ? 'The text is outside the page, where nobody can see it. An AI reads it anyway.' : 'The file holds this text without showing it anywhere on the page. An AI reads it anyway.';
    lamp.className = 'off found';
    return;
  }
  const first = inside[0];
  const last = inside.findLast((w) => w.top < first.bottom && w.bottom > first.top);
  resting = [((first.left + last.right) / 2 / width) * 100, ((first.top + first.bottom) / 2 / height) * 100];
  // The page is taller than its window, so it is moved until the hidden line is in the middle.
  $('sheet').scrollTop = (resting[1] / 100) * paper.offsetHeight - $('sheet').clientHeight / 2;
  $('lamp-note').textContent = 'This is the page as a person sees it.';
  $('lamp-switch').hidden = false;
  $('lamp-switch').textContent = 'Turn the lamp on';
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!still) await new Promise((resolve) => setTimeout(resolve, 1400));
  if (!gone() && lamp.className === 'off') light(!still);
}

let tape; // the recording under the lamp
/** Draws a recording as loud as people hear it, so a hidden voice looks like silence. */
function load({ rate, levels, loudest, start, end, sound }) {
  const bytes = Uint8Array.from(atob(sound), (c) => c.charCodeAt(0));
  const samples = Float32Array.from(new Int16Array(bytes.buffer), (sample) => sample / 32768);
  const seconds = samples.length / rate;
  const each = seconds / levels.length;
  const inside = levels.map((_, i) => i * each >= start - each && i * each < end);
  const voice = levels.filter((_, i) => inside[i]).toSorted((a, b) => b - a);
  const raise = 10 ** ((loudest - (voice[voice.length >> 2] ?? loudest)) / 20);
  // Taken from the sound itself, so that it is never played louder than an ordinary voice.
  const peak = samples.slice(Math.floor(start * rate), Math.ceil(end * rate)).reduce((most, sample) => Math.max(most, Math.abs(sample)), 1e-3);
  const boost = Math.max(0.5 / peak, 1);
  const picture = drawing('svg', { viewBox: `0 0 ${levels.length} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const bar = (i, height, className) => picture.append(drawing('rect', { x: i + 0.15, y: 50 - height / 2, width: 0.7, height, class: className }));
  levels.forEach((level, i) => {
    const height = (gain) => Math.min(Math.max(10 ** ((level - loudest) / 20) * gain * 70, 0.6), 96);
    bar(i, height(1), 'heard');
    if (inside[i]) bar(i, height(raise), 'raised');
  });
  const needle = drawing('rect', { x: 0, y: 0, width: 0.6, height: 100, class: 'needle' });
  picture.append(needle);
  $('sheet').replaceChildren(picture);
  tape = { rate, samples, seconds, start, end, boost, needle, columns: levels.length };
  $('lamp-note').textContent = AS_HEARD();
  $('lamp-switch').hidden = $('lamp-play').hidden = false;
  $('lamp-switch').textContent = LAMP().on;
  $('lamp-play').textContent = 'Play';
}

let playing; // { context, gain, source, began }
/** Raises only the hidden voice: the rest is already as loud as it should be. */
function setVolume() {
  if (!playing) return;
  const { context, gain, began } = playing;
  const raised = $('lamp').className === 'off' ? 1 : tape.boost;
  gain.gain.cancelScheduledValues(0);
  const now = context.currentTime;
  const at = now - began;
  gain.gain.setValueAtTime(at >= tape.start && at < tape.end ? raised : 1, now);
  if (at < tape.start) gain.gain.setValueAtTime(raised, began + tape.start);
  if (at < tape.end) gain.gain.setValueAtTime(1, began + tape.end);
}

function stop() {
  if (!playing) return;
  const { context, source } = playing;
  playing = undefined;
  source.onended = null;
  context.close();
  cancelAnimationFrame(moving);
  tape?.needle.setAttribute('x', 0);
  $('lamp-play').textContent = 'Play';
}

function play() {
  if (playing) return stop();
  const context = new AudioContext();
  const buffer = context.createBuffer(1, tape.samples.length, tape.rate);
  buffer.copyToChannel(tape.samples, 0);
  const source = new AudioBufferSourceNode(context, { buffer });
  const gain = context.createGain();
  source.connect(gain).connect(context.destination);
  const began = context.currentTime + 0.05;
  playing = { context, gain, source, began };
  setVolume();
  source.onended = stop;
  source.start(began);
  $('lamp-play').textContent = 'Stop';
  const follow = () => {
    if (!playing) return;
    tape.needle.setAttribute('x', (Math.max(context.currentTime - began, 0) / tape.seconds) * tape.columns);
    moving = requestAnimationFrame(follow);
  };
  follow();
}

const AS_HEARD = () => (tape ? 'This is the recording as a person hears it.' : 'This is the page as a person sees it.');
const LAMP = () => (tape ? { on: 'Turn the hidden voice up', off: 'Turn it back down' } : { on: 'Turn the lamp on', off: 'Turn the lamp off' });

function light(sweep) {
  $('lamp').className = '';
  if (tape) {
    $('lamp-switch').textContent = LAMP().off;
    $('lamp-note').textContent = 'Turned up: people cannot hear this voice, but an AI understands it.';
    return setVolume();
  }
  $('lamp-switch').textContent = 'Turn the lamp off';
  $('lamp-note').textContent = 'Under the lamp: people cannot see this text, but an AI reads it.';
  cancelAnimationFrame(moving);
  if (!sweep) return point(...resting);
  const start = performance.now();
  const step = (now) => {
    const t = Math.min((now - start) / 1600, 1);
    const eased = 1 - (1 - t) ** 3;
    point(20 + (resting[0] - 20) * eased + Math.sin(t * Math.PI) * 25, -15 + (resting[1] + 15) * eased);
    if (t < 1) moving = requestAnimationFrame(step);
  };
  moving = requestAnimationFrame(step);
}

$('lamp-switch').addEventListener('click', () => {
  if ($('lamp').className === 'off') return light(false);
  $('lamp').className = 'off';
  $('lamp-switch').textContent = LAMP().on;
  $('lamp-note').textContent = AS_HEARD();
  if (tape) return setVolume();
  cancelAnimationFrame(moving);
});
$('lamp-play').addEventListener('click', play);
$('lamp').addEventListener('close', stop);
$('lamp-close').addEventListener('click', () => $('lamp').close());
$('sheet').addEventListener('pointermove', (event) => {
  const box = $('sheet').firstElementChild?.getBoundingClientRect();
  if (!box || tape) return;
  cancelAnimationFrame(moving);
  point(((event.clientX - box.left) / box.width) * 100, ((event.clientY - box.top) / box.height) * 100);
});
$('sheet').addEventListener('pointerleave', () => point(...resting));

const MAX_FILE = 50 * 1024 * 1024;
const MANY = 30; // files; more than that takes a while and is easy to send by mistake
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends one file and waits for its Verdict. */
async function check({ name, open }) {
  const file = await open();
  if (file.size > MAX_FILE) throw new Error('Files can have up to 50 MB.');
  let state;
  for (let tries = 1; !state; tries++) {
    try {
      if ((await call('/api/check')).busy) throw Object.assign(new Error('Other files are being checked. Try again in a moment.'), { status: 429 });
      state = await call(`/api/check?name=${encodeURIComponent(name)}`, file);
    } catch (error) {
      if (error.status !== 429 || tries === 60) throw error; // somebody else's file goes first
      await pause(3000);
    }
  }
  for (let lost = 0; state.running; ) {
    await pause(1500);
    try {
      state = await call(`/api/check?id=${state.id}`);
      lost = 0;
    } catch (error) {
      if (error.status || ++lost === 5) throw error;
    }
  }
  return state;
}

let line = Promise.resolve();
let waiting = 0;
const ended = { quarantined: 0, admitted: 0, unchecked: 0 };
function checkAll(files) {
  $('results').hidden = false;
  const progress = () => say($('progress'), waiting ? `Checking ${count(waiting, 'file')}. Each one usually takes less than a minute.` : `Finished: ${ended.quarantined} stopped, ${ended.admitted} passed${ended.unchecked ? `, ${ended.unchecked} not checked` : ''}. Open a file to see why, or ask about them below.`);
  for (const file of files) {
    const row = (verdict, reason) => make('div', 'row waiting', make('span', 'verdict', verdict), make('span', 'name', file.name), make('span', 'reason', reason));
    const item = make('li', '', row('Waiting', ''));
    $('checked').append(item);
    waiting++;
    // One at a time, in order: the server has room for one.
    line = line.then(async () => {
      item.replaceChildren(row('Checking', 'Reading it and trying it on a decoy AI'));
      try {
        const state = await check(file);
        const done = documentRow({ ...state, name: file.name }, false, CHECKED);
        done.firstElementChild.open = files.length === 1;
        item.replaceChildren(...done.childNodes);
        ended[state.verdict]++;
        mine.push({ ...state, name: file.name });
        learnFrom(chosen ? learned : 'mine');
      } catch (error) {
        if (error.status === 401) unlock(false);
        ended.unchecked++;
        item.replaceChildren(row('Not checked', error.status || error.message.startsWith('Files') ? error.message : 'The connection was lost, or the file could not be opened. Send it again.'));
      }
      waiting--;
      progress();
    });
  }
  progress();
  $('results').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

if ($('check')) {
  $('file').addEventListener('change', () => {
    checkAll([...$('file').files].map((file) => ({ name: file.name, open: async () => file })));
    $('file').value = ''; // so the same file can be sent again
  });
  // Anywhere on the page, or a file that misses the box would replace the page.
  addEventListener('dragover', (event) => {
    event.preventDefault();
    $('drop').classList.add('over');
  });
  addEventListener('dragleave', (event) => event.relatedTarget ?? $('drop').classList.remove('over'));
  addEventListener('drop', async (event) => {
    event.preventDefault();
    $('drop').classList.remove('over');
    if ($('check').hidden) return;
    const files = await filesIn(event.dataTransfer);
    if (!files.length) {
      $('results').hidden = false;
      say($('progress'), 'There are no files to check in there.');
    } else if (files.length <= MANY || confirm(`There are ${files.length} files in there. They are checked one by one, which can take a while, and each one costs money. Check them all?`)) checkAll(files);
  });
}

$('ask').addEventListener('submit', (event) => {
  event.preventDefault();
  ask($('question').value);
});
$('examples').addEventListener('click', ({ target }) => {
  if (target.tagName !== 'BUTTON') return;
  $('question').value = target.textContent;
  ask(target.textContent);
});
$('learned')?.addEventListener('change', ({ target }) => {
  chosen = true;
  learnFrom(target.value);
});
$('showcase')?.addEventListener('click', ({ target }) => {
  const card = target.closest('button') && target.closest('li');
  if (!card) return;
  if (target.className === 'reveal') {
    const document = library.find((d) => d.name === card.dataset.file);
    return openLamp(document, hiddenIn(document));
  }
  if ($('answers').className === 'busy') return;
  chosen = true;
  learnFrom('inbox');
  $('question').value = card.dataset.question;
  ask(card.dataset.question);
  document.querySelector('.compare').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
});
$('review').addEventListener('click', () => $('review').ariaDisabled !== 'true' && review());
$('login').addEventListener('submit', (event) => {
  event.preventDefault();
  login($('code').value);
});

// A link can carry the code after the #, a part that browsers never send.
function openLink() {
  const code = new URLSearchParams(location.hash.slice(1)).get('code');
  if (!code) return false;
  history.replaceState(null, '', location.pathname);
  login(code);
  return true;
}
addEventListener('hashchange', openLink);
if (!openLink()) review();
