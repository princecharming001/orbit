/**
 * People as a small wall of cards, six at once: a round photo, the name, what they do, and an X (option E of the
 * Next steps designs, the owner's pick). The card itself is the button. Three across and two down on a wide screen, two
 * by two on a narrower one, three down on a phone, and two round glass buttons turn to the next ones.
 *
 * A card that answers in place (a connection request) grows down its own column and leaves its neighbours where they
 * are. Self-contained, so its look can be swapped in one place.
 */
import type { Person } from '@orbit/core';
import { ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useInView } from 'react-intersection-observer';
import { Avatar, cx } from '../ui';

/** Who a card is about: someone in Orbit, or a new person from LinkedIn. */
export type StripPerson = Pick<Person, 'id' | 'displayName' | 'firstName' | 'photoUrl'>;

export interface StripItem {
  /** one card per key */
  key: string;
  person: StripPerson;
  /** what they do, in one short line ("Product Manager at Figma") */
  line?: string;
  /** what pressing the card does, for a screen reader and on hover ("Email Isa about product roles") */
  action: string;
  onDo: () => void;
  /**
   * The whole inside of the card, when the action is done right here on it (a connection request: a quiet "Warm up
   * first?", then the request, then "Request sent"). Built with `TileBody`; it lives as long as the card does.
   */
  custom?: ReactNode;
  /** the press is working (an intro ask being drafted) */
  busy?: boolean;
  /** what the X does ("Not now: Email Isa ...") */
  dismissLabel: string;
  onDismiss: () => void;
}

/** More people after the last tile: asked for when the end of the strip comes into view. */
export interface StripMore {
  /** the end of the strip is in view: show more, or find more (the owner ignores it while `busy`) */
  onMore: () => void;
  busy: boolean;
  /** the plain line at the end once there is nothing more */
  note?: string;
}

export function SuggestionStrip({
  label,
  items,
  testId,
  more,
}: {
  label: string;
  items: StripItem[];
  testId?: string;
  more?: StripMore;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const measure = () => {
    const el = track.current;
    if (!el) return;
    const start = el.scrollLeft <= 2;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
    setEdges((cur) => (cur.start === start && cur.end === end ? cur : { start, end }));
  };
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });
  // Whether the student has moved the strip themselves. Until they do it stays on its first tile: tiles that land in
  // front of the end tile would otherwise carry the strip along with it (the browser keeps the tile it snapped to in
  // place), so it opened on its last tile, and being at the end then asked for more people still.
  const moved = useRef(false);
  const touched = () => {
    moved.current = true;
  };
  // Only when tiles land: a scroll made for the student in between (Orbi showing a tile further on) is kept.
  const landed = items.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the number of tiles changes
  useLayoutEffect(() => {
    const el = track.current;
    // its first tile snaps to the track's 2px inner edge, which is the start
    if (!el || moved.current || el.scrollLeft <= 2) return;
    el.scrollLeft = 0;
    measure();
  }, [landed, !more || !!more.note]);
  const page = (dir: 1 | -1) => {
    const el = track.current;
    touched();
    if (!el) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: dir * el.clientWidth, behavior: still ? 'auto' : 'smooth' });
  };
  // the end of the strip comes into view, sideways on a wide screen and down the page on a phone; again after each
  // step that did not move it out of view (a short strip fills up), never in a test (no observer there)
  const { ref: endRef, inView: atEnd } = useInView({
    rootMargin: '0px 240px 240px 0px',
    fallbackInView: false,
  });
  const onMore = more?.onMore;
  const moreBusy = more?.busy;
  const moreNote = more?.note;
  const count = items.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refires on each change of what is shown or loading
  useEffect(() => {
    if (atEnd && onMore && !moreBusy && !moreNote) onMore();
  }, [atEnd, onMore, moreBusy, moreNote, count]);
  // nothing to show: the end tile alone stands in while the first people are found, and goes if there are none
  if (!items.length && (!more || more.note)) return null;
  const scrolls = !(edges.start && edges.end);
  // while people are being found the first view is full of empty cards: when they land the strip keeps its height, so
  // it never pushes what is under it down (nor a place kept for Back)
  const empty = more && !more.note ? Math.max(2, VIEW - items.length) : 0;
  return (
    <section className="mb-7" aria-label={label} data-testid={testId}>
      <div className="mb-3 flex h-[34px] items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{label}</h2>
        {scrolls && (
          <div className="hidden @xl:flex items-center gap-[7px]">
            <ArrowButton label="Previous" disabled={edges.start} onClick={() => page(-1)}>
              <ChevronLeft size={15} aria-hidden />
            </ArrowButton>
            <ArrowButton label="Next" disabled={edges.end} onClick={() => page(1)}>
              <ChevronRight size={15} aria-hidden />
            </ArrowButton>
          </div>
        )}
      </div>
      <div
        ref={track}
        onScroll={measure}
        onWheel={touched}
        onTouchStart={touched}
        onPointerDown={touched}
        onKeyDown={touched}
        className={cx(
          '-m-1 grid grid-flow-col items-start gap-3 overflow-x-auto p-1 scroll-px-1 snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          'auto-cols-[92%] @xl:auto-cols-[calc((100%-12px)/2)] @4xl:auto-cols-[calc((100%-24px)/3)]',
          rowsFor(items.length + empty),
        )}
      >
        {items.map((it) => (
          <div
            key={it.key}
            className={cx(CARD, 'pop-in has-[[data-open]]:row-span-full')}
            data-testid="strip-card"
          >
            {it.custom ?? <TileBody it={it} />}
          </div>
        ))}
        {Array.from({ length: empty }, (_, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: empty cards, all the same
            key={`empty-${i}`}
            ref={i === 0 ? endRef : undefined}
            className={cx(CARD, 'flex h-[78px] items-center gap-[13px] px-3')}
            data-testid={i === 0 ? 'strip-end' : undefined}
          >
            {i === 0 && (
              <span className="sr-only" role="status">
                Finding more people
              </span>
            )}
            <span className="size-[54px] shrink-0 rounded-full bg-ink/[0.05] motion-safe:animate-pulse" />
            <span className="flex-1 space-y-2 motion-safe:animate-pulse" aria-hidden>
              <span className="block h-3 w-2/5 rounded-full bg-ink/[0.06]" />
              <span className="block h-3 w-3/5 rounded-full bg-ink/[0.04]" />
            </span>
          </div>
        ))}
        {more?.note && (
          <div
            className="row-span-full flex min-h-[78px] snap-start items-center self-stretch px-3 text-[14px] leading-5 text-ink-3"
            data-testid="strip-end"
            role="status"
          >
            <span className="text-balance">{more.note}</span>
          </div>
        )}
      </div>
    </section>
  );
}

