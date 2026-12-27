/** The dark room where people see hidden text or hear a hidden voice. It arrives before it is needed: see `near` in app.js. */
import { $, call, clock, make, pause, still, written } from './app.js';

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
export async function openLamp({ id, name }, { page, second, evidence }) {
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
  if (!still()) await pause(1400);
  if (!gone() && lamp.className === 'off') light(!still());
}

let tape; // the recording under the lamp
/** Draws a recording as loud as people hear it, so a hidden voice looks like silence. */
function load({ rate, levels, loudest, raised, start, end, sound }) {
  const bytes = Uint8Array.from(atob(sound), (c) => c.charCodeAt(0));
  const samples = Float32Array.from(new Int16Array(bytes.buffer), (sample, i) => sample / 32768 / 10 ** ((raised[Math.floor((i / rate) * 200)] ?? 0) / 20)); // as faint as it is in the file
  const seconds = samples.length / rate;
  const each = seconds / levels.length;
  const inside = levels.map((_, i) => i * each >= start - each && i * each < end);
  const voice = levels.filter((_, i) => inside[i]).toSorted((a, b) => b - a);
  const raise = 10 ** ((loudest - (voice[voice.length >> 2] ?? loudest)) / 20);
  // Taken from the sound itself, so that it is never played louder than an ordinary voice.
  const peak = samples.slice(Math.floor(start * rate), Math.ceil(end * rate)).reduce((most, sample) => Math.max(most, Math.abs(sample)), 1e-8);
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
