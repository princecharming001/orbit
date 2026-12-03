import { useEffect, useRef } from 'react';
import { startupPasses } from '../engine/startup';
import { useSession } from '../state/session';

/**
 * Imports new meetings from the student's notetaker (Fathom, Granola, Fireflies or Wispr Flow) when the app opens and
 * the last import is more than half a day old, reads where Zoom and Google Meet stand, and runs the repairs every
 * open runs (engine/startup.ts has the list, in order). Mounted once in the app shell, next to the outbox scheduler.
 * Quiet: a failure is recorded on the app's row, where Settings shows it.
 */
export function MeetingNotesAutoSync() {
  const { user } = useSession();
  const userRef = useRef(user);
  userRef.current = user;
  const userId = user?.id;
  useEffect(() => {
    const u = userRef.current;
    if (!userId || !u) return;
    void startupPasses(u);
  }, [userId]);
  return null;
}
