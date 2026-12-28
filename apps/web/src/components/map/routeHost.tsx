/**
 * What a route is drawn with that depends on the page around it: who is the student's friend, how a photo is drawn,
 * and where a name leads. The app gives its own (RoutePerson: this browser's friends, the record's photo, a link to the
 * record), and the Chrome extension's sidebar gives its (what the server said, a page of Orbit in a new tab).
 */
import type { Person } from '@orbit/core';
import { type ComponentType, createContext, type ReactNode, useContext } from 'react';
import type { WarmReachPath } from '../../engine/routeTie';
import { cx } from '../../ui/basics';

export interface RouteNameProps {
  person: Person;
  className?: string;
  title?: string;
  children: ReactNode;
}

export interface RouteHost {
  /** whether a person, or a friend's stand-in on a route, is the student's friend */
  useIsFriend: () => (id: string | undefined) => boolean;
  /** whether the person who opens this route is a friend, by the route itself (a school group's classmate is not) */
  opensWithFriend: (path: WarmReachPath) => boolean;
  Avatar: ComponentType<{ name: string; src?: string; id?: string; size?: number }>;
  /** someone's name, leading to where this page keeps them */
  Name: ComponentType<RouteNameProps>;
}

export const RouteHostContext = createContext<RouteHost | null>(null);

export function useRouteHost(): RouteHost {
  const host = useContext(RouteHostContext);
  if (!host) throw new Error('A route is drawn inside a RouteHostContext');
  return host;
}

/** The thin dark green ring a friend's photo carries on a route; nothing around anyone else. */
export function Ring({ friend, name, children }: { friend: boolean; name: string; children: ReactNode }) {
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
  /** the route itself says they are a friend, before the page's list of friends has loaded */
  friend?: boolean;
}) {
  const { useIsFriend, Avatar } = useRouteHost();
  const name = person?.displayName ?? '…';
  const listed = useIsFriend()(person?.id ?? id);
  return (
    <Ring friend={friend || listed} name={name}>
      <Avatar name={name} src={person?.photoUrl} id={person?.id ?? id} size={size} />
    </Ring>
  );
}

export function RouteName(props: RouteNameProps) {
  const { Name } = useRouteHost();
  return <Name {...props} />;
}
