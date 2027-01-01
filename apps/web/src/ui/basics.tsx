/**
 * The parts of the app's look that need nothing but React: no database, no router, no session. The app takes them
 * from ui/index like everything else; the Chrome extension's sidebar takes them from here, so both draw the same
 * buttons, photos and fields from one source.
 */
import { dateText, initials } from '@orbit/core';
import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type TextareaHTMLAttributes,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { isPhotoLinkDead, photoBroken, photoLinkDead, photoWanted } from '../engine/photoSignals';
import { linkedInImageExpired } from '../engine/photos';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export type Variant = 'primary' | 'dark' | 'secondary' | 'ghost' | 'danger' | 'glass' | 'subtle';

export type ButtonSize = 'sm' | 'md' | 'lg';

/** How a button looks: shared by `Button` and by a link that is the main action (`ButtonLink`). */
export function buttonLook(variant: Variant, size: ButtonSize): string {
  const base =
    'inline-flex items-center justify-center gap-1.5 rounded-[6px] font-medium tracking-[0.005em] transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] disabled:active:scale-100 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 focus-visible:ring-offset-1 whitespace-nowrap';
  const sizes = { sm: 'h-8 px-3 text-[13px]', md: 'h-9 px-4 text-[14px]', lg: 'h-11 px-5 text-[15px]' }[size];
  // after Tsenta: a deep green pill for the main action in the app (black on the landing page and setup), a white
  // pill on a hairline for the rest
  const variants: Record<Variant, string> = {
    primary: 'bg-accent text-[#fdfcfc] hover:bg-accent-2 shadow-[var(--shadow-pill)]',
    dark: 'bg-ink text-[#fdfcfc] hover:bg-[#262626] shadow-[var(--shadow-pill)]',
    secondary: 'bg-canvas text-ink border border-line shadow-[var(--shadow-pill)] hover:bg-canvas-2',
    ghost: 'bg-transparent text-ink-2 hover:bg-canvas-2 hover:text-ink',
    subtle: 'bg-canvas-2 text-ink hover:bg-line-2',
    danger: 'bg-bad-soft text-bad hover:bg-[#fbdcd8]',
    // a clear, slightly raised pill (Discover's cards); its shape and light are in styles/index.css
    glass: 'btn-glass text-ink',
  };
  return cx(base, sizes, variants[variant]);
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  loading,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: ButtonSize;
  /** the click is being worked on: a spinner in the button, which stays full strength but takes no second click */
  loading?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <button
      className={cx(buttonLook(variant, size), loading && 'disabled:opacity-100 cursor-progress', className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <Working />}
      {children}
    </button>
  );
}

/** A small spinner in the text's own color, for inside a button. */
export function Working({ className }: { className?: string }) {
  return (
    <span
      className={cx(
        'inline-block w-3.5 h-3.5 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin opacity-80',
        className,
      )}
      aria-hidden
    />
  );
}

export function Textarea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: React.Ref<HTMLTextAreaElement> }) {
  return (
    <textarea
      className={cx(
        'w-full rounded-[6px] border border-line bg-canvas px-3 py-2 text-[14px] leading-relaxed placeholder:text-[#a59f97] focus:outline-none focus:ring-4 focus:ring-ink/[0.06] focus:border-[#8f8a83] transition-shadow',
        className,
      )}
      {...rest}
    />
  );
}

/**
 * The colour behind a person's initials, one of 360 hues. White initials need 4.5:1 on it; the yellows and greens are
 * the brightest hues, and 36% lightness keeps even those at 4.6:1 (at 52% a green came to 2.8:1).
 */
export function avatarBackground(hue: number): string {
  return `hsl(${hue} 30% 36%)`;
}

/** The photo to show for someone, or undefined for none that works. `fresh`: a newer one than `src`, tried first. */
export function useFacePhoto(
  id?: string,
  src?: string,
  fresh?: string,
): { shown?: string; tries: number; onError: () => void } {
  // LinkedIn's photo links expire: one past its date is not even tried, and the photo queue fetches a fresh one
  // (engine/photoQueue, which hears who is on screen). A picture that fails to load is tried once more, then the
  // initials show and the queue hears of it; a new link from the queue starts over. A link that failed twice is
  // remembered for the visit: the next row or page that shows the same person does not ask for it two more times.
  const freshLink = (u?: string | null) => (u && !linkedInImageExpired(u) ? u : undefined);
  const usable = freshLink(fresh) ?? freshLink(src);
  const [failed, setFailed] = useState<{ src: string; tries: number }>();
  const tries = failed && failed.src === usable ? failed.tries : usable && isPhotoLinkDead(usable) ? 2 : 0;
  const shown = usable && tries < 2 ? usable : undefined;
  useEffect(() => (id ? photoWanted(id) : undefined), [id]);
  const onError = () => {
    if (!shown) return;
    setFailed({ src: shown, tries: tries + 1 });
    if (tries + 1 < 2) return;
    photoLinkDead(shown);
    if (id) photoBroken(id, shown);
  };
  return { shown, tries, onError };
}

