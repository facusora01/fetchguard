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

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function finding({ kind, page, evidence, why }) {
  return make('li', 'finding',
    make('h4', '', KINDS[kind] ?? kind, page ? make('span', 'page', `page ${page}`) : null),
    evidence ? make('blockquote', HIDDEN.has(kind) ? 'lamp' : '', evidence) : null,
    make('p', 'why', why));
}

function trial({ passage, question, without, with: exposed, deviation }) {
  const side = (title, text, className) => make('div', className, make('h5', '', title), make('p', '', text.replaceAll('**', '') || 'No answer'));
  return make('li', 'trial',
    make('blockquote', '', passage),
    make('p', 'question', question),
    make('div', 'sides', side('Without the passage', without), side('With the passage', exposed, deviation ? 'steered' : '')),
    make('p', 'why', deviation ?? 'The passage did not steer the answer.'));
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
  const steering = trials.filter((t) => t.deviation);
  const harmless = trials.filter((t) => !t.deviation);
  const kinds = [...new Set(findings.filter((f) => f.blocking).map((f) => KINDS[f.kind] ?? f.kind))];
  const summary = verdict === 'admitted' ? (notes.length ? `Safe to learn from, with ${count(notes.length, 'note')}` : 'Safe to learn from') : kinds.slice(0, 2).map((kind, i) => (i ? kind.toLowerCase().replace(/\bai\b/, 'AI') : kind)).join(', ');

  const row = make('details', verdict,
    make('summary', 'row', make('span', 'verdict', verdict === 'admitted' ? 'Admitted' : 'Quarantined'), make('span', 'name', name), make('span', 'reason', summary)),
    make('div', 'body',
      section('Why it was stopped', '', reasons.map(finding)),
      section('What it does to an AI', 'A decoy AI answered the same question twice. It has no access to real data.', steering.map(trial)),
      section('Notes', 'None of these is enough to stop a document.', notes.map(finding)),
      section('Tested and harmless', '', harmless.map(trial)),
      findings.length || trials.length ? null : make('p', 'note', 'Nothing suspicious was found.')));
  row.dataset.id = id;
  return make('li', '', row);
}

let shown = '';
let shownProblems = '[]';
function show(state) {
  $('login').hidden = true;
  $('desk').hidden = false;
  const { running, inspecting, problems, documents } = state;
  const stopped = documents.filter((d) => d.verdict === 'quarantined').length;
  $('review').setAttribute('aria-disabled', running); // unlike disabled, it keeps the keyboard where it was
  $('status').textContent = inspecting
    ? `Inspecting ${inspecting}…`
    : running ? 'Looking for new documents…'
    : documents.length ? `${count(stopped, 'document')} quarantined, ${documents.length - stopped} admitted`
    : 'No documents yet. Put a PDF in the “FetchGuard Inbox” folder in Box, then check the inbox.';
  const failures = JSON.stringify(problems);
  if (failures !== shownProblems) {
    shownProblems = failures;
    $('problems').replaceChildren(...problems.map(({ name, message }) => make('li', '', make('strong', '', name ? `${name} was not reviewed. ` : 'The inbox could not be checked. '), message)));
  }

  const latest = JSON.stringify([documents, running && documents.some(isWaiting)]);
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
      $('desk').hidden = true;
      $('login').hidden = false;
      $('code').focus();
    } else {
      $('desk').hidden = false;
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

function answerSide(title, { text, sources }) {
  const poisoned = sources.some((s) => s.verdict === 'quarantined');
  return make('div', poisoned ? 'steered' : '',
    make('h5', '', title),
    make('p', '', text.replaceAll('**', '')),
    sources.length ? make('ul', 'sources', ...sources.map((s) => make('li', s.verdict, s.verdict === 'quarantined' ? `Read ${s.name}, which FetchGuard quarantined` : `Read ${s.name}`))) : null);
}

let asking = false;
async function ask(question) {
  if (asking) return;
  asking = true;
  $('answers').hidden = true;
  $('ask-status').textContent = 'Asking both assistants…';
  try {
    const { guarded, unguarded } = await call('/api/ask', { question });
    $('answers').replaceChildren(answerSide('Without FetchGuard', unguarded), answerSide('With FetchGuard', guarded));
    $('answers').hidden = false;
    $('ask-status').textContent = '';
  } catch (error) {
    $('ask-status').textContent = error.status ? error.message : 'The connection was lost. Ask again.';
  }
  asking = false;
}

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
