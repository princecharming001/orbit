import { dateText, FUNCTION_LABELS, initials } from '@orbit/core';
import { Check, ChevronLeft, CircleAlert, Compass, Info, type LucideIcon, X } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  createContext,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { usePersonRow } from '../db/rows';
import { whyFailed } from '../engine/instant';
import { onLateNotice } from '../engine/lateNotice';
import { isPhotoLinkDead, photoBroken, photoLinkDead, photoWanted } from '../engine/photoSignals';
import { linkedInImageExpired } from '../engine/photos';
import { useNow } from '../lib/visibleClock';
import { StateCard } from './StateCard';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'dark' | 'secondary' | 'ghost' | 'danger' | 'glass' | 'subtle';
type ButtonSize = 'sm' | 'md' | 'lg';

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

/** A link to another page of Orbit that reads as a button: the main action when it is somewhere else (Settings). */
export function ButtonLink({
  to,
  variant = 'secondary',
  size = 'md',
  className,
  children,
  ...rest
}: {
  to: string;
  variant?: Variant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
  title?: string;
  'data-testid'?: string;
}) {
  return (
    <Link to={to} className={cx(buttonLook(variant, size), className)} {...rest}>
      {children}
    </Link>
  );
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

export function Card({
  className,
  children,
  padded = true,
  'data-testid': testId,
}: {
  className?: string;
  children: ReactNode;
  padded?: boolean;
  'data-testid'?: string;
}) {
  return (
    <div
      className={cx(
        'bg-canvas border border-line rounded-[var(--radius-card)] shadow-[var(--shadow-card)]',
        padded && 'p-4',
        className,
      )}
      data-card=""
      data-testid={testId}
    >
      {children}
    </div>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cx(
        'h-10 w-full rounded-[6px] border border-line bg-canvas px-3 text-[14px] placeholder:text-[#a59f97] focus:outline-none focus:ring-4 focus:ring-ink/[0.06] focus:border-[#8f8a83] transition-shadow',
        className,
      )}
      {...rest}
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
export { Select } from './Select';
/**
 * A field label. The label never shrinks: a long hint wraps under it instead of squeezing the label into a column.
 * Pass `htmlFor` so a click (and a screen reader) lands on the field; `required` / `optional` say so in words.
 */
export function Label({
  children,
  hint,
  htmlFor,
  required,
  optional,
}: {
  children: ReactNode;
  hint?: string;
  htmlFor?: string;
  required?: boolean;
  optional?: boolean;
}) {
  return (
    <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-ink shrink-0">
        {children}
        {required && <span className="ml-1 text-[12px] font-normal text-ink-3"> Required</span>}
        {optional && <span className="ml-1 text-[12px] font-normal text-ink-3"> Optional</span>}
      </label>
      {hint && <span className="text-[12px] text-ink-3 min-w-0">{hint}</span>}
    </div>
  );
}

export function Chip({
  children,
  tone = 'neutral',
  className,
  ...rest
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'good' | 'warn' | 'bad';
  className?: string;
} & Omit<React.HTMLAttributes<HTMLSpanElement>, 'className' | 'children'> & { 'data-testid'?: string }) {
  const tones = {
    neutral: 'bg-canvas text-ink-2 border-line',
    accent: 'bg-accent-soft text-accent border-[#d3e5dc]',
    good: 'bg-good-soft text-good border-[#cfe9d8]',
    warn: 'bg-warn-soft text-warn border-[#f3dfb8]',
    bad: 'bg-bad-soft text-bad border-[#f6cdc8]',
  }[tone];
  return (
    <span
      {...rest}
      className={cx(
        'inline-flex items-center gap-1 rounded-[4px] border px-1.5 h-[20px] text-[12px] font-medium leading-none whitespace-nowrap shrink-0',
        tones,
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * The colour behind a person's initials, one of 360 hues. White initials need 4.5:1 on it; the yellows and greens are
 * the brightest hues, and 36% lightness keeps even those at 4.6:1 (at 52% a green came to 2.8:1).
 */
export function avatarBackground(hue: number): string {
  return `hsl(${hue} 30% 36%)`;
}

/** The photo to show for someone, or undefined for none that works: what Avatar and Discover's large photos share. */
export function usePersonPhoto(
  id?: string,
  src?: string,
): { shown?: string; tries: number; onError: () => void } {
  // The person's own record is read for their photo: a card keeps the link it was given when it was made (a chat
  // answer, a search result), and LinkedIn's links expire, so a card's link can be old or missing while the record
  // already has a fresh one from the photo queue. The record's photo comes first; the given link is the fallback.
  // It comes from the shared rows in memory (db/rows.ts), so a list of a hundred faces reads nothing.
  const current = usePersonRow(id)?.photoUrl;
  // LinkedIn's photo links expire: one past its date is not even tried, and the photo queue fetches a fresh one
  // (engine/photoQueue, which hears who is on screen). A picture that fails to load is tried once more, then the
  // initials show and the queue hears of it; a new link from the queue starts over. A link that failed twice is
  // remembered for the visit: the next row or page that shows the same person does not ask for it two more times.
  const freshLink = (u?: string | null) => (u && !linkedInImageExpired(u) ? u : undefined);
  const usable = freshLink(current) ?? freshLink(src);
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

export function Avatar({
  name,
  src,
  id,
  size = 32,
  ring,
  shape = 'round',
  lazy,
}: {
  name: string;
  src?: string;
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
  const { shown, tries, onError } = usePersonPhoto(id, src);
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
        <span
          className={cx('absolute inset-[-2px] border-2', round)}
          style={{ borderColor: ring, ...(corner ? { borderRadius: corner.borderRadius + 2 } : {}) }}
        />
      )}
    </span>
  );
}

/** A LinkedIn profile, as LinkedIn's small blue mark: opens the profile in a new tab. */
/**
 * The round tick for picking someone (or a row): a hairline circle that fills with ink and a white check when picked,
 * with a dash for "some". A real checkbox underneath, so the keyboard, screen readers and tests treat it as one.
 */
export function PickCircle({
  checked,
  onChange,
  label,
  size = 20,
  mixed,
  className,
  testId = 'pick-person',
  onClick,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  size?: number;
  mixed?: boolean;
  className?: string;
  testId?: string;
  onClick?: (e: React.MouseEvent<HTMLInputElement>) => void;
}) {
  const on = checked || !!mixed;
  return (
    <span className={cx('relative inline-flex shrink-0', className)} style={{ width: size, height: size }}>
      <input
        type="checkbox"
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = !!mixed && !checked;
        }}
        onChange={(e) => onChange(e.target.checked)}
        onClick={onClick}
        aria-label={label}
        className="peer absolute inset-0 z-10 m-0 cursor-pointer appearance-none rounded-full opacity-0"
        data-testid={testId}
      />
      <span
        aria-hidden
        className={cx(
          'pointer-events-none flex h-full w-full items-center justify-center rounded-full border-[1.5px] transition-[background-color,border-color,transform,box-shadow] duration-150 ease-out',
          'peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40 peer-active:scale-90',
          on
            ? 'border-accent bg-accent text-canvas'
            : 'border-[#cfccc6] bg-canvas shadow-[inset_0_1px_1px_rgba(0,0,0,0.04)] peer-hover:border-ink-3',
        )}
      >
        {checked ? (
          <Check size={Math.round(size * 0.56)} strokeWidth={3} className="pop-in" />
        ) : mixed ? (
          <span className="h-[2px] w-[44%] rounded-full bg-current" />
        ) : null}
      </span>
    </span>
  );
}

export function LinkedInMark({ url, name, testId }: { url: string; name: string; testId?: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`${name} on LinkedIn`}
      title="Open on LinkedIn"
      onClick={(e) => e.stopPropagation()}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] hover:opacity-85"
      data-testid={testId}
    >
      {/* a drawn logo, not the letters "in" in a font: letters sit on a baseline and look off-centre in the square */}
      <LinkedInGlyph size={16} />
    </a>
  );
}

/** The channels a message can go out on, as the draft and the outbox name them. */
type MarkChannel = 'gmail' | 'linkedin';
const CHANNEL_SAID: Record<MarkChannel, string> = {
  gmail: 'Email',
  linkedin: 'LinkedIn message',
};
Object.setPrototypeOf(CHANNEL_SAID, null);

/**
 * A small sign of where a message goes: the Gmail logo for an email, the LinkedIn square for a LinkedIn message.
 * Quiet on purpose (it sits beside the recipient), and named for a screen
 * reader and on hover, so "Send to Jai" never leaves it open which inbox Jai will find it in.
 */
export function ChannelMark({
  channel,
  size = 15,
  className,
}: {
  /** a draft's channel; one with no inbox of its own ("clipboard") shows no sign */
  channel: MarkChannel | (string & {});
  size?: number;
  className?: string;
}) {
  const said = CHANNEL_SAID[channel as MarkChannel];
  if (!said) return null;
  return (
    <span
      role="img"
      aria-label={said}
      title={said}
      className={cx('inline-flex shrink-0 items-center justify-center text-ink-3', className)}
      data-testid="draft-channel"
      data-channel={channel}
    >
      {channel === 'gmail' ? <GmailLogo size={size} /> : <LinkedInGlyph size={size} />}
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

/**
 * Where Send sends it, on the button itself: the blue LinkedIn square for a LinkedIn message, the Gmail logo for an
 * email (ChannelMark is the same sign beside the person on the row). A picture only: the button's words name it.
 */
export function SendVia({ channel, size = 14 }: { channel: string; size?: number }) {
  if (channel !== 'linkedin' && channel !== 'gmail') return null;
  return (
    <span className="inline-flex shrink-0" data-testid="send-via" data-channel={channel}>
      {channel === 'linkedin' ? <LinkedInGlyph size={size} /> : <GmailLogo size={size} />}
    </span>
  );
}

/** Google's "G", drawn inline (no external image under the CSP). */
export function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden className="shrink-0">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

/**
 * The Gmail logo, at the size of LinkedInMark. `muted` greys it out: Orbit has no address for them yet.
 */
export function GmailLogo({ muted, size = 16 }: { muted?: boolean; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden
      className={cx('shrink-0', muted && 'grayscale opacity-40')}
    >
      <path fill="#4285F4" d="M3.6 19.5h2.7v-6.6L2.4 10v8.1c0 .77.63 1.4 1.2 1.4z" />
      <path fill="#34A853" d="M17.7 19.5h2.7c.57 0 1.2-.63 1.2-1.4V10l-3.9 2.9z" />
      <path fill="#FBBC04" d="M17.7 7.1v5.8l3.9-2.9V8.4c0-1.6-1.8-2.5-3.1-1.6z" />
      <path fill="#EA4335" d="M6.3 12.9V7.1L12 11.4l5.7-4.3v5.8L12 17.2z" />
      <path fill="#C5221F" d="M2.4 8.4V10l3.9 2.9V7.1l-.8-.6C4.2 5.9 2.4 6.8 2.4 8.4z" />
    </svg>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
  stack,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** wide actions (a row of chips): on a phone they take their own row under the title, so they never squeeze it */
  stack?: boolean;
}) {
  // the actions share the title's line; on a phone the subtitle then takes the full width under both, instead of
  // wrapping word by word in the narrow space the buttons leave
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 mb-6">
      <h1 className="min-w-0 text-[26px] sm:text-[30px] font-normal tracking-[-0.025em] leading-[1.1]">
        {title}
      </h1>
      {actions && (
        <div
          className={cx(
            'flex items-center gap-2 shrink-0',
            stack
              ? 'col-span-2 row-start-3 mt-3 sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:row-span-2 sm:mt-0'
              : 'col-start-2 row-start-1 sm:row-span-2',
          )}
        >
          {actions}
        </div>
      )}
      {subtitle && (
        <p
          className={cx(
            'col-span-2 sm:col-span-1 col-start-1 text-ink-3 mt-1.5 text-[14px] max-w-[62ch]',
            stack && !!actions && 'row-start-2',
          )}
        >
          {subtitle}
        </p>
      )}
    </div>
  );
}

export { type StateAction, StateCard, type StateSize, type StateTone } from './StateCard';

/**
 * An empty list, flat on the page: the shared state (`StateCard`, tone `empty`, size `page`) with the page's own
 * buttons. New code can use `StateCard` directly; this is the short form for "nothing here yet".
 */
export function EmptyState({
  title,
  body,
  action,
  icon,
  testId,
}: {
  title: string;
  body?: string;
  action?: ReactNode;
  icon?: LucideIcon;
  testId?: string;
}) {
  return (
    <StateCard
      tone="empty"
      size="page"
      icon={icon}
      title={title}
      body={body}
      actions={action}
      testId={testId}
    />
  );
}

/** A dead-end route (a merged person, an old link): say what happened and offer the way back. */
export function NotFound({
  title,
  body,
  to,
  linkLabel,
}: {
  title: string;
  body: string;
  to: string;
  linkLabel: string;
}) {
  return (
    <div className="py-10" data-testid="not-found">
      <StateCard
        tone="empty"
        size="page"
        icon={Compass}
        title={title}
        body={body}
        action={{ label: linkLabel, to }}
        secondary={to === '/' ? undefined : { label: 'Go home', to: '/' }}
      />
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cx(
        'inline-block w-4 h-4 border-2 border-line border-t-ink rounded-full animate-spin',
        className,
      )}
      role="status"
      aria-label="Loading"
    />
  );
}

/** A block standing in for something still loading: a soft light sweeping across it (styles: `.skeleton`). */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span className={cx('skeleton block', className)} style={style} aria-hidden />;
}

