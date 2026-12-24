import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef } from 'react';
import { db } from '../db/schema';
import { resumePressed } from '../engine/pressed';
import { nextQueuedCheck, resumeApprovals, sendDueQueued } from '../engine/send';
import { useSession } from '../state/session';
import { useToast } from '../ui';

/**
 * Sends queued Gmail messages once their undo window has ended. Mounted once in the app shell; the engine
 * serialises runs and claims each message atomically, so a message is never sent twice. It wakes when a message is
 * due and when the queue changes (also from another tab), and does nothing at all while the queue is empty.
 */
export function OutboxScheduler() {
  const { user } = useSession();
  const toast = useToast();
  const userRef = useRef(user);
  userRef.current = user;
  const userId = user?.id;
  const wake = useRef<() => void>(() => undefined);
  // what is waiting and when: a message queued, moved, sent or taken back changes it
  const queue = useLiveQuery(
    async () =>
      userId
        ? (
            await db.outbound
              .where('status')
              .anyOf('queued', 'sending')
              .filter((o) => o.userId === userId && !!o.sendAt)
              .toArray()
          )
            .map((o) => `${o.id} ${o.status} ${o.sendAt}`)
            .join()
        : '',
    [userId],
  );
  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // an email whose approval was still on its way when Orbit was closed
    if (userRef.current) void resumeApprovals(userRef.current).catch(() => undefined);
    // a note or a warm-up pressed just before the page went away
    if (userRef.current) void resumePressed(userRef.current).catch(() => undefined);
    const tick = async () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (running) {
        again = true;
        return;
      }
      const u = userRef.current;
      if (!u || stopped) return;
      running = true;
      try {
        const results = await sendDueQueued(u).catch(() => []);
        for (const r of results) {
          if (stopped) return;
          const o = await db.outbound.get(r.id);
          const p = o ? await db.people.get(o.personId) : undefined;
          const name = p?.firstName ?? 'them';
          toast.push(
            r.ok
              ? { text: `Sent to ${name}.`, tone: 'good' }
              : { text: `Not sent to ${name}: ${r.error}`, tone: 'bad', ttl: 8000 },
          );
        }
      } finally {
        running = false;
      }
      if (stopped) return;
      if (again) {
        again = false;
        void tick();
        return;
      }
      // a queue that could not be read is looked at again shortly, never forgotten
      const wait = await nextQueuedCheck(userId).catch(() => 1000);
      if (!stopped && !running && !timer && wait !== undefined) timer = setTimeout(() => void tick(), wait);
    };
    wake.current = () => void tick();
    void tick();
    // back from sleep or another tab: what came due meanwhile goes now
    const back = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      stopped = true;
      wake.current = () => undefined;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [userId, toast]);
  useEffect(() => {
    if (queue) wake.current();
  }, [queue]);
  return null;
}
