import { useLiveQuery } from 'dexie-react-hooks';
import { linkedInFileImported } from '../engine/linkedinFile';

/** Whether the student's LinkedIn file is in (engine/linkedinFile.ts). Kept live: an upload turns it on at once. */
export function useLinkedInFile(userId: string | undefined): boolean {
  return !!useLiveQuery(() => (userId ? linkedInFileImported(userId) : false), [userId]);
}
