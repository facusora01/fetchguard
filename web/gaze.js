/** Makes the dog of the page follow the pointer with its eyes, and with its head when it is drawn as a piece of its own. */

/** How far something moves towards a point: more the further it is, up to `most` at a distance of `far`. */
export function towards(x, y, far, most) {
  const distance = Math.hypot(x, y);
  const step = distance ? (Math.min(distance / far, 1) * most) / distance : 0;
  return [x * step, y * step];
}

/** Degrees that a head drawn facing left turns to look higher or lower. It cannot look behind, so only the height counts. */
export const tilt = (x, y, most) => Math.max(-most, Math.min(most, (-Math.atan2(y, Math.abs(x)) * 180) / Math.PI / 3));

function follow(dog) {
  const eyes = [...dog.querySelectorAll('.eye')].map((eye) => ({ eye, x: Number(eye.dataset.x), y: Number(eye.dataset.y), reach: Number(eye.dataset.reach), at: [0, 0] }));
  const head = dog.querySelector('.head');
  let turned = 0;
  let pointer; // in the window, or nothing when it is outside
  let frame = 0;

  // The drawing may be scaled and mirrored, so the pointer is brought to its own measures.
  const local = (element) => new DOMPoint(pointer.x, pointer.y).matrixTransform(element.getScreenCTM().inverse());
  const draw = () => {
    let left = 0;
    const ease = (from, to) => {
      left = Math.max(left, Math.abs(to - from));
      return from + (to - from) * 0.16;
    };
    for (const one of eyes) {
      const seen = pointer && local(one.eye);
      const [x, y] = seen ? towards(seen.x - one.x, seen.y - one.y, one.reach * 25, one.reach) : [0, 0];
      one.at = [ease(one.at[0], x), ease(one.at[1], y * 0.7)];
      one.eye.querySelector('.iris').setAttribute('transform', `translate(${one.at.join(' ')})`);
      one.eye.querySelector('.pupil').setAttribute('transform', `translate(${one.at.map((n) => n * 0.55).join(' ')})`);
    }
    if (head) {
      const seen = pointer && local(dog);
      turned = ease(turned, seen ? tilt(seen.x - eyes[0].x, seen.y - eyes[0].y, 9) : 0);
      head.setAttribute('transform', `rotate(${turned} ${head.dataset.pivot})`);
    }
    frame = left > 0.02 ? requestAnimationFrame(draw) : 0;
  };
  const look = (to) => {
    pointer = to;
    frame ||= requestAnimationFrame(draw);
  };
  addEventListener('pointermove', ({ clientX, clientY }) => look({ x: clientX, y: clientY }), { passive: true });
  document.documentElement.addEventListener('pointerleave', () => look(undefined));
}

if (globalThis.document && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.querySelectorAll('.dog').forEach(follow);
