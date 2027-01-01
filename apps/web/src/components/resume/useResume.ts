import type { Resume, ResumeFacet, ResumeProfile, StoredFile } from '@orbit/core';
import { profileFromResume } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../../db/schema';
import { resumeFile } from '../../engine/files';
import { removeResume, saveResume } from '../../engine/resume';
import { useSession } from '../../state/session';

export const RESUME_ACCEPT = '.pdf,.docx,.txt,.md';

/** The resume in use, the lines read from it and its file; `add` reads a new one in its place, and `onSays` hears the school and year on it. */
export function useResume(onSays?: (says: ResumeProfile) => void) {
  const user = useSession().user!;
  const [reading, setReading] = useState<string>();
  const [error, setError] = useState<string>();
  const held = useLiveQuery(async () => {
    const resume = (await db.resumes.where('userId').equals(user.id).toArray())
      .filter((r) => r.isCurrent && r.parsedAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!resume) return {} as { resume?: Resume; facets?: ResumeFacet[]; file?: StoredFile };
    const [facets, file] = await Promise.all([
      db.resumeFacets.where('resumeId').equals(resume.id).toArray(),
      resumeFile(user.id),
    ]);
    return { resume, facets, file: file?.name === resume.filename ? file : undefined };
  }, [user.id]);
  const add = async (f: File | undefined) => {
    if (!f || reading) return;
    setError(undefined);
    setReading(f.name);
    try {
      const { facets } = await saveResume(user, f, onSays);
      onSays?.(profileFromResume(facets));
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "That file couldn't be read.");
    } finally {
      setReading(undefined);
    }
  };
  return {
    ready: held !== undefined,
    resume: held?.resume,
    facets: held?.facets ?? [],
    file: held?.file,
    reading,
    error,
    add,
    remove: () => removeResume(user.id),
  };
}

/** What the student did, as the page shows it: jobs and projects first, then the school; never the unread scraps. */
export function highlights(facets: ResumeFacet[]): ResumeFacet[] {
  const order = ['experience', 'project', 'education'];
  return facets
    .filter((f) => order.includes(f.kind) && (f.title || f.organizationName))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}