/**
 * What a list or a panel looks like while its data loads, so a moment of loading never reads as "nothing here". It
 * fades in after a beat (`.loading-in`): a read that answers at once shows no flash at all.
 */
function Loading({
  className,
  testId,
  children,
}: {
  className?: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className={cx('loading-in', className)}
      data-testid={testId ?? 'loading'}
    >
      {children}
    </div>
  );
}

// line lengths that look like real names and roles, in a fixed order so a list does not flicker between renders
const NAME_W = ['42%', '55%', '36%', '48%', '60%', '40%', '52%', '45%'];
const SUB_W = ['68%', '58%', '74%', '62%', '50%', '70%', '56%', '64%'];
const TEXT_W = ['100%', '94%', '97%', '89%'];

/** Rows of people, chats or messages still loading: an avatar and two lines each, fading toward the last. */
export function SkeletonRows({
  rows = 5,
  avatar = 36,
  divided,
  className,
  testId,
}: {
  rows?: number;
  /** avatar size in px; 0 for rows without one */
  avatar?: number;
  /** a hairline between rows, as in a list */
  divided?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <Loading className={cx(divided ? 'divide-y divide-line-2' : 'space-y-3.5', className)} testId={testId}>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className={cx('flex items-center gap-3', divided && 'py-3')}
          style={{ opacity: 1 - (i / rows) * 0.6 }}
        >
          {avatar > 0 && (
            <Skeleton className="rounded-full shrink-0" style={{ width: avatar, height: avatar }} />
          )}
          <div className="flex-1 min-w-0 space-y-2">
            <Skeleton className="h-3" style={{ width: NAME_W[i % NAME_W.length] }} />
            <Skeleton className="h-2.5" style={{ width: SUB_W[i % SUB_W.length] }} />
          </div>
        </div>
      ))}
    </Loading>
  );
}

