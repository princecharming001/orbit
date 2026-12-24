import { useLiveQuery } from 'dexie-react-hooks';
import { liveMarks, unseenOf } from '../engine/profile';
import { useSession } from '../state/session';
import { cx } from '../ui';

/** A medal earned and not looked at yet: a small dot on Settings, where the Profile page is. */
export default function MedalDot({ expanded }: { expanded: boolean }) {
  const { userId } = useSession();
  const unseen =
    useLiveQuery(async () => (userId ? unseenOf(await liveMarks(userId)).length : 0), [userId]) ?? 0;
  if (!unseen) return null;
  return (
    <span
      className={cx(
        'rounded-full bg-ember',
        expanded ? 'ml-auto h-1.5 w-1.5' : 'absolute top-2 right-2 h-1.5 w-1.5',
      )}
      title={`${unseen} new ${unseen === 1 ? 'medal' : 'medals'} on your profile`}
      data-testid="medal-dot"
    />
  );
}
