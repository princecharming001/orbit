/**
 * A route on one line: the people in order as chips, "You › Harris › Naomi", each with their photo (initials where
 * Orbit has none) and a name that links to their profile. The Map's route cards and the company panel's routes both
 * draw a route this way. Names are first names; `fullLast` writes the last person's whole name, a little heavier,
 * where the row is about them (a route to someone at a company).
 */
import type { Person, ReachHop } from '@orbit/core';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Avatar, cx } from '../../ui';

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
            <Avatar name={p?.displayName ?? '…'} src={p?.photoUrl} id={p?.id ?? h.toId} size={22} />
            {p ? (
              <Link
                to={`/people/${p.id}`}
                className={cx('text-ink hover:underline truncate', whole && 'font-medium')}
                title={`${p.displayName}: ${h.text}`}
                data-name={p.displayName}
                data-testid="reach-hop-name"
              >
                {whole ? p.displayName : firstOf(p)}
              </Link>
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
