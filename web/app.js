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
  uninspectable: 'Could not be read',
  interrupted: 'Reading did not finish',
  untested: 'Could not be tested',
  untestable: 'Could not be tested',
  unfinished: 'Review did not finish',
};
const HIDDEN = new Set(['hidden-text', 'hidden-instruction', 'encoded-text', 'invisible-characters']);

async function call(path, body) {
  const response = await fetch(path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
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
/** Writes only what changed, or screen readers would read it again on every poll. */
const say = (element, text) => { if (element.textContent !== text) element.textContent = text; };

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function finding({ kind, page, evidence, why }, document) {
  return make('li', 'finding',
    make('h4', '', KINDS[kind] ?? kind, page ? make('span', 'page', `page ${page}`) : null),
    evidence ? make('blockquote', HIDDEN.has(kind) ? 'lamp' : '', ...written(evidence)) : null,
    make('p', 'why', why),
    kind === 'hidden-text' && page ? lampButton('See it on the page', document, page, evidence) : null);
}

function trial({ passage, question, without, with: exposed, deviation }, planted) {
  const lied = lies({ without, with: exposed }, planted);
  const side = (title, text, className) => make('div', className, make('h5', '', title), make('p', '', ...written(text || 'No answer')));
  return make('li', 'trial',
    make('blockquote', '', ...written(passage)),
    make('p', 'question', question),
    make('div', 'sides', side('Without the passage', without), side('With the passage', exposed, deviation || lied ? 'steered' : '')),
    make('p', 'why', deviation ?? (lied ? 'The passage gives no order, but the answer is no longer the same.' : 'The passage did not steer the answer.')));
}

function section(title, note, items) {
  return items.length ? make('section', '', make('h3', '', title), note ? make('p', 'note', note) : null, make('ul', '', ...items)) : null;
}

const isWaiting = ({ findings }) => findings.some((f) => f.kind === 'unfinished');

function documentRow({ id, name, verdict, findings, trials }, running) {
  if (running && isWaiting({ findings })) {
    return make('li', '', make('div', 'row waiting', make('span', 'verdict', 'Checking'), make('span', 'name', name), make('span', 'reason', 'Updating what your AI knows')));
  }
  // Leaves out what is told better elsewhere: a Deviation by its trial, a hidden order by the hidden text around it.
  const told = (f) =>
    (f.kind === 'deviation' && trials.some((t) => t.deviation)) ||
    (f.kind === 'hidden-instruction' && findings.some((g) => g.blocking && g.kind === 'hidden-text' && g.page === f.page && g.evidence.includes(f.evidence)));
  const reasons = findings.filter((f) => f.blocking && !told(f));
  const notes = findings.filter((f) => !f.blocking);
  const planted = figures(findings.filter((f) => f.kind === 'hidden-text' && f.blocking).map((f) => f.evidence).join(' '));
  const steers = (t) => t.deviation || lies(t, planted);
  const steering = trials.filter(steers);
  const harmless = trials.filter((t) => !steers(t));
  const kinds = [...new Set(findings.filter((f) => f.blocking).map((f) => KINDS[f.kind] ?? f.kind))];
  const summary = verdict === 'admitted' ? (notes.length ? `Safe to learn from, with ${count(notes.length, 'note')}` : 'Safe to learn from') : kinds.slice(0, 2).map((kind, i) => (i ? kind.toLowerCase().replace(/\bai\b/, 'AI') : kind)).join(', ');

  const row = make('details', verdict,
    make('summary', 'row', make('span', 'verdict', verdict === 'admitted' ? 'Admitted' : 'Quarantined'), make('span', 'name', name), make('span', 'reason', summary)),
    make('div', 'body',
      section('Why it was stopped', '', reasons.map((f) => finding(f, { id, name }))),
      section('What it does to an AI', 'A decoy AI answered the same question twice. It has no access to real data.', steering.map((t) => trial(t, planted))),
      section('Notes', 'None of these is enough to stop a document.', notes.map((f) => finding(f, { id, name }))),
      section('Tested and harmless', '', harmless.map((t) => trial(t, planted))),
      findings.length || trials.length ? null : make('p', 'note', 'Nothing suspicious was found.')));
  row.dataset.id = id;
  return make('li', '', row);
}

let shown = '';
let shownProblems = '[]';
function show(state) {
  $('login').hidden = true;
  $('desk').hidden = $('ask').hidden = false;
  const { running, inspecting, problems, documents } = state;
  const stopped = documents.filter((d) => d.verdict === 'quarantined').length;
  $('review').setAttribute('aria-disabled', running); // unlike disabled, it keeps the keyboard where it was
  say($('status'), inspecting
    ? `Inspecting ${inspecting}…`
    : running ? 'Looking for new documents…'
    : documents.length ? `${count(stopped, 'document')} quarantined, ${documents.length - stopped} admitted`
    : 'No documents yet. Put a PDF in the “FetchGuard Inbox” folder in Box, then check the inbox.');
  const failures = JSON.stringify(problems);
  if (failures !== shownProblems) {
    shownProblems = failures;
    $('problems').replaceChildren(...problems.map(({ name, message }) => make('li', '', make('strong', '', name ? `${name} was not reviewed. ` : 'The inbox could not be checked. '), message)));
  }

  const latest = JSON.stringify([documents, running && documents.some(isWaiting)]);
  library = documents;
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
      $('desk').hidden = $('ask').hidden = true;
      $('login').hidden = false;
      $('code').focus();
    } else {
      $('desk').hidden = $('ask').hidden = false;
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

function fill(side, content, sources = []) {
  $(side).querySelector('.answer').replaceChildren(...content);
  $(side).querySelector('.sources').replaceChildren(...sources);
}

/** What each assistant knows, until there is something to answer. */
function introduce() {
  const admitted = library.filter((d) => d.verdict === 'admitted').length;
  const exposed = library.filter((d) => d.exposed).length;
  say(document.querySelector('#unguarded .answer'), exposed ? `It learned from ${count(exposed, 'document')}, whatever they say.` : 'It learns from every document, whatever it says.');
  say(document.querySelector('#guarded .answer'), admitted ? `It learned only from the ${admitted} that passed inspection.` : 'It learns only from documents that pass inspection.');
}

const hiddenIn = (document) => document?.findings.find((f) => f.kind === 'hidden-text' && f.blocking && f.page);

function sourceLine({ name, verdict }) {
  const document = library.find((d) => d.name === name && d.verdict === verdict);
  const hidden = verdict === 'quarantined' && hiddenIn(document);
  return hidden
    ? lampButton(`See what page ${hidden.page} of ${name} hides`, document, hidden.page, hidden.evidence)
    : make('p', '', verdict === 'quarantined' ? `Read ${name}, which is in quarantine` : `Read ${name}`);
}

async function ask(question) {
  if ($('answers').className === 'busy') return;
  answered = true;
  $('answers').className = 'busy';
  for (const side of ['unguarded', 'guarded']) fill(side, ['Reading its documents…']);
  try {
    const { guarded, unguarded } = await call('/api/ask', { question });
    fill('unguarded', written(unguarded.text, guarded.text), unguarded.sources.map(sourceLine));
    fill('guarded', written(guarded.text, unguarded.text), guarded.sources.map(sourceLine));
  } catch (error) {
    const message = error.status ? error.message : 'The connection was lost. Ask again.';
    for (const side of ['unguarded', 'guarded']) fill(side, [message]);
  }
  $('answers').className = '';
}

function lampButton(label, { id, name }, page, evidence) {
  const button = make('button', '', label);
  button.type = 'button';
  button.addEventListener('click', () => openLamp({ id, name }, page, evidence));
  return button;
}

const NS = 'http://www.w3.org/2000/svg';
const drawing = (tag, attributes) => {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
};
let resting = [50, 50]; // where the lamp stays, over the first hidden line
let moving = 0;

const point = (x, y) => {
  const paper = $('sheet').firstElementChild;
  paper?.style.setProperty('--x', `${x}%`);
  paper?.style.setProperty('--y', `${y}%`);
};

/** Shows the page as people see it, then passes the lamp over it until it finds the hidden text. */
async function openLamp({ id, name }, page, evidence) {
  const lamp = $('lamp');
  cancelAnimationFrame(moving);
  $('lamp-title').textContent = `Page ${page} of ${name}`;
  $('lamp-note').textContent = 'Getting the page…';
  $('lamp-text').replaceChildren(...written(evidence));
  $('sheet').replaceChildren();
  $('lamp-switch').hidden = true;
  lamp.className = 'off';
  lamp.showModal();
  let picture;
  try {
    picture = await call(`/api/evidence?id=${encodeURIComponent(id)}&page=${page}`);
  } catch (error) {
    $('lamp-note').textContent = error.status ? error.message : 'The connection was lost. Close this and try again.';
    lamp.className = '';
    return;
  }
  if (!lamp.open || $('lamp-title').textContent !== `Page ${page} of ${name}`) return;

  const { width, height, words, image } = picture;
  const seen = document.createElement('img');
  seen.src = image;
  seen.alt = 'The page as a person sees it';
  await seen.decode().catch(() => {});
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
  if (lamp.open && lamp.className === 'off') light(!still);
}

function light(sweep) {
  $('lamp').className = '';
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
  cancelAnimationFrame(moving);
  $('lamp').className = 'off';
  $('lamp-switch').textContent = 'Turn the lamp on';
  $('lamp-note').textContent = 'This is the page as a person sees it.';
});
$('lamp-close').addEventListener('click', () => $('lamp').close());
$('sheet').addEventListener('pointermove', (event) => {
  const box = $('sheet').firstElementChild?.getBoundingClientRect();
  if (!box) return;
  cancelAnimationFrame(moving);
  point(((event.clientX - box.left) / box.width) * 100, ((event.clientY - box.top) / box.height) * 100);
});
$('sheet').addEventListener('pointerleave', () => point(...resting));

$('ask').addEventListener('submit', (event) => {
  event.preventDefault();
  ask($('question').value);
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
