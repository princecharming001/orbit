/**
 * One route on the Map (option A, "a face and a meter"): the person the student asks, with their photo, how close the
 * student is to them in a word, and the route's strength as a quiet meter; then each next person on the way, with a
 * small photo and how well the two know each other; then the route's one action. Numbers behind the words are on
 * hover. Names link to profiles. The whole card picks the route on the map; the meter is its keyboard control.
 */
import type { Person } from '@orbit/core';
import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { userTieWeight, type WarmReachPath } from '../../engine/graph';
import { Avatar, cx } from '../../ui';
import { StrengthMeter } from './StrengthMeter';

/** How well two people on a route know each other, in the card's words (plan 21 §3.7). */
const HOP_WORDS = {
  close: 'close',
  know: 'know each other',
  connected: 'connected',
  unclear: 'unclear',
} as const;

/** The student's tie to someone, in a word: "Your strong tie". */
function yourTie(p: Person): { words: string; score: number } {
  const score = Math.round(userTieWeight(p) * 100);
  return { words: `Your ${TIE_BAND_LABELS[tieBand(score)].toLowerCase()} tie`, score };
}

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
  selected: boolean;
  onSelect: () => void;
  target: Person;
  /** a person on the route by id (the target is always known, from the search) */
  named: (id: string) => Person | undefined;
  /** the same introducer in Village's warm intros: said on the route, never listed twice */
  village?: { warmthWord: string };
  /** explanations on: each hop's evidence in words under it */
  reasons: boolean;
  /** Orbit is still reading LinkedIn for this pair */
  reading: (from?: Person, to?: Person) => boolean;
  action: ReactNode;
}) {
  const head = path.hops[0]!;
  const first = named(head.toId);
  const name = first?.displayName ?? '…';
  const tie = first ? yourTie(first) : undefined;
  const rest = path.hops.slice(1);
  const hops = path.hops.length;
  return (
    // the meter is the keyboard control for picking the route; the card is the mouse's larger target
    <div
      className={cx(
        'border rounded-[12px] p-3 transition-colors cursor-pointer',
        selected ? 'border-accent/60 bg-accent-soft/30' : 'border-line hover:bg-canvas-2',
      )}
      onClick={(e) => {
        // a name, the action and the meter do their own thing
        if ((e.target as HTMLElement).closest('a,button')) return;
        onSelect();
      }}
      data-testid="reach-path"
      data-selected={selected ? 'true' : undefined}
    >
      <div className="flex items-center gap-3" data-testid="reach-hop">
        <Avatar name={name} src={first?.photoUrl} id={first?.id ?? head.toId} size={36} />
        <div className="min-w-0 flex-1">
          {first ? (
            <Link
              to={`/people/${first.id}`}
              className="block font-medium text-[13.5px] leading-tight truncate hover:underline"
              title={head.text}
              data-testid="reach-hop-name"
            >
              {name}
            </Link>
          ) : (
            <span className="block font-medium text-[13.5px] leading-tight" data-testid="reach-hop-name">
              {name}
            </span>
          )}
          {tie && (
            <span
              className="block mt-0.5 text-[12px] text-ink-3 truncate"
              title={`Your tie: ${tie.score} of 100`}
              data-testid="reach-hop-tie"
            >
              {tie.words}
            </span>
          )}
          {reasons && <span className="block text-[12px] text-ink-3">{head.text}</span>}
        </div>
        <button
          type="button"
          data-route-pick
          onClick={onSelect}
          aria-pressed={selected}
          aria-label={`Route ${index + 1}: ${hops} ${hops === 1 ? 'hop' : 'hops'}, strength ${Math.round(path.score * 100)} of 100. Show it on the map`}
          className="self-start -mr-1 -mt-0.5 px-1 py-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <StrengthMeter
            path={path}
            testId={path.weak && hops > 1 ? 'reach-path-weak' : 'reach-path-score'}
          />
        </button>
      </div>
      {rest.length > 0 && (
        <ol className="mt-2 ml-[18px] pl-[27px] border-l border-line space-y-1.5">
          {rest.map((h, k) => {
            const to = named(h.toId);
            const from = named(h.fromId);
            const checking = reading(from, to);
            return (
              <li key={k} className="flex items-center gap-2 text-[12.5px] min-w-0" data-testid="reach-hop">
                <ChevronRight size={12} className="-ml-[22px] text-ink-3 shrink-0" aria-hidden />
                <Avatar name={to?.displayName ?? '…'} src={to?.photoUrl} id={to?.id ?? h.toId} size={20} />
                <span className="min-w-0">
                  {to ? (
                    <Link
                      to={`/people/${to.id}`}
                      className="font-medium hover:underline"
                      title={h.text}
                      data-testid="reach-hop-name"
                    >
                      {to.displayName}
                    </Link>
                  ) : (
                    <span className="font-medium">…</span>
                  )}
                  {h.band && (
                    <span
                      className="text-ink-3"
                      title={`How well they know each other: ${Math.round(h.weight * 100)} of 100`}
                      data-testid="reach-hop-band"
                    >
                      {' · '}
                      {HOP_WORDS[h.band]}
                      {h.fading ? ', quiet lately' : ''}
                    </span>
                  )}
                  {checking && (
                    <span className="text-ink-3" data-testid="reach-hop-checking">
                      {' · '}Checking…
                    </span>
                  )}
                  {reasons && <span className="block text-[12px] text-ink-3">{h.text}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {path.weak && hops > 1 && reasons && (
        <p className="mt-1.5 text-[12px] text-ink-3">
          You know {first?.firstName ?? 'them'} only slightly, but LinkedIn says {first?.firstName ?? 'they'}{' '}
          knows {target.firstName}: a weaker route, and a real one.
        </p>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        {action}
        <span className="text-[11.5px] text-ink-3 whitespace-nowrap">
          Route {index + 1} · {hops} {hops === 1 ? 'hop' : 'hops'}
          {village && (
            <span
              title={`Village, a warm-intro service, says ${first?.firstName ?? 'they'} and ${target.firstName} are ${village.warmthWord}`}
              data-testid="reach-village"
            >
              {' · '}Village
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
