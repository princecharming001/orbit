/**
 * Friends' routes on the Map and the company page (plan 29 §A1, §A5): read from the server for the person or company
 * open, drawn among the student's other routes (engine/friendWays.ts), and asked for in place. The friend forwards,
 * never Orbit.
 */
import type { Person, User } from '@orbit/core';
import { DIRECT_TIE_SCORE } from '@orbit/core';
import { type ReactNode, useEffect, useState } from 'react';
import { db } from '../../db/schema';
import {
  askFriendForIntro,
  askSaid,
  type FriendRoute,
  friendRoutes,
  friendsAvailable,
  knowFriends,
} from '../../engine/friends';
import { tieScoreOf } from '../../engine/graph';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { useViewState } from '../../state/viewState';
import { Drawer, useToast } from '../../ui';
import { AskIntroBox } from './AskIntroBox';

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
  const key = target.person ? `p:${target.person.id}` : target.company ? `c:${target.company}` : '';
  // the routes as they were the last time this person or company was open in this visit: there at once, asked for
  // again behind. In memory only: who a friend knows is theirs, and gone from here when they stop sharing
  const [routes, setRoutes] = useLastAnswer<FriendRoute[]>(
    user && key ? `friends:routes:${user.id}:${key}` : undefined,
    { visitOnly: true },
  );
  useEffect(() => {
    if (!user || !key) return;
    if (!friendsAvailable(user)) {
      setRoutes([]);
      return;
    }
    void knowFriends(user);
    let live = true;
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

const askKey = (r: FriendRoute) => `${r.friend.userId}:${r.target.nodeId}`;

/** Asking a friend for one of their routes: written in place, in the panel every ask opens in, then sent to them. */
export function useFriendAsk(user: User | undefined): {
  ask: (r: FriendRoute) => void;
  asked: (r: FriendRoute) => boolean;
  /** goes anywhere on the page: the open ask */
  panel: ReactNode;
} {
  const toast = useToast();
  // the ask is written here, over the map or the company page: the student never leaves the route they found
  const [asking, setAsking] = useState<FriendRoute>();
  // who was asked in this visit, by friend and person, so the route says so
  const [asked, setAsked] = useViewState<string[]>(`friends:asked:${user?.id ?? ''}`, []);
  const panel = asking && user && (
    // the panel from the right that every ask and draft opens in: Send closes it, and the row says Asked
    <Drawer
      open
      onClose={() => setAsking(undefined)}
      title={`Ask ${asking.friend.first} for an intro`}
      testId="friend-ask-panel"
      flush
    >
      <div data-testid="friend-ask-sheet">
        <AskIntroBox
          key={asking.pathId}
          user={user}
          friend={asking.friend}
          initialTarget={asking.target.sharedPersonId}
          inPanel
          onClose={() => setAsking(undefined)}
          // the panel closes and the row says Asked the moment it is pressed; the call goes on behind, and what
          // became of it is told when it comes: where it went, or a refusal with the row back to Ask
          onSend={async (t, note, linkedin) => {
            const route = asking;
            const key = askKey(route);
            setAsked((a) => [...new Set([...a, key])]);
            void askFriendForIntro(user, route.friend.userId, t.personId, note, { linkedin })
              .catch((e: unknown) => ({
                ok: false as const,
                message: e instanceof Error ? e.message : 'Try again.',
              }))
              .then((r) => {
                if (r.ok) {
                  // where it went: the friend's LinkedIn, or Orbit alone and why
                  toast.push({
                    text: askSaid(r.value, r.notSent),
                    tone: r.notSent ? 'neutral' : 'good',
                    ttl: 9000,
                  });
                  return;
                }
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
  );
  return { ask: setAsking, asked: (r) => asked.includes(askKey(r)), panel };
}
