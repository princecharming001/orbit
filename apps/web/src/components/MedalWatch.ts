/**
 * Medals noticed in the background: a while after Orbit opens, and every half hour, the medals are worked out
 * (engine/profile.ts checkMedals) and any new one gets one quiet toast with a way to the Profile page. The nav item
 * carries a dot while an earned medal has not been looked at (`useUnseenMedals`).
 */
import { MEDAL_BY_ID } from '@orbit/core/profile';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { checkMedals, liveMarks, unseenOf } from '../engine/profile';
import { medalTitle } from '../pages/profile/medals';
import { useToast } from '../ui';

const FIRST_CHECK_MS = 20_000;
const EVERY_MS = 30 * 60_000;

export function useMedalWatch(userId: string | undefined) {
  const toast = useToast();
  const nav = useNavigate();
  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    // a look that came due while the tab was hidden is made when the student is back
    let owed = false;
    const run = async () => {
      if (document.hidden) {
        owed = true;
        return;
      }
      owed = false;
      try {
        const fresh = (await checkMedals(userId)).filter((m) => !MEDAL_BY_ID.get(m.id)?.selfReported);
        if (stopped || !fresh.length) return;
        toast.push({
          text:
            fresh.length === 1 ? `Medal earned: ${medalTitle(fresh[0]!)}` : `${fresh.length} medals earned`,
          action: { label: 'See it', onClick: () => nav('/settings/profile') },
          ttl: 6000,
        });
      } catch {
        // a medal is never worth an error on screen
      }
    };
    const first = setTimeout(run, FIRST_CHECK_MS);
    const every = setInterval(run, EVERY_MS);
    const back = () => {
      if (owed && !document.hidden) void run();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(every);
      document.removeEventListener('visibilitychange', back);
    };
  }, [userId]);
}

/** How many earned medals the student has not looked at yet. */
export function useUnseenMedals(userId: string | undefined): number {
  return useLiveQuery(async () => (userId ? unseenOf(await liveMarks(userId)).length : 0), [userId]) ?? 0;
}