/** Cards still loading (drafts, suggestions, panels): an avatar, a title, and a few lines of body each. */
export function SkeletonCards({
  count = 3,
  className,
  testId,
}: {
  count?: number;
  className?: string;
  testId?: string;
}) {
  return (
    <Loading className={cx('space-y-3', className)} testId={testId}>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="bg-canvas border border-line rounded-[var(--radius-card)] p-4"
          style={{ opacity: 1 - (i / count) * 0.5 }}
        >
          <div className="flex items-start gap-3">
            <Skeleton className="w-10 h-10 rounded-full shrink-0" />
            <div className="flex-1 min-w-0 space-y-2 pt-1">
              <Skeleton className="h-3" style={{ width: NAME_W[i % NAME_W.length] }} />
              <Skeleton className="h-2.5 w-4/5" />
            </div>
          </div>
          <div className="mt-4 space-y-1.5">
            <Skeleton className="h-2.5 w-full" />
            <Skeleton className="h-2.5 w-11/12" />
            <Skeleton className="h-2.5 w-3/5" />
          </div>
        </div>
      ))}
    </Loading>
  );
}

/** A paragraph or a few facts still loading. */
export function SkeletonText({
  lines = 3,
  className,
  testId,
}: {
  lines?: number;
  className?: string;
  testId?: string;
}) {
  return (
    <Loading className={cx('space-y-2', className)} testId={testId}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton
          key={i}
          className="h-2.5"
          style={{ width: i === lines - 1 ? '60%' : TEXT_W[i % TEXT_W.length] }}
        />
      ))}
    </Loading>
  );
}

