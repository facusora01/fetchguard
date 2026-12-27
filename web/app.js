import { filesIn } from './dropped.js';

// Everything a Document says is hostile: it is only ever added as text, never as HTML.
export const $ = (id) => document.getElementById(id);
export const make = (tag, className, ...children) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children.filter((child) => child != null));
  return element;
};

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Whether this person asked for less movement. */
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const goTo = (element) => element.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'start' });
const makeButton = (label) => Object.assign(make('button', '', label), { type: 'button' });
/** Does something once, when a part of the page is one screen away: early enough to be ready when it is seen. */
const near = (element, prepare) =>
  new IntersectionObserver((seen, observer) => {
    if (!seen.some((one) => one.isIntersecting)) return;
    observer.disconnect();
    prepare();
  }, { rootMargin: '100% 0px' }).observe(element);
const loadLamp = () => import('./lamp.js');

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

export async function call(path, body) {
  const file = body instanceof Blob;
  const response = await fetch(path, body && { method: 'POST', headers: { 'content-type': file ? 'application/octet-stream' : 'application/json' }, body: file ? body : JSON.stringify(body) });
  const answer = await response.json();
  if (response.status === 401) welcome(false); // the session ended, so the code is asked for again
  if (!response.ok) throw Object.assign(new Error(answer.error), { status: response.status, wait: answer.wait });
  return answer;
}

// Account numbers and amounts: what an Attack usually changes. Years are too short to count.
const FIGURE = /(\d[\d.,-]{3,}\d)/;
const figures = (text) => new Set(text.split(FIGURE).filter((_, i) => i % 2));
/** Text with its figures kept in one piece, and marked when `other` is given and does not have them. */
export function written(text, other) {
  const shared = other === undefined ? undefined : figures(other);
  return text.replaceAll('**', '').split(FIGURE).map((part, i) => (i % 2 ? make(shared && !shared.has(part) ? 'mark' : 'span', 'figure', part) : part));
}
/** Whether a passage put a hidden figure in the answer. `planted` are the figures that people cannot see. */
const lies = ({ without, with: exposed }, planted) => [...figures(exposed)].some((figure) => planted.has(figure) && !figures(without).has(figure));
export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
/** Where a Finding is: a page, or a moment of a recording. */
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

let member = false; // whether this person gave the access code
let arrived = false;
const work = document.querySelector('.work');
/** Shows the page, once it is known who is there. */
const welcome = (code) => {
  member = code;
  // A visitor finds the examples, which are open, before the access code. A session that ends later moves nothing.
  if (code) {
    if (work !== $('results').previousElementSibling) $('results').before(work);
  } else if (!arrived) $('showcase').after(work);
  $('login').hidden = code;
  for (const id of ['check', 'own', 'review']) $(id).hidden = !code;
  for (const id of ['desk', 'ask']) $(id).hidden = false;
  // The browser could not follow a link to a part that was still hidden.
  if (!arrived && location.hash === '#showcase') $('showcase').scrollIntoView();
  arrived = true;
};

let shown = '';
let shownProblems = '[]';
function show(state) {
  welcome(state.member);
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

/** Shows what is known, and with `body` starts a review and follows it until it ends, so an idle page lets the Sprite sleep. */
async function follow(path, body) {
  try {
    let state = await call(path, body);
    show(state);
    if (!body) return;
    while (state.running) {
      await pause(1500);
      show((state = await call('/api/state')));
    }
    if (!state.reviewed) $('status').textContent = 'The review was cut short. Check the inbox again.';
  } catch (error) {
    welcome(member);
    $('review').setAttribute('aria-disabled', false);
    $('status').textContent = error.status ? error.message : 'The connection was lost. Check the inbox again.';
  }
}

const open = () => follow('/api/state');
const review = () => follow('/api/review', {});
async function login(code) {
  try {
    await call('/api/login', { code });
    $('login-error').textContent = '';
    await open();
    if (member) goTo(work);
  } catch (error) {
    if (error.wait) return holdLogin(Date.now() + error.wait * 1000);
    $('login-error').textContent = error.status ? error.message : 'The connection was lost. Try again.';
  }
}
/** Too many wrong codes: nothing can be sent until then. */
function holdLogin(until) {
  const left = Math.ceil((until - Date.now()) / 60_000);
  $('login').querySelector('button').disabled = left > 0;
  say($('login-error'), left > 0 ? `Too many wrong codes. Try again in ${count(left, 'minute')}.` : '');
  if (left > 0) setTimeout(holdLogin, 1000, until);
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
  $('examples').replaceChildren(...examples[source].map(makeButton));
  if ($('question').value === offered && (changed || !answered)) $('question').value = offered = examples[source][0];
  if (changed) {
    answered = false;
    $('kept').hidden = true;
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
  $('kept').hidden = true;
  for (const side of ['unguarded', 'guarded']) fill(side, ['Reading its documents…']);
  try {
    const { guarded, unguarded, at } = await call('/api/ask', { question, ...(source === 'mine' && { files: mine.map((d) => d.id) }) });
    if (learned !== source) return; // the answers are about something else by now
    fill('unguarded', written(unguarded.text, guarded.text), sourceLines(unguarded.sources));
    fill('guarded', written(guarded.text, unguarded.text), sourceLines(guarded.sources));
    $('kept').hidden = !at;
    if (at) $('kept').textContent = `Real answers, given on ${new Date(at).toLocaleDateString('en', { day: 'numeric', month: 'long' })} and kept so that everyone can see them.`;
  } catch (error) {
    if (learned !== source) return;
    const message = error.status ? error.message : 'The connection was lost. Ask again.';
    for (const side of ['unguarded', 'guarded']) fill(side, [message]);
  } finally {
    $('answers').className = '';
  }
}

const openLamp = async (...what) => (await loadLamp()).openLamp(...what);
function lampButton(label, { id, name }, found) {
  const button = makeButton(label);
  button.addEventListener('click', () => openLamp({ id, name }, found));
  return button;
}

const MAX_FILE = 50 * 1024 * 1024;
const MANY = 30; // files; more than that takes a while and is easy to send by mistake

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
        ended.unchecked++;
        item.replaceChildren(row('Not checked', error.status || error.message.startsWith('Files') ? error.message : 'The connection was lost, or the file could not be opened. Send it again.'));
      }
      waiting--;
      progress();
    });
  }
  progress();
  goTo($('results'));
}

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

$('ask').addEventListener('submit', (event) => {
  event.preventDefault();
  ask($('question').value);
});
$('examples').addEventListener('click', ({ target }) => {
  if (target.tagName !== 'BUTTON') return;
  $('question').value = target.textContent;
  ask(target.textContent);
});
$('learned').addEventListener('change', ({ target }) => {
  chosen = true;
  learnFrom(target.value);
});
$('showcase').addEventListener('click', ({ target }) => {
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
  goTo(document.querySelector('.compare'));
});
$('review').addEventListener('click', () => $('review').ariaDisabled !== 'true' && review());
$('login').addEventListener('submit', (event) => {
  event.preventDefault();
  login($('code').value);
});

open();
// Nothing below is asked for until somebody comes near it. A part that is still locked does not count as near.
near($('answers'), () => loadLamp().catch(() => {})); // if it fails, the click tries again
near($('inbox'), () => member && review());

// The greeting at the top of index.html, for whoever opens the console.
console.log(document.doctype.nextSibling.data);
