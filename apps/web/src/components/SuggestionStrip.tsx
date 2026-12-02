/**
 * A short row of suggested people, as small cards in a strip that scrolls sideways and snaps: each card has the
 * person's photo, their name (a link to their page), one short line, an X that puts the suggestion away in one click
 * and a check that does it. A quiet label above, and on a wide screen two round arrows that page the strip while
 * there is more to see. No menus and no big header.
 *
 * Self-contained, so its look can be swapped in one place (docs/suggestion-options.html, option 1: compact row
 * cards).
 */
import type { Person } from '@orbit/core';
import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, cx } from '../ui';

export interface StripItem {
  person: Person;
  /** one short line under the name ("Cadence · Stealth Startup") */
  line?: string;
  /** what the check does, said to a screen reader and on hover ("Write to Isa") */
  doLabel: string;
  onDo: () => void;
  /** what the X does ("Not now for Isa Jailani") */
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
        className="-m-0.5 flex snap-x snap-mandatory gap-2 overflow-x-auto p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.map((it) => (
          <div
            key={it.person.id}
            className="pop-in flex w-[296px] max-w-[86%] shrink-0 snap-start items-center gap-2.5 rounded-[10px] border border-line bg-canvas py-2.5 pl-3 pr-2.5 shadow-[var(--shadow-card)]"
            data-testid="strip-card"
          >
            <Avatar name={it.person.displayName} src={it.person.photoUrl} id={it.person.id} size={36} />
            <div className="min-w-0 flex-1">
              <Link
                to={`/people/${it.person.id}`}
                className="block truncate text-[13.5px] font-medium hover:underline"
              >
                {it.person.displayName}
              </Link>
              {it.line && <div className="truncate text-[12px] text-ink-3">{it.line}</div>}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <IconButton label={it.dismissLabel} onClick={it.onDismiss} testId="strip-dismiss">
                <X size={15} aria-hidden />
              </IconButton>
              <IconButton label={it.doLabel} onClick={it.onDo} primary testId="strip-do">
                <Check size={15} strokeWidth={2.25} aria-hidden />
              </IconButton>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function IconButton({
  label,
  onClick,
  primary,
  testId,
  children,
}: {
  label: string;
  onClick: () => void;
  primary?: boolean;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cx(
        'inline-grid size-8 place-items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-1',
        primary
          ? 'bg-accent text-[#fdfcfc] shadow-[var(--shadow-pill)] hover:bg-accent-2'
          : 'text-ink-3 hover:bg-canvas-2 hover:text-ink',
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
  children: React.ReactNode;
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