/** Numbers still loading (a row of stats): a small label and a figure each. */
export function SkeletonStats({
  count = 3,
  className,
  testId,
}: {
  count?: number;
  className?: string;
  testId?: string;
}) {
  return (
    <Loading className={cx('grid gap-3', className)} testId={testId}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-2.5 w-1/2" />
          <Skeleton className="h-6 w-2/3" />
        </div>
      ))}
    </Loading>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  trailing,
  variant = 'pill',
  roomy,
}: {
  value: T;
  onChange: (v: T) => void;
  items: {
    value: T;
    label: string;
    count?: number;
    /** a dot after the word (line tabs) */
    mark?: ReactNode;
  }[];
  /** a control that sits at the end of the row, after the last tab (a round icon button) */
  trailing?: ReactNode;
  /** 'line': words on a hairline, the open one underlined (settings); 'pill' (default): filled buttons */
  variant?: 'pill' | 'line';
  /** line tabs as a page's main ones: larger words, more room */
  roomy?: boolean;
}) {
  if (variant === 'line')
    return (
      <div
        className={cx(
          'flex flex-wrap items-center border-b border-line-2',
          roomy ? 'mb-7 gap-x-3.5 @xl:gap-x-7' : 'mb-4 gap-x-5',
        )}
        role="tablist"
      >
        {items.map((it) => (
          <button
            key={it.value}
            role="tab"
            type="button"
            aria-selected={value === it.value}
            onClick={() => onChange(it.value)}
            className={cx(
              '-mb-px border-b-[1.5px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:text-ink',
              roomy ? 'h-11 text-[14px] @xl:text-[15px]' : 'h-9 text-[13px]',
              value === it.value
                ? 'border-ink text-ink font-medium'
                : 'border-transparent text-ink-3 hover:text-ink',
            )}
          >
            {it.label}
            {it.count !== undefined && (
              <span className="ml-1.5 text-[12px] tabular text-ink-3">{it.count}</span>
            )}
            {it.mark}
          </button>
        ))}
        {trailing}
      </div>
    );
  return (
    <div
      // tabs wrap on a narrow screen instead of hiding the last one off the edge; only the open one is filled, the
      // others are words, like the People page's view switch, so a row of tabs is not a row of boxes
      className="flex flex-wrap items-center gap-0.5 sm:gap-1 mb-4"
      role="tablist"
    >
      {items.map((it) => (
        <button
          key={it.value}
          role="tab"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={cx(
            'px-2 sm:px-3 h-8 rounded-full text-[12.5px] sm:text-[13px] transition-colors shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25',
            value === it.value
              ? 'bg-ink text-white font-medium'
              : 'text-ink-2 hover:text-ink hover:bg-canvas-2',
          )}
        >
          {it.label}
          {it.count !== undefined && (
            <span
              className={cx(
                'ml-1 sm:ml-1.5 text-[12px] tabular',
                // on a phone only the open tab shows its count, so the tabs keep to one row
                value === it.value ? 'text-white/70' : 'text-ink-3 hidden sm:inline',
              )}
            >
              {it.count}
            </span>
          )}
        </button>
      ))}
      {trailing}
    </div>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The dialogs open now, the newest last: only the one on top answers the keyboard. */
const openDialogs: object[] = [];

/**
 * Dialog keyboard behaviour: Escape closes, Tab stays inside, focus moves in on open and back out on close. A dialog
 * opened from another (a confirm over a side panel) takes the keys while it is up, so Escape closes it alone.
 */
export function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const me = {};
    openDialogs.push(me);
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const items = () => (node ? [...node.querySelectorAll<HTMLElement>(FOCUSABLE)] : []);
    // Prefer a field the dialog autofocuses (the palette input); otherwise the first control after the close button.
    const auto = node?.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
    (auto ?? items()[1] ?? items()[0] ?? node)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== me) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !node) return;
      // a popover the panel opened is drawn at the top of the page (so the panel's edges never clip it): Tab moves
      // inside it as usual
      if ((document.activeElement as HTMLElement | null)?.closest?.('[data-floating-layer]')) return;
      const list = items();
      if (!list.length) return e.preventDefault();
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !node.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !node.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      openDialogs.splice(openDialogs.indexOf(me), 1);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [open]);
  return ref;
}

