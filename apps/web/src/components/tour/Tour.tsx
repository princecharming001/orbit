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

/** The first visible item marked for a stop (the sidebar and the phone's tab bar both carry the marks). */
function litItem(anchor: string): Box | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${anchor}"]`)) {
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
  const progress = ((at + 1) / steps.length) * 100;

  return createPortal(
    <div className={cx('fixed inset-0 z-[80]', centered && 'grid place-items-center p-3')} data-testid="tour">
      {/* catches the clicks the dim covers, so nothing behind the tour is pressed by accident */}
      <div className="absolute inset-0" aria-hidden />
      {lit && !centered ? (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-[12px] shadow-[0_0_0_100vmax_rgba(10,10,10,0.46)] ring-2 ring-white/90 transition-[left,top,width,height] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          style={{
            left: lit.left - PAD,
            top: lit.top - PAD,
            width: lit.width + PAD * 2,
            height: lit.height + PAD * 2,
          }}
          data-testid="tour-spot"
        />
      ) : (
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[rgba(10,10,10,0.46)]" />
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
          'pop-in rounded-[16px] border border-line bg-canvas text-ink shadow-[0_16px_48px_rgba(10,10,10,0.18)] outline-none',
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
        {/* progress, as a hairline along the top: how far through without a row of dots */}
        <div
          className="absolute left-0 top-0 h-[3px] w-full overflow-hidden rounded-t-[16px] bg-line-2"
          aria-hidden
        >
          <div
            className="h-full bg-accent transition-[width] duration-300 ease-out motion-reduce:transition-none"
            style={{ width: `${progress}%` }}
          />
        </div>
        {place && <Nub side={place.side} at={place.nub} />}
        {step.kind === 'welcome' ? (
          <Welcome step={step} titleId={titleId} onStart={next} onSkip={() => close('skipped')} />
        ) : (
          <div className={step.kind === 'process' ? 'p-6 pt-7' : 'p-5 pt-6'}>
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 text-[12px] font-medium text-accent">
                <Icon size={13} strokeWidth={2} aria-hidden />
                {step.eyebrow}
              </span>
              <button
                type="button"
                onClick={() => close('skipped')}
                className="-mr-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:h-11 max-sm:w-11"
                aria-label="Skip the tour"
                data-testid="tour-skip"
              >
                <X size={15} aria-hidden />
              </button>
            </div>
            <h2
              id={titleId}
              className={cx(
                'mt-3 font-semibold leading-snug tracking-[-0.01em]',
                step.kind === 'process' ? 'text-[19px]' : 'text-[16px]',
              )}
            >
              {step.title}
            </h2>
            <p className="mt-1.5 text-[13.5px] leading-[1.55] text-ink-2">{step.body}</p>
            {step.kind === 'process' && <Process />}
            {at === 1 && (
              <p className="mt-3 hidden items-center gap-1.5 text-[12px] [@media(hover:hover)]:flex text-ink-3">
                Use <kbd className="rounded border border-line px-1.5 font-sans">←</kbd>
                <kbd className="rounded border border-line px-1.5 font-sans">→</kbd> to move around
              </p>
            )}
            <div className="mt-5 flex items-center justify-between gap-3">
              <span className="tabular text-[12px] text-ink-3" data-testid="tour-count">
                {at + 1} of {steps.length}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={back} data-testid="tour-back">
                  Back
                </Button>
                <Button size="sm" variant="primary" onClick={next} data-testid="tour-next">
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
      className="absolute h-3 w-3 rotate-45 border-line bg-canvas"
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
    <div className="p-7 pt-8">
      <span className="grid h-12 w-12 place-items-center rounded-[14px] bg-accent-soft">
        <Logo size={28} />
      </span>
      <h2 id={titleId} className="mt-5 text-[23px] font-semibold leading-tight tracking-[-0.02em]">
        {step.title}
      </h2>
      <p className="mt-2 text-[14px] leading-[1.6] text-ink-2">{step.body}</p>
      <ul className="mt-5 space-y-2.5">
        {rows.map(({ icon: RowIcon, text }) => (
          <li key={text} className="flex items-center gap-3 text-[13.5px] text-ink">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-canvas-2 text-ink-2">
              <RowIcon size={15} strokeWidth={1.9} aria-hidden />
            </span>
            {text}
          </li>
        ))}
      </ul>
      <div className="mt-7 flex items-center justify-between gap-3">
        <Button variant="ghost" onClick={onSkip} data-testid="tour-later">
          Maybe later
        </Button>
        <Button variant="primary" onClick={onStart} data-testid="tour-start">
          Show me around <ArrowRight size={15} aria-hidden />
        </Button>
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
          <span className="relative z-[1] grid h-[27px] w-[27px] shrink-0 place-items-center rounded-full border border-line bg-canvas text-[12px] font-semibold tabular text-accent">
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
