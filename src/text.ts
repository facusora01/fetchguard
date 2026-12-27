import { UninspectableError, type Content } from './reader.ts';

const TEXT = /\.(?:txt|mdx?|mdc|rst|csv|tsv|jsonl?|jsonc|html?|xml|svg|ya?ml|toml|ini|cfg|conf|properties|log|sh|bash|zsh|ps1|bat|cmd|py|ipynb|[cm]?[jt]s|[jt]sx|vue|svelte|css|scss|rb|php|go|rs|java|kt|swift|c|h|cpp|hpp|cs|lua|r|sql|graphql|tf|diff|patch|srt|vtt|tex)$/i;
/** Files that are known by their whole name, such as the ones that configure an agent. */
const NAMED = /(?:^|\/)(?:\.env(?:\.[\w.-]+)?|\.\w+(?:rules|rc|ignore|attributes|config)|Dockerfile|Makefile|LICENSE|README|NOTICE)$/i;
export const isText = (name: string) => TEXT.test(name) || NAMED.test(name);

export const MAX_TEXT = 1.5 * 1024 * 1024; // bytes; the Decoy cannot read more, and searching it would hold up the server

/** Web pages can hide text in ways that only a browser would tell. */
export const isMarkup = (name: string) => /\.(?:html?|xml|svg)$/i.test(name);

/** A plain file is read as it is written, marks and comments included, because that is what an AI would get. */
export async function readText(bytes: Uint8Array): Promise<Content> {
  if (bytes.length > MAX_TEXT) throw new UninspectableError('it is too long to read in full');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new UninspectableError('it is not plain UTF-8 text');
  }
  if (text.includes('\0')) throw new UninspectableError('it is not plain text');
  if (!text.trim()) throw new UninspectableError('it is empty');
  return { runs: [{ text }], hasScript: false, attachments: [], pagesWithoutText: [] };
}
