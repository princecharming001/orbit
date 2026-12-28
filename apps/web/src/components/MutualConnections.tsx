/**
 * Person page: who the student knows who also knows this person, from live LinkedIn (Unipile), or for the sample
 * student from the demo's own people. A row in the photo card with three faces, and the list under Who they know. Looked up once per person per visit to the app.
 */
import type { Person, User } from '@orbit/core';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/schema';
import { type MutualsResult, mutualsFor } from '../engine/linkedinLive';
import { Avatar, LinkedInMark, SkeletonRows } from '../ui';

const SHOWN = 6;

const cache = new Map<string, MutualsResult>();

/** tests only */
export function resetMutualsCache(): void {
  cache.clear();
}

/** One lookup at a time per person: the photo card and the Who they know tab ask for the same list. */
const asking = new Map<string, Promise<MutualsResult>>();

export interface Mutuals {
  result?: MutualsResult;
  /** LinkedIn's answer did not come: nothing is shown rather than loading for ever */
  failed: boolean;
  /** the photos Orbit keeps for the mutuals it knows, for when LinkedIn sent none */
  photos: Map<string, string>;
}

export function useMutuals(user: User, person: Person): Mutuals {
  const key = `${user.id}:${person.id}`;
  const [result, setResult] = useState<MutualsResult | undefined>(() => cache.get(key));
  const [failed, setFailed] = useState(false);
  const [photos, setPhotos] = useState<Map<string, string>>(new Map());
  const knownIds = useMemo(
    () => (result?.mutuals ?? []).map((m) => m.personId).filter((id): id is string => !!id),
    [result],
  );
  useEffect(() => {
    if (!knownIds.length) return;
    let live = true;
    void db.people.bulkGet(knownIds).then((ps) => {
      if (!live) return;
      setPhotos(new Map(ps.filter((p) => p?.photoUrl).map((p) => [p!.id, p!.photoUrl!])));
    });
    return () => {
      live = false;
    };
  }, [knownIds]);
  useEffect(() => {
    const hit = cache.get(key);
    if (hit) {
      setResult(hit);
      return;
    }
    setResult(undefined);
    setFailed(false);
    let live = true;
    // not stopped when the page closes: the answer is kept for the next visit
    const ask = asking.get(key) ?? mutualsFor(user, person).finally(() => asking.delete(key));
    asking.set(key, ask);
    ask
      .then((r) => {
        if (!r.ok && r.reason === 'error') {
          if (live) setFailed(true);
          return;
        }
        // not checked yet: said as such, and asked again the next time the page opens
        if (!r.ok && r.reason === 'busy') {
          if (live) setResult(r);
          return;
        }
        cache.set(key, r);
        if (live) setResult(r);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [key, user, person]);
  return { result, failed, photos };
}

/** "28 mutuals" with three faces, in the photo card; it opens the list. Nothing when there are none. */
export function MutualsRow({ user, person, onOpen }: { user: User; person: Person; onOpen: () => void }) {
  const { result, photos } = useMutuals(user, person);
  const mutuals = result?.mutuals ?? [];
  if (!mutuals.length) return null;
  const src = (m: (typeof mutuals)[number]) =>
    m.pictureUrl ?? (m.personId ? photos.get(m.personId) : undefined);
  // the ones with a photo first: three faces say more than three initials
  const faces = [...mutuals].sort((a, b) => Number(!!src(b)) - Number(!!src(a))).slice(0, 3);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center justify-between gap-3 rounded-[6px] text-left text-[14px] hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20"
      data-testid="person-mutuals-row"
    >
      {mutuals.length} {mutuals.length === 1 ? 'mutual' : 'mutuals'}
      <span className="flex -space-x-2">
        {faces.map((m) => (
          <span key={`${m.name}:${m.memberId ?? ''}`} className="rounded-full ring-2 ring-canvas">
            <Avatar name={m.name} src={src(m)} id={m.personId ?? m.name} size={30} />
          </span>
        ))}
      </span>
    </button>
  );
}

/** Everyone the student and this person are both connected to on LinkedIn. */
export function MutualConnections({ person, mutuals: got }: { person: Person; mutuals: Mutuals }) {
  const { result, failed, photos } = got;
  const [all, setAll] = useState(false);
  if (!result) return failed ? null : <SkeletonRows rows={3} avatar={34} testId="person-mutuals-loading" />;
  const mutuals = result.mutuals;
  if (!mutuals.length)
    // LinkedIn not connected says so; simply having none needs no line
    return result.ok ? null : (
      <p className="text-[14px] text-ink-3" data-testid="person-mutuals-none">
        {result.message}
      </p>
    );
  return (
    <section data-testid="person-mutuals">
      <h2 className="section-title mb-4">
        Mutual connections <span className="ml-1 text-ink-3 font-normal">{mutuals.length}</span>
      </h2>
      <ul className="space-y-4">
        {(all ? mutuals : mutuals.slice(0, SHOWN)).map((m) => (
          <li
            key={`${m.name}:${m.memberId ?? ''}`}
            className="flex items-center gap-3.5 text-[14.5px] min-w-0"
          >
            <Avatar
              name={m.name}
              src={m.pictureUrl ?? (m.personId ? photos.get(m.personId) : undefined)}
              id={m.personId ?? m.name}
              size={38}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                {m.personId ? (
                  <Link
                    to={`/people/${m.personId}`}
                    className="font-medium hover:underline truncate"
                    data-testid="person-mutual"
                  >
                    {m.name}
                  </Link>
                ) : (
                  <span className="font-medium truncate" data-testid="person-mutual">
                    {m.name}
                  </span>
                )}
                {m.url && /linkedin\.com/i.test(m.url) && (
                  <LinkedInMark url={m.url} name={m.name} testId="person-mutual-linkedin" />
                )}
              </div>
              {m.headline && <div className="text-[14px] text-ink-2 truncate">{m.headline}</div>}
            </div>
          </li>
        ))}
      </ul>
      {mutuals.length > SHOWN && (
        <button
          type="button"
          className="mt-4 text-[14px] font-medium text-ink-2 hover:text-ink underline-offset-2 hover:underline"
          onClick={() => setAll((v) => !v)}
          data-testid="person-mutuals-more"
        >
          {all ? 'Show fewer' : `Show all ${mutuals.length}`}
        </button>
      )}
    </section>
  );
}
