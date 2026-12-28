/**
 * The quiet work Orbit does while it is open: replies, warm-ups, notes, LinkedIn, medals. None of it is on the first
 * page, so AppShell mounts this last (lib/afterOpen.ts), and each watcher starts in an idle moment of its own.
 */
import { useEffect } from 'react';
import { sendWaiting } from '../engine/appFeedback';
import { useSession } from '../state/session';
import { LinkedInAutoSync } from './LinkedInAutoSync';
import { useMedalWatch } from './MedalWatch';
import { MeetingNotesAutoSync } from './MeetingNotesAutoSync';
import { NotesWatch } from './NotesWatch';
import { ReplyWatch } from './ReplyWatch';
import { OneByOne } from './ShellHosts';
import { ReadinessWatch } from './sync/ReadinessWatch';
import { WarmUpWatch } from './WarmUpWatch';

function MedalWatch() {
  useMedalWatch(useSession().userId ?? undefined);
  return null;
}

/** Notes about Orbit ("/fb") typed without a connection: they go when Orbit opens, and when it is back online. */
function FeedbackWatch() {
  const { userId } = useSession();
  useEffect(() => {
    if (!userId) return;
    const send = () => void sendWaiting({ id: userId }).catch(() => undefined);
    send();
    window.addEventListener('online', send);
    return () => window.removeEventListener('online', send);
  }, [userId]);
  return null;
}

export default function ShellWatchers({ onStarted }: { onStarted?: () => void }) {
  return (
    <OneByOne onDone={onStarted}>
      {[
        <ReadinessWatch key="ready" />,
        <ReplyWatch key="reply" />,
        <WarmUpWatch key="warm" />,
        <NotesWatch key="notes" />,
        <LinkedInAutoSync key="linkedin" />,
        <MeetingNotesAutoSync key="meetings" />,
        <MedalWatch key="medal" />,
        <FeedbackWatch key="feedback" />,
      ]}
    </OneByOne>
  );
}
