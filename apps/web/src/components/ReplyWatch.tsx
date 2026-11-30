import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef } from 'react';
import { db } from '../db/schema';
import { autoCheckReplies, checkReplies, nextCheckDelay } from '../engine/checkReplies';
import { useSession } from '../state/session';
import { useToast } from '../ui';
import { undoCloseWithToast } from './autopilot/NeedsYou';

/** At most this many "said no" toasts at once; every one is also a card on its person's page. */
const TELL_MAX = 3;

/**
 * Checks for replies while the app is open (engine/checkReplies.ts): once when it opens, about every ten minutes
 * after that (at random), and when the window comes back after five minutes away. Mounted once in the app shell, next to the outbox
 * scheduler. Quiet: the board and Drafts update live, and the line under their titles says when the last check was.
 * Nothing runs while the tab is hidden, and nothing at all when the app is closed.
 *
 * One thing is said out loud: when a check reads a reply as a no and moves the chat to Declined, a toast says who and
 * what ("Dana Lee said no. Moved to Declined.") with Undo, since one reading of one reply can be wrong. The same
 * card, with the same Undo, stays on the person's page.
 */
export function ReplyWatch() {
  const { user } = useSession();
  const toast = useToast();
  const userRef = useRef(user);
  userRef.current = user;
  const userId = user?.id;
  const ready = !!user?.onboardingCompletedAt;
  // chats closed since this tab opened: each is said once
  const since = useRef(new Date().toISOString());
  const told = useRef(new Set<string>());
  const closed = useLiveQuery(
    () =>
      userId && ready
        ? db.suggestions
            .where('userId')
            .equals(userId)
            .filter(
              (s) =>
                s.kind === 'needs_you' &&
                s.status === 'pending' &&
                !!s.payload.closed &&
                s.createdAt >= since.current,
            )
            .toArray()
        : [],
    [userId, ready],
  );
  useEffect(() => {
    const who = userRef.current;
    if (!who || !closed?.length) return;
    const fresh = closed.filter((s) => !told.current.has(s.id));
    for (const s of fresh) told.current.add(s.id);
    for (const s of fresh.slice(0, TELL_MAX))
      toast.push({
        text: s.reasonText,
        action: { label: 'Undo', onClick: () => void undoCloseWithToast(who, s, toast) },
        ttl: 12_000,
      });
  }, [closed, toast]);
  useEffect(() => {
    if (!userId || !ready) return;
    let stopped = false;
    const u = () => (stopped ? undefined : userRef.current);
    const first = u();
    if (first) void checkReplies(first, { reason: 'open' }).catch(() => undefined);
    let t: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const cur = u();
      if (!cur) return;
      if (!document.hidden) void checkReplies(cur, { reason: 'interval' }).catch(() => undefined);
      t = setTimeout(tick, nextCheckDelay());
    };
    const back = () => {
      const cur = u();
      if (!cur || document.hidden) return;
      void autoCheckReplies(cur, { reason: 'focus' }).catch(() => undefined);
    };
    t = setTimeout(tick, nextCheckDelay());
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      stopped = true;
      if (t) clearTimeout(t);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [userId, ready]);
  return null;
}
