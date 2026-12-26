import { ArrowRight, ChevronDown, Search } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { FadeImg } from './FadeImg';
import { prefersReducedMotion } from './motion';

/** What the headline turns through: the word, how the search box says it, and two made-up faces beside it. */
const NEXT: { word: string; many: string; faces: [string, string] }[] = [
  { word: 'investor', many: 'investors', faces: ['Alina', 'Tomas'] },
  { word: 'cofounder', many: 'cofounders', faces: ['Isabel', 'Kenji'] },
  { word: 'mentor', many: 'mentors', faces: ['Sofia', 'Lena'] },
  { word: 'recruiter', many: 'recruiters', faces: ['Clara', 'Priya'] },
  { word: 'hiring manager', many: 'hiring managers', faces: ['Ruth', 'Amara'] },
];
const HOLD = 4000;

/**
 * The top of the landing page: one line whose last word turns over every few seconds, a search box that says the same
 * word, and one button, on an empty ground. A search runs on the page's sample network (the map further down).
 */
export function Hero({
  cta,
  note,
  onSearch,
}: {
  cta: ReactNode;
  note?: ReactNode;
  onSearch: (text: string) => void;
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
  return (
    <section
      className="relative flex min-h-[calc(100svh-68px)] flex-col items-center justify-center bg-canvas-2 px-4 pt-10 pb-20 lg:min-h-[calc(100svh-92px)]"
      data-testid="lp-hero"
    >
      <h1 className="lp-enter w-full text-center text-[32px] leading-none font-bold tracking-[-0.04em] text-ink sm:text-[56px] lg:text-[72px]">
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
        role="search"
        className="lp-enter mt-6 flex w-full max-w-[640px] gap-1.5 rounded-full border border-black/[0.12] bg-[#f1f0ee]/90 p-2 shadow-[inset_0_1px_1.5px_rgba(255,255,255,0.7),inset_0_-1px_1.5px_rgba(0,0,0,0.03)] sm:mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          input.current?.blur();
          onSearch(text.trim() || now.word);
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
              aria-label="Search a sample network by company, role or name"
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

/** The word at the end of the box's hint, which opens out from the left as it changes. */
function Said({ words }: { words: string }) {
  return <span className="lp-said inline-block">{words}</span>;
}
