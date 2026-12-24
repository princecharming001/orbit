/**
 * People found outside the network whose LinkedIn profile has nothing on it, dropped before anything is spent on them
 * (docs/plan/49): before the fit score, the address lookups and the ranking. Judged by core `profileMark` on what the
 * result itself carries, so no profile is read for it.
 *
 * Someone the student already has is judged by their own record and not by the search result: set aside there, they do
 * not come back in through the search; shown there, the result is kept.
 */
import { type ProfileFacts, profileMark } from '@orbit/core/linkedin/substance';
import type { LinkedinProfileMark } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { cleanLinkedInUrl, linkedInSlugOf } from '../providers/unipileResearch';
import type { Candidate } from './search';

export function candidateFacts(c: Candidate): ProfileFacts {
  // LinkedIn's own search shows the photo, the headline and nothing else
  const listed = c.sources.includes('unipile');
  // the profile index carries jobs and an About. Its text is an excerpt, so a missing one is only believed when there
  // is no role anywhere either
  const indexed = c.sources.includes('exa') && !!c.linkedinUrl;
  if (!listed && !indexed) return {};
  const noRole = !c.title && !c.org && !c.history?.length;
  return {
    ...(listed ? { photo: !!c.photoUrl } : {}),
    headline: c.headline ?? null,
    title: c.title ?? null,
    org: c.org ?? null,
    connected: c.networkDistance === 1,
    ...(c.about ? { about: true } : indexed && noRole ? { about: false } : {}),
    ...(c.history?.length ? { jobs: true } : indexed && noRole ? { jobs: false } : {}),
  };
}

export const candidateMark = (c: Candidate, now: Date): LinkedinProfileMark | undefined =>
  c.entity === 'person' ? profileMark(candidateFacts(c), now) : undefined;

/** The candidates to leave out, by key: one lookup of the student's own people for the whole list. */
export async function emptyCandidates(
  db: Db,
  userId: string,
  cands: readonly Candidate[],
  now: Date,
): Promise<Set<string>> {
  const slug = (c: Candidate) => linkedInSlugOf(cleanLinkedInUrl(c.linkedinUrl))?.toLowerCase();
  const people = cands.filter((c) => c.entity === 'person' && (c.memberId || c.linkedinUrl));
  const slugs = [...new Set(people.map(slug).filter((x): x is string => !!x))];
  const members = [...new Set(people.map((c) => c.memberId).filter((x): x is string => !!x))];
  const own = new Map<string, boolean>();
  if (slugs.length || members.length)
    for (const r of await db.sql<{ slug: string | null; member: string | null; aside: boolean }>`
      select lower(linkedin_slug) as slug, linkedin_member_id as member,
             coalesce(hidden_at is not null and hidden_reason = 'empty_profile', false) as aside
        from orbit.people
       where user_id = ${userId}::uuid and deleted_at is null and merged_into is null and not is_self
         and (lower(linkedin_slug) = any(${slugs}::text[]) or linkedin_member_id = any(${members}::text[]))`)
      for (const k of [r.slug, r.member]) if (k) own.set(k, r.aside);
  const out = new Set<string>();
  for (const c of cands) {
    const s = slug(c);
    const aside = (c.memberId ? own.get(c.memberId) : undefined) ?? (s ? own.get(s) : undefined);
    if (aside ?? !!candidateMark(c, now)) out.add(c.key);
  }
  return out;
}
