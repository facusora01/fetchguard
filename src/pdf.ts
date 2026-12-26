import { promisify } from 'node:util';
import { crc32, deflate } from 'node:zlib';
import { runReader, type Content } from './reader.ts';

export async function readPdf(bytes: Uint8Array, timeout = 120_000): Promise<Content> {
  return (await runReader<{ content: Content }>(bytes, [], timeout)).answer.content;
}

/** A hidden word and where it is in the picture of its page, in pixels. */
export type Mark = { text: string; left: number; top: number; right: number; bottom: number };
const MAX_WORDS = 1_000;
export type PagePicture = { width: number; height: number; words: Mark[]; png: Buffer };

/** Draws a page as a person sees it, and says where its hidden words are. */
export async function drawPage(bytes: Uint8Array, page: number, timeout = 30_000): Promise<PagePicture> {
  const { answer, rest } = await runReader<{ page: Omit<PagePicture, 'png'> }>(bytes, [String(page)], timeout);
  // A hostile page may hide a word in every pixel, and a browser has to draw them all.
  return { ...answer.page, words: answer.page.words.slice(0, MAX_WORDS), png: await toPng(answer.page.width, answer.page.height, rest) };
}

/** PNG from pixels given as blue, green, red and an unused byte. */
async function toPng(width: number, height: number, pixels: Buffer): Promise<Buffer> {
  const rows = Buffer.alloc(height * (1 + width * 3)); // each row starts with a 0: stored as it is
  for (let y = 0, to = 0, from = 0; y < height; y++) {
    to++;
    for (let x = 0; x < width; x++, from += 4) {
      rows[to++] = pixels[from + 2];
      rows[to++] = pixels[from + 1];
      rows[to++] = pixels[from];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8 bits for each of red, green and blue
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', await promisify(deflate)(rows)), chunk('IEND', Buffer.alloc(0))]);
}
