const FREE = 5; // wrong codes before the first wait
const WAITS = [1, 5, 15, 60]; // minutes; each one allows a single try more, and the last one repeats
const FORGET = 24 * 60 * 60 * 1000; // ms after the last wrong code
const MANY = 10_000; // addresses

/** One person can use a whole /64 of IPv6 addresses, so all of them count as the same one. */
export function sourceOf(address: string) {
  if (!address.includes(':') || address.includes('.')) return address;
  const [head, tail] = address.split('::').map((half) => half.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).join(':');
}

/** Counts wrong codes for each address, so that nobody can lock out the others, and makes it wait longer each time. */
export function createAttempts() {
  // ponytail: in memory, so a restart forgives everybody. Keep it on disk if codes ever become short.
  const wrong = new Map<string, { count: number; at: number }>();
  const known = (source: string) => {
    const found = wrong.get(source);
    return found && Date.now() - found.at < FORGET ? found : { count: 0, at: 0 };
  };
  return {
    /** Seconds until this address may try again. */
    wait(address: string) {
      const { count, at } = known(sourceOf(address));
      if (count < FREE) return 0;
      return Math.max(0, Math.ceil((at + WAITS[Math.min(count - FREE, WAITS.length - 1)] * 60_000 - Date.now()) / 1000));
    },
    /** Returns how many tries are left before a wait. */
    fail(address: string) {
      const source = sourceOf(address);
      const count = known(source).count + 1;
      wrong.delete(source); // so that the oldest one stays first
      wrong.set(source, { count, at: Date.now() });
      if (wrong.size > MANY) wrong.delete(wrong.keys().next().value!);
      return Math.max(0, FREE - count);
    },
    succeed: (address: string) => void wrong.delete(sourceOf(address)),
  };
}
