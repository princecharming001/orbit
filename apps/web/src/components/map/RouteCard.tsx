/**
 * One route on the Map (option B, "chain and ring"): the people in order as chips, "You › Harris › Naomi", each with
 * their photo (initials where Orbit has none) and a name that links to their profile, and the route's strength as a
 * small ring with the number inside. The picked route opens to one line ("Your strong tie. Connected to Naomi.") and
 * its one action; the others stay one line each and open on a click. Numbers behind the words are on hover. The ring
 * is the keyboard control that picks the route.
 */
import type { Person, ReachHop } from '@orbit/core';
import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { userTieWeight, type WarmReachPath } from '../../engine/graph';
import { Avatar, cx } from '../../ui';
import { StrengthRing, strengthWord } from './StrengthRing';

/** How well the person you ask knows the next one, as the start of a sentence about them (plan 21 §3.7). */
const FIRST_WORDS = {
  close: 'Close to',
  know: 'Knows',
  connected: 'Connected to',
  unclear: 'May know',
} as const;
/** The same, for a later pair on the route: "Priya is connected to Naomi." */
const LATER_WORDS = {
  close: 'is close to',
  know: 'knows',
  connected: 'is connected to',
  unclear: 'may know',
} as const;

const firstOf = (p: Person | undefined) => p?.firstName || p?.displayName || '…';

export function RouteCard({
  path,
  index,
  selected,
  onSelect,
  target,
  named,
  village,
  reasons,
  reading,
  action,
}: {
  path: WarmReachPath;
  index: number;
  /** the picked route: open, with its line and its action */
  selected: boolean;
  onSelect: () => void;
  target: Person;
  /** a person on the route by id (the target is always known, from the search) */
  named: (id: string) => Person | undefined;
  /** the same introducer in Village's warm intros: said on the route, never listed twice */
  village?: { warmthWord: string };
  /** explanations on: each hop's evidence in words under the line */
  reasons: boolean;
  /** Orbit is still reading LinkedIn for this pair */
  reading: (from?: Person, to?: Person) => boolean;
  action: ReactNode;
}) {
  const head = path.hops[0]!;
  const first = named(head.toId);
  const hops = path.hops.length;
  const tieScore = first ? Math.round(userTieWeight(first) * 100) : 0;
  const caption = `Route ${index + 1} · ${hops} ${hops === 1 ? 'hop' : 'hops'}`;
  const checking = path.hops.slice(1).some((h) => reading(named(h.fromId), named(h.toId)));
  return (
    // the ring is the keyboard control for picking the route; the card is the mouse's larger target
    <div
      className={cx(
        'border rounded-[12px] transition-colors',
        selected
          ? 'border-accent/55 bg-accent-soft/35 p-3'
          : 'border-line px-3 py-2.5 cursor-pointer hover:bg-canvas-2',
      )}
      onClick={(e) => {
        // a name, the action and the ring do their own thing
        if ((e.target as HTMLElement).closest('a,button')) return;
        onSelect();
      }}
      data-testid="reach-path"
      data-selected={selected ? 'true' : undefined}
    >
      <span className="sr-only">{caption}</span>
      <div className="flex items-center gap-3">
        <ol className="min-w-0 flex-1 flex items-center flex-wrap gap-x-1.5 gap-y-1 text-[12.5px]">
          <li className="inline-flex items-center h-[22px] px-2 rounded-full bg-ink text-white text-[11px] font-medium">
            You
          </li>
          {path.hops.map((h, k) => {
            const p = named(h.toId);
            return (
              <li key={k} className="inline-flex items-center gap-1.5 min-w-0" data-testid="reach-hop">
                <ChevronRight size={13} className="text-ink-3 shrink-0" aria-hidden />
                <Avatar name={p?.displayName ?? '…'} src={p?.photoUrl} id={p?.id ?? h.toId} size={22} />
                {p ? (
                  <Link
                    to={`/people/${p.id}`}
                    className="text-ink hover:underline truncate"
                    title={`${p.displayName}: ${h.text}`}
                    data-name={p.displayName}
                    data-testid="reach-hop-name"
                  >
                    {firstOf(p)}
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
        <button
          type="button"
          data-route-pick
          onClick={onSelect}
          aria-pressed={selected}
          aria-expanded={selected}
          aria-label={`${caption}, ${strengthWord(path).toLowerCase()}, ${Math.round(
            Math.max(0, Math.min(1, path.score)) * 100,
          )} of 100. Show it on the map`}
          className="shrink-0 self-start rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <StrengthRing path={path} testId={path.weak && hops > 1 ? 'reach-path-weak' : 'reach-path-score'} />
        </button>
      </div>
      {village && !selected && (
        <span className="sr-only" data-testid="reach-village">
          Village says {village.warmthWord}
        </span>
      )}
      {selected && (
        <>
          <p className="mt-2 text-[12.5px] text-ink-2 leading-[1.45]" data-testid="reach-path-why">
            {first && (
              <span title={`Your tie: ${tieScore} of 100`} data-testid="reach-hop-tie">
                Your {TIE_BAND_LABELS[tieBand(tieScore)].toLowerCase()} tie.
              </span>
            )}
            {path.hops.slice(1).map((h, k) => (
              <HopWords key={k} hop={h} k={k + 1} named={named} />
            ))}
            {village && <span data-testid="reach-village"> Village says {village.warmthWord}.</span>}
            {checking && (
              <span className="text-ink-3" data-testid="reach-hop-checking">
                {' '}
                Checking…
              </span>
            )}
          </p>
          {reasons && (
            <ul className="mt-1 space-y-0.5 text-[12px] text-ink-3">
              {path.hops.map((h, k) => (
                <li key={k}>{h.text}</li>
              ))}
            </ul>
          )}
          {path.weak && hops > 1 && reasons && (
            <p className="mt-1.5 text-[12px] text-ink-3">
              You know {firstOf(first)} only slightly, but LinkedIn says {firstOf(first)} knows{' '}
              {target.firstName}: a weaker route, and a real one.
            </p>
          )}
          <div className="mt-2.5">{action}</div>
        </>
      )}
    </div>
  );
}

/** One later hop in words: "Connected to Naomi." after the person you ask, "Priya is close to Naomi." further on. */
function HopWords({
  hop,
  k,
  named,
}: {
  hop: ReachHop;
  k: number;
  named: (id: string) => Person | undefined;
}) {
  if (!hop.band) return null;
  const to = firstOf(named(hop.toId));
  const words =
    k === 1
      ? `${FIRST_WORDS[hop.band]} ${to}`
      : `${firstOf(named(hop.fromId))} ${LATER_WORDS[hop.band]} ${to}`;
  return (
    <span
      title={`How well they know each other: ${Math.round(hop.weight * 100)} of 100`}
      data-testid="reach-hop-band"
      data-band={hop.band}
    >
      {' '}
      {words}
      {hop.fading ? ', quiet lately' : ''}.
    </span>
  );
}
