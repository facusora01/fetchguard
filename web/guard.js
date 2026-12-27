/** The bulldog on duty: it looks ahead, glances to one side or the other, and now and then it fixes on the pointer. */
import { EYES } from './bulldog-head.js';

const COLUMNS = 6; // of the sheet that holds the head turned in every position
const MIDDLE = (EYES.length - 1) / 2;
const within = (n) => Math.max(-1, Math.min(1, n));

/**
 * Where the guard looks next, from -1 (left) to 1 (right), or that it follows the pointer, and for how many milliseconds.
 * Ahead is its place: it goes back there after every glance and after following the pointer.
 */
export function nextLook({ side, ahead, seen }, random = Math.random) {
  if (!ahead) return { side, ahead: true, watching: false, x: 0, y: 0, ms: 2200 + random() * 2300 };
  if (seen && random() < 0.5) return { side, ahead: false, watching: true, ms: 3500 + random() * 3500 };
  return { side: -side, ahead: false, watching: false, x: -side * (0.65 + random() * 0.35), y: random() * 0.5 - 0.15, ms: 1300 + random() * 1200 };
}

function guard(dog) {
  const head = dog.querySelector('.head');
  const body = dog.querySelector('.body');
  const [under, over] = dog.querySelectorAll('.turn');
  const eyes = [...dog.querySelectorAll('.eye')].map((eye) => ({ hole: eye.querySelector('clipPath path'), ball: eye.querySelector('.ball'), iris: eye.querySelector('.iris'), lid: eye.querySelector('.lid') }));
  let look = { side: 1, ahead: true, watching: false, x: 0, y: 0 };
  let pointer; // in the window, or nothing when it is outside
  let turn = 0, speed = 0, nod = 0, gaze = [0, 0], blink = 0, last = 0, frame = 0;

  const put = (sheet, n) => {
    sheet.setAttribute('x', -900 * (n % COLUMNS));
    sheet.setAttribute('y', -900 * Math.floor(n / COLUMNS));
  };
  // Between two drawings, the next one shows through as much as the head is on its way to it.
  const show = (place) => {
    const n = Math.min(Math.floor(place), EYES.length - 2);
    const rest = place - n;
    put(under, n);
    put(over, n + 1);
    over.setAttribute('opacity', rest.toFixed(3));
    const nearest = EYES[Math.round(place)];
    eyes.forEach((eye, i) => {
      const [x, y] = [0, 1].map((axis) => EYES[n][i][axis] * (1 - rest) + EYES[n + 1][i][axis] * rest);
      eye.hole.setAttribute('d', nearest[i][2]);
      eye.hole.setAttribute('transform', `translate(${(x - nearest[i][0]).toFixed(2)} ${(y - nearest[i][1]).toFixed(2)})`);
      eye.ball.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
    });
  };
  const goal = () => {
    if (!look.watching || !pointer) return [look.x ?? 0, look.y ?? 0];
    // Measured from the body, which stays still: from the head, every turn would move the goal and the head would shake.
    const box = body.getBoundingClientRect();
    return [within((pointer.x - box.x - box.width / 2) / 520), within((pointer.y - box.y - box.height / 4) / 420)];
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
    show(MIDDLE + turn * MIDDLE);
    head.setAttribute('transform', `translate(${(turn * 9).toFixed(2)} ${(nod * 13).toFixed(2)}) rotate(${(turn * 1.5).toFixed(2)} 450 420)`);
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
  setTimeout(duty, 1500);
}

if (globalThis.document && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.querySelectorAll('.guard').forEach(guard);
