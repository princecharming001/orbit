/**
 * A LinkedIn profile pasted into a search box: the person it is, never a job posting. Someone already in People shows
 * at once (LinkedIn or not); anyone else is looked up on LinkedIn once the link stops changing.
 * Looking adds nobody to People or the pipeline. Used by the Map's search and Add a person.
 */
import type { Person } from '@orbit/core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { type FoundView, lookUpLinkedInProfile, personAtLinkedInUrl } from '../engine/linkedinSearch';
import { linkedInProfileLink } from '../integrations/postings';
import { cx, Spinner } from '../ui';

export type ProfileLinkFailure = 'not_connected' | 'not_found' | 'not_in_people' | 'limit' | 'unavailable';

export type ProfileLinkState =
  | { status: 'none' }
  | { status: 'looking'; url: string }
  | { status: 'person'; url: string; person: Person }
  | { status: 'found'; url: string; found: FoundView }
  | { status: 'failed'; url: string; reason: ProfileLinkFailure };

/** What a box says when a pasted profile could not be shown. */
export const PROFILE_LINK_NOTES: Record<ProfileLinkFailure, string> = {
  not_connected: 'Connect LinkedIn to look up this profile.',
  not_found: 'LinkedIn has no profile at that link.',
  not_in_people: 'No one in your People has that profile.',
  limit: "That's today's LinkedIn lookups. They come back tomorrow.",
  unavailable: 'LinkedIn could not be reached just now. Try again in a moment.',
};

/** A link typed out by hand is looked up once it stops changing, not once per letter. */
const PAUSE_MS = 400;

/**
 * Who the LinkedIn profile link in `text` is, if it is one (status "none" otherwise). `linkedIn: false` looks only in
 * People (a box that searches the student's own people alone).
 */
export function useProfileLink(
  userId: string | undefined,
  text: string,
  opts: { linkedIn?: boolean } = {},
): ProfileLinkState {
  const url = linkedInProfileLink(text);
  const withLinkedIn = opts.linkedIn !== false;
  const [state, setState] = useState<ProfileLinkState>({ status: 'none' });
  useEffect(() => {
    if (!userId || !url) return;
    let live = true;
    const t = setTimeout(async () => {
      let next: ProfileLinkState;
      if (!withLinkedIn) {
        const person = await personAtLinkedInUrl(userId, url).catch(() => undefined);
        next = person
          ? { status: 'person', url, person }
          : { status: 'failed', url, reason: 'not_in_people' };
      } else {
        const r = await lookUpLinkedInProfile({ id: userId }, url).catch(
          () => ({ ok: false, reason: 'unavailable' }) as const,
        );
        next = r.ok
          ? 'person' in r
            ? { status: 'person', url, person: r.person }
            : { status: 'found', url, found: r.found }
          : { status: 'failed', url, reason: r.reason };
      }
      if (live) setState(next);
    }, PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [userId, url, withLinkedIn]);
  if (!url) return { status: 'none' };
  // an answer about another link is never shown for this one
  return state.status !== 'none' && state.url === url ? state : { status: 'looking', url };
}

/** The line under a box while a pasted profile is looked up, or why it could not be: Connect when LinkedIn is not. */
export function ProfileLinkNote({ state, className }: { state: ProfileLinkState; className?: string }) {
  if (state.status === 'looking')
    return (
      <p
        className={cx('flex items-center gap-2 text-[12.5px] text-ink-3', className)}
        data-testid="profile-link-looking"
      >
        <Spinner /> Looking up this profile…
      </p>
    );
  if (state.status !== 'failed') return null;
  return (
    <p className={cx('text-[12.5px] text-ink-3', className)} data-testid="profile-link-note">
      {PROFILE_LINK_NOTES[state.reason]}
      {state.reason === 'not_connected' && (
        <>
          {' '}
          <Link
            to="/settings/integrations"
            className="font-medium text-ink underline underline-offset-2"
            data-testid="profile-link-connect"
          >
            Connect
          </Link>
        </>
      )}
    </p>
  );
}
