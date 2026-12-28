/**
 * A route on one line: the people in order as chips, "You › Harris › Naomi", each with their photo (initials where
 * Orbit has none) and a name that links to their profile. The Map's route cards and the company panel's routes both
 * draw a route this way. Names are first names; `fullLast` writes the last person's whole name, a little heavier,
 * where the row is about them (a route to someone at a company).
 * Like the card, it takes who is a friend and where a name leads from the route host.
 */
import type { Person, ReachHop } from '@orbit/core';
import { ChevronRight } from 'lucide-react';
import { cx } from '../../ui/basics';
import { RouteAvatar, RouteName } from './routeHost';

export const firstOf = (p: Person | undefined) => p?.firstName || p?.displayName || '…';

export function RouteChain({
  hops,
  named,
  fullLast,
}: {
  hops: ReachHop[];
  /** a person on the route by id */
  named: (id: string) => Person | undefined;
  /** the last person by their whole name, a little heavier: the row is about them */
  fullLast?: boolean;
}) {
  return (
    <ol
      className="min-w-0 flex-1 flex items-center flex-wrap gap-x-1.5 gap-y-1 text-[12.5px]"
      data-testid="route-chain"
    >
      <li className="inline-flex items-center h-[22px] px-2 rounded-full bg-ink text-white text-[11px] font-medium">
        You
      </li>
      {hops.map((h, k) => {
        const p = named(h.toId);
        const whole = !!fullLast && k === hops.length - 1;
        return (
          <li key={k} className="inline-flex items-center gap-1.5 min-w-0 max-w-full" data-testid="reach-hop">
            <ChevronRight size={13} className="text-ink-3 shrink-0" aria-hidden />
            <RouteAvatar person={p} id={h.toId} size={22} />
            {p ? (
              <RouteName
                person={p}
                className={cx('text-ink truncate', whole && 'font-medium')}
                title={`${p.displayName}: ${h.text}`}
              >
                {whole ? p.displayName : firstOf(p)}
              </RouteName>
            ) : (
              <span className="text-ink" data-testid="reach-hop-name">
                …
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
