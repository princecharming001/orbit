/**
 * The quiet work Orbit does while it is open: replies, warm-ups, notes, LinkedIn, medals. None of it is on the first
 * page, so AppShell mounts this last (lib/afterOpen.ts), and each watcher starts in an idle moment of its own.
 */
import { useSession } from '../state/session';
import { LinkedInAutoSync } from './LinkedInAutoSync';
import { useMedalWatch } from './MedalWatch';
import { MeetingNotesAutoSync } from './MeetingNotesAutoSync';
import { NotesWatch } from './NotesWatch';
import { ReplyWatch } from './ReplyWatch';
import { OneByOne } from './ShellHosts';
import { ReadinessWatch } from './sync/ReadinessChip';
import { WarmUpWatch } from './WarmUpWatch';

function MedalWatch() {
  useMedalWatch(useSession().userId ?? undefined);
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
      ]}
    </OneByOne>
  );
}
