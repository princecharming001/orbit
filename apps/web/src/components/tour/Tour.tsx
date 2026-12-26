/**
 * The guided tour, given by Orbi: it flies to each tab and each part of a page, the page dims round what it stands by,
 * and it says one short thing about it. It says hello first and ends on the path every person takes through Orbit, then
 * goes back to sleep in its corner. Shown once, after setup, and again whenever the student asks (the account menu,
 * search, Settings). The arrow keys work, and there is always a plain way out.
 *
 * Skipping or finishing is remembered per student in this browser (kv `tour:<userId>`), so it never comes back by
 * itself. A browser driven by tests only gets it when the test asks (`__ORBIT_TOUR__`), as the other first-run
 * prompts do.
 */
import {
  ArrowRight,
  ChatsCircle,
  HandWaving,
  NotePencil,
  Path,
  type Icon as PhosphorIcon,
  UserPlus,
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
import { DEMO_USER_ID } from '../../engine/demoUser';
import { useFeature } from '../../engine/features';
import { isServerUser } from '../../integrations/orbitApi';
import { everyWhileVisible } from '../../lib/visibleClock';
import { useSession } from '../../state/session';
import { Button, cx, useToast } from '../../ui';
import { Body } from '../mascot/Body';
import type { Mood } from '../mascot/Face';
import { inSight, visible } from '../mascot/find';
import { still } from '../mascot/flight';
import { setGuiding } from '../mascot/guiding';
import { lastSeen, reduced, useMotion, viewNow } from '../mascot/useMotion';
import '../mascot/mascot.css';
import { heldBack } from './automated';
import { onStartTour } from './startTour';
import { PROCESS, type TourStep, tourSteps } from './steps';

const tourKey = (userId: string) => `tour:${userId}`;
/** a little room round the lit item, so its edge is not cut tight */
const PAD = 5;
/** how long a stop waits for its page to draw the thing before it is said from the middle instead */
const FIND_MS = 1500;
/** Orbi's size by what it is doing: hello, showing the last steps, standing by something */
const HELLO = 1.55;
const BESIDE = 0.86;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Whether this student has already been through it or put it away. */
export async function tourSeen(userId: string): Promise<boolean> {
  return !!(await db.kv.get(tourKey(userId)).catch(() => undefined));
}

/** The first visible item for a stop: a sidebar item or phone tab marked `data-tour`, or a part of the page by selector. */
function litItem(anchor: string): HTMLElement | null {
  const found = document.querySelectorAll<HTMLElement>(
    anchor.startsWith('[') ? anchor : `[data-tour="${anchor}"]`,
  );
  for (const el of found) if (visible(el)) return el;
  return null;
}
const boxOf = (el: HTMLElement): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

const same = (a: Box | null, b: Box | null) =>
  a === b ||
  (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

export function TourHost({ shortcut }: { shortcut: string }) {
  const { user, userId } = useSession();
  const nav = useNavigate();
  const here = useLocation();
  const toast = useToast();
  const roles = useFeature('roles', userId);
  const account = isServerUser(user?.id);
  const stays = useFeature('mascot', userId);
  const name = user?.firstName;
  const steps = useMemo(
    () => tourSteps({ account, roles, stays, shortcut, ...(name ? { name } : {}) }),
    [account, roles, stays, shortcut, name],
  );
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  // what this stop stands by, once its page has drawn it; null when there is nothing to stand by
  const [found, setFound] = useState<{ step: string; el: HTMLElement | null }>();
  const [lit, setLit] = useState<Box | null>(null);
  const [mood, setMood] = useState<Mood>('happy');
  const [leaving, setLeaving] = useState(false);
  const bot = useRef<HTMLSpanElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const float = useRef<HTMLDivElement>(null);
  const motion = useMotion({ bot, lines, float }, { guide: true });
  const cardRef = useRef<HTMLDivElement>(null);
  const startedAt = useRef('/');
  const pathRef = useRef(here.pathname + here.search);
  pathRef.current = here.pathname + here.search;
  const titleId = useId();
  const step = steps[Math.min(at, steps.length - 1)]!;
  const el = found?.step === step.id ? found.el : undefined;

  const begin = useCallback(() => {
    startedAt.current = pathRef.current;
    setAt(0);
    setFound(undefined);
    setLit(null);
    setLeaving(false);
    setOpen(true);
  }, []);

  // replay, from wherever the student asks for it
  useEffect(() => onStartTour(begin), [begin]);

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

  // finds what this stop stands by, and keeps up with it: a page takes a moment to draw it, and can move it
  const asked = useRef(0);
  useLayoutEffect(() => {
    void at;
    asked.current = performance.now();
  }, [at, open]);
  const measure = useCallback(() => {
    if (!open || leaving) return;
    // Orbi's own corner: it is what this stop is about
    const own = stays && step.anchor === 'search-button';
    const next = step.anchor && !own ? litItem(step.anchor) : null;
    if (!next && step.anchor && !own && performance.now() - asked.current < FIND_MS) return;
    if (next && next !== el && !inSight(next))
      next.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
    setFound((was) => (was?.step === step.id && was.el === next ? was : { step: step.id, el: next }));
    const box = next && !step.kind ? boxOf(next) : null;
    setLit((prev) => (same(prev, box) ? prev : box));
  }, [open, leaving, stays, step, el]);

  // the sidebar can still be sliding open, a page can move things: measure again shortly, and on resize
  useLayoutEffect(() => {
    measure();
    if (!open) return;
    // nothing moves that anyone can see in a background tab: measured again the moment it is shown
    const stop = everyWhileVisible(measure, 120);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      stop();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);

  // there is one Orbi: the one in the corner is not drawn while it is out
  useLayoutEffect(() => {
    if (!open) return;
    setGuiding(true);
    const seen = lastSeen();
    // from where it was last, or in from the corner of the page
    const v = viewNow();
    motion.setAwake(true);
    motion.from(seen ?? still({ x: v.x + v.w + 70, y: v.y + v.h * 0.72 }, 0.8));
    return () => {
      motion.stop();
      setGuiding(false);
    };
  }, [open, motion]);

  // Orbi goes to each stop
  useEffect(() => {
    if (!open || leaving || el === undefined) return;
    let live = true;
    const go = async () => {
      setMood('look');
      if (step.kind || (!el && !(stays && step.anchor === 'search-button'))) {
        await motion.spot(
          (words, view) => ({
            x: view.x + view.w / 2,
            y: Math.max(view.y + 44, (words?.y ?? view.y + view.h / 2) - (step.kind ? 22 : 34)),
          }),
          step.kind ? HELLO : BESIDE,
          true,
        );
        if (!live) return;
        setMood(step.kind ? 'happy' : 'talk');
        // the last stop: along the four steps, one after another
        if (step.kind === 'process' && !reduced() && window.innerWidth >= 700) {
          await rest(700);
          for (const row of cardRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? []) {
            if (!live) return;
            row.dataset.on = 'true';
            await motion.spot(
              () => {
                const r = row.getBoundingClientRect();
                return { x: r.left - 78, y: r.top + 18 };
              },
              BESIDE,
              true,
            );
            await rest(420);
            delete row.dataset.on;
          }
          if (!live) return;
          setMood('happy');
          await motion.spot(
            (words, view) => ({ x: view.x + view.w / 2, y: Math.max(view.y + 44, (words?.y ?? 0) - 22) }),
            HELLO,
            true,
          );
        }
        return;
      }
      if (el) await motion.to(el, [], false, BESIDE);
      else await motion.home();
      if (!live) return;
      setMood('talk');
      await rest(1500);
      if (live) setMood('idle');
    };
    void go();
    return () => {
      live = false;
    };
  }, [open, leaving, el, step, stays, motion]);

  const close = useCallback(
    (how: 'done' | 'skipped') => {
      if (leaving) return;
      // the words go at once; Orbi flies home, or off the page for a student it does not stay with
      setLeaving(true);
      setMood(how === 'done' ? 'happy' : 'idle');
      const v = viewNow();
      const off = stays
        ? (motion.setAwake(false) ?? motion.home())
        : motion.spot(() => ({ x: v.x + v.w + 90, y: v.y + v.h * 0.3 }), 0.8);
      // never left up, even where nothing is being drawn (a tab in the background)
      void Promise.race([off, rest(2500)]).then(() => setOpen(false));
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
    [user, nav, toast, leaving, stays, motion],
  );
  const last = at >= steps.length - 1;
  const next = useCallback(() => (last ? close('done') : setAt((n) => n + 1)), [last, close]);
  const back = useCallback(() => setAt((n) => Math.max(0, n - 1)), []);

  // the arrow keys move, Escape puts it away; Tab stays inside the card
  useEffect(() => {
    if (!open || leaving) return;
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
  }, [open, leaving, next, back, close]);

  // focus moves to the card at each stop, so a screen reader reads it and the keyboard starts there
  useEffect(() => {
    if (open) cardRef.current?.focus({ preventScroll: true });
  }, [open, at]);

  // the page behind it does not scroll while the tour is up
  useEffect(() => {
    if (!open || leaving) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open, leaving]);

  if (!open || !user) return null;

  return createPortal(
    <div
      className={cx('fixed inset-0 z-[80]', leaving && 'pointer-events-none')}
      data-testid="tour"
      data-mascot
      data-leaving={leaving || undefined}
    >
      {/* catches the clicks the dim covers, so nothing behind the tour is pressed by accident */}
      {!leaving && <div className="absolute inset-0" aria-hidden />}
      <Dim lit={leaving ? null : lit} off={leaving} />
      <div className="mascot-root" data-guide data-up="true">
        <svg ref={lines} className="mascot-lines" aria-hidden />
        <div ref={float}>
          {!leaving && (
            <div
              ref={cardRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              tabIndex={-1}
              data-testid="tour-card"
              data-step={step.id}
              className={cx('mascot-glass guide-say', step.kind && 'guide-big')}
            >
              <div key={step.id}>
                {step.kind ? (
                  <Big step={step} titleId={titleId} />
                ) : (
                  <p id={titleId} className="guide-words">
                    <Spoken text={step.say} />
                  </p>
                )}
              </div>
              {step.kind === 'welcome' ? (
                <div className="guide-hello">
                  <Button
                    variant="primary"
                    size="lg"
                    onClick={next}
                    data-testid="tour-start"
                    className="w-full rounded-full"
                  >
                    Show me around <ArrowRight size={16} weight="bold" aria-hidden />
                  </Button>
                  <button
                    type="button"
                    className="mascot-act"
                    data-quiet
                    onClick={() => close('skipped')}
                    data-testid="tour-later"
                  >
                    Maybe later
                  </button>
                </div>
              ) : (
                <div className="guide-foot">
                  <span className="tabular" data-testid="tour-count">
                    <span aria-hidden>
                      {at + 1} / {steps.length}
                    </span>
                    <span className="sr-only">
                      {at + 1} of {steps.length}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="mascot-act"
                    data-quiet
                    onClick={() => close('skipped')}
                    aria-label="Skip the tour"
                    data-testid="tour-skip"
                  >
                    Skip
                  </button>
                  <span className="flex-1" />
                  <button
                    type="button"
                    className="mascot-act"
                    data-quiet
                    onClick={back}
                    data-testid="tour-back"
                  >
                    Back
                  </button>
                  <button type="button" className="mascot-go" onClick={next} data-testid="tour-next">
                    {last ? 'Finish' : 'Next'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <Body ref={bot} mood={mood} id="tour-orbi" />
      </div>
    </div>,
    document.body,
  );
}

const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The page dimmed, with a window in it round what Orbi stands by; the window slides along as Orbi flies. */
function Dim({ lit, off }: { lit: Box | null; off: boolean }) {
  return (
    <>
      <div aria-hidden className="guide-dim" data-on={!lit && !off} />
      {lit && (
        <div
          aria-hidden
          className="guide-spot"
          style={{
            left: lit.left - PAD,
            top: lit.top - PAD,
            width: lit.width + PAD * 2,
            height: lit.height + PAD * 2,
          }}
          data-testid="tour-spot"
        />
      )}
    </>
  );
}

/** Words that arrive one after another, as if said. */
function Spoken({ text }: { text: string }) {
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden className="contents">
        {text.split(' ').map((w, i) => (
          <span key={i} className="w" style={{ '--i': i } as CSSProperties}>
            {w}{' '}
          </span>
        ))}
      </span>
    </>
  );
}

const PROCESS_ICONS: PhosphorIcon[] = [UserPlus, HandWaving, NotePencil, ChatsCircle];

/** Hello, and the last stop: the path every person takes, four steps joined by a line. */
function Big({ step, titleId }: { step: TourStep; titleId: string }) {
  return (
    <>
      <h2 id={titleId} className="guide-title">
        {step.title}
      </h2>
      <p className="guide-under">{step.say}</p>
      {step.kind === 'process' && (
        <ol className="mt-4" data-testid="tour-process">
          {PROCESS.map((p, n) => {
            const StepIcon = PROCESS_ICONS[n] ?? Path;
            return (
              <li key={p.title} data-row className="guide-row">
                {n < PROCESS.length - 1 && <span aria-hidden className="line" />}
                <span className="mark">
                  <StepIcon size={18} weight="duotone" aria-hidden />
                </span>
                <span className="min-w-0 pt-0.5">
                  <b>{p.title}</b>
                  <small>{p.body}</small>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
