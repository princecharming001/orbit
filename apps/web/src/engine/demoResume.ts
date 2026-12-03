/**
 * The demo student's resume as a real (one page, plain) PDF kept in the browser's files, so the demo drafts that say
 * "I've attached my resume" carry it and can be sent. Made-up content, from the demo's own resume facets.
 */
import { newId, type ResumeFacet, type StoredFile, type User } from '@orbit/core';

/** A one-page PDF: a title and plain lines of text, with a correct cross-reference table. */
export function tinyPdf(title: string, lines: string[]): Uint8Array {
  const esc = (t: string) => t.replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, ' ');
  const text = [
    `BT /F1 18 Tf 56 740 Td (${esc(title)}) Tj ET`,
    ...lines.map((l, i) => `BT /F1 11 Tf 56 ${712 - i * 18} Td (${esc(l)}) Tj ET`),
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** Words wrapped to lines a page holds. */
function wrap(text: string, width = 88): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

/** The demo student's resume file: what a student who uploaded their resume has kept. */
export function demoResumeFile(
  user: Pick<User, 'id' | 'fullName' | 'school'>,
  filename: string,
  facets: Pick<ResumeFacet, 'kind' | 'title' | 'organizationName' | 'text'>[],
  createdAt = new Date().toISOString(),
): StoredFile {
  const lines: string[] = [user.school, ''];
  for (const f of facets.slice(0, 6)) {
    const head = [f.title, f.organizationName].filter(Boolean).join(', ');
    if (head) lines.push(head);
    lines.push(...wrap(f.text), '');
  }
  const bytes = tinyPdf(user.fullName, lines.slice(0, 36));
  return {
    id: newId('f'),
    userId: user.id,
    kind: 'resume',
    name: filename,
    mimeType: 'application/pdf',
    size: bytes.length,
    bytes,
    createdAt,
  };
}
