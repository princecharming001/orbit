import { ArrowRight, ChevronDown, Search } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { FadeImg } from './FadeImg';
import { prefersReducedMotion } from './motion';
import type { PeekPanel } from './PeekPanel';
import { usePeek, warmPeek } from './peek';

/** What the headline turns through: the word, how the search box says it, and two made-up faces beside it. */
const NEXT: { word: string; many: string; faces: [string, string] }[] = [
  { word: 'investor', many: 'investors', faces: ['Alina', 'Tomas'] },
  { word: 'cofounder', many: 'cofounders', faces: ['Isabel', 'Kenji'] },
  { word: 'mentor', many: 'mentors', faces: ['Sofia', 'Lena'] },
  { word: 'recruiter', many: 'recruiters', faces: ['Clara', 'Priya'] },
  { word: 'hiring manager', many: 'hiring managers', faces: ['Ruth', 'Amara'] },
];
const HOLD = 4000;
/** the bar at the top, and a little air under it */
const BAR = 92;

/**
 * The top of the landing page: one line whose last word turns over every few seconds, a search box that says the same
 * word, and one button, on an empty ground. Who is within reach shows under the box as the visitor types (peek.ts);
 * Enter shows them again.
 */
export function Hero({
  cta,
  note,
  ask,
  onJoin,
}: {
  cta: ReactNode;
  note?: ReactNode;
  /** a search asked for further down the page: it goes in the box, with its answers open */
  ask?: { text: string; n: number };
  onJoin: () => void;
}) {
  const [turn, setTurn] = useState({ at: 0, was: -1 });
  const [text, setText] = useState('');
  const [held, setHeld] = useState(false);
  const now = NEXT[turn.at]!;
  // the words stand still while the visitor is in the search box, and for anyone who asked for less motion
  useEffect(() => {
    if (held || text || prefersReducedMotion()) return;
    const t = setInterval(() => {
      if (!document.hidden) setTurn((v) => ({ at: (v.at + 1) % NEXT.length, was: v.at }));
    }, HOLD);
    return () => clearInterval(t);
  }, [held, text]);
  // the box says the new word once the headline has finished turning to it
  const [said, setSaid] = useState(now.many);
  useEffect(() => {
    const t = setTimeout(() => setSaid(now.many), 540);
    return () => clearTimeout(t);
  }, [now.many]);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const found = usePeek(text);
  // the sheet draws company logos with the app's own code, too much to download with the page: fetched when the
  // visitor goes to the box, and again the next time if that did not work
  const [Sheet, setSheet] = useState<typeof PeekPanel>();
  const loadSheet = () => {
    if (!Sheet)
      void import('./PeekPanel').then(
        (m) => setSheet(() => m.PeekPanel),
        () => undefined,
      );
  };
  const show = (words: string) => {
    setText(words);
    setOpen(true);
    loadSheet();
    input.current?.focus({ preventScroll: true });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each search asked for
  useEffect(() => {
    if (ask) show(ask.text);
  }, [ask]);
  const form = useRef<HTMLFormElement>(null);
  const rows = open && found && Sheet ? found.people.length : -1;
  const lift = useLift(form, rows, !!ask && text === ask.text);
  const lifted = { transform: lift ? `translateY(-${lift}px)` : undefined };
  return (
    <section
      className="relative flex min-h-[calc(100svh-68px)] flex-col items-center justify-center bg-canvas-2 px-4 pt-10 pb-20 lg:min-h-[calc(100svh-92px)]"
      data-testid="lp-hero"
    >
      <h1
        style={lifted}
        className="lp-enter w-full transition-transform duration-300 ease-out motion-reduce:transition-none text-center text-[32px] leading-none font-bold tracking-[-0.04em] text-ink sm:text-[56px] lg:text-[72px]"
      >
        {/* read out once, whole, instead of a word that keeps changing */}
        <span className="sr-only">
          Find your next investor, cofounder, mentor, recruiter or hiring manager
        </span>
        <span aria-hidden className="block">
          Find your next
        </span>
        <span
          aria-hidden
          className="grid h-[2.25em] place-items-center sm:h-[1.222em]"
          data-testid="lp-next-word"
        >
          {NEXT.map((n, i) =>
            i === turn.at || i === turn.was ? (
              <span
                key={n.word}
                className={cx(
                  'col-start-1 row-start-1 flex items-center gap-[0.278em] whitespace-nowrap',
                  i !== turn.at ? 'lp-word-out' : turn.was >= 0 && 'lp-word-in',
                )}
              >
                {n.word}
                <span className="flex">
                  {n.faces.map((f, k) => (
                    <span
                      key={f}
                      className={cx(
                        'h-[1.125em] w-[1.125em] overflow-hidden rounded-[0.222em] border border-white bg-[#eceae7] sm:h-[0.889em] sm:w-[0.889em]',
                        k ? '-ml-[0.5em] rotate-6 sm:-ml-[0.333em]' : '-rotate-6',
                      )}
                    >
                      <FadeImg src={demoFace(f)} wait={k * 80} className="h-full w-full object-cover" />
                    </span>
                  ))}
                </span>
              </span>
            ) : null,
          )}
        </span>
      </h1>
      <form
        ref={form}
        role="search"
        style={lifted}
        className="lp-enter relative z-30 mt-6 flex w-full max-w-[640px] transition-transform duration-300 ease-out motion-reduce:transition-none gap-1.5 rounded-full border border-black/[0.12] bg-[#f1f0ee]/90 p-2 shadow-[inset_0_1px_1.5px_rgba(255,255,255,0.7),inset_0_-1px_1.5px_rgba(0,0,0,0.03)] sm:mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          show(text.trim() ? text : now.many);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !open) return;
          setOpen(false);
          input.current?.focus();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
        }}
      >
        <div className="flex h-12 min-w-0 flex-1 items-center gap-3 rounded-full border border-black/[0.12] bg-white pr-3 pl-4 transition-colors focus-within:border-black/40 sm:h-16 sm:pl-5">
          <Search size={22} strokeWidth={1.9} className="shrink-0 text-[#9a9590]" aria-hidden />
          <div className="relative flex min-w-0 flex-1 items-center text-[16px] tracking-[-0.02em] sm:text-[20px]">
            <input
              ref={input}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setOpen(true);
              }}
              onFocus={() => {
                setHeld(true);
                setOpen(true);
                warmPeek();
                loadSheet();
              }}
              onBlur={() => setHeld(false)}
              aria-label="Search for people by role, company or industry"
              autoComplete="off"
              enterKeyHint="search"
              // the box around it shows the focus
              className="w-full bg-transparent text-ink outline-none focus-visible:outline-none"
              data-testid="lp-search"
            />
            {!text && (
              <span
                className="pointer-events-none absolute inset-0 flex items-center truncate text-[#767069]"
                aria-hidden
              >
                <span className="relative">
                  Search for <Said key={said} words={said} />
                  <span className="lp-shimmer absolute inset-0 text-ink">
                    Search for <Said key={said} words={said} />
                  </span>
                </span>
              </span>
            )}
          </div>
        </div>
        <button
          type="submit"
          aria-label="Search"
          className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-black/[0.12] bg-white text-ink transition-colors hover:border-black/20 hover:bg-canvas-2 sm:h-16 sm:w-16"
          data-testid="lp-search-go"
        >
          <ArrowRight size={22} strokeWidth={1.9} aria-hidden />
        </button>
        {open && found && Sheet && <Sheet view={found} onJoin={onJoin} />}
      </form>
      <div className="mt-6 flex min-h-14 flex-wrap items-center justify-center gap-2 sm:mt-10">{cta}</div>
      {note && <p className="mt-4 max-w-[520px] text-center text-[13px] text-ink-2">{note}</p>}
      <a
        href="#features-reel"
        aria-label="See what Orbit does"
        className="absolute bottom-4 inline-flex h-10 w-10 items-center justify-center rounded-full border border-black/[0.08] bg-white/40 text-ink backdrop-blur-lg transition-[opacity,background-color] hover:bg-transparent hover:opacity-80"
      >
        <ChevronDown size={20} strokeWidth={1.9} aria-hidden />
      </a>
    </section>
  );
}

