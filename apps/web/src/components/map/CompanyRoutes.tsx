/**
 * The Map's company panel, "Routes through people you know": each route to someone there drawn the way the Map draws
 * a route to a person, "You › Yash › Shrey Katyal" with photos and names that link to profiles, their title there
 * under it, and the route's strength as a ring on the right. A click on the row opens that person's reach on the
 * Map; the ring is the keyboard control for the same. Three routes show, then "Show all N".
 */
import type { Person, ReachPath } from '@orbit/core';
import { useState } from 'react';
import { cx } from '../../ui';
import { firstOf, RouteChain } from './RouteChain';
import { StrengthRing, strengthWord } from './StrengthRing';

/** How many routes show before "Show all". */
export const ROUTES_SHOWN = 3;

const TAP = 'pointer-coarse:min-h-11';

/** The quiet link under a list that opens the rest of it. */
export const SHOW_ALL =
  'mt-2 block text-[12px] leading-[16px] text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink';

/** A section's name in the company panel, with how many are in it. */
export function PanelLabel({ title, count, note }: { title: string; count?: number; note?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline gap-1.5 text-[12.5px] leading-[18px]">
      <span className="font-medium text-ink-2">{title}</span>
      {count !== undefined && <span className="text-ink-3 tabular">{count}</span>}
      {note && (
        <span className="text-ink-3" data-testid="panel-label-note">
          {note}
        </span>
      )}
    </div>
  );
}

export interface RouteTo {
  target: Person;
  path: ReachPath;
}

export function CompanyRouteRow({
  route,
  named,
  onOpen,
}: {
  route: RouteTo;
  /** a person on the route by id (the target is always known) */
  named: (id: string) => Person | undefined;
  /** open this person's reach on the Map */
  onOpen: (personId: string) => void;
}) {
  const { target, path } = route;
  const who = (id: string) => (id === target.id ? target : named(id));
  const through = path.hops
    .slice(0, -1)
    .map((h) => firstOf(who(h.toId)))
    .join(' then ');
  const title = target.currentTitle?.trim();
  return (
    // the ring is the keyboard control for opening the route; the row is the mouse's larger target
    <li
      className="flex items-center gap-3 border border-line rounded-[12px] px-3 py-2.5 cursor-pointer transition-colors hover:bg-canvas-2"
      onClick={(e) => {
        // a name goes to that person's profile, the ring does its own thing
        if ((e.target as HTMLElement).closest('a,button')) return;
        onOpen(target.id);
      }}
      data-testid="company-route"
      data-hops={path.hops.length}
    >
      <div className="min-w-0 flex-1">
        <RouteChain hops={path.hops} named={who} fullLast />
        {title && (
          <div
            className="mt-1 truncate text-[12px] leading-[16px] text-ink-3"
            title={title}
            data-testid="company-route-title"
          >
            {title}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={() => onOpen(target.id)}
        aria-label={`Route to ${target.displayName}${through ? ` through ${through}` : ''}, ${strengthWord(
          path,
        ).toLowerCase()}, ${Math.round(Math.max(0, Math.min(1, path.score)) * 100)} of 100. Show it on the map`}
        className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        data-testid="company-route-open"
      >
        <StrengthRing path={path} testId="company-route-score" />
      </button>
    </li>
  );
}

export function CompanyRoutes({
  routes,
  named,
  onOpen,
  why,
}: {
  /** strongest first */
  routes: RouteTo[];
  named: (id: string) => Person | undefined;
  onOpen: (personId: string) => void;
  /** explanations on: why the panel suggests routes to people the student already has on their map */
  why?: string;
}) {
  const [all, setAll] = useState(false);
  if (!routes.length) return null;
  const shown = all ? routes : routes.slice(0, ROUTES_SHOWN);
  return (
    <div data-testid="company-routes-section">
      <PanelLabel title="Routes through people you know" count={routes.length} />
      {why && (
        <p className="mb-1.5 text-[12px] leading-[16px] text-ink-3" data-testid="company-routes-why">
          {why}
        </p>
      )}
      <ul className="space-y-1.5" data-testid="company-routes">
        {shown.map((r) => (
          <CompanyRouteRow key={r.target.id} route={r} named={named} onOpen={onOpen} />
        ))}
      </ul>
      {routes.length > ROUTES_SHOWN && !all && (
        <button
          type="button"
          className={cx(SHOW_ALL, TAP)}
          onClick={() => setAll(true)}
          data-testid="company-routes-show-all"
        >
          Show all {routes.length}
        </button>
      )}
    </div>
  );
}