/**
 * A panel on the right edge, over the page: the thing a click was about, opened in place instead of on another page.
 * Flat: one hairline on its edge, a dimmed page behind it. Full width on a phone. Escape, the close button and a
 * click on the dimmed page close it; focus goes to its title and returns to what opened it.
 */
export function Drawer({
  open,
  onClose,
  title,
  children,
  width = 520,
  footer,
  back,
  flush,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  width?: number;
  /** a quiet line pinned to the foot of the panel (a link to the full page) */
  footer?: ReactNode;
  /**
   * where closing goes back to ("Roles"): the header is then a Back button with that word, the way a full-height
   * sheet on a phone reads, and the title is kept for screen readers only
   */
  back?: string;
  /** the content brings its own padding (a pinned header or a bar at the foot runs edge to edge) */
  flush?: boolean;
  /** names the panel for tests: `x`, and its parts `x-title`, `x-close`, `x-backdrop` */
  testId?: string;
}) {
  const ref = useDialog(open, onClose);
  const titleId = useId();
  if (!open) return null;
  // drawn at the top of the page, like Modal: a page that animates in would pin a fixed layer to itself
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div
        className="absolute inset-0 bg-black/20"
        onClick={onClose}
        aria-hidden
        data-testid={testId && `${testId}-backdrop`}
      />
      <aside
        ref={ref}
        tabIndex={-1}
        className="absolute right-0 top-0 h-full flex flex-col bg-canvas border-l border-line panel-in focus:outline-none"
        style={{ width: `min(${width}px, 100vw)` }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        data-testid={testId}
      >
        {back ? (
          <div className="shrink-0 border-b border-line-2 px-2 h-12 flex items-center">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-9 items-center gap-0.5 rounded-md pl-1.5 pr-3 text-[14px] font-medium text-ink hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid={testId && `${testId}-close`}
            >
              <ChevronLeft size={18} aria-hidden />
              {back}
            </button>
            <h2
              id={titleId}
              tabIndex={-1}
              data-autofocus
              className="sr-only"
              data-testid={testId && `${testId}-title`}
            >
              {title}
            </h2>
          </div>
        ) : (
          <div className="shrink-0 border-b border-line pl-5 pr-3 h-14 flex items-center justify-between gap-3">
            {/* focus lands on the title, so a screen reader says what opened; Tab then walks the panel */}
            <h2
              id={titleId}
              tabIndex={-1}
              data-autofocus
              className="min-w-0 truncate text-[15px] font-medium focus:outline-none"
              data-testid={testId && `${testId}-title`}
            >
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="shrink-0 p-2 rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              aria-label="Close"
              data-testid={testId && `${testId}-close`}
            >
              <X size={16} />
            </button>
          </div>
        )}
        {/* its own container, so what is inside lays itself out for the panel's width, not the window's */}
        <div className={cx('@container flex-1 min-h-0 overflow-y-auto scroll-thin', !flush && 'p-5')}>
          {children}
        </div>
        {footer && (
          <div className="shrink-0 border-t border-line px-5 h-12 flex items-center text-[12.5px]">
            {footer}
          </div>
        )}
      </aside>
    </div>,
    document.body,
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  width = 520,
  keepOnBackdrop,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  width?: number;
  /** a tap outside does not close it (a form with something typed in): Cancel, the close button or Escape do */
  keepOnBackdrop?: boolean;
}) {
  const ref = useDialog(open, onClose);
  if (!open) return null;
  // drawn at the top of the page: inside a page that animates in (a transform), a fixed layer would be pinned to
  // that page instead of the window, so the dim and the dialog came out cut off and half off screen
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="fixed inset-0 bg-black/25" onClick={keepOnBackdrop ? undefined : onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        className="relative my-auto bg-canvas rounded-[8px] border border-line shadow-[0_24px_60px_rgba(0,0,0,0.12)] w-full max-h-[calc(100dvh-32px)] overflow-y-auto pop-in focus:outline-none"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
      >
        <div className="px-5 h-14 flex items-center justify-between border-b border-line">
          <div className="font-medium">{title}</div>
          <button onClick={onClose} className="p-1.5 rounded-md hover:bg-canvas-2" aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

interface ToastItem {
  id: number;
  text: string;
  action?: { label: string; onClick: () => void };
  /** a second button beside the first (Undo, then Open) */
  also?: { label: string; onClick: () => void };
  /** more buttons after those (a short list of choices, such as why a card was removed) */
  more?: { label: string; onClick: () => void }[];
  tone?: 'neutral' | 'good' | 'bad';
  /** something is being worked on: a spinner, and it stays up until it is dismissed or replaced */
  working?: boolean;
  ttl?: number;
  /** keep the toast when the page changes (it announces what the new page shows) */
  sticky?: boolean;
  /**
   * What the toast is about ("draft:abc", "warm-up:abc"). A newer toast about the same thing replaces the earlier one,
   * even one with an Undo button: two Undo buttons for one action are a question (audit PL-23).
   */
  about?: string;
  /** a countdown: the text is made again each second from the whole seconds left until `until` (a time in ms) */
  live?: { until: number; text: (secondsLeft: number) => string };
  at: number;
}

/** A toast's words; a countdown toast redraws each second so it agrees with the page's own line. */
function ToastText({ t }: { t: ToastItem }) {
  const now = useNow(1000, !!t.live);
  // announced once, when it appears (audit PL-25): the seconds are drawn for the eye and hidden from a screen reader,
  // which hears the sentence as it was when the toast came up; the "Sent" that follows is its own toast
  if (!t.live) return <>{t.text}</>;
  return (
    <>
      <span aria-hidden="true">{t.live.text(Math.max(0, Math.ceil((t.live.until - now) / 1000)))}</span>
      <span className="sr-only">{t.live.text(Math.max(0, Math.ceil((t.live.until - t.at) / 1000)))}</span>
    </>
  );
}
const ToastCtx = createContext<{
  push: (t: Omit<ToastItem, 'id' | 'at'>) => number;
  dismiss: (id: number) => void;
}>({ push: () => 0, dismiss: () => {} });
/** When the newest toast was raised (0: none yet). */
const ToastSeenCtx = createContext<() => number>(() => 0);
/**
 * A new toast replaces the plain ones before it instead of stacking over the page. A toast with a button (Undo, Open)
 * is different: it may be the only way back, so a later toast never removes it. Up to this many wait together.
 */
export const MAX_ACTION_TOASTS = 3;
/** The shortest an Undo stays: long enough to read it, find the button and press it. */
export const UNDO_MIN_MS = 10_000;
/** What a toast waits to be pressed or read before it goes by itself (ms). */
export function toastLife(t: Pick<ToastItem, 'working' | 'action' | 'ttl' | 'live'>): number {
  // a working toast stays until its work ends (with a minute's limit, so one can never be stuck on screen)
  if (t.working) return 60_000;
  // a countdown toast (a send that can still be undone) goes with its count: Undo is only there while it works
  if (t.live) return Math.max(1000, t.live.until - Date.now()) + 1500;
  // a toast with a button may stay longer, and never less than UNDO_MIN_MS
  if (t.action) return Math.max(t.ttl ?? UNDO_MIN_MS, UNDO_MIN_MS);
  // short, so it does not sit over the page
  return Math.min(t.ttl ?? 4000, 5000);
}
/** What is left to show after `next` is raised: the earlier plain toasts go, the earlier ones with a button stay. */
export function stackToasts(items: ToastItem[], next: ToastItem): ToastItem[] {
  // a toast about the same thing as the new one is the one it replaces, buttons or not
  const kept = next.about ? items.filter((x) => x.about !== next.about) : items;
  const stacked = [...kept.filter((x) => x.action), next];
  const withButton = stacked.filter((x) => x.action);
  const over = withButton.slice(0, Math.max(0, withButton.length - MAX_ACTION_TOASTS));
  return stacked.filter((x) => !over.includes(x));
}

/** The shortest a toast runs on once the pointer or focus leaves it (ms). */
const TOAST_AFTER_HOLD_MS = 3000;
/**
 * The time one toast has left. It starts once the toast is on screen and stops while a pointer is over it or focus is
 * inside it; once they leave it runs on for what was left, and for at least a moment. A hold can come before the
 * start: a toast raised where the pointer already rests (the Save button sat at the bottom right, where toasts
 * appear) is entered before its first effect has run. It then waits for the pointer to leave, instead of reading
 * "time already spent" from a start that has not happened (which once made the time minus 1.7 trillion
 * milliseconds, and the toast went at once).
 */
export class ToastTimer {
  private left: number;
  private since: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private held = { pointer: false, focus: false };
  constructor(
    life: number,
    private done: () => void,
  ) {
    this.left = life;
  }
  private get isHeld() {
    return this.held.pointer || this.held.focus;
  }
  /** The toast is on screen: the time runs, unless the pointer is already on it. */
  start() {
    if (!this.isHeld) this.run();
  }
  /** The toast is gone from the screen. */
  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.since = undefined;
  }
  hold(kind: 'pointer' | 'focus', on: boolean) {
    const was = this.isHeld;
    this.held[kind] = on;
    if (!was && this.isHeld) {
      // time spent so far only counts if the time had started
      if (this.since !== undefined) this.left = Math.max(0, this.left - (Date.now() - this.since));
      this.stop();
    } else if (was && !this.isHeld) {
      this.left = Math.max(this.left, TOAST_AFTER_HOLD_MS);
      this.run();
    }
  }
  private run() {
    clearTimeout(this.timer);
    this.since = Date.now();
    this.timer = setTimeout(this.done, this.left);
  }
}

/**
 * One toast on screen. It goes by itself after `toastLife`, but never while a pointer is over it or focus is inside
 * it: the time stops there and runs on, for at least a moment, once they leave.
 */
function ToastCard({ t, dismiss }: { t: ToastItem; dismiss: (id: number) => void }) {
  const clock = useRef<ToastTimer | undefined>(undefined);
  if (!clock.current) clock.current = new ToastTimer(toastLife(t), () => dismiss(t.id));
  useEffect(() => {
    const c = clock.current;
    c?.start();
    return () => c?.stop();
  }, []);
  const hold = (kind: 'pointer' | 'focus', on: boolean) => clock.current?.hold(kind, on);
  return (
    <div
      className="pointer-events-auto fade-up flex items-start gap-3 w-full md:w-[380px] max-w-full rounded-[14px] border border-line-2 bg-canvas pl-3.5 pr-2 py-3 shadow-[0_12px_32px_rgba(20,20,15,0.10),0_2px_6px_rgba(20,20,15,0.05)]"
      role="status"
      data-tone={t.tone ?? 'neutral'}
      onMouseEnter={() => hold('pointer', true)}
      onMouseLeave={() => hold('pointer', false)}
      onFocus={() => hold('focus', true)}
      onBlur={(e) => {
        // focus moving between the toast's own buttons is still focus inside it
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold('focus', false);
      }}
    >
      <span
        className={cx(
          'shrink-0 mt-px grid place-items-center size-[22px] rounded-full',
          t.tone === 'bad'
            ? 'bg-[#fbeaea] text-bad'
            : t.tone === 'good'
              ? 'bg-accent-soft text-accent'
              : 'bg-canvas-2 text-ink-2',
        )}
        aria-hidden
      >
        {t.working ? (
          <Working />
        ) : t.tone === 'bad' ? (
          <CircleAlert size={13} strokeWidth={2.25} />
        ) : t.tone === 'good' ? (
          <Check size={13} strokeWidth={2.5} />
        ) : (
          <Info size={13} strokeWidth={2.25} />
        )}
      </span>
      <div className="min-w-0 flex-1 pt-[2px]">
        <p className="text-[13.5px] leading-[1.45] text-ink">
          <ToastText t={t} />
        </p>
        {t.action && (
          <span className="mt-1.5 flex flex-wrap gap-x-4">
            {[t.action, ...(t.also ? [t.also] : []), ...(t.more ?? [])].map((a) => (
              <button
                key={a.label}
                type="button"
                className="text-[13px] font-medium text-accent hover:underline underline-offset-2"
                onClick={() => {
                  a.onClick();
                  dismiss(t.id);
                }}
              >
                {a.label}
              </button>
            ))}
          </span>
        )}
      </div>
      <button
        type="button"
        className="shrink-0 grid place-items-center size-7 -mt-0.5 rounded-full text-ink-3 hover:text-ink hover:bg-canvas-2"
        onClick={() => dismiss(t.id)}
        aria-label="Close message"
      >
        <X size={14} />
      </button>
    </div>
  );
}
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);
  const last = useRef(0);
  const { pathname } = useLocation();
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const push = useCallback((t: Omit<ToastItem, 'id' | 'at'>) => {
    const id = ++counter.current;
    last.current = Date.now();
    setItems((xs) => stackToasts(xs, { ...t, id, at: Date.now() }));
    return id;
  }, []);
  // A toast belongs to the page it was raised on. Moving to another page clears it, unless it was raised for that
  // move (just before it) or says what the new page holds.
  useEffect(() => {
    void pathname;
    setItems((xs) => xs.filter((x) => x.sticky || Date.now() - x.at < 1500));
  }, [pathname]);
  // a send that answered at once and was refused later says so here, on whatever page the student is on now
  const navigate = useNavigate();
  useEffect(
    () =>
      onLateNotice((n) =>
        push({
          text: n.text,
          tone: n.tone,
          ...(n.about ? { about: n.about } : {}),
          ttl: 12_000,
          sticky: n.tone === 'bad',
          ...(n.link ? { action: { label: n.link.label, onClick: () => navigate(n.link!.to) } } : {}),
          ...(n.action ? { action: { label: n.action.label, onClick: n.action.run } } : {}),
        }),
      ),
    [push, navigate],
  );
  const value = useMemo(() => ({ push, dismiss }), [push, dismiss]);
  const lastAt = useCallback(() => last.current, []);
  return (
    <ToastCtx.Provider value={value}>
      <ToastSeenCtx.Provider value={lastAt}>{children}</ToastSeenCtx.Provider>
      <div
        // on a phone the toast sits under the top bar, clear of the cards' buttons and the bottom tabs; on a laptop it
        // sits in the bottom right corner, off the main column where the cards and their buttons are
        className="fixed top-14 md:top-auto md:bottom-4 inset-x-4 md:inset-x-auto md:right-4 z-[60] flex flex-col gap-2 items-center md:items-end pointer-events-none"
        aria-live="polite"
        data-testid="toasts"
      >
        {items.map((t) => (
          <ToastCard key={t.id} t={t} dismiss={dismiss} />
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export function useToast() {
  return useContext(ToastCtx);
}
/**
 * Reads when the newest toast went up. A panel that closes itself once its work is done uses it to tell whether the
 * page already said what happened, so it does not say it a second time.
 */
export function useLastToastAt() {
  return useContext(ToastSeenCtx);
}

/** How long an action runs before a toast says it is under way: a shorter one is over before the line could be read. */
const WORKING_AFTER_MS = 250;

/**
 * For a click that takes a while (Claude writing a draft, a server call): `isBusy(key)` turns true for that action at
 * once, so its own button can show a spinner and take no second click; a working toast ("Writing to Priya…") says what
 * is going on when it takes more than a moment; a failure says so in a red toast instead of the click seeming to do
 * nothing. The action's own toast (Undo, Open) replaces the working one when it lands.
 *
 * Every key has a busy state of its own: a second press of the same button is ignored while the first runs, a press of
 * another button runs beside it. `busy` is the key pressed last that is still running, for a page with one such button.
 */
export function useWorking(): WorkingState {
  const toast = useToast();
  const [keys, setKeys] = useState<readonly string[]>([]);
  // the truth between two renders: two presses in one frame must see each other
  const running = useRef(new Set<string>());
  const run = useCallback(
    async <T,>(key: string, label: string, fn: () => Promise<T>): Promise<T | undefined> => {
      if (running.current.has(key)) return undefined;
      running.current.add(key);
      setKeys([...running.current]);
      // most actions are over before a line about them could be read: it shows only for one that really takes a while
      let id: number | undefined;
      const slow = setTimeout(() => {
        id = toast.push({ text: label, working: true, sticky: true });
      }, WORKING_AFTER_MS);
      const settled = () => {
        clearTimeout(slow);
        if (id !== undefined) toast.dismiss(id);
      };
      try {
        return await fn();
      } catch (e) {
        settled();
        toast.push({ text: whyFailed(e), tone: 'bad' });
        return undefined;
      } finally {
        settled();
        running.current.delete(key);
        setKeys([...running.current]);
      }
    },
    [toast],
  );
  const isBusy = useCallback((key: string) => keys.includes(key), [keys]);
  return { busy: keys[keys.length - 1], isBusy, run };
}

export interface WorkingState {
  /** the key pressed last that is still running */
  busy: string | undefined;
  /** this key is running */
  isBusy: (key: string) => boolean;
  run: <T>(key: string, label: string, fn: () => Promise<T>) => Promise<T | undefined>;
}

/** The modifier key a shortcut uses on this computer: the Command key on a Mac, Ctrl elsewhere. */
export function modKeyLabel(): string {
  const p =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    '';
  return /mac|iphone|ipad/i.test(p) ? '⌘' : 'Ctrl';
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded border border-line bg-canvas-2 text-[11px] text-ink-3 font-medium">
      {children}
    </kbd>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <div className="label-mono">{label}</div>
      <div className="text-[26px] font-normal tracking-[-0.02em] tabular leading-tight mt-1">{value}</div>
      {hint && <div className="text-[12px] text-ink-3 mt-0.5">{hint}</div>}
    </div>
  );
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

/**
 * The kinds of work a student can aim for: the common ones as chips, and any other they type ("Policy", "Biotech
 * research"), kept as typed. A typed name that is one of the common ones turns that chip on instead.
 */
export function FunctionPicker({
  value,
  onChange,
  testIdPrefix = 'fn',
  variant = 'square',
}: {
  value: string[];
  onChange: (next: string[]) => void;
  testIdPrefix?: string;
  /** pills (onboarding) or squarer chips (Settings) */
  variant?: 'pill' | 'square';
}) {
  const extra = value.filter((v) => !FUNCTION_LABELS[v]);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const chip =
    variant === 'pill'
      ? 'h-9 px-3.5 rounded-full text-[14px] border focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/15'
      : 'h-9 px-3.5 rounded-[6px] border text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25';
  const off =
    variant === 'pill'
      ? 'bg-white border-line text-ink-2 hover:text-ink hover:border-[#d4d2ce]'
      : 'bg-canvas border-line text-ink-2 hover:bg-canvas-2 hover:text-ink';
  const commit = () => {
    const t = text.trim().replace(/\s+/g, ' ').slice(0, 60);
    setText('');
    setAdding(false);
    if (!t) return;
    const code = Object.entries(FUNCTION_LABELS).find(([, l]) => l.toLowerCase() === t.toLowerCase())?.[0];
    const key = code ?? (extra.find((x) => x.toLowerCase() === t.toLowerCase()) || t);
    if (!value.includes(key)) onChange([...value, key]);
  };
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Kind of work">
      {[...Object.entries(FUNCTION_LABELS), ...extra.map((x) => [x, x] as const)].map(([k, l]) => {
        const on = value.includes(k);
        return (
          <button
            key={k}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== k) : [...value, k])}
            className={cx(chip, 'transition-colors', on ? 'bg-ink text-white border-ink' : off)}
            data-testid={`${testIdPrefix}-${k}`}
          >
            {l}
          </button>
        );
      })}
      {adding ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: opened by the student's own click on "Add your own"
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              setText('');
              setAdding(false);
            }
          }}
          onBlur={commit}
          placeholder="Type a kind of work"
          aria-label="Add your own kind of work"
          className={cx(chip, 'w-52 bg-white border-ink/40 text-ink outline-none placeholder:text-ink-3')}
          data-testid={`${testIdPrefix}-own-input`}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={cx(
            chip,
            'border-dashed bg-transparent border-line text-ink-3 hover:text-ink hover:border-[#d4d2ce]',
          )}
          data-testid={`${testIdPrefix}-own`}
        >
          + Add your own
        </button>
      )}
    </div>
  );
}

/**
 * An on/off switch, the way most apps show a setting or a connection: the track fills when it is on. It is a button
 * with role switch, so keyboards and screen readers treat it as one.
 */
export function Switch({
  checked,
  onChange,
  disabled,
  label,
  busy,
  className,
  ...rest
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** what it turns on or off, for screen readers ("Google") */
  label: string;
  /** working: the knob pulses and clicks wait */
  busy?: boolean;
  className?: string;
} & { 'data-testid'?: string; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full border transition-colors duration-200',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed',
        // off is a mid grey, not the page's own hairline colour, so an off switch still reads as a control
        checked ? 'bg-accent border-accent' : 'bg-[#d9d6d0] border-[#d9d6d0]',
        disabled && !busy && 'opacity-50',
        className,
      )}
      {...rest}
    >
      <span
        className={cx(
          'inline-block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-transform duration-200',
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]',
          busy && 'animate-pulse',
        )}
      />
    </button>
  );
}
