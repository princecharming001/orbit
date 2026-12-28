/**
 * Someone on a route: their photo, with a thin dark green ring when they are the student's friend on Orbit, and their
 * name, which opens the student's record of them. A person only a friend has (no record here) opens on LinkedIn. This is
 * the app's side of a route; the drawing is routeHost, RouteChain and RouteCardView.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import type { ComponentProps, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { db, type FriendRow } from '../../db/schema';
import { friendRouteOn, isStandIn } from '../../engine/friendWays';
import type { WarmReachPath } from '../../engine/graph';
import { useSession } from '../../state/session';
import { Avatar, cx } from '../../ui';
import {
  RouteAvatar as HostedAvatar,
  Ring,
  type RouteHost,
  RouteHostContext,
  type RouteNameProps,
} from './routeHost';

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
  return (
    <Ring friend={known || listed} name={name}>
      {children}
    </Ring>
  );
}

function RouteName({ person, className, title, children }: RouteNameProps) {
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

/** What the app draws a route with. */
export const APP_ROUTE_HOST: RouteHost = { useIsFriend, opensWithFriend, Avatar, Name: RouteName };

/** Someone's photo as a route shows it, on its own (a list on the Map). */
export function RouteAvatar(props: ComponentProps<typeof HostedAvatar>) {
  return (
    <RouteHostContext value={APP_ROUTE_HOST}>
      <HostedAvatar {...props} />
    </RouteHostContext>
  );
}
