/**
 * The line after Send to many's one click on LinkedIn: "3 of 12 sent. Next in about 1 minute." It follows the messages
 * live (the outbox here, or the server's copy brought down every so often for an account) and reads the same wherever
 * the student goes and comes back.
 */
import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { pacedProgress, progressWords, studentZone } from '../engine/linkedinPace';
import { isServerUser } from '../integrations/orbitApi';

/** How often an account's progress is brought down from the server while some still wait. */
const PULL_EVERY_MS = 20_000;
/** How often "in about N minutes" is worked out again. */
const TICK_MS = 15_000;

export function PacedProgress({ user, ids }: { user: User; ids: string[] }) {
  const key = ids.join(',');
  const progress = useLiveQuery(() => pacedProgress(ids), [key]);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  const waiting = progress?.waiting ?? 0;
  // an account's messages go from the server: what it did comes down with a pull, while any still wait
  useEffect(() => {
    if (!waiting || !isServerUser(user.id)) return;
    let stopped = false;
    const pull = async () => {
      if (stopped || (typeof document !== 'undefined' && document.hidden)) return;
      const sync = await import('../engine/serverSync');
      await sync.pullNow(user.id).catch(() => undefined);
    };
    const t = setInterval(() => void pull(), PULL_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [waiting > 0, user.id]);
  if (!progress?.total) return null;
  return (
    <p className="text-[13.5px] text-ink-2" role="status" data-testid="paced-progress">
      {progressWords(progress, now, studentZone(user))}
    </p>
  );
}
