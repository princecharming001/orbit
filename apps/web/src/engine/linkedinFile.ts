import { db } from '../db/schema';
import { isEmptyLinkedInImport } from './linkedin';

/**
 * Whether the student has uploaded their LinkedIn file (Connections.csv): their people came from it, so a page that
 * asks to "Connect LinkedIn" must say what connecting adds on top of it (live search beyond the file), never read as if
 * the upload had not worked.
 */
export async function linkedInFileImported(userId: string): Promise<boolean> {
  return (await db.integrations.where('userId').equals(userId).toArray()).some(
    (i) => i.provider === 'linkedin_csv' && !isEmptyLinkedInImport(i),
  );
}

/** What a page says instead of a bare "Connect LinkedIn" once the file is in. */
export const FROM_FILE_LINE =
  'Showing people from your LinkedIn file. Connect LinkedIn to also search people you are not connected to.';

/** The same for a company with nobody in the file: what the file shows, and what connecting adds. */
export const connectAddsLine = (company: string) =>
  `Nobody in your LinkedIn file is at ${company}. Connect LinkedIn to also search people you are not connected to.`;
