/**
 * Map, Reach: "People who know {first}", the target's LinkedIn mutuals (the student's own connections LinkedIn says
 * are connected to them), closest to the student first, each with how close the student is to them and an "Ask
 * {mutual} for an intro" that drafts the request (the same intro draft flow as the routes). Shown whether or not a
 * route clears the bar, so someone in the student's second degree is never a dead end. Says plainly when LinkedIn is
 * not connected, is still looking, found no one, or failed (with a retry): each of those is one composed state (the
 * shared `StateCard`), and when no route was found either it is the panel's whole answer ("No route to Peter yet").
 * The sample student's come from the demo.
 */
import type { Person, User } from '@orbit/core';
import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Clock, type LucideIcon, UserSearch, Waypoints } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { targetMutuals } from '../../engine/externalRoutes';
import { buildReachGraph, type MutualStanding, mutualStandings, userTieWeight } from '../../engine/graph';
import { subscribeHopEvidence } from '../../engine/hopEvidence';
import type { MutualsResult, MutualView } from '../../engine/linkedinLive';
import { subscribePairNotes } from '../../engine/pairNotes';
import { useShowReasoning } from '../../state/showReasoning';
import {
  Avatar,
  Button,
  cx,
  LinkedInMark,
  type StateAction,
  StateCard,
  type StateTone,
  Working,
} from '../../ui';
import { SocialBridgeList } from '../SocialPeople';
import { PairNoteMenu } from './PairNoteMenu';
import { useClosenessKey } from './useCloseness';

const SHOWN = 5;
const TAP = 'pointer-coarse:min-h-11';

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

interface Row {
  m: MutualView;
  person?: Person;
  /** the student's tie to them, 0–100; -1 for someone not in Orbit */
  score: number;
  /** plan 21: how good a way in they are, from both halves of the hop */
  standing?: MutualStanding;
}

/** How well a mutual knows the target, in the row's words (plan 21 §3.7). */
const knowWords = (band: MutualStanding['band'], first: string) =>
  band === 'close'
    ? `close to ${first}`
    : band === 'know'
      ? `knows ${first}`
      : band === 'connected'
        ? `connected to ${first}`
        : `unclear with ${first}`;

/**
 * Each mutual's standing (plan 21 §3.7): how close the student is to them and how well they know the target, from
 * the same graph the routes rank on. Recomputed when LinkedIn reads land or the student says something about a pair.
 * `notes` counts the student's own changes, so the list re-sorts for those and keeps its order otherwise.
 */
function useStandings(
  userId: string,
  targetId: string,
  ids: string[],
): { standing?: Map<string, MutualStanding>; notes: number } {
  const [state, setState] = useState<{ standing?: Map<string, MutualStanding>; notes: number }>({ notes: 0 });
  const key = ids.join('|');
  // the student's closeness to a mutual changing (a reply read, plan 27) re-ranks the list too: only a change after
  // the first value, so the first ranking is never restarted
  const closeness = useClosenessKey(ids);
  const rerun = useRef<(() => void) | undefined>(undefined);
  const lastCloseness = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (closeness === undefined) return;
    const same = (a?: string, b?: string) => a?.split('#')[0] === b?.split('#')[0];
    if (
      lastCloseness.current !== undefined &&
      same(lastCloseness.current, closeness) &&
      lastCloseness.current !== closeness
    )
      rerun.current?.();
    lastCloseness.current = closeness;
  }, [closeness]);
  useEffect(() => {
    if (!ids.length) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async (theirs: boolean) => {
      const { g } = await buildReachGraph(userId);
      if (live)
        setState((s) => ({ standing: mutualStandings(g, targetId, ids), notes: s.notes + (theirs ? 1 : 0) }));
    };
    void run(false);
    rerun.current = () => void run(false);
    const offE = subscribeHopEvidence(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void run(false), 1500);
    });
    const offN = subscribePairNotes(() => void run(true));
    return () => {
      live = false;
      rerun.current = undefined;
      clearTimeout(timer);
      offE();
      offN();
    };
  }, [userId, targetId, key]);
  return state;
}