/**
 * How far the headline and the box move up so the whole sheet of answers is on the screen (above a phone's keyboard
 * too), never so far that the headline goes under the bar. `rows` is how many answers show, or -1 for no sheet.
 */
function useLift(form: RefObject<HTMLFormElement | null>, rows: number, coming: boolean): number {
  const [lift, setLift] = useState(0);
  useLayoutEffect(() => {
    const el = form.current;
    if (rows < 0 || !el) return setLift(0);
    const measure = () => {
      const sheet = el.querySelector<HTMLElement>('[data-testid="lp-peek"]');
      const section = el.parentElement;
      if (!sheet || !section) return;
      // where things stand with no lift: offsets are not moved by a transform
      // (a search asked for further down is measured where the page is scrolling to: its top)
      const top = section.getBoundingClientRect().top + (coming ? window.scrollY : 0);
      const bottom = top + el.offsetTop + sheet.offsetTop + sheet.offsetHeight;
      const room = top + (section.firstElementChild as HTMLElement).offsetTop - BAR;
      const over = bottom + 16 - (window.visualViewport?.height ?? window.innerHeight);
      setLift(Math.max(0, Math.round(Math.min(over, room))));
    };
    measure();
    window.visualViewport?.addEventListener('resize', measure);
    return () => window.visualViewport?.removeEventListener('resize', measure);
  }, [form, rows, coming]);
  return lift;
}

/** The word at the end of the box's hint, which opens out from the left as it changes. */
function Said({ words }: { words: string }) {
  return <span className="lp-said inline-block">{words}</span>;
}
