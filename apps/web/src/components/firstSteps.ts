/**
 * A new student meets Orbi first: the guided walkthrough, then Orbi's few questions about their goal. Until both are
 * behind them nothing else opens over the page by itself (the morning brief, the week's review, "Rate a few people").
 *
 * The walkthrough counts as behind them once finished or put away (kv `tour:<userId>`). The questions (asked of
 * everyone right after it: Orbi's own window, or GoalAskHost) count once answered, or closed or put off once.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db } from '../db/schema';
import { DEMO_USER_ID } from '../engine/demoUser';
import { useSession } from '../state/session';
import { goalsHeldBack, heldBack } from './tour/automated';

/** Where the walkthrough keeps "seen" for this student in this browser. */
export const walkSeenKey = (userId: string) => `tour:${userId}`;

/** Orbi's goal engine is large: read only when asked, so the first page never downloads it. */
const goalsBehind = async (userId: string): Promise<boolean> => {
  const { readGoal, shouldAsk } = await import('../engine/orbiGoals');
  const g = readGoal(userId);
  return !shouldAsk(g) || g.putOff > 0;
};

export function useFirstStepsDone(): boolean {
  const { userId } = useSession();
  // undefined while loading; null when the walkthrough was never seen here
  const walk = useLiveQuery(
    async () =>
      userId
        ? (((await db.kv.get(walkSeenKey(userId)).catch(() => undefined))?.value as
            | { how?: string }
            | undefined) ?? null)
        : null,
    [userId],
  );
  const [goals, setGoals] = useState(false);
  useEffect(() => {
    if (!userId) return;
    let live = true;
    const look = () =>
      void goalsBehind(userId)
        .then((v) => live && setGoals(v))
        .catch(() => undefined);
    look();
    // kept on this device, outside the database: read again until they are behind the student
    const t = setInterval(look, 2000);
    window.addEventListener('storage', look);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener('storage', look);
    };
  }, [userId]);
  if (!userId || userId === DEMO_USER_ID) return true;
  const walkDone = heldBack() || !!walk;
  if (!walkDone) return false;
  return goalsHeldBack() || goals;
}
