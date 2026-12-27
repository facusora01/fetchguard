/** The bulldog on duty: it watches one side and the other, and now and then it fixes on the pointer. */
import { EYES } from './bulldog-head.js';

const COLUMNS = 6; // of the sheet that holds the head turned in every position
const MIDDLE = (EYES.length - 1) / 2;
const within = (n) => Math.max(-1, Math.min(1, n));

/** Where the guard looks next, from -1 (left) to 1 (right), or that it follows the pointer, and for how many milliseconds. */
export function nextLook({ side, watching, seen }, random = Math.random) {
  if (seen && !watching && random() < 0.5) return { side, watching: true, ms: 3500 + random() * 3500 };
  if (!watching && random() < 0.2) return { side, watching: false, x: 0, y: 0.1, ms: 900 + random() * 1200 };
  return { side: -side, watching: false, x: -side * (0.65 + random() * 0.35), y: random() * 0.5 - 0.15, ms: 1500 + random() * 1800 };
}

function guard(dog) {
  const head = dog.querySelector('.head');
  const sheet = dog.querySelector('.turn');
  const eyes = [...dog.querySelectorAll('.eye')].map((eye) => ({ hole: eye.querySelector('clipPath path'), ball: eye.querySelector('.ball'), iris: eye.querySelector('.iris'), lid: eye.querySelector('.lid') }));
  let look = { side: 1, watching: false, x: 0, y: 0 };
  let pointer; // in the window, or nothing when it is outside
  let turn = 0, speed = 0, nod = 0, gaze = [0, 0], shown, blink = 0, last = 0, frame = 0;

  const show = (n) => {
    if (n === shown) return;
    shown = n;
    sheet.setAttribute('x', -900 * (n % COLUMNS));
    sheet.setAttribute('y', -900 * Math.floor(n / COLUMNS));
    eyes.forEach((eye, i) => {
      const [x, y, shape] = EYES[n][i];
      eye.hole.setAttribute('d', shape);
      eye.ball.setAttribute('transform', `translate(${x} ${y})`);
    });
  };
  const goal = () => {
    if (!look.watching || !pointer) return [look.x ?? 0, look.y ?? 0];
    const box = head.getBoundingClientRect();
    return [within((pointer.x - box.x - box.width / 2) / 520), within((pointer.y - box.y - box.height / 2) / 420)];
  };
  const draw = (now) => {
    const step = Math.min((now - last) / 1000, 0.04);
    last = now;
    const [x, y] = goal();
    // The eyes go first and the heavy head comes after them.
    speed += ((x - turn) * 34 - speed * 10.5) * step;
    turn = within(turn + speed * step);
    nod += (y - nod) * Math.min(1, step * 5);
    gaze = [gaze[0] + (within((x - turn) * 1.6 + x * 0.6) - gaze[0]) * Math.min(1, step * 14), gaze[1] + (y - gaze[1]) * Math.min(1, step * 14)];
    const place = MIDDLE + turn * MIDDLE;
    const nearest = Math.round(place);
    show(nearest);
    // The rest of the way between two drawings is made by moving the head a little.
    head.setAttribute('transform', `translate(${(turn * 9 + (place - nearest) * 6).toFixed(2)} ${(nod * 13).toFixed(2)}) rotate(${(turn * 1.5).toFixed(2)} 450 420)`);
    const closed = Math.max(0, 1 - Math.abs(now - blink - 90) / 90);
    for (const eye of eyes) {
      eye.iris.setAttribute('transform', `translate(${(gaze[0] * 14).toFixed(1)} ${(gaze[1] * 9).toFixed(1)})`);
      eye.lid.setAttribute('transform', `translate(0 ${(closed * 112).toFixed(1)})`);
    }
    const still = Math.abs(x - turn) + Math.abs(speed) + Math.abs(y - nod) < 0.004 && now > blink + 200;
    frame = still ? 0 : requestAnimationFrame(draw);
  };
  const wake = () => {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(draw);
  };
  const duty = () => {
    look = nextLook({ ...look, seen: Boolean(pointer) });
    if (Math.random() < 0.6) blink = performance.now();
    wake();
    setTimeout(duty, look.ms);
  };
  addEventListener('pointermove', ({ clientX, clientY }) => {
    pointer = { x: clientX, y: clientY };
    if (look.watching) wake();
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => (pointer = undefined));
  setTimeout(duty, 900);
}

if (globalThis.document && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.querySelectorAll('.guard').forEach(guard);
