/**
 * Map, Reach: "Close to {first}", under the routes. The people the target knows best, whether or not the student
 * knows them (worked together and when, the same school, email, LinkedIn, follows), each with one short reason, and a
 * mark on the ones the student knows, who can be asked for an intro. Who the routes already show is never listed
 * again. When there is no one to list it says plainly why (LinkedIn not connected, still looking, no one, failed with a
 * retry): each of those is one composed state (the shared `StateCard`), and when no route was found either it is the
 * panel's whole answer ("No route to Peter yet"). The target's LinkedIn mutuals count as people who know them.
 */
import type { CloseToEntry, Person, User } from '@orbit/core';
import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Clock, type LucideIcon, UserSearch, Waypoints } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { closeToTarget } from '../../engine/closeTo';
import { targetMutuals } from '../../engine/externalRoutes';
import { subscribeHopEvidence } from '../../engine/hopEvidence';
import type { MutualsResult } from '../../engine/linkedinLive';
import { pairNotesFor, subscribePairNotes } from '../../engine/pairNotes';
import { useShowReasoning } from '../../state/showReasoning';
import { Avatar, Button, cx, type StateAction, StateCard, type StateTone, Working } from '../../ui';
import { PairNoteMenu } from './PairNoteMenu';
import { FriendRing } from './RoutePerson';
import { useClosenessKey } from './useCloseness';

const SHOWN = 6;
const LIMIT = 12;
const TAP = 'pointer-coarse:min-h-11';
const NONE: readonly string[] = [];

/**
 * The target's mutuals: undefined while LinkedIn is asked; `retry` asks again after a failure. While a retry runs the
 * failed answer stays (`retrying`), so the state on screen keeps its place and only its button spins.
 */