export function ReachMutuals({
  user,
  target,
  onAsk,
  isAsking,
  noRoute,
  onDirect,
  pool,
  onShowAll,
}: {
  user: User;
  target: Person;
  /**
   * The Map's "Close ties": only these people (the stored warm-connector pool) are listed to ask; the others are
   * counted under the list, with a way to show all connections. Undefined lists everyone LinkedIn names.
   */
  pool?: ReadonlySet<string>;
  /** switch the Map to all connections */
  onShowAll?: () => void;
  /** draft an intro request from this person to the target */
  onAsk: (personId: string, score: number) => void;
  /** the request through this person is being drafted: their button spins */
  isAsking?: (personId: string) => boolean;
  /** no route was found either: an empty or failed lookup here is then the panel's one answer, and says so */
  noRoute?: boolean;
  /** write to the target yourself (the panel's own "Write to them directly"), offered when there is no route */
  onDirect?: () => void;
}) {
  const reasons = useShowReasoning();
  const { result, retry, retrying } = useTargetMutuals(user, target);
  const [all, setAll] = useState(false);
  const ids = useMemo(
    () => (result?.mutuals ?? []).map((m) => m.personId).filter((id): id is string => !!id),
    [result],
  );
  const known = useLiveQuery(
    async () => new Map((await db.people.bulkGet(ids)).filter((p): p is Person => !!p).map((p) => [p.id, p])),
    [ids.join('|')],
  );
  const first = target.firstName || target.displayName;
  const { standing, notes } = useStandings(user.id, target.id, ids);
  // the order is set when the list (or the student's word on a pair) changes; LinkedIn reads that land while the
  // student reads it update the words, and the order on the next open, so rows never jump under their hand
  const order = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const [showBlocked, setShowBlocked] = useState(false);
  const { rows, outside, blocked } = useMemo(() => {
    const all = (result?.mutuals ?? []).map((m): Row => {
      const person = m.personId ? known?.get(m.personId) : undefined;
      // a mutual is one of the student's LinkedIn connections, so at least that close
      const score = person ? Math.max(Math.round(userTieWeight(person) * 100), 12) : -1;
      return { m, person, score, standing: person ? standing?.get(person.id) : undefined };
    });
    const rowKey = (r: Row) => `${r.m.name}:${r.m.memberId ?? r.m.personId ?? ''}`;
    const value = (r: Row) => (r.standing ? r.standing.ask * r.standing.know : -1);
    const stamp = `${all.map(rowKey).join('|')}#${notes}#${standing ? 1 : 0}`;
    if (order.current.key !== stamp) {
      const sorted = [...all].sort(
        (a, b) => value(b) - value(a) || b.score - a.score || a.m.name.localeCompare(b.m.name),
      );
      order.current = { key: stamp, ids: sorted.map(rowKey) };
    }
    const pos = new Map(order.current.ids.map((k, i) => [k, i]));
    const sorted = [...all].sort((a, b) => (pos.get(rowKey(a)) ?? 0) - (pos.get(rowKey(b)) ?? 0));
    const open = sorted.filter((r) => !r.standing?.blocked);
    // close ties only: someone outside the pool is not offered to ask, only counted
    const inPool = (r: Row) => !pool || (!!r.person && pool.has(r.person.id));
    return {
      rows: open.filter(inPool),
      outside: open.filter((r) => !inPool(r)).length,
      blocked: sorted.filter((r) => r.standing?.blocked),
    };
  }, [result, known, standing, notes, pool]);

  const heading = (
    <div className="text-[12px] uppercase tracking-wide text-ink-3 mb-1.5">
      People who know {first}
      {result?.ok && rows.length > 0 ? ` · ${rows.length}` : ''}
    </div>
  );
  // plan 43 §3.7: who follows them on Instagram or X, with core's words and the platform named, under the LinkedIn rows
  const social = (
    <div className="mt-1.5">
      <SocialBridgeList user={user} target={target}>
        {(_b, p) =>
          pool && !pool.has(p.id) ? null : (
            <Button
              size="sm"
              variant="secondary"
              className={cx('mt-1', TAP)}
              onClick={() => onAsk(p.id, Math.max(userTieWeight(p), 0.12))}
              loading={isAsking?.(p.id)}
              aria-label={`Ask ${p.firstName} for an intro`}
              data-testid="reach-social-ask"
            >
              Ask for intro
            </Button>
          )
        }
      </SocialBridgeList>
    </div>
  );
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
      {social}
    </div>
  );

  if (!result)
    return (
      <div data-testid="reach-mutuals" aria-busy="true">
        {!noRoute && heading}
        <p className="flex items-center gap-2 text-[13px] text-ink-2" data-testid="reach-mutuals-loading">
          <Working className="text-ink-3" />
          Looking up who you know who knows {first}…
        </p>
      </div>
    );
  if (!result.ok) {
    // said for an Orbit account too (its server says whether LinkedIn is linked): a link that dropped is told plainly,
    // never an empty panel that reads as "no one knows them"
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
  // everyone who knows them is a connection only: the Map's close ties have no one to ask
  const showAll =
    outside > 0 && onShowAll
      ? { label: 'Show all connections', onClick: onShowAll, testId: 'reach-mutuals-show-all' }
      : undefined;
  if (!rows.length && !blocked.length && outside > 0)
    return state({
      tone: 'empty',
      icon: Waypoints,
      title: `No close tie knows ${first}`,
      body: `${outside} of your connections ${outside === 1 ? 'knows' : 'know'} ${first}, but you have not been in touch with ${outside === 1 ? 'them' : 'any of them'}.`,
      testId: 'reach-mutuals-outside',
      action: showAll,
    });
  if (!rows.length && !blocked.length)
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
  return (
    <div data-testid="reach-mutuals">
      {heading}
      <ul className="divide-y divide-line/70">
        {(all ? rows : rows.slice(0, SHOWN)).map(({ m, person, score, standing }) => {
          const name = person?.displayName ?? m.name;
          const mFirst = person?.firstName || name.split(' ')[0] || name;
          const url = m.url ?? person?.linkedinUrl;
          return (
            <li
              key={`${m.name}:${m.memberId ?? m.personId ?? ''}`}
              className="flex items-center gap-3 py-2.5 text-[13px] min-w-0"
              data-testid="reach-mutual"
            >
              <Avatar name={name} src={m.pictureUrl ?? person?.photoUrl} id={person?.id ?? name} size={32} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  {person ? (
                    <Link to={`/people/${person.id}`} className="font-medium hover:underline truncate">
                      {name}
                    </Link>
                  ) : (
                    <span className="font-medium truncate">{name}</span>
                  )}
                  {url && /linkedin\.com/i.test(url) && <LinkedInMark url={url} name={name} />}
                </div>
                <div
                  className="mt-0.5 text-[12px] leading-[1.35] text-ink-3 line-clamp-2"
                  // the scores behind the words, on hover
                  title={
                    person
                      ? `Your tie: ${score} of 100${standing ? ` · how well they know ${first}: ${Math.round(standing.know * 100)} of 100` : ''}`
                      : undefined
                  }
                  data-testid="reach-mutual-closeness"
                >
                  {person
                    ? `${TIE_BAND_LABELS[tieBand(score)]} tie${standing ? ` · ${knowWords(standing.band, first)}` : ''}`
                    : 'Not in your Orbit yet'}
                </div>
                {person && standing && reasons && (
                  <div className="text-[12px] text-ink-3" data-testid="reach-mutual-evidence">
                    {mFirst} {standing.phrase}
                  </div>
                )}
              </div>
              {person && (
                <Button
                  size="sm"
                  variant="secondary"
                  className={cx('shrink-0 self-center', TAP)}
                  onClick={() => onAsk(person.id, score / 100)}
                  loading={isAsking?.(person.id)}
                  aria-label={`Ask ${mFirst} for an intro`}
                  title={`Ask ${mFirst} for an intro to ${first}`}
                  data-testid="reach-mutual-ask"
                >
                  Ask for intro
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {outside > 0 && (
        <p className="mt-2 text-[12px] text-ink-3" data-testid="reach-mutuals-outside-line">
          {outside} more {outside === 1 ? 'connection knows' : 'connections know'} {first}.{' '}
          {onShowAll && (
            <button
              type="button"
              className={cx('font-medium text-ink-2 hover:text-ink hover:underline', TAP)}
              onClick={onShowAll}
              data-testid="reach-mutuals-show-all"
            >
              Show all connections
            </button>
          )}
        </p>
      )}
      {rows.length > SHOWN && (
        <button
          type="button"
          className={cx('mt-2.5 text-[12px] font-medium text-ink-2 hover:text-ink hover:underline', TAP)}
          onClick={() => setAll((v) => !v)}
          data-testid="reach-mutuals-more"
        >
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
      {blocked.length > 0 && (
        <div className="mt-1.5 text-[12px] text-ink-3" data-testid="reach-mutuals-blocked">
          <button
            type="button"
            className={cx('underline underline-offset-4 hover:text-ink', TAP)}
            onClick={() => setShowBlocked((v) => !v)}
          >
            {showBlocked ? 'Hide' : `${blocked.length} hidden: you said they don’t really know ${first}`}
          </button>
          {showBlocked && (
            <ul className="mt-1 space-y-1">
              {blocked.map(({ m, person }) =>
                person ? (
                  <li key={person.id}>
                    <PairNoteMenu
                      userId={user.id}
                      aId={person.id}
                      bId={target.id}
                      aName={person.firstName || person.displayName}
                      bName={first}
                    />
                  </li>
                ) : (
                  <li key={m.name}>{m.name}</li>
                ),
              )}
            </ul>
          )}
        </div>
      )}
      {social}
      {reasons && (
        <p className="mt-1.5 text-[12px] text-ink-3">
          {result.source === 'demo' ? 'Sample connections from the demo.' : 'From your LinkedIn.'} Best way in
          first: how close you are to them, and how well they know {first}.
        </p>
      )}
    </div>
  );
}
