import { ArrowRight, ChevronDown, Search } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { idle } from '../../lib/afterOpen';
import { cx } from '../../ui';
import type { Circles } from './Circles';
import { FadeImg } from './FadeImg';
import { prefersReducedMotion } from './motion';

/**
 * What the headline turns through: the word, how the search box says it, and two made-up faces beside it, none of them
 * on the circles too.
 */
export const NEXT: { word: string; many: string; faces: [string, string] }[] = [
  { word: 'investor', many: 'investors', faces: ['Elena', 'Victor'] },
  { word: 'cofounder', many: 'cofounders', faces: ['Arjun', 'Chloe'] },
  { word: 'mentor', many: 'mentors', faces: ['Grace', 'Mateo'] },
  { word: 'recruiter', many: 'recruiters', faces: ['Olivia', 'Aisha'] },
  { word: 'hiring manager', many: 'hiring managers', faces: ['Sebastian', 'Mei'] },
];
const HOLD = 4000;

/**
 * The top of the landing page: one line whose last word turns over every few seconds, a search box that says the same
 * word, and one button, with circles of string and people going round them (Circles.tsx). The search is what an account
 * is for, so Enter and the arrow start one.
 */
export function Hero({
  cta,
  note,
  ask,
  onJoin,
}: {
  cta: ReactNode;
  note?: ReactNode;
  /** a search asked for further down the page: it goes in the box */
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each search asked for
  useEffect(() => {
    if (!ask) return;
    setText(ask.text);
    input.current?.focus({ preventScroll: true });
  }, [ask]);
  const section = useRef<HTMLElement>(null);
  // the circles are only there to look at: fetched once the page is up, and never where they could not be drawn
  const [Around, setAround] = useState<typeof Circles>();
  useEffect(() => {
    if (typeof WebGL2RenderingContext === 'undefined') return;
    let here = true;
    idle(() => {
      if (here)
        void import('./Circles').then(
          (m) => here && setAround(() => m.Circles),
          () => undefined,
        );
    });
    return () => {
      here = false;
    };
  }, []);
  return (
    <section
      ref={section}
      className="relative flex min-h-[calc(100svh-68px)] flex-col items-center justify-center bg-canvas-2 px-4 pt-10 pb-20 sm:min-h-[max(calc(100svh-68px),500px)] sm:pt-0 sm:pb-[17svh] lg:min-h-[max(calc(100svh-92px),500px)]"
      data-testid="lp-hero"
    >
      {Around && <Around section={section} />}
      <h1 className="lp-enter relative w-full text-center text-[32px] leading-none font-bold tracking-[-0.04em] text-ink sm:text-[56px] lg:text-[clamp(52px,8svh,72px)]">
        {/* read out once, whole, instead of a word that keeps changing */}
        <span className="sr-only">
          Find your next investor, cofounder, mentor, recruiter or hiring manager
        </span>
        <span aria-hidden className="mx-auto block w-fit" data-around>
          Find your next
        </span>
        <span
          aria-hidden
          // as wide as the longest word and its faces, so the circles leave room for all of them
          className="mx-auto grid h-[1.222em] w-[8.75em] place-items-center"
          data-around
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
                        'h-[0.889em] w-[0.889em] overflow-hidden rounded-[0.222em] border border-white bg-[#eceae7]',
                        k ? '-ml-[0.333em] rotate-6' : '-rotate-6',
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
        role="search"
        data-around
        className="lp-enter relative z-30 mt-4 flex w-full max-w-[520px] gap-1.5 rounded-full border border-black/[0.12] bg-[#f1f0ee]/90 p-2 shadow-[inset_0_1px_1.5px_rgba(255,255,255,0.7),inset_0_-1px_1.5px_rgba(0,0,0,0.03)]"
        onSubmit={(e) => {
          e.preventDefault();
          onJoin();
        }}
      >
        <div className="flex h-12 min-w-0 flex-1 items-center gap-3 rounded-full border border-black/[0.12] bg-white pr-3 pl-4 transition-colors focus-within:border-black/40 sm:h-16 sm:pl-5">
          <Search size={22} strokeWidth={1.9} className="shrink-0 text-[#9a9590]" aria-hidden />
          <div className="relative flex min-w-0 flex-1 items-center text-[16px] tracking-[-0.02em] sm:text-[20px]">
            <input
              ref={input}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onFocus={() => setHeld(true)}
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
      </form>
      <div className="relative mt-6 flex min-h-14 flex-wrap items-center justify-center gap-2" data-around>
        {cta}
      </div>
      {note && (
        <p className="relative mt-4 max-w-[460px] text-center text-[13px] text-ink-2" data-around>
          {note}
        </p>
      )}
      <a
        href="#features-reel"
        aria-label="See what Orbit does"
        // it stands on the outermost circle
        className="absolute bottom-4 inline-flex h-10 w-10 items-center justify-center rounded-full border border-black/[0.08] bg-white/90 text-ink transition-colors hover:bg-canvas-2"
      >
        <ChevronDown size={20} strokeWidth={1.9} aria-hidden />
      </a>
    </section>
  );
}

/** The word at the end of the box's hint, which opens out from the left as it changes. */
function Said({ words }: { words: string }) {
  return <span className="lp-said inline-block">{words}</span>;
}
