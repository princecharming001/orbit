/**
 * A short row of suggested next actions, as small tiles in a strip that scrolls sideways and snaps (option 5 of
 * docs/suggestion-options.html, "tinted tiles", the owner's pick): soft grey tiles with no border. One row on top: the
 * person's photo, their name (a link to their page) with their role and company under it in grey, and at the right end
 * two small round buttons, a check (do it) and an x (not now). Under it the action in one short line with its mark
 * ("Connection request", never repeating the name above) and why now, quieter, under that. A quiet label above, and on
 * a wide screen two round arrows that page the strip while there is more to see. On a phone the tiles stack one under
 * the other, each as wide as the screen, with 44 px buttons for a thumb. No menus and no big header.
 *
 * Self-contained, so its look can be swapped in one place.
 */
import type { Person } from '@orbit/core';
import { Check, ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, cx } from '../ui';

export interface StripItem {
  /** one tile per key */
  key: string;
  person: Person;
  /** one short line under the name ("Product Manager · Stealth Startup") */
  line?: string;
  /** the action as the tile shows it, without the person (the name is above): "Connection request" */
  action: string;
  /** the whole sentence, with the person in it, for a screen reader and on hover ("LinkedIn connection request to Lena") */
  actionFull?: string;
  /** a small mark for the action's kind, before its words */
  icon?: ReactNode;
  /** why now, at the foot on the left ("Added today", "No reply in 6 business days") */
  note?: string;
  /** what the check does, said to a screen reader and on hover; the action's words by default */
  doLabel?: string;
  onDo: () => void;
  /**
   * The whole inside of the tile, when the action is done right here on it (a connection request: a quiet "Warm up
   * first?", then Sending, then the result). Built with `TileBody`; it lives as long as the tile does.
   */
  custom?: ReactNode;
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
            className="pop-in flex w-full shrink-0 flex-col gap-2 rounded-[12px] bg-canvas-2 p-3 md:w-[272px] md:max-w-[86%] md:snap-start"
            data-testid="strip-card"
          >
            {it.custom ?? <TileBody it={it} />}
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * The inside of a tile: the person and the two round buttons on one row, the action and why now under it. `controls`
 * replaces the buttons (null hides them, while the tile is busy with its own answer) and `status` adds a row at the
 * foot (the answer a tile gives in place).
 */
export function TileBody({
  it,
  controls,
  status,
  done,
}: {
  it: StripItem;
  controls?: ReactNode;
  status?: ReactNode;
  /** the action is finished and `status` says so: the action and why now step aside */
  done?: boolean;
}) {
  const full = it.actionFull ?? it.action;
  return (
    <>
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
        {controls === undefined ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <IconButton
              label={it.dismissLabel}
              title="Not now"
              onClick={it.onDismiss}
              testId="strip-dismiss"
              icon={<X size={15} aria-hidden />}
            />
            <IconButton
              primary
              label={it.doLabel ?? `Do it: ${full}`}
              title="Do it"
              onClick={it.onDo}
              busy={it.busy}
              testId="strip-do"
              icon={<Check size={15} aria-hidden />}
            />
          </div>
        ) : (
          controls
        )}
      </div>
      {!done && (
        <div className="min-w-0" title={full}>
          <p className="flex items-start gap-1.5 text-[13px] leading-snug" data-testid="strip-action">
            {it.icon && <span className="mt-[2px] shrink-0 text-accent">{it.icon}</span>}
            <span className="line-clamp-2">{it.action}</span>
          </p>
          {it.note && (
            <p className="mt-0.5 text-[12px] text-ink-3" data-testid="strip-note">
              {it.note}
            </p>
          )}
        </div>
      )}
      {status}
    </>
  );
}

/**
 * A small round button with a mark and no words: 32 px, 44 px on a phone. Its name for a screen reader is the full
 * action, its tooltip the plain word. The check is filled with the accent, the x is a quiet outline.
 */
export function IconButton({
  label,
  title,
  onClick,
  primary,
  busy,
  testId,
  icon,
}: {
  label: string;
  title: string;
  onClick: () => void;
  primary?: boolean;
  busy?: boolean;
  testId?: string;
  icon: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={label}
      title={title}
      className={cx(
        'inline-grid size-8 shrink-0 place-items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-1 disabled:cursor-progress pointer-coarse:size-11',
        primary
          ? 'bg-accent text-[#fdfcfc] shadow-[var(--shadow-pill)] hover:bg-accent-2'
          : 'border border-line bg-transparent text-ink-3 hover:bg-canvas hover:text-ink',
      )}
      data-testid={testId}
    >
      {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : icon}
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
