// Produce a small PDF without a binary fixture or an external PDF generator.
export function readingPdf(name = 'PDF reading test') {
  const stream = contents => `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}\nendstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 550] /Resources 6 0 R /Contents 7 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 550] /Resources 6 0 R /Contents 8 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 550] /Resources 6 0 R /Contents 9 0 R >>',
    '<< /Font << /F1 10 0 R >> >>',
    stream('BT /F1 19 Tf 44 480 Td (The first page has a different passage.) Tj ET'),
    stream('BT /F1 19 Tf 44 480 Td (The river carries fresh sediment.) Tj 0 -28 Td (The current slows near the coast.) Tj ET\n0 0 1 rg 44 330 140 75 re f'),
    stream('q 180 0 0 180 44 270 cm\nBI /W 2 /H 2 /BPC 8 /CS /RGB /F /AHx ID\n3366dd772233225566ddbb88>\nEI\nQ'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${name}) /Author (Joyfin) >>`,
  ];
  const lines = ['%PDF-1.7\n'];
  const offsets = [0];
  let length = Buffer.byteLength(lines[0]);
  objects.forEach((content, index) => {
    offsets.push(length);
    const entry = `${index + 1} 0 obj\n${content}\nendobj\n`;
    lines.push(entry);
    length += Buffer.byteLength(entry);
  });
  lines.push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) lines.push(`${String(offset).padStart(10, '0')} 00000 n \n`);
  lines.push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 11 0 R >>\nstartxref\n${length}\n%%EOF\n`);
  return Buffer.from(lines.join(''));
}
