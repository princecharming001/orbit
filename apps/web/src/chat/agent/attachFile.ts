/**
 * Files and typed text that come in through the "+" menu: a note the student types or pastes goes in as text (no file
 * picker), and a file Orbit cannot use (empty, a picture sent as a note) is turned away in plain words, before any tool
 * runs, so nothing wrong is saved.
 */

export type AttachKind = 'note' | 'resume' | 'linkedin' | 'email';

/** the kinds the student can type or paste instead of choosing a file */
export const TYPED_KINDS: ReadonlySet<AttachKind> = new Set<AttachKind>(['note', 'email']);

/** what the typed text is called when it goes in as a file: the note's title comes from this */
const PASTED_NAME: Partial<Record<AttachKind, string>> = {
  note: 'Pasted note.txt',
  email: 'Pasted email.txt',
};

/** the files that hold typed text (a real file the student chose is never in here) */
const pasted = new WeakSet<File>();

/** Typed or pasted text, shaped like the file the note tool already reads. */
export function typedFile(text: string, kind: AttachKind): File {
  const f = new File([text], PASTED_NAME[kind] ?? 'Pasted text.txt', { type: 'text/plain' });
  pasted.add(f);
  return f;
}

export const isTyped = (file: File): boolean => pasted.has(file);

/** The student's side of the thread for typed text: what they wrote, short enough to read at a glance. */
export function typedSaid(kind: AttachKind, text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const body = clean.length > 280 ? `${clean.slice(0, 279).trimEnd()}…` : clean;
  return `${kind === 'email' ? 'Email' : 'Note'}: ${body}`;
}

const PICTURE = /\.(png|jpe?g|gif|webp|heic|bmp|svg)$/i;

/** What a file is, from its first bytes (a picture renamed ".txt" is still a picture). */
function sniff(bytes: Uint8Array): 'picture' | 'pdf' | 'zip' | 'binary' | 'text' {
  const at = (...b: number[]) => b.every((v, i) => bytes[i] === v);
  if (at(0x89, 0x50, 0x4e, 0x47) || at(0xff, 0xd8, 0xff) || at(0x47, 0x49, 0x46, 0x38)) return 'picture';
  // RIFF....WEBP
  if (at(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) return 'picture';
  if (at(0x25, 0x50, 0x44, 0x46)) return 'pdf';
  if (at(0x50, 0x4b, 0x03, 0x04)) return 'zip';
  return bytes.subarray(0, 512).includes(0) ? 'binary' : 'text';
}

async function firstBytes(file: Blob): Promise<Uint8Array> {
  const part = file.slice(0, 512);
  if (typeof part.arrayBuffer === 'function') return new Uint8Array(await part.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(part);
  });
}

/**
 * Why a file cannot be used, in a sentence for the student, or nothing when it can. Checked before any tool runs, so an
 * empty file or a picture is never saved as a note, a resume or an import.
 */
export async function unusableFile(file: File, kind: AttachKind): Promise<string | undefined> {
  const where =
    kind === 'note' || kind === 'email'
      ? 'Use a .txt or .md file, or type it here.'
      : 'Choose a different file.';
  if (file.size === 0) return `That file is empty, so there is nothing to add. ${where}`;
  let seen: ReturnType<typeof sniff> = 'text';
  try {
    seen = sniff(await firstBytes(file));
  } catch {
    // a file the browser cannot read is left to the tool, which says what it can
    return undefined;
  }
  const picture = seen === 'picture' || file.type.startsWith('image/') || PICTURE.test(file.name);
  if (kind === 'note' || kind === 'email') {
    if (picture)
      return `That is a picture, not text, so Orbit cannot read ${kind === 'email' ? 'an email' : 'a note'} from it. ${where}`;
    if (seen === 'pdf' || seen === 'zip' || seen === 'binary')
      return `That file is not plain text, so Orbit cannot read ${kind === 'email' ? 'an email' : 'a note'} from it. ${where}`;
    return undefined;
  }
  if (kind === 'resume' && picture) return 'That is a picture, not a resume. Upload a PDF or Word file.';
  if (kind === 'linkedin' && (picture || seen === 'pdf'))
    return 'That is not a LinkedIn export. Choose the .zip or .csv file LinkedIn sent you.';
  return undefined;
}