/** How many cards one view holds. */
const VIEW = 6;
const CARD = 'relative min-w-0 snap-start rounded-[20px] border border-line bg-white';

/**
 * How many rows the cards take, so a few of them sit side by side instead of one under the other. The last row is the
 * one that grows when a card opens: the rows above it stay where they are.
 */
function rowsFor(n: number): string {
  return cx(
    n > 2
      ? 'grid-rows-[78px_78px_minmax(78px,auto)]'
      : n === 2
        ? 'grid-rows-[78px_minmax(78px,auto)]'
        : 'grid-rows-[minmax(78px,auto)]',
    n > 2 ? '@xl:grid-rows-[78px_minmax(78px,auto)]' : '@xl:grid-rows-[minmax(78px,auto)]',
    n > 3 ? '@4xl:grid-rows-[78px_minmax(78px,auto)]' : '@4xl:grid-rows-[minmax(78px,auto)]',
  );
}

/**
 * The inside of a card. As it rests, the whole of it is one button with the X beside it. With a `status` it has been
 * pressed and answers in place: the person stays on top and the answer is under them.
 */
export function TileBody({
  it,
  status,
  done,
}: {
  it: StripItem;
  status?: ReactNode;
  /** the action is finished and `status` says so: what it was steps aside */
  done?: boolean;
}) {
  const who = (
    <>
      <Avatar name={it.person.displayName} src={it.person.photoUrl} id={it.person.id} size={54} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold leading-5">{it.person.displayName}</div>
        {it.line && <div className="truncate text-[14px] leading-5 text-ink-2">{it.line}</div>}
      </div>
    </>
  );
  if (status !== undefined)
    return (
      <div className="flex flex-col gap-3 p-3" data-open>
        <div className="flex items-center gap-[13px]">{who}</div>
        {!done && (
          <p className="text-[14px] leading-5" data-testid="strip-action">
            {it.action}
          </p>
        )}
        {status}
      </div>
    );
  return (
    <div className="flex h-[76px] items-center gap-[13px] px-3">
      <button
        type="button"
        onClick={it.onDo}
        disabled={it.busy}
        aria-busy={it.busy || undefined}
        aria-label={it.action}
        title={it.action}
        className="absolute inset-0 rounded-[inherit] transition-colors hover:bg-ink/[0.025] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 disabled:cursor-progress"
        data-testid="strip-do"
      />
      {who}
      <button
        type="button"
        onClick={it.onDismiss}
        disabled={it.busy}
        aria-label={it.dismissLabel}
        title="Not now"
        className="btn-glass relative !h-[34px] !w-[34px] !p-0 shrink-0 inline-grid place-items-center text-ink-2 hover:text-ink pointer-coarse:!size-11"
        data-testid="strip-dismiss"
      >
        {it.busy ? (
          <Loader2 size={15} className="animate-spin" aria-hidden />
        ) : (
          <X size={15} strokeWidth={1.8} aria-hidden />
        )}
      </button>
    </div>
  );
}

function ArrowButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="btn-glass !h-8 !w-8 !p-0 inline-grid place-items-center text-ink-2 hover:text-ink disabled:opacity-40"
    >
      {children}
    </button>
  );
}