/**
 * A person's photo, or their initials on a colour of their own. The app draws it through `Avatar` (ui/index), which
 * adds the photo on the person's record; a page with no records (the Chrome extension) draws it as it is.
 */
export function Face({
  name,
  src,
  fresh,
  id,
  size = 32,
  ring,
  shape = 'round',
  lazy,
}: {
  name: string;
  src?: string;
  /** a newer photo of them than `src`, when there is one: tried first */
  fresh?: string;
  id?: string;
  size?: number;
  ring?: string;
  /** a circle, or a square with rounded corners (the people in the Friends side column) */
  shape?: 'round' | 'square';
  /** load the photo only as it nears the screen (a long feed) */
  lazy?: boolean;
}) {
  // a square's corners grow with it: 12px at 56, never less than 6
  const corner = shape === 'square' ? { borderRadius: Math.max(6, Math.round(size * 0.215)) } : undefined;
  const round = shape === 'square' ? '' : 'rounded-full';
  const hue = useMemo(() => {
    let h = 0;
    const s = id ?? name;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % 360;
  }, [id, name]);
  const { shown, tries, onError } = useFacePhoto(id, src, fresh);
  return (
    <span
      // align-top: in a plain wrapper it would sit on the text baseline, with a gap under it that pushes a ring or a
      // name out of line (and a different gap for a photo than for initials)
      className="relative inline-flex shrink-0 align-top"
      style={{ width: size, height: size }}
      data-shape={shape === 'square' ? 'square' : undefined}
    >
      {shown ? (
        <img
          key={tries}
          src={shown}
          alt=""
          className={cx(round, 'object-cover w-full h-full')}
          style={corner}
          referrerPolicy="no-referrer"
          loading={lazy ? 'lazy' : undefined}
          onError={onError}
        />
      ) : (
        <span
          className={cx(
            round,
            'w-full h-full inline-flex items-center justify-center font-semibold text-white',
          )}
          style={{ background: avatarBackground(hue), fontSize: Math.max(10, size * 0.36), ...corner }}
        >
          {initials(name)}
        </span>
      )}
      {ring && (
        // over the photo's edge by 1px, not only touching it: the browser rounds the two to whole pixels apart from
        // each other, and at some zooms a sliver of the page showed between them on one side
        <span
          className={cx('absolute inset-[-1px] border-2', round)}
          style={{ borderColor: ring, ...(corner ? { borderRadius: corner.borderRadius + 1 } : {}) }}
        />
      )}
    </span>
  );
}

/** The LinkedIn square as a picture, with no letters in the page's text: it can sit inside a button named by its words. */
export function LinkedInGlyph({ size = 14, muted }: { size?: number; muted?: boolean }) {
  // LinkedIn's own "in" (the letters sit evenly inside the square, as on their logo)
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden
      className={cx('shrink-0', muted && 'grayscale opacity-40')}
    >
      <rect width="24" height="24" rx="4.5" fill="#0a66c2" />
      <path
        fill="#fff"
        d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.064 2.064 0 1 1 0-4.128 2.064 2.064 0 0 1 0 4.128zm1.782 13.019H3.555V9h3.564v11.452z"
      />
    </svg>
  );
}

/** A block standing in for something still loading: a soft light sweeping across it (styles: `.skeleton`). */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span className={cx('skeleton block', className)} style={style} aria-hidden />;
}

/** Whole calendar days from `a` to `b` in local time (Wednesday evening to Thursday morning is 1). */
export function calendarDaysBetween(a: Date, b: Date): number {
  const da = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const db_ = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((db_.getTime() - da.getTime()) / 86_400_000);
}

export function relDate(iso: string | undefined, now = new Date()): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  const diff = now.getTime() - d.getTime();
  const days = calendarDaysBetween(d, now);
  if (diff < 0) {
    // ahead: counted in calendar days, so Thursday is "tomorrow" all of Wednesday
    const ahead = -days;
    if (-diff < 3_600_000) return 'in under an hour';
    if (ahead === 0) return `in ${Math.round(-diff / 3_600_000)} h`;
    return ahead === 1 ? 'tomorrow' : `in ${ahead} days`;
  }
  if (diff < 3_600_000) return 'just now';
  if (days === 0) return `${Math.round(diff / 3_600_000)} h ago`;
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return dateText(d, 'en-US', {
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
}
