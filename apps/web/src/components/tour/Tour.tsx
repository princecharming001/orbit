/**
 * The guided tour: a welcome card, then one stop per tab with the tab lit up and a short card beside it, then the
 * path every person takes through Orbit. Shown once, after setup, and again whenever the student asks (the account
 * menu, search, Settings). Modelled on the tours students already know: a dimmed page with one thing lit (beehiiv,
 * Zoho), small quiet cards with a section name, "3 of 11", Back and Next (Front, Jasper), a welcome that shows the
 * product itself (Pitch) with a plain way out, and the arrow keys.
 *
 * Skipping or finishing is remembered per student in this browser (kv `tour:<userId>`), so it never comes back by
 * itself. A browser driven by tests only gets it when the test asks (`__ORBIT_TOUR__`), as the other first-run
 * prompts do.
 */
import {
  ArrowRight,
  Briefcase,
  CalendarCheck,
  ChatCircle,
  ChatsCircle,
  Compass,
  GearSix,
  HandWaving,
  MagnifyingGlass,
  MapTrifold,
  NotePencil,
  Path,
  type Icon as PhosphorIcon,
  Planet,
  Tray,
  UserPlus,
  UsersThree,
  X,
} from '@phosphor-icons/react';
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
import { heldBack } from './automated';
import { type Box, PROCESS, placeCard, type Side, type TourIcon, type TourStep, tourSteps } from './steps';
import { WelcomeScene } from './WelcomeScene';

const ICONS: Record<TourIcon, PhosphorIcon> = {
  sparkles: Planet,
  chat: ChatCircle,
  search: MagnifyingGlass,
  people: UsersThree,
  friends: UserPlus,
  drafts: Tray,
  conversations: CalendarCheck,
  map: MapTrifold,
  discover: Compass,
  roles: Briefcase,
  settings: GearSix,
};

const tourKey = (userId: string) => `tour:${userId}`;
const EVENT = 'orbit:tour';
/** a little room round the lit item, so its edge is not cut tight */
const PAD = 5;
const CARD_WIDTH = 336;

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
          className="pointer-events-none absolute rounded-[13px] shadow-[0_0_0_100vmax_rgba(12,20,16,0.42)] ring-[1.5px] ring-white/90 transition-[left,top,width,height] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          style={{
            left: lit.left - PAD,
            top: lit.top - PAD,
            width: lit.width + PAD * 2,
            height: lit.height + PAD * 2,
          }}
          data-testid="tour-spot"
        >
          <span className="tour-halo absolute inset-0 rounded-[13px]" />
        </div>
      ) : (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[rgba(12,20,16,0.42)] backdrop-blur-[2px]"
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
          'pop-in bg-canvas text-ink shadow-[0_0_0_1px_rgba(10,10,10,0.05),0_4px_12px_rgba(10,10,10,0.05),0_24px_60px_-16px_rgba(12,20,16,0.38)] outline-none',
          step.kind ? 'rounded-[22px]' : 'rounded-[18px]',
          centered
            ? 'relative'
            : 'absolute transition-[left,top] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none',
        )}
        style={{
          width: centered
            ? step.kind === 'process'
              ? 456
              : step.kind === 'welcome'
                ? 448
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
          <div key={step.id} className={cx('tour-swap', step.kind === 'process' ? 'p-7' : 'p-5')}>
            <div className="flex h-7 items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-accent">
                <Icon size={17} weight="duotone" aria-hidden className="shrink-0" />
                <span className="truncate">{step.eyebrow}</span>
              </span>
              <button
                type="button"
                onClick={() => close('skipped')}
                className="-mr-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:h-11 max-sm:w-11"
                aria-label="Skip the tour"
                data-testid="tour-skip"
              >
                <X size={14} weight="bold" aria-hidden />
              </button>
            </div>
            <h2
              id={titleId}
              className={cx(
                'font-semibold tracking-[-0.02em]',
                step.kind === 'process' ? 'mt-3 text-[23px] leading-[1.2]' : 'mt-2 text-[17px] leading-[1.3]',
              )}
            >
              {step.title}
            </h2>
            <p className="mt-1.5 text-pretty text-[13.5px] leading-[1.55] text-ink-2">{step.body}</p>
            {step.kind === 'process' && <Process />}
            {at === 1 && (
              <p className="mt-3 hidden items-center gap-1 text-[12px] text-ink-3 [@media(hover:hover)]:flex">
                Move with
                <kbd className="rounded-[5px] bg-canvas-2 px-1.5 py-0.5 font-sans text-ink-2">←</kbd>
                <kbd className="rounded-[5px] bg-canvas-2 px-1.5 py-0.5 font-sans text-ink-2">→</kbd>
              </p>
            )}
            <Steps at={at} total={steps.length} className="mt-5" />
            <div className="mt-3.5 flex items-center justify-between gap-3">
              <span aria-hidden className="text-[12.5px] tabular text-ink-3">
                {at + 1} of {steps.length}
              </span>
              <div className="-mr-0.5 flex items-center gap-1">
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
                  {last ? 'Finish' : 'Next'}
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

/** Where you are: a hairline that fills as you go. The count beside the buttons is the same thing in words. */
export function Steps({ at, total, className }: { at: number; total: number; className?: string }) {
  const done = Math.min(1, (at + 1) / Math.max(total, 1));
  return (
    <div className={cx('h-[3px] overflow-hidden rounded-full bg-line-2', className)} data-testid="tour-count">
      <span className="sr-only">
        {at + 1} of {total}
      </span>
      <div
        aria-hidden
        className="h-full rounded-full bg-accent transition-[width] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
        style={{ width: `${done * 100}%` }}
      />
    </div>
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

/** The welcome: a peek at Orbit doing its job, one sentence, and a plain way out. */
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
  return (
    <div className="tour-swap">
      <WelcomeScene />
      <div className="px-8 pb-7 pt-3 text-center max-sm:px-6">
        <h2 id={titleId} className="text-[25px] font-semibold leading-tight tracking-[-0.028em]">
          {step.title}
        </h2>
        <p className="mx-auto mt-2 max-w-[350px] text-balance text-[14px] leading-[1.6] text-ink-2">
          {step.body}
        </p>
        <Button
          variant="primary"
          size="lg"
          onClick={onStart}
          data-testid="tour-start"
          className="mt-6 w-full rounded-full"
        >
          Show me around <ArrowRight size={16} weight="bold" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="md"
          onClick={onSkip}
          data-testid="tour-later"
          className="mt-1.5 w-full rounded-full text-ink-3"
        >
          Maybe later
        </Button>
      </div>
    </div>
  );
}

const PROCESS_ICONS: PhosphorIcon[] = [UserPlus, HandWaving, NotePencil, ChatsCircle];

/** The path every person takes: four stops joined by a line. */
function Process() {
  return (
    <ol className="mt-5" data-testid="tour-process">
      {PROCESS.map((p, n) => {
        const StepIcon = PROCESS_ICONS[n] ?? Path;
        return (
          <li key={p.title} className="relative flex gap-3.5 pb-4 last:pb-0">
            {n < PROCESS.length - 1 && (
              <span aria-hidden className="absolute bottom-0 left-[17px] top-10 w-px bg-line" />
            )}
            <span className="relative z-[1] grid h-[35px] w-[35px] shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
              <StepIcon size={18} weight="duotone" aria-hidden />
            </span>
            <div className="min-w-0 pt-0.5">
              <div className="text-[14px] font-medium leading-snug">{p.title}</div>
              <p className="mt-0.5 text-[13px] leading-[1.5] text-ink-3">{p.body}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
