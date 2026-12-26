/**
 * Someone on a route: their photo, with a thin dark green ring when they are the student's friend on Orbit, and their
 * name, which opens the student's record of them. A person only a friend has (no record here) opens on LinkedIn.
 */
import type { Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { db, type FriendRow } from '../../db/schema';
import { friendRouteOn, isStandIn } from '../../engine/friendWays';
import type { WarmReachPath } from '../../engine/graph';
import { useSession } from '../../state/session';
import { Avatar, cx } from '../../ui';

const NONE: FriendRow[] = [];

/** The student's friends on Orbit, live from this browser's list. */
export function useFriendRows(): FriendRow[] {
  const { userId } = useSession();
  return (
    useLiveQuery(
      async () => (userId ? db.friends.where('ownerId').equals(userId).toArray() : NONE),
      [userId],
    ) ?? NONE
  );
}

/** Whether the person who opens this route is a friend, by the route itself (a school group's classmate is not). */
export const opensWithFriend = (p: WarmReachPath): boolean =>
  p.hops.length > 1 && !!p.friend && !friendRouteOn(p)?.friend.group;

/** Whether a person, or a friend's stand-in on a route, is the student's friend. */
export function useIsFriend(): (id: string | undefined) => boolean {
  const rows = useFriendRows();
  return (id) => !!id && rows.some((f) => f.personId === id || `friend:${f.userId}` === id);
}

/** The thin dark green ring a friend's photo carries wherever the Map lists them; nothing around anyone else. */
export function FriendRing({
  id,
  name,
  known,
  children,
}: {
  id: string;
  name: string;
  /** the route itself says they are a friend, before this browser's list of friends has loaded */
  known?: boolean;
  children: ReactNode;
}) {
  const listed = useIsFriend()(id);
  const friend = known || listed;
  return (
    <span
      className={cx(
        'inline-flex shrink-0 rounded-full',
        friend && 'ring-[1.5px] ring-accent ring-offset-[1.5px] ring-offset-canvas',
      )}
      title={friend ? `${name} is your friend on Orbit` : undefined}
      data-testid={friend ? 'friend-ring' : undefined}
    >
      {children}
    </span>
  );
}

export function RouteAvatar({
  person,
  id,
  size,
  friend,
}: {
  person?: Person;
  id: string;
  size: number;
  friend?: boolean;
}) {
  const name = person?.displayName ?? '…';
  return (
    <FriendRing id={person?.id ?? id} name={name} known={friend}>
      <Avatar name={name} src={person?.photoUrl} id={person?.id ?? id} size={size} />
    </FriendRing>
  );
}

export function RouteName({
  person,
  className,
  title,
  children,
}: {
  person: Person;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const shared = {
    title,
    'data-name': person.displayName,
    'data-testid': 'reach-hop-name',
  };
  if (!isStandIn(person.id))
    return (
      <Link to={`/people/${person.id}`} className={cx(className, 'hover:underline')} {...shared}>
        {children}
      </Link>
    );
  if (person.linkedinUrl)
    return (
      <a
        href={person.linkedinUrl}
        target="_blank"
        rel="noreferrer"
        className={cx(className, 'hover:underline')}
        {...shared}
      >
        {children}
      </a>
    );
  return (
    <span className={className} {...shared}>
      {children}
    </span>
  );
}