export function useTargetMutuals(
  user: User | undefined,
  target: Person | undefined,
): { result?: MutualsResult; retry: () => void; retrying: boolean } {
  const [state, setState] = useState<{ key: string; result?: MutualsResult; retrying?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const key = user && target ? `${user.id}:${target.id}:${target.linkedinMemberId ?? ''}` : '';
  useEffect(() => {
    if (!key || !user || !target) return;
    let live = true;
    setState((s) => (attempt > 0 && s?.key === key && s.result ? { ...s, retrying: true } : { key }));
    void targetMutuals(user, target).then((result) => live && setState({ key, result }));
    return () => {
      live = false;
    };
    // the target object changes on every read; who it is (and their member id) is what matters
  }, [key, attempt]);
  const mine = state?.key === key ? state : undefined;
  return {
    result: mine?.result,
    retry: () => setAttempt((a) => a + 1),
    retrying: !!mine?.retrying,
  };
}

/** A failure's sentence without its "Try again": the button under it says that. */
export function withoutRetryWords(message: string): string {
  const said = message
    .replace(/\s*(Please )?try again( later| in a moment| in a minute)?\.?\s*$/i, '')
    .replace(/[,;:]\s*$/, '')
    .trim();
  if (!said) return 'LinkedIn did not answer.';
  return /[.?]$/.test(said) ? said : `${said}.`;
}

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

export function ReachMutuals({
  user,
  target,
  onAsk,
  isAsking,
  noRoute,
  onDirect,
  pool,
  exclude = NONE,
}: {
  user: User;
  target: Person;
  /**
   * The Map's "Close ties": only these people (the stored warm-connector pool) are offered to ask. Undefined offers
   * everyone the student knows.
   */
  pool?: ReadonlySet<string>;
  /** draft an intro request from this person to the target */
  onAsk: (personId: string, score: number) => void;
  /** the request through this person is being drafted: their button spins */
  isAsking?: (personId: string) => boolean;
  /** no route was found either: an empty or failed lookup here is then the panel's one answer, and says so */
  noRoute?: boolean;
  /** write to the target yourself (the panel's own "Write to them directly"), offered when there is no route */
  onDirect?: () => void;
  /** the people the routes above already show: never listed again */
  exclude?: readonly string[];
}) {
  const reasons = useShowReasoning();
  const { result, retry, retrying } = useTargetMutuals(user, target);
  const [all, setAll] = useState(false);
  const mutualIds = useMemo(
    () => (result?.mutuals ?? []).map((m) => m.personId).filter((id): id is string => !!id),
    [result],
  );
  const rows = useCloseTo(user.id, target.id, exclude, mutualIds);
  const ids = (rows ?? []).map((r) => r.personId);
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

  // writing to them yourself: the way forward when no one can introduce you. The main action when the state has no
  // other, the quiet second one next to a retry or a connect.
  const direct: StateAction | undefined =
    noRoute && onDirect
      ? { label: `Write to ${first} directly`, onClick: onDirect, testId: 'reach-mutuals-direct' }
      : undefined;
  // One composed state for "nothing to list here" (plan: every fail screen is one title, one line, one action). With
  // no route either, the title says so and this is the panel's whole answer; under routes it speaks for the list only.
  const state = (s: {
    tone: StateTone;
    icon?: LucideIcon;
    /** the title when routes are shown above */
    title: string;
    body: string;
    testId: string;
    action?: StateAction;
  }) => (
    <div data-testid="reach-mutuals">
      <StateCard
        size="inline"
        framed
        tone={s.tone}
        icon={s.icon}
        title={noRoute ? `No route to ${first} yet` : s.title}
        body={s.body}
        action={s.action ?? direct}
        secondary={s.action ? direct : undefined}
        busy={retrying}
        testId={s.testId}
      />
    </div>
  );

  const shown = rows ?? [];
  if (!shown.length) {
    if (!result || !rows)
      return (
        <div data-testid="reach-mutuals" aria-busy="true">
          <p className="flex items-center gap-2 text-[13px] text-ink-2" data-testid="reach-mutuals-loading">
            <Working className="text-ink-3" />
            Looking up who is close to {first}…
          </p>
        </div>
      );
    if (!result.ok) {
      // said for an Orbit account too (its server says whether LinkedIn is linked): a link that dropped is told
      // plainly, never an empty panel that reads as "no one knows them"
      if (result.reason === 'not_connected')
        return state({
          tone: 'locked',
          title: 'LinkedIn is not connected',
          body: `Connect LinkedIn to see which of your connections know ${first}.`,
          testId: 'reach-mutuals-connect',
          action: { label: 'Connect LinkedIn', to: '/settings/integrations' },
        });
      if (result.reason === 'no_member_id')
        return state({
          tone: 'empty',
          icon: UserSearch,
          title: `Orbit cannot see who knows ${first}`,
          body:
            target.linkedinUrl || target.linkedinSlug
              ? `LinkedIn could not match ${first}'s profile yet, so Orbit cannot list who you both know.`
              : `Orbit does not have ${first}'s LinkedIn profile, so it cannot look up who you both know.`,
          testId: 'reach-mutuals-no-profile',
        });
      if (result.reason === 'unconfigured')
        return state({
          tone: 'locked',
          title: 'LinkedIn lookups are not on yet',
          body: result.message,
          testId: 'reach-mutuals-unconfigured',
        });
      // today's reads are used up: when they come back, and no Try again that cannot work
      if (result.reason === 'limit')
        return state({
          tone: 'limit',
          title: 'LinkedIn is done for today',
          body: result.message,
          testId: 'reach-mutuals-limit',
        });
      // not checked yet (other students' accounts looked them up lately): "later", never "no one"
      if (result.reason === 'busy')
        return state({
          tone: 'empty',
          icon: Clock,
          title: `Not checked for ${first} yet`,
          body: result.message,
          testId: 'reach-mutuals-later',
        });
      return state({
        tone: 'problem',
        title: `Could not check who knows ${first}`,
        body: withoutRetryWords(result.message),
        testId: 'reach-mutuals-error',
        action: { label: 'Try again', onClick: retry, loading: retrying, testId: 'reach-mutuals-retry' },
      });
    }
    // LinkedIn named people, and every one of them is on a route above already: nothing more to say
    if (mutualIds.length > 0) return null;
    return state({
      tone: 'empty',
      icon: Waypoints,
      title: 'No shared connections',
      body:
        result.source === 'demo'
          ? `No one in the sample LinkedIn network knows ${first}.`
          : `None of your LinkedIn connections is connected to ${first}.`,
      testId: 'reach-mutuals-none',
    });
  }

  return (
    <div data-testid="reach-mutuals">
      <div className="label-mono mb-1" data-testid="reach-mutuals-title">
        Close to {first}
      </div>
      {/* option B: a grid of small cards, two across on a wide screen and one on a phone */}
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
          data-testid="reach-mutuals-more"
        >
          {all ? 'Show fewer' : `Show all ${shown.length}`}
        </button>
      )}
      {(blockedPeople?.length ?? 0) > 0 && (
        <div className="mt-1.5 text-[12px] text-ink-3" data-testid="reach-mutuals-blocked">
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
      {reasons && (
        <p className="mt-1.5 text-[12px] text-ink-3">
          The people {first} knows best, from work, school, email, LinkedIn and follows. You need not know
          them.
        </p>
      )}
    </div>
  );
}
