import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef } from 'react';
import { db } from '../db/schema';
import { autoCheckReplies, checkReplies, nextCheckDelay } from '../engine/checkReplies';
import { isLeader, leaderKnown, onLeaderChange, someTabLeads } from '../engine/tabLeader';
import { useSession } from '../state/session';
import { useToast } from '../ui';
import { undoCloseWithToast } from './ReplyAsks';

/** At most this many "said no" toasts at once; every one is also a card on its person's page. */
const TELL_MAX = 3;

/**
 * When this tab opened, and the closes already said in it. Kept for the tab, not for one mount of the watcher: a check
 * another part of the app starts as a page opens can close a chat a moment before the watcher mounts, and that close
 * is still news; a watcher mounted again (signing out and in) says nothing twice.
 */
const tabOpenedAt = new Date().toISOString();
const toldInTab = new Set<string>();

/**
 * Checks for replies while the app is open (engine/checkReplies.ts): once when it opens, about every ten minutes
 * after that (at random), and when the window comes back after five minutes away. Mounted once in the app shell, next to the outbox
 * scheduler. Quiet: the board and Drafts update live, and the line under their titles says when the last check was.
 * Nothing runs while the tab is hidden, and nothing at all when the app is closed. With Orbit open in several tabs
 * the checks are one tab's (engine/tabLeader.ts); what a check finds is written to this browser, so every tab shows it.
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
  const closed = useLiveQuery(
    () =>
      userId && ready
        ? db.suggestions
            .where('[userId+status]')
            .equals([userId, 'pending'])
            .filter((s) => s.kind === 'needs_you' && !!s.payload.closed && s.createdAt >= tabOpenedAt)
            .toArray()
        : [],
    [userId, ready],
  );
  useEffect(() => {
    const who = userRef.current;
    if (!who || !closed?.length) return;
    const fresh = closed.filter((s) => !toldInTab.has(s.id));
    for (const s of fresh) toldInTab.add(s.id);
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
    // the check on opening, unless another tab is already doing the checks
    void (async () => {
      if (!(await leaderKnown()) && (await someTabLeads())) return;
      const first = u();
      if (first) await checkReplies(first, { reason: 'open' });
    })().catch(() => undefined);
    let t: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const cur = u();
      if (!cur) return;
      if (!document.hidden && isLeader())
        void checkReplies(cur, { reason: 'interval' }).catch(() => undefined);
      t = setTimeout(tick, nextCheckDelay());
    };
    const back = () => {
      const cur = u();
      if (!cur || document.hidden || !isLeader()) return;
      void autoCheckReplies(cur, { reason: 'focus' }).catch(() => undefined);
    };
    t = setTimeout(tick, nextCheckDelay());
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    // the checks became this tab's: one now, unless the last is recent
    const offLeader = onLeaderChange(back);
    return () => {
      stopped = true;
      offLeader();
      if (t) clearTimeout(t);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [userId, ready]);
  return null;
}
