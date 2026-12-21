/**
 * "Through friends" (plan 29 §A1, §A5): on the Map, in Reach and on a company page, the people a friend on Orbit can
 * reach for the student, the likeliest first: the person, and under their name how well the friend knows them ("Ana
 * is close to Dan"), with the chance and Ask. The ask is written in place; the friend forwards, never Orbit.
 */
import type { Person, User } from '@orbit/core';
import { DIRECT_TIE_SCORE } from '@orbit/core';
import { useEffect, useState } from 'react';
import { db } from '../../db/schema';
import {
  askFriendForIntro,
  type FriendRoute,
  friendRoutes,
  friendsAvailable,
  throughFriendsLine,
} from '../../engine/friends';
import { tieScoreOf } from '../../engine/graph';
import { introNoteBase, noteForAsk } from '../../engine/introNote';
import { useViewState } from '../../state/viewState';
import { Avatar, Button, cx, Drawer, useToast } from '../../ui';
import { ScoreRing } from '../map/StrengthRing';
import { AskIntroBox } from './AskIntroBox';
import { NameLink } from './Discover';

const TAP = 'pointer-coarse:min-h-11';

/**
 * The friend routes without the people the student already has a Warm tie or closer with (`own`: the student's rows
 * for the people the routes reach, by id): asking a friend to introduce you to someone you know well is the wrong ask,
 * and the person is already listed under the people you know.
 */
export function leaveOutKnown(routes: FriendRoute[], own: ReadonlyMap<string, Person>): FriendRoute[] {
  return routes.filter((r) => {
    const mine = r.target.personId ? own.get(r.target.personId) : undefined;
    return !mine || tieScoreOf(mine) < DIRECT_TIE_SCORE;
  });
}

/** The friend routes to a person or a company; undefined while they load, empty with none or no account. */
export function useFriendRoutes(
  user: User | undefined,
  target: { person?: Person; company?: string; domain?: string },
): FriendRoute[] | undefined {
  const [routes, setRoutes] = useState<FriendRoute[]>();
  const key = target.person ? `p:${target.person.id}` : target.company ? `c:${target.company}` : '';
  useEffect(() => {
    if (!user || !key) return;
    if (!friendsAvailable(user)) {
      setRoutes([]);
      return;
    }
    let live = true;
    setRoutes(undefined);
    const t = target.person
      ? { personId: target.person.id }
      : { company: target.company!, ...(target.domain ? { domain: target.domain } : {}) };
    void friendRoutes(user, t)
      .then(async (r) => {
        // a friend is never asked for an intro to someone the student already knows (a Warm tie or closer)
        const ids = [...new Set(r.flatMap((x) => (x.target.personId ? [x.target.personId] : [])))];
        const own = (await db.people.bulkGet(ids)).filter((p): p is Person => !!p);
        return leaveOutKnown(r, new Map(own.map((p) => [p.id, p])));
      })
      .then((r) => live && setRoutes(r))
      .catch(() => live && setRoutes([]));
    return () => {
      live = false;
    };
  }, [user?.id, key]);
  return routes;
}

/**
 * The badge a friend route carries: the chance the intro happens, in the same small ring every route on the Map shows.
 * Who it goes through is already said twice beside it (the line under the name and the Ask button), so the ring is
 * the number alone; the friend's name is in the hover and read out to screen readers.
 */
export function FriendRouteBadge({ route, className }: { route: FriendRoute; className?: string }) {
  const score = Math.round(route.p * 100);
  const stroke =
    route.band === 'high'
      ? 'var(--color-accent)'
      : route.band === 'medium'
        ? 'color-mix(in srgb, var(--color-accent) 60%, transparent)'
        : 'color-mix(in srgb, var(--color-ink-3) 55%, transparent)';
  return (
    <span
      className={cx('inline-flex shrink-0 items-center', className)}
      title={`Through ${route.friend.name}, ${route.friend.group ? `a ${route.friend.group} classmate` : 'a friend'} on Orbit: ${route.friend.first} ${route.phrase}. The chance the intro happens: ${score} out of 100.`}
      data-testid="route-badge-friend"
      data-score={score}
    >
      <span className="sr-only">via {route.friend.first}</span>
      <ScoreRing score={score} stroke={stroke} size={28} />
    </span>
  );
}

