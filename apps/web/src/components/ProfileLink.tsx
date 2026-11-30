/**
 * A LinkedIn profile pasted into a search box: the person it is, never a job posting. Someone already in People shows
 * at once (LinkedIn or not); anyone else is looked up on LinkedIn once the link stops changing and shown as one row.
 * Looking adds nobody to People or the pipeline. Used by the Map's search, Discover's search and Add a person.
 */
import type { Person, User } from '@orbit/core';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  addLinkedInFound,
  type FoundView,
  lookUpLinkedInProfile,
  personAtLinkedInUrl,
} from '../engine/linkedinSearch';
import { linkedInProfileLink } from '../integrations/postings';
import { Avatar, Button, ButtonLink, cx, LinkedInMark, Spinner, useToast } from '../ui';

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

const degree = (d: number | undefined) => (d === 1 ? '1st' : d === 2 ? '2nd' : d === 3 ? '3rd' : undefined);

/**
 * The person a profile pasted into a page's search is, as one row: their name (linked to their page, or to LinkedIn
 * for someone Orbit does not have), headline and degree, and the way to see how to reach them on the Map. Nothing
 * shows for text that is not a profile link.
 */
export function ProfileLinkCard({
  user,
  text,
  className,
}: {
  user: Pick<User, 'id' | 'school'>;
  text: string;
  className?: string;
}) {
  const state = useProfileLink(user.id, text);
  const nav = useNavigate();
  const toast = useToast();
  const [opening, setOpening] = useState(false);
  if (state.status === 'none') return null;
  if (state.status === 'looking' || state.status === 'failed')
    return <ProfileLinkNote state={state} className={className} />;
  const reach = async (f: FoundView) => {
    setOpening(true);
    try {
      // like a name picked on the Map: kept so the routes can be drawn, nothing goes on the pipeline
      const r = await addLinkedInFound(user, [f.id], new Date(), { pipeline: false });
      if (!r.ok) return void toast.push({ text: r.message, tone: 'neutral' });
      nav(`/map?reach=${encodeURIComponent(r.people[0]!.id)}`);
    } finally {
      setOpening(false);
    }
  };
  const p = state.status === 'person' ? state.person : undefined;
  const f = state.status === 'found' ? state.found : undefined;
  const name = p?.displayName ?? f!.name;
  const line = p ? (p.headline ?? p.currentTitle ?? p.currentOrganizationRaw) : f!.headline;
  return (
    <div
      className={cx('flex items-center gap-3 rounded-[var(--radius-card)] border border-line p-3', className)}
      data-testid="profile-link-card"
    >
      <Avatar name={name} src={p?.photoUrl ?? f?.pictureUrl} id={p?.id ?? f!.memberId} size={36} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {p ? (
            <Link to={`/people/${p.id}`} className="truncate font-medium hover:underline">
              {name}
            </Link>
          ) : (
            <a
              href={f!.profileUrl ?? state.url}
              target="_blank"
              rel="noreferrer noopener"
              className="truncate font-medium hover:underline"
            >
              {name}
            </a>
          )}
          {f && degree(f.distance) && (
            <span className="shrink-0 text-[11px] text-ink-3 tabular">{degree(f.distance)}</span>
          )}
          {p?.linkedinUrl && <LinkedInMark url={p.linkedinUrl} name={name} />}
        </div>
        {line && <p className="truncate text-[12.5px] text-ink-3">{line}</p>}
      </div>
      {p ? (
        <ButtonLink to={`/map?reach=${encodeURIComponent(p.id)}`} size="sm" data-testid="profile-link-reach">
          See how to reach them
        </ButtonLink>
      ) : (
        <Button size="sm" loading={opening} onClick={() => void reach(f!)} data-testid="profile-link-reach">
          See how to reach them
        </Button>
      )}
    </div>
  );
}
