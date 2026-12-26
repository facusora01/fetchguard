const GATEWAY = 'http://sprite.internal/v1/gateway';
export const INBOX = 'FetchGuard Inbox';
const MAX_BYTES = 50 * 1024 * 1024;

export type BoxFile = { id: string; name: string; size: number };
type Entry = BoxFile & { type: string };
type Connection = { provider: string; gateway_base_url: string };

async function request(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${response.status} from ${new URL(url).pathname}: ${(await response.text()).slice(0, 300)}`);
  return response;
}

const known = new Map<string, Promise<string>>();
/** Finds the connector's address, which only exists inside a Sprite allowed to use it. */
export function gateway(provider: string): Promise<string> {
  const address = known.get(provider) ?? find(provider);
  known.set(provider, address);
  address.catch(() => known.delete(provider));
  return address;
}

async function find(provider: string): Promise<string> {
  const { connections } = (await (await request(`${GATEWAY}/list`)).json()) as { connections: Connection[] };
  const found = connections.find((c) => c.provider === provider);
  if (!found) throw new Error(`The ${provider} connector is not available to this Sprite`);
  return found.gateway_base_url;
}
const box = () => gateway('box');

async function children(folderId: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (;;) {
    const page = (await (
      await request(`${await box()}/2.0/folders/${folderId}/items?fields=id,type,name,size&limit=1000&offset=${entries.length}`)
    ).json()) as { entries: Entry[]; total_count: number };
    entries.push(...page.entries);
    if (!page.entries.length || entries.length >= page.total_count) return entries;
  }
}

export async function listInbox(): Promise<BoxFile[]> {
  const inbox = (await children('0')).find((e) => e.type === 'folder' && e.name === INBOX);
  if (!inbox) throw new Error(`Box has no "${INBOX}" folder`);
  return (await children(inbox.id)).filter((e) => e.type === 'file');
}

export async function download(file: BoxFile): Promise<Uint8Array> {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 50 MiB`);
  return new Uint8Array(await (await request(`${await box()}/2.0/files/${file.id}/content`)).arrayBuffer());
}
