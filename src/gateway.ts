const LIST = 'http://sprite.internal/v1/gateway/list';
const ATTEMPTS = 4;
const AT_ONCE = 8; // the gateway answers 502 when too many requests are open

type Connection = { provider: string; gateway_base_url: string };
/** A body is sent as JSON unless it is a Buffer. */
type Options = { body?: unknown; headers?: Record<string, string> };

/** An answer other than success. The status tells callers which ones they can live with. */
export class GatewayError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Sends a request through a connector, which adds the credentials. A body makes it a POST. */
export const request = (provider: string, path: string, options: Options = {}): Promise<Buffer> =>
  takeTurn(() => attempt(provider, path, options));

export const requestJson = async <T>(...args: Parameters<typeof request>) => JSON.parse((await request(...args)).toString() || '{}') as T;

const known = new Map<string, Promise<string>>();
/** Finds the connector's address, which only exists inside a Sprite allowed to use it. */
function address(provider: string): Promise<string> {
  const found = known.get(provider) ?? find(provider);
  known.set(provider, found);
  found.catch(() => known.delete(provider));
  return found;
}

async function find(provider: string): Promise<string> {
  const response = await fetch(LIST, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${response.status} from the connector list`);
  const { connections } = (await response.json()) as { connections: Connection[] };
  const found = connections.find((c) => c.provider === provider);
  if (!found) throw new Error(`The ${provider} connector is not available to this Sprite`);
  return found.gateway_base_url;
}

async function attempt(provider: string, path: string, { body, headers }: Options): Promise<Buffer> {
  for (let tries = 1; ; tries++) {
    let failure: Error;
    let retry = true;
    let wait = 2 ** tries * (0.5 + Math.random()); // seconds
    try {
      const response = await fetch(`${await address(provider)}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? headers : { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json', ...headers },
        body: body === undefined ? undefined : Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
      const content = Buffer.from(await response.arrayBuffer());
      const ready = response.status !== 202; // Box is still preparing the file
      if (response.ok && ready) return content;
      // Limits are per minute, so all the waits together must last longer than one, whatever the service asks for.
      if (response.status === 429) wait += 20 * tries;
      wait = Math.max(wait, Math.min(Number(response.headers.get('retry-after')) || 0, 60));
      retry = !ready || response.status === 429 || response.status >= 500;
      failure = new GatewayError(response.status, `${response.status} from ${provider}: ${content.toString().slice(0, 300)}`);
    } catch (error) {
      failure = error as Error;
    }
    if (!retry || tries === ATTEMPTS) throw failure;
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
}

let open = 0;
const waiting: (() => void)[] = [];
/** Runs a task when fewer than AT_ONCE others are running. */
export async function takeTurn<T>(task: () => Promise<T>): Promise<T> {
  if (open >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else open++;
  try {
    return await task();
  } finally {
    // The next in line inherits this place, so nobody can slip in between.
    const next = waiting.shift();
    if (next) next();
    else open--;
  }
}
