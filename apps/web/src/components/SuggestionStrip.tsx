/**
 * A short row of suggested next actions, as small tiles in a strip that scrolls sideways and snaps (option 5 of
 * docs/suggestion-options.html, "tinted tiles", the owner's pick): soft grey tiles with no border, the person's photo,
 * their name (a link to their page) and one line on top, then the exact action ("Email Isa about product roles at
 * Stealth Startup"), why now under it, and two buttons with words: "Not now" puts it away in one click, "Do it" does
 * it (PL-31: an icon alone said nothing). A quiet label above, and on a wide screen two round arrows that page the
 * strip while there is more to see. On a phone the tiles stack one under the other, each as wide as the screen, with
 * buttons a thumb can hit, instead of a sideways strip that cuts the second tile in half. No menus and no big header.
 *
 * Self-contained, so its look can be swapped in one place.
 */
import type { Person } from '@orbit/core';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, cx } from '../ui';

export interface StripItem {
  /** one tile per key */
  key: string;
  person: Person;
  /** one short line under the name ("Product Manager · Stealth Startup") */
  line?: string;
  /** the exact action, with the person in it ("LinkedIn connection request to Lena") */
  action: string;
  /** a small mark for the action's kind, before its words */
  icon?: ReactNode;
  /** why now, at the foot on the left ("Added today", "No reply in 6 business days") */
  note?: string;
  /** what the check does, said to a screen reader and on hover; the action's words by default */
  doLabel?: string;
  onDo: () => void;
  /**
   * What stands in the place of the two buttons, when the action is done right here on the card (a connection request:
   * a quiet "Warm up first?", then Sending, then the result). It lives as long as the tile does.
   */
  footer?: ReactNode;
  /** the check is working (an intro ask being drafted) */
  busy?: boolean;
  /** what the X does ("Not now: Email Isa ...") */
  dismissLabel: string;
  onDismiss: () => void;
}

export function SuggestionStrip({
  label,
  items,
  testId,
}: {
  label: string;
  items: StripItem[];
  testId?: string;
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
  const page = (dir: 1 | -1) => {
    const el = track.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' });
  };
  if (!items.length) return null;
  const scrolls = !(edges.start && edges.end);
  return (
    <section className="mb-5" aria-label={label} data-testid={testId}>
      <div className="mb-2 flex h-7 items-center justify-between gap-3">
        <h2 className="text-[12.5px] font-normal text-ink-3">{label}</h2>
        {scrolls && (
          <div className="hidden @3xl:flex items-center gap-1.5">
            <ArrowButton label="Previous" disabled={edges.start} onClick={() => page(-1)}>
              <ChevronLeft size={14} aria-hidden />
            </ArrowButton>
            <ArrowButton label="Next" disabled={edges.end} onClick={() => page(1)}>
              <ChevronRight size={14} aria-hidden />
            </ArrowButton>
          </div>
        )}
      </div>
      <div
        ref={track}
        onScroll={measure}
        className="-m-0.5 flex flex-col gap-2 p-0.5 md:snap-x md:snap-mandatory md:flex-row md:overflow-x-auto md:[scrollbar-width:none] md:[&::-webkit-scrollbar]:hidden"
      >
        {items.map((it) => (
          <div
            key={it.key}
            className="pop-in flex w-full shrink-0 flex-col gap-2.5 rounded-[12px] bg-canvas-2 p-3 md:w-[288px] md:max-w-[86%] md:snap-start"
            data-testid="strip-card"
          >
            <div className="flex items-center gap-2.5">
              <Avatar name={it.person.displayName} src={it.person.photoUrl} id={it.person.id} size={34} />
              <div className="min-w-0 flex-1">
                <Link
                  to={`/people/${it.person.id}`}
                  className="block truncate text-[13.5px] font-medium hover:underline"
                >
                  {it.person.displayName}
                </Link>
                {it.line && <div className="truncate text-[12px] text-ink-3">{it.line}</div>}
              </div>
            </div>
            <p
              className="flex items-start gap-1.5 text-[13px] leading-snug md:min-h-[2.75em]"
              data-testid="strip-action"
            >
              {it.icon && <span className="mt-[2px] shrink-0 text-accent">{it.icon}</span>}
              <span className="md:line-clamp-2">{it.action}</span>
            </p>
            {it.note && (
              <p className="-mt-1 text-[12px] text-ink-2" data-testid="strip-note">
                {it.note}
              </p>
            )}
            {it.footer ?? (
              <div className="flex items-center gap-2 md:justify-end">
                <WordButton label={it.dismissLabel} onClick={it.onDismiss} testId="strip-dismiss">
                  Not now
                </WordButton>
                <WordButton
                  label={it.doLabel ?? `Do it: ${it.action}`}
                  onClick={it.onDo}
                  primary
                  busy={it.busy}
                  testId="strip-do"
                >
                  Do it
                </WordButton>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** A button that says what it does. Tall enough for a thumb on a phone; the full action is its name for a screen reader. */
export function WordButton({
  label,
  onClick,
  primary,
  busy,
  testId,
  children,
}: {
  label: string;
  onClick: () => void;
  primary?: boolean;
  busy?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex h-11 flex-1 items-center justify-center rounded-full px-4 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-1 disabled:cursor-progress md:h-8 md:flex-none',
        primary
          ? 'bg-accent text-[#fdfcfc] shadow-[var(--shadow-pill)] hover:bg-accent-2'
          : 'border border-line bg-canvas text-ink-2 shadow-[var(--shadow-pill)] hover:bg-canvas hover:text-ink',
      )}
      data-testid={testId}
    >
      {children}
    </button>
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
      className="inline-grid size-7 place-items-center rounded-full border border-line bg-canvas text-ink-2 shadow-[var(--shadow-pill)] transition-colors hover:bg-canvas-2 disabled:opacity-35"
    >
      {children}
    </button>
  );
}
