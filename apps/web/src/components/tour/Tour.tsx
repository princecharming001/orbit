/**
 * The guided tour: a welcome card, then one stop per tab with the tab lit up and a short card beside it, then the
 * path every person takes through Orbit. Shown once, after setup, and again whenever the student asks (the account
 * menu, search, Settings). Modelled on the tours students already know: a dimmed page with one thing lit (beehiiv,
 * Zoho), small cards with "3 of 11" and Back and Next (Front, Jasper), a welcome with a plain way out (Pinterest),
 * and the arrow keys.
 *
 * Skipping or finishing is remembered per student in this browser (kv `tour:<userId>`), so it never comes back by
 * itself. A browser driven by tests only gets it when the test asks (`__ORBIT_TOUR__`), as the other first-run
 * prompts do.
 */
import {
  ArrowRight,
  Briefcase,
  CalendarClock,
  Check,
  Compass,
  Inbox,
  Map as MapIcon,
  MessageSquare,
  PenLine,
  Search,
  Settings,
  Sparkles,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { db } from '../../db/schema';
import { DEMO_USER_ID } from '../../engine/demo';
import { useFeature } from '../../engine/features';
import { friendsAvailable } from '../../engine/friends';
import { useSession } from '../../state/session';
import { Button, cx, useToast } from '../../ui';
import { Logo } from '../Logo';
import { heldBack } from './automated';
import { type Box, PROCESS, placeCard, type Side, type TourIcon, type TourStep, tourSteps } from './steps';

const ICONS: Record<TourIcon, typeof Users> = {
  sparkles: Sparkles,
  chat: MessageSquare,
  search: Search,
  people: Users,
  friends: UserPlus,
  drafts: Inbox,
  conversations: CalendarClock,
  map: MapIcon,
  discover: Compass,
  roles: Briefcase,
  settings: Settings,
};

const tourKey = (userId: string) => `tour:${userId}`;
const EVENT = 'orbit:tour';
/** a little room round the lit item, so its edge is not cut tight */
const PAD = 5;
const CARD_WIDTH = 328;

/** Opens the tour from the start: the account menu, search and Settings call this. */
export function startTour(): void {
  window.dispatchEvent(new Event(EVENT));
}

/** Whether this student has already been through it or put it away. */
export async function tourSeen(userId: string): Promise<boolean> {
  return !!(await db.kv.get(tourKey(userId)).catch(() => undefined));
}

/** The first visible item for a stop: a sidebar item or phone tab marked `data-tour`, or a part of the page by selector. */
function litItem(anchor: string): Box | null {
  const found = document.querySelectorAll<HTMLElement>(
    anchor.startsWith('[') ? anchor : `[data-tour="${anchor}"]`,
  );
  for (const el of found) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  return null;
}

const same = (a: Box | null, b: Box | null) =>
  a === b ||
  (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

export function TourHost({ shortcut }: { shortcut: string }) {
  const { user, userId } = useSession();
  const nav = useNavigate();
  const here = useLocation();
  const toast = useToast();
  const roles = useFeature('roles', userId);
  const account = friendsAvailable(user ?? undefined);
  const steps = useMemo(() => tourSteps({ account, roles, shortcut }), [account, roles, shortcut]);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [lit, setLit] = useState<Box | null>(null);
  const [size, setSize] = useState({ width: CARD_WIDTH, height: 220 });
  const cardRef = useRef<HTMLDivElement>(null);
  const startedAt = useRef('/');
  const pathRef = useRef(here.pathname + here.search);
  pathRef.current = here.pathname + here.search;
  const titleId = useId();
  const step = steps[Math.min(at, steps.length - 1)]!;

  const begin = useCallback(() => {
    startedAt.current = pathRef.current;
    setAt(0);
    setOpen(true);
  }, []);

  // replay, from wherever the student asks for it
  useEffect(() => {
    window.addEventListener(EVENT, begin);
    return () => window.removeEventListener(EVENT, begin);
  }, [begin]);

  // the first time: once setup is done and the page has settled, and never over another card (the morning summary)
  useEffect(() => {
    if (!user?.onboardingCompletedAt || user.id === DEMO_USER_ID || open) return;
    if (heldBack()) return;
    let stop = false;
    const check = async () => {
      if (stop || document.hidden) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (await tourSeen(user.id)) {
        stop = true;
        return;
      }
      if (!stop) {
        stop = true;
        begin();
      }
    };
    const first = setTimeout(() => void check(), 1800);
    const again = setInterval(() => void check(), 4000);
    return () => {
      stop = true;
      clearTimeout(first);
      clearInterval(again);
    };
  }, [user?.id, user?.onboardingCompletedAt, open, begin]);

  // each stop opens its page behind the card
  useEffect(() => {
    if (!open || !step.route) return;
    if (pathRef.current.split('?')[0] !== step.route) nav(step.route);
  }, [open, at]);

  const measure = useCallback(() => {
    const next = open && step.anchor ? litItem(step.anchor) : null;
    setLit((prev) => (same(prev, next) ? prev : next));
    const card = cardRef.current;
    if (card && (card.offsetWidth !== size.width || card.offsetHeight !== size.height))
      setSize({ width: card.offsetWidth, height: card.offsetHeight });
  }, [open, step.anchor, size.width, size.height]);

  // the sidebar can still be sliding open, a page can move things: measure again shortly, and on resize
  useLayoutEffect(() => {
    measure();
    if (!open) return;
    const t = setInterval(measure, 250);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      clearInterval(t);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);

  const close = useCallback(
    (how: 'done' | 'skipped') => {
      setOpen(false);
      if (user) void db.kv.put({ key: tourKey(user.id), value: { at: new Date().toISOString(), how } });
      // back to the page the student was on, so the tour leaves nothing behind
      const back = startedAt.current;
      if (pathRef.current !== back) nav(back);
      toast.push({
        text:
          how === 'done'
            ? 'That is the tour. You can take it again from the account menu.'
            : 'No problem. You can take the tour any time from the account menu or search.',
      });
    },
    [user, nav, toast],
  );
  const last = at >= steps.length - 1;
  const next = useCallback(() => (last ? close('done') : setAt((n) => n + 1)), [last, close]);
  const back = useCallback(() => setAt((n) => Math.max(0, n - 1)), []);

  // the arrow keys move, Escape puts it away; Tab stays inside the card
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close('skipped');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        back();
      } else if (e.key === 'Tab' && cardRef.current) {
        const items = [...cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled])')];
        if (!items.length) return;
        const first = items[0]!;
        const lastItem = items[items.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === cardRef.current)) {
          e.preventDefault();
          lastItem.focus();
        } else if (!e.shiftKey && active === lastItem) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, next, back, close]);

  // focus moves to the card at each stop, so a screen reader reads it and the keyboard starts there
  useEffect(() => {
    if (open) cardRef.current?.focus({ preventScroll: true });
  }, [open, at]);

  // the page behind it does not scroll while the tour is up
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open || !user) return null;

  const centered = step.kind !== undefined || !lit;
  const prefer: Side = window.innerWidth < 768 ? 'top' : 'right';
  const place =
    !centered && lit
      ? placeCard(lit, size, { width: window.innerWidth, height: window.innerHeight }, prefer)
      : null;
  const Icon = ICONS[step.icon];

  return createPortal(
    <div className={cx('fixed inset-0 z-[80]', centered && 'grid place-items-center p-3')} data-testid="tour">
      {/* catches the clicks the dim covers, so nothing behind the tour is pressed by accident */}
      <div className="absolute inset-0" aria-hidden />
      {lit && !centered ? (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-[14px] shadow-[0_0_0_100vmax_rgba(8,14,11,0.5)] ring-1 ring-white/80 transition-[left,top,width,height] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          style={{
            left: lit.left - PAD,
            top: lit.top - PAD,
            width: lit.width + PAD * 2,
            height: lit.height + PAD * 2,
          }}
          data-testid="tour-spot"
        >
          <span className="tour-halo absolute inset-0 rounded-[14px]" />
        </div>
      ) : (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[rgba(8,14,11,0.5)] backdrop-blur-[3px]"
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="tour-card"
        data-step={step.id}
        className={cx(
          'pop-in rounded-[20px] bg-canvas text-ink shadow-[0_0_0_1px_rgba(10,10,10,0.05),0_2px_6px_rgba(10,10,10,0.06),0_28px_70px_-14px_rgba(8,14,11,0.42)] outline-none',
          centered
            ? 'relative'
            : 'absolute transition-[left,top] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none',
        )}
        style={{
          width: centered
            ? step.kind === 'process'
              ? 460
              : step.kind === 'welcome'
                ? 440
                : CARD_WIDTH
            : CARD_WIDTH,
          maxWidth: 'calc(100vw - 24px)',
          ...(place ? { left: place.left, top: place.top } : {}),
        }}
      >
        {place && <Nub side={place.side} at={place.nub} />}
        {step.kind === 'welcome' ? (
          <Welcome step={step} titleId={titleId} onStart={next} onSkip={() => close('skipped')} />
        ) : (
          <div key={step.id} className={cx('tour-swap', step.kind === 'process' ? 'p-7' : 'p-6')}>
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-accent text-white">
                  <Icon size={16} strokeWidth={1.9} aria-hidden />
                </span>
                <span className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-ink-3">
                  {step.eyebrow}
                </span>
              </span>
              <button
                type="button"
                onClick={() => close('skipped')}
                className="-mr-1.5 inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:h-11 max-sm:w-11"
                aria-label="Skip the tour"
                data-testid="tour-skip"
              >
                <X size={15} aria-hidden />
              </button>
            </div>
            <h2
              id={titleId}
              className={cx(
                'mt-5 font-semibold leading-[1.2] tracking-[-0.02em]',
                step.kind === 'process' ? 'text-[22px]' : 'text-[19px]',
              )}
            >
              {step.title}
            </h2>
            <p className="mt-2 text-[14px] leading-[1.6] text-ink-2">{step.body}</p>
            {step.kind === 'process' && <Process />}
            {at === 1 && (
              <p className="mt-4 hidden items-center gap-1.5 text-[12px] [@media(hover:hover)]:flex text-ink-3">
                Use <kbd className="rounded-md border border-line bg-canvas-2 px-1.5 font-sans">←</kbd>
                <kbd className="rounded-md border border-line bg-canvas-2 px-1.5 font-sans">→</kbd> to move
                around
              </p>
            )}
            <div className="mt-6 flex items-center justify-between gap-3">
              <Steps at={at} total={steps.length} />
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={back}
                  data-testid="tour-back"
                  className="rounded-full"
                >
                  Back
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={next}
                  data-testid="tour-next"
                  className="rounded-full px-4"
                >
                  {last ? (
                    'Finish'
                  ) : (
                    <>
                      Next <ArrowRight size={14} aria-hidden />
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Where you are: a small ring that fills as you go, with a dot riding its edge like a planet, and the count beside it. */
export function Steps({ at, total }: { at: number; total: number }) {
  const R = 11;
  const C = 2 * Math.PI * R;
  const done = Math.min(1, (at + 1) / Math.max(total, 1));
  return (
    <span className="flex min-w-0 items-center gap-2.5" data-testid="tour-count">
      <span className="sr-only">
        {at + 1} of {total}
      </span>
      <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden>
        <title>Progress</title>
        <circle cx="14" cy="14" r={R} fill="none" strokeWidth="2" className="stroke-line" />
        <circle
          cx="14"
          cy="14"
          r={R}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          className="stroke-accent transition-[stroke-dasharray] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          strokeDasharray={`${C * done} ${C}`}
          transform="rotate(-90 14 14)"
        />
        <g
          className="transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          style={{ transform: `rotate(${done * 360}deg)`, transformOrigin: '14px 14px' }}
        >
          <circle cx="14" cy="3" r="3.2" className="fill-canvas" />
          <circle cx="14" cy="3" r="2.2" className="fill-accent" />
        </g>
      </svg>
      <span aria-hidden className="font-mono text-[11px] tabular-nums tracking-[0.04em] text-ink-3">
        <span className="font-medium text-ink">{at + 1}</span> / {total}
      </span>
    </span>
  );
}

/** The little pointer on the card's edge that faces the lit item. */
function Nub({ side, at }: { side: Side; at: number }) {
  const pos: Record<Side, CSSProperties> = {
    right: { left: -6, top: at - 6, borderWidth: '0 0 1px 1px' },
    left: { right: -6, top: at - 6, borderWidth: '1px 1px 0 0' },
    bottom: { top: -6, left: at - 6, borderWidth: '1px 0 0 1px' },
    top: { bottom: -6, left: at - 6, borderWidth: '0 1px 1px 0' },
  };
  return (
    <span
      aria-hidden
      className="absolute h-3 w-3 rotate-45 rounded-[2px] border-black/[0.06] bg-canvas"
      style={{ ...pos[side], borderStyle: 'solid' }}
    />
  );
}

/** The welcome: what Orbit does in three lines, and a plain way out. */
function Welcome({
  step,
  titleId,
  onStart,
  onSkip,
}: {
  step: TourStep;
  titleId: string;
  onStart: () => void;
  onSkip: () => void;
}) {
  const rows = [
    { icon: Users, text: 'Finds the people worth talking to' },
    { icon: PenLine, text: 'Writes each message in your voice' },
    { icon: Check, text: 'Keeps every reply and call in one place' },
  ];
  return (
    <div className="tour-swap">
      {/* three rings and three dots going round the mark: a quiet nod to the name */}
      <div className="relative h-[132px] overflow-hidden rounded-t-[20px] bg-[radial-gradient(ellipse_at_50%_55%,var(--color-accent-soft),transparent_70%)]">
        <svg viewBox="0 0 200 124" className="h-full w-full" aria-hidden>
          <title>Orbit</title>
          <g fill="none" stroke="currentColor" className="text-accent" strokeWidth="0.8">
            <circle cx="100" cy="62" r="26" opacity="0.35" />
            <circle cx="100" cy="62" r="44" opacity="0.22" />
            <circle cx="100" cy="62" r="62" opacity="0.12" />
          </g>
          <g className="tour-orbit text-accent" fill="currentColor">
            <circle cx="100" cy="36" r="3" />
            <circle cx="144" cy="62" r="2.2" opacity="0.6" />
          </g>
          <g className="tour-orbit-slow text-accent" fill="currentColor">
            <circle cx="38" cy="62" r="2.6" opacity="0.5" />
            <circle cx="100" cy="124" r="2" opacity="0.35" />
          </g>
        </svg>
        <span className="absolute left-1/2 top-1/2 grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-canvas shadow-[0_0_0_1px_rgba(10,10,10,0.06),0_6px_18px_-4px_rgba(15,61,46,0.35)]">
          <Logo size={24} />
        </span>
      </div>
      <div className="px-7 pb-7 pt-5">
        <h2 id={titleId} className="text-[24px] font-semibold leading-tight tracking-[-0.025em]">
          {step.title}
        </h2>
        <p className="mt-2 text-[14px] leading-[1.6] text-ink-2">{step.body}</p>
        <ul className="mt-5 space-y-2.5">
          {rows.map(({ icon: RowIcon, text }) => (
            <li key={text} className="flex items-center gap-3 text-[13.5px] text-ink">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
                <RowIcon size={13} strokeWidth={2} aria-hidden />
              </span>
              {text}
            </li>
          ))}
        </ul>
        <div className="mt-7 flex items-center justify-between gap-3">
          <Button variant="ghost" onClick={onSkip} data-testid="tour-later" className="rounded-full">
            Maybe later
          </Button>
          <Button variant="primary" onClick={onStart} data-testid="tour-start" className="rounded-full px-5">
            Show me around <ArrowRight size={15} aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The path every person takes: four numbered steps joined by a line. */
function Process() {
  return (
    <ol className="mt-5 space-y-0" data-testid="tour-process">
      {PROCESS.map((p, n) => (
        <li key={p.title} className="relative flex gap-3.5 pb-4 last:pb-0">
          {n < PROCESS.length - 1 && (
            <span aria-hidden className="absolute left-[13px] top-7 bottom-0 w-px bg-line" />
          )}
          <span className="relative z-[1] grid h-[27px] w-[27px] shrink-0 place-items-center rounded-full bg-accent-soft font-mono text-[12px] font-medium tabular text-accent">
            {n + 1}
          </span>
          <div className="min-w-0 pt-0.5">
            <div className="text-[14px] font-medium leading-snug">{p.title}</div>
            <p className="text-[13px] leading-[1.5] text-ink-3">{p.body}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