export function ThroughFriends({
  user,
  target,
  className,
  limit = 6,
}: {
  user: User | undefined;
  target: { person?: Person; company?: string; domain?: string };
  className?: string;
  limit?: number;
}) {
  const toast = useToast();
  const routes = useFriendRoutes(user, target);
  const [all, setAll] = useState(false);
  // the ask is written here, over the map or the company page: the student never leaves the route they found
  const [asking, setAsking] = useState<FriendRoute>();
  // the note opens already written (the student's lines and one for this person), so the ask is ready to send
  const [note, setNote] = useState<{ pathId: string; text: string }>();
  // who was asked in this visit, by friend and person, so the row says so
  const [asked, setAsked] = useViewState<string[]>(`friends:asked:${user?.id ?? ''}`, []);
  const askKey = (r: FriendRoute) => `${r.friend.userId}:${r.target.nodeId}`;
  const startAsk = (r: FriendRoute) => {
    setAsking(r);
    if (!user) return;
    void introNoteBase(user)
      .then((b) =>
        setNote({
          pathId: r.pathId,
          text: noteForAsk(b.text, user, {
            firstName: r.target.first,
            title: target.person?.currentTitle,
            org: target.company ?? target.person?.currentOrganizationRaw,
          }),
        }),
      )
      .catch(() => undefined);
  };
  if (!routes?.length) return null;
  // one row per person reached, the best friend route for each
  const seen = new Set<string>();
  const rows = routes.filter((r) => {
    if (seen.has(r.target.nodeId)) return false;
    seen.add(r.target.nodeId);
    return true;
  });
  const shown = all ? rows : rows.slice(0, limit);
  return (
    <div className={cx('space-y-1.5', className)} data-testid="reach-through-friends">
      <div className="text-[12.5px] font-medium text-ink-2">{throughFriendsLine(rows)}</div>
      <ul className="space-y-1.5">
        {shown.map((r) => (
          <li
            key={r.pathId}
            className="flex items-center gap-2 text-[13px] min-w-0"
            data-testid="reach-friend-route"
          >
            <Avatar name={r.target.name} id={r.target.nodeId} size={22} />
            {/* two lines: the person, then how well the friend knows them, which one line cut off in a narrow panel */}
            <span className="min-w-0 flex-1">
              <span className="block truncate">
                {r.target.personId || r.target.linkedinUrl ? (
                  // the name leads to the student's own record of them, else to their public LinkedIn profile
                  <NameLink
                    to={r.target.personId ? `/people/${r.target.personId}` : undefined}
                    href={r.target.linkedinUrl}
                    className="font-medium hover:underline underline-offset-2"
                    testId="reach-friend-name"
                  >
                    {r.target.name}
                  </NameLink>
                ) : (
                  <span className="font-medium">{r.target.name}</span>
                )}
              </span>
              <span className="block truncate text-[12.5px] text-ink-3" data-testid="reach-friend-how">
                {r.friend.first} {r.phrase}
              </span>
            </span>
            <FriendRouteBadge route={r} />
            <Button
              size="sm"
              variant="secondary"
              className={cx('shrink-0', TAP)}
              onClick={() => startAsk(r)}
              data-testid="reach-friend-ask"
            >
              {asked.includes(askKey(r)) ? `Asked ${r.friend.first}` : `Ask ${r.friend.first}`}
            </Button>
          </li>
        ))}
      </ul>
      {rows.length > limit && (
        <button
          type="button"
          className={cx('text-[12px] font-medium text-ink-2 hover:text-ink hover:underline', TAP)}
          onClick={() => setAll((v) => !v)}
        >
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
      {asking && user && (
        // the panel from the right that every ask and draft opens in: Send closes it, and the row says Asked
        <Drawer
          open
          onClose={() => setAsking(undefined)}
          title={asking.friend.group ? 'Intro through a classmate' : 'Intro through a friend'}
          testId="friend-ask-panel"
        >
          <div data-testid="friend-ask-sheet">
            <AskIntroBox
              key={asking.pathId}
              user={user}
              friend={asking.friend}
              initialTarget={asking.target.sharedPersonId}
              initialNote={note?.pathId === asking.pathId ? note.text : undefined}
              onClose={() => setAsking(undefined)}
              // the ask reads as sent the moment it is pressed (the panel closes, the row says Asked); the call goes
              // on behind, and a refusal is told when it comes, with the row back to Ask
              onSend={async (t, note) => {
                const route = asking;
                const key = askKey(route);
                const to = t.displayName.split(' ')[0];
                toast.push({
                  text: `Asked ${route.friend.first} to introduce you to ${to}. It waits on them. Nothing was sent to ${to}.`,
                  tone: 'good',
                  ttl: 7000,
                });
                setAsked((a) => [...new Set([...a, key])]);
                void askFriendForIntro(user, route.friend.userId, t.personId, note)
                  .catch((e: unknown) => ({
                    ok: false as const,
                    message: e instanceof Error ? e.message : 'Try again.',
                  }))
                  .then((r) => {
                    if (r.ok) return;
                    setAsked((a) => a.filter((k) => k !== key));
                    toast.push({
                      text: `Your ask to ${route.friend.first} did not go. ${r.message}`,
                      tone: 'bad',
                      ttl: 12_000,
                      sticky: true,
                    });
                  });
                return true;
              }}
            />
          </div>
        </Drawer>
      )}
    </div>
  );
}
