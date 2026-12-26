/**
 * "Best ways in": the first thing under a company's name. The student's three strongest paths into the company in one
 * ranked list (engine/waysIn.ts strongestWaysIn): writing to someone there they really know ("You › Nishita"), or an
 * introduction through someone they really know ("You › Yash › Shrey Katyal"). Each is the Map's own route card
 * (RouteCard), with what the person does there under their name and the card's one action: Write to them, or Ask for
 * the intro. One quiet control under the three brings the next three; it says so when there are no more.
 *
 * With nothing warm (only people the student is connected to and never talked with, or nobody), it says so in one
 * line and shows `fallback` (the people Orbit found there to write to directly).
 */
import type { Person } from '@orbit/core';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { isStandIn } from '../../engine/friendWays';
import { showMore, shownAtFirst, type WayIn, type WaysIn } from '../../engine/waysIn';
import { Button, cx } from '../../ui';
import { CometLoader } from '../../ui/CometLoader';
import { askLabel } from '../DraftDrawer';
import { RouteCard } from './RouteCard';
import { firstOf } from './RouteChain';

const TAP = 'pointer-coarse:min-h-11';
const QUIET =
  'text-[12.5px] leading-[18px] text-ink-2 underline decoration-[#cfcdc9] underline-offset-4 hover:text-ink hover:decoration-ink';

export function BestWaysIn({
  ways,
  named,
  reasons,
  askState,
  onAsk,
  asking,
  onWrite,
  writing,
  onOpen,
  toggle,
  none,
  fallback,
  deeper,
  onShown,
  why,
  className,
}: {
  ways: WaysIn;
  /** a person on a route by id (the person the way leads to is always known) */
  named: (id: string) => Person | undefined;
  /** explanations on: how the student knows the first person on a route through someone, in words */
  reasons: boolean;
  /** where the intro request for this way stands, so its button says so */
  askState?: (way: WayIn) => 'drafted' | 'asked' | undefined;
  onAsk: (way: WayIn) => void;
  asking?: (way: WayIn) => boolean;
  onWrite: (way: WayIn) => void;
  writing?: (way: WayIn) => boolean;
  /** show this person's routes on the Map */
  onOpen?: (personId: string) => void;
  /** who may introduce the student (Close ties, All connections), small, beside the heading */
  toggle?: ReactNode;
  /** the one line said when nothing is warm */
  none?: ReactNode;
  /** shown under that line: the people to write to directly */
  fallback?: ReactNode;
  /** people there Orbit has not looked for a route to yet, and how to look: "Show more ways in" does it at the end */
  deeper?: { left: number; run: () => Promise<void> };
  /** the people the cards show, so the lists under them need not lead with the same names */
  onShown?: (personIds: string[]) => void;
  /** explanations on: why an intro is suggested to someone the student already has on their map */
  why?: string;
  className?: string;
}) {
  // a way without a drawn path cannot be a card (the Map always gives one)
  const list = ways.ways.filter((w) => !!w.entry.route.path);
  const lead = Math.min(shownAtFirst(ways), list.length);
  const [shown, setShown] = useState(lead);
  const [open, setOpen] = useState(0);
  const [looking, setLooking] = useState(false);
  // fewer ways than before (the student narrowed who may introduce them): never more cards than there are ways
  const count = Math.min(Math.max(shown, lead), list.length);
  const cards = list.slice(0, count);
  const ids = cards.map((w) => w.entry.person.id).join(',');
  const said = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (said.current === ids) return;
    said.current = ids;
    onShown?.(ids ? ids.split(',') : []);
  }, [ids, onShown]);
  const more = list.length - count;
  const further = (deeper?.left ?? 0) > 0;
  const lookFurther = async () => {
    if (!deeper) return;
    setLooking(true);
    try {
      await deeper.run();
    } finally {
      setLooking(false);
      // what the deeper look found shows at once, three at most
      setShown((n) => n + 3);
    }
  };
  return (
    <section className={className} data-testid="best-ways" data-warm={ways.warm} data-shown={count}>
      <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-[12.5px] font-medium leading-[18px] text-ink-2">Best ways in</h3>
        {toggle}
      </div>
      {lead === 0 ? (
        <>
          <p className="text-[13px] leading-[19px] text-ink-3" data-testid="ways-none">
            {none ?? 'No warm way in yet.'}
          </p>
          {fallback && <div className="mt-3">{fallback}</div>}
        </>
      ) : (
        <>
          <ol className="space-y-2" data-testid="best-ways-list">
            {cards.map((w, i) => {
              const target = w.entry.person;
              const path = w.entry.route.path!;
              const viaId = path.hops[0]!.toId;
              const who = (id: string) => (id === target.id ? target : named(id));
              const first = firstOf(target);
              const via = firstOf(who(viaId));
              const selected = i === open;
              return (
                <li
                  key={target.id}
                  className="min-w-0"
                  data-testid="way-in"
                  data-kind={w.kind}
                  data-person={target.id}
                  data-slight={w.slight ? 'true' : undefined}
                >
                  <RouteCard
                    path={path}
                    index={i}
                    selected={selected}
                    onSelect={() => setOpen(i)}
                    target={target}
                    named={who}
                    // writing to someone yourself always says how you know them
                    reasons={w.kind === 'direct' ? true : reasons}
                    reading={() => false}
                    targetLine={target.currentTitle?.trim() || undefined}
                    fullLast
                    captionOf={() =>
                      w.kind === 'direct'
                        ? `Way in ${i + 1}: write to ${target.displayName}`
                        : `Way in ${i + 1}: to ${target.displayName} through ${via}`
                    }
                    action={
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        {w.kind === 'intro' ? (
                          <Button
                            size="sm"
                            variant="primary"
                            className={TAP}
                            onClick={() => onAsk(w)}
                            loading={asking?.(w)}
                            data-testid="way-in-action"
                          >
                            {askLabel(askState?.(w), via)}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="primary"
                            className={TAP}
                            onClick={() => onWrite(w)}
                            loading={writing?.(w)}
                            data-testid="way-in-action"
                          >
                            Write to {first}
                          </Button>
                        )}
                        {onOpen && !isStandIn(target.id) && (
                          <button
                            type="button"
                            className={cx(QUIET, TAP)}
                            onClick={() => onOpen(target.id)}
                            data-testid="way-in-open"
                          >
                            See on the map
                          </button>
                        )}
                      </div>
                    }
                  />
                </li>
              );
            })}
          </ol>
          {why && cards.some((w) => w.kind === 'intro') && (
            <p className="mt-2 text-[12px] leading-[16px] text-ink-3" data-testid="ways-why">
              {why}
            </p>
          )}
          <div className="mt-2 min-h-[18px]" aria-live="polite">
            {looking ? (
              <p
                className="flex items-center gap-2 text-[12.5px] leading-[18px] text-ink-3"
                data-testid="ways-looking"
                aria-busy="true"
              >
                <CometLoader size={18} />
                Looking for more ways in
              </p>
            ) : more > 0 || further ? (
              <button
                type="button"
                className={cx(QUIET, TAP, 'inline-flex items-center gap-1')}
                onClick={() => (more > 0 ? setShown(showMore(count, list.length)) : void lookFurther())}
                data-testid="ways-more"
              >
                Show more ways in
                <ChevronDown size={13} className="text-ink-3" aria-hidden />
              </button>
            ) : (
              <p className="text-[12.5px] leading-[18px] text-ink-3" data-testid="ways-done">
                That is every way in Orbit found.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
