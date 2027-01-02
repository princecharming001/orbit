/**
 * "Close to {first}", under a person's ways in on the Map: the people who know them best, whether or not the student
 * knows them (worked together and when, the same school, email, LinkedIn), each in a small card with one short reason.
 * A close tie can be asked for an intro from here; someone the student knows less is marked with how well. Who the
 * routes above already show is never listed again, and with no one to list the section is not there at all.
 */
import type { CloseToEntry, Person, User } from '@orbit/core';
import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { closeToTarget } from '../../engine/closeTo';
import { subscribeHopEvidence } from '../../engine/hopEvidence';
import type { MutualsResult } from '../../engine/linkedinLive';
import { pairNotesFor, subscribePairNotes } from '../../engine/pairNotes';
import { Avatar, Button, cx } from '../../ui';
import { PairNoteMenu } from './PairNoteMenu';
import { TAP } from './quiet';
import { FriendRing } from './RoutePerson';
import { useClosenessKey } from './useCloseness';

const SHOWN = 6;
const LIMIT = 12;
const NONE: readonly string[] = [];

/**
 * The people closest to the target, whether or not the student knows them (core closestTo, from orbit-api when signed
 * in), leaving out who the routes already show. Recomputed when LinkedIn's mutuals land, when new hop evidence is read
 * (after a pause), when the student says something about a pair, and when the student's closeness to someone listed
 * changes. Undefined until the first answer.
 */
function useCloseTo(
  userId: string,
  targetId: string,
  exclude: readonly string[],
  mutualIds: readonly string[],
): CloseToEntry[] | undefined {
  const [state, setState] = useState<{ key: string; rows: CloseToEntry[] }>();
  const key = `${userId}:${targetId}:${[...exclude].sort().join(',')}:${[...mutualIds].sort().join(',')}`;
  const closeness = useClosenessKey(state?.key === key ? state.rows.map((r) => r.personId) : NONE);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const rows = await closeToTarget(userId, targetId, { exclude, mutualIds, limit: LIMIT }).catch(
        () => [] as CloseToEntry[],
      );
      if (live) setState({ key, rows });
    };
    void run();
    const offE = subscribeHopEvidence(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void run(), 1500);
    });
    const offN = subscribePairNotes(() => void run());
    return () => {
      live = false;
      clearTimeout(timer);
      offE();
      offN();
    };
    // exclude and mutualIds are read through the key; only a change in closeness (not the first read) runs it again
  }, [key, closeness?.split('#')[1]]);
  return state?.key === key ? state.rows : undefined;
}

/** The people the student said do not really know the target: left out of the list, with a way to take it back. */
function useBlocked(userId: string, targetId: string): string[] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const run = async () => {
      const { blocked } = await pairNotesFor(userId);
      const out: string[] = [];
      for (const k of blocked) {
        const [a, b] = k.split('|');
        if (a === targetId && b) out.push(b);
        else if (b === targetId && a) out.push(a);
      }
      if (live) setIds(out);
    };
    void run();
    const off = subscribePairNotes(() => void run());
    return () => {
      live = false;
      off();
    };
  }, [userId, targetId]);
  return ids;
}

