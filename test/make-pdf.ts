/** Builds small PDFs by hand, so each test controls exactly how its text is drawn. */
export type Options = { info?: string; catalog?: string; trailer?: string; objects?: string[]; page?: string; resources?: string; fonts?: string };

const literal = (text: string) => `(${text.replace(/[\\()]/g, '\\$&')})`;
export const line = (text: string, y: number, { size = 12, x = 50, before = '0 g' } = {}) =>
  `q ${before} BT /F1 ${size} Tf ${x} ${y} Td ${literal(text)} Tj ET Q`;

export function makePdf(pages: string[], options: Options = {}): Uint8Array {
  const extra = options.objects ?? [];
  const firstPage = 5 + extra.length;
  const kids = pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(' ');
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${options.catalog ?? ''} >>`,
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< ${options.info ?? ''} >>`,
    ...extra,
    ...pages.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${options.page ?? ''} /Resources << /Font << /F1 3 0 R ${options.fonts ?? ''} >> ${options.resources ?? ''} >> /Contents ${firstPage + i * 2 + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    ]),
  ];
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R ${options.trailer ?? ''} >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, 'latin1');
}
