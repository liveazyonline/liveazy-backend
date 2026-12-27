// A one-page PDF of plain text lines (receipts), with no library: Helvetica, A4. Only Latin-1
// characters print; anything else becomes '?' (names in other scripts need an embedded font,
// which comes with a PDF library when receipts get a designed layout).
export function textPdf(
  lines: { text: string; size?: number; gap?: number }[],
) {
  const clean = (text: string) =>
    text
      .replaceAll('₹', 'Rs. ')
      .replace(/[^\x20-\xff]/g, '?')
      .replace(/[\\()]/g, '\\$&');
  let y = 790;
  const content = lines
    .map(({ text, size = 11, gap = 18 }) => {
      const line = `BT /F1 ${size} Tf 56 ${y} Td (${clean(text)}) Tj ET`;
      y -= gap;
      return line;
    })
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