export function CloseTo({
  user,
  target,
  mutuals,
  onAsk,
  isAsking,
  pool,
  exclude = NONE,
}: {
  user: User;
  target: Person;
  /** who LinkedIn says the target is connected to, counted as people who know them */
  mutuals?: MutualsResult;
  /** draft an intro request from this person to the target */
  onAsk: (personId: string, score: number) => void;
  isAsking?: (personId: string) => boolean;
  /** the Map's "Close ties": only these people are offered to ask; undefined offers everyone the student knows */
  pool?: ReadonlySet<string>;
  /** the people the routes above already show */
  exclude?: readonly string[];
}) {
  const [all, setAll] = useState(false);
  const mutualIds = useMemo(
    () => (mutuals?.mutuals ?? []).map((m) => m.personId).filter((id): id is string => !!id),
    [mutuals],
  );
  const shown = useCloseTo(user.id, target.id, exclude, mutualIds) ?? [];
  const ids = shown.map((r) => r.personId);
  const known = useLiveQuery(
    async () => new Map((await db.people.bulkGet(ids)).filter((p): p is Person => !!p).map((p) => [p.id, p])),
    [ids.join('|')],
  );
  const blocked = useBlocked(user.id, target.id);
  const blockedPeople = useLiveQuery(
    async () => (await db.people.bulkGet(blocked)).filter((p): p is Person => !!p),
    [blocked.join('|')],
  );
  const [showBlocked, setShowBlocked] = useState(false);
  const first = target.firstName || target.displayName;
  if (!shown.length) return null;
  return (
    <div data-testid="close-to" className="pt-2">
      <h3
        className="mb-1.5 truncate text-[12.5px] font-medium leading-[18px] text-ink-2"
        data-testid="close-to-title"
      >
        Close to {first}
      </h3>
      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(all ? shown : shown.slice(0, SHOWN)).map((r) => {
          const person = known?.get(r.personId);
          // from orbit-api the row carries the person's name and photo, for someone not in this browser yet
          const view = r as CloseToEntry & { displayName?: string; photoUrl?: string };
          const name = person?.displayName ?? view.displayName ?? '…';
          const mFirst = person?.firstName || name.split(' ')[0] || name;
          const canAsk = r.youKnow && (!pool || pool.has(r.personId));
          return (
            <li
              key={r.personId}
              className="min-w-0 flex flex-col border border-line rounded-[10px] p-2.5 text-[12.5px]"
              data-testid="reach-mutual"
              data-you-know={r.youKnow ? 'true' : undefined}
            >
              <div className="flex items-center gap-2 min-w-0">
                <FriendRing id={r.personId} name={name}>
                  <Avatar name={name} src={person?.photoUrl ?? view.photoUrl} id={r.personId} size={24} />
                </FriendRing>
                <Link
                  to={`/people/${r.personId}`}
                  className="font-medium hover:underline truncate"
                  title={name}
                >
                  {name}
                </Link>
              </div>
              <div
                className="mt-1.5 text-[12px] leading-[1.35] text-ink-3 line-clamp-2"
                // how well the target knows them, behind the words
                title={`How well ${first} knows them: ${Math.round(r.know * 100)} of 100`}
                data-testid="reach-mutual-closeness"
              >
                {r.reason}
              </div>
              {canAsk && (
                <Button
                  size="sm"
                  variant="secondary"
                  className={cx('mt-2 self-start', TAP)}
                  onClick={() => onAsk(r.personId, Math.max(r.yourTie, 12) / 100)}
                  loading={isAsking?.(r.personId)}
                  aria-label={`Ask ${mFirst} for an intro`}
                  title={`Ask ${mFirst} for an intro to ${first}`}
                  data-testid="reach-mutual-ask"
                >
                  Ask
                </Button>
              )}
              {/* someone the student knows who is not a close tie: marked, so the way in shows, but not offered */}
              {!canAsk && r.youKnow && (
                <span
                  className="mt-1.5 inline-flex items-center gap-1.5 text-[11.5px] text-ink-2"
                  title={`Your tie: ${r.yourTie} of 100`}
                  data-testid="reach-mutual-known"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-accent/70" aria-hidden />
                  {TIE_BAND_LABELS[tieBand(r.yourTie)]} tie
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {shown.length > SHOWN && (
        <button
          type="button"
          className={cx('mt-2 text-[12px] font-medium text-ink-2 hover:text-ink hover:underline', TAP)}
          onClick={() => setAll((v) => !v)}
          data-testid="close-to-more"
        >
          {all ? 'Show fewer' : `Show all ${shown.length}`}
        </button>
      )}
      {(blockedPeople?.length ?? 0) > 0 && (
        <div className="mt-1.5 text-[12px] text-ink-3" data-testid="close-to-blocked">
          <button
            type="button"
            className={cx('underline underline-offset-4 hover:text-ink', TAP)}
            onClick={() => setShowBlocked((v) => !v)}
          >
            {showBlocked
              ? 'Hide'
              : `${blockedPeople!.length} hidden: you said they don’t really know ${first}`}
          </button>
          {showBlocked && (
            <ul className="mt-1 space-y-1">
              {blockedPeople!.map((p) => (
                <li key={p.id}>
                  <PairNoteMenu
                    userId={user.id}
                    aId={p.id}
                    bId={target.id}
                    aName={p.firstName || p.displayName}
                    bName={first}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
