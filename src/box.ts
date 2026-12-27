import { request, requestJson } from './gateway.ts';

export const INBOX = 'FetchGuard Inbox';
export const MAX_FILE = 50 * 1024 * 1024; // bytes

/** The sha1 is Box's fingerprint of the content: it changes with every new version. */
export type BoxFile = { id: string; name: string; size: number; sha1: string };
type Entry = BoxFile & { type: string };

async function children(folderId: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (;;) {
    const page = await requestJson<{ entries: Entry[]; total_count: number }>(
      'box',
      `/2.0/folders/${folderId}/items?fields=id,type,name,size,sha1&limit=1000&offset=${entries.length}`,
    );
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
  if (file.size > MAX_FILE) throw new Error(`${file.name} is larger than 50 MiB`);
  const bytes = await request('box', `/2.0/files/${file.id}/content`);
  if (bytes.length !== file.size) throw new Error(`${file.name} arrived incomplete or changed meanwhile`);
  return bytes;
}
