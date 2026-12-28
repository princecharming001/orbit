import { ArrowUpRight, Check, Copy, Link2 } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigationType } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { ChatGptIcon, ClaudeIcon } from '../components/landing/AppIcons';
import { AskClaude } from '../components/landing/AskClaude';
import { Cables } from '../components/landing/Cables';
import { LandingFooter, LandingHeader } from '../components/landing/Frame';
import { prefersReducedMotion } from '../components/landing/motion';
import { Faq, Reveal } from '../components/landing/parts';
import { Spiral } from '../components/landing/Spiral';
import { useStart } from '../components/landing/useStart';
import { demoFace } from '../engine/demoFaces';
import { ADD_TO_CLAUDE, CHATGPT_PLUGINS, MCP_URL } from '../integrations/connector';
import { cx, useToast } from '../ui';
import { API_FAQ, CODE_SAMPLE, PROMPTS, TOOL_GROUPS } from './apiCopy';

/** The page's column: as far in from the sides as the footer's words, and no wider on a big screen. */
const COLUMN = 'mx-auto max-w-[1240px] px-6 sm:px-10 lg:px-[72px]';
const H2 = 'text-[32px] leading-none font-medium tracking-[-0.04em] text-balance text-ink sm:text-[48px]';

/** The API/MCP page: using Orbit from Claude, from another assistant, or from a program. Open to anyone. */
export function ApiPage() {
  const s = useStart();
  const came = useNavigationType();
  // opened from a link lower down the landing page, it starts at its own top; Back returns to where one was
  useLayoutEffect(() => {
    if (came !== 'POP') window.scrollTo(0, 0);
  }, [came]);
  return (
    <div
      className="min-h-full bg-white text-ink selection:bg-ink selection:text-white [&_*]:selection:bg-ink [&_*]:selection:text-white"
      data-testid="api-page"
    >
      {s.notices}
      <LandingHeader s={s} here="api" />
      <div id="top" className="-mt-[68px] bg-canvas-2 pt-[68px] lg:-mt-[92px] lg:pt-[92px]">
        <ApiHero />
      </div>

      <Connect />

      <section className={cx(COLUMN, 'pt-24 lg:pt-32')}>
        <h2 className={H2}>Just ask</h2>
        <Reveal className="mt-8 lg:mt-12">
          <AskClaude />
        </Reveal>
      </section>

      <section className={cx(COLUMN, 'pt-24 lg:pt-32')} data-testid="api-tools">
        <h2 className={H2}>What it can do</h2>
        <div className="mt-10 grid gap-x-12 gap-y-14 lg:mt-14 lg:grid-cols-3">
          {TOOL_GROUPS.map((g, i) => (
            <Reveal key={g.title} delay={i * 80}>
              <h3 className="text-[22px] leading-[1.15] font-medium tracking-[-0.04em] sm:text-[26px]">
                {g.title}
              </h3>
              <dl className="mt-5">
                {g.tools.map(([name, does]) => (
                  <div key={name} className="border-t border-line py-4">
                    <dt className="text-[17px] leading-[1.35] tracking-[-0.02em]">{does}</dt>
                    <dd className="mt-1 font-mono text-[15px] tracking-[-0.02em] text-ink-3">{name}</dd>
                  </div>
                ))}
              </dl>
            </Reveal>
          ))}
        </div>
      </section>

      <section
        className={cx(
          COLUMN,
          'grid gap-10 py-24 md:grid-cols-[1fr_1.3fr] md:items-center md:gap-16 lg:gap-24 lg:py-32',
        )}
      >
        <Reveal className="relative grid min-h-[320px] place-items-center lg:min-h-[410px]">
          <Spiral className="absolute top-1/2 left-1/2 h-[320px] w-[320px] -translate-x-1/2 -translate-y-1/2 opacity-30 lg:h-[410px] lg:w-[410px]" />
          <h2 className="text-center text-[30px] leading-none font-medium tracking-[-0.04em] whitespace-nowrap text-ink sm:text-[44px] md:text-[28px] lg:text-[36px] xl:text-[44px]">
            Before you
            <br /> connect.
          </h2>
        </Reveal>
        <Reveal delay={80}>
          <Faq items={API_FAQ} />
        </Reveal>
      </section>

      <LandingFooter s={s} here="api" />
    </div>
  );
}

/** Where Orbit can be used: the word the headline turns to, and the tile beside Orbit's own. */
const PLACES: { word: string; tile: ReactNode }[] = [
  { word: 'Claude', tile: <ClaudeIcon className="h-[0.6em] w-[0.6em]" /> },
  { word: 'ChatGPT', tile: <ChatGptIcon className="h-[0.6em] w-[0.6em]" /> },
  { word: 'your own app', tile: <Glyph>{'{}'}</Glyph> },
];
const HOLD = 4000;

function Glyph({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[0.4em] font-semibold tracking-[-0.08em]">{children}</span>;
}

/** The landing page's hero in this page's words: its last word turns, and the strings plug into the address. */
function ApiHero() {
  const section = useRef<HTMLElement>(null);
  const [turn, setTurn] = useState({ at: 0, was: -1 });
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const t = setInterval(() => {
      if (!document.hidden) setTurn((v) => ({ at: (v.at + 1) % PLACES.length, was: v.at }));
    }, HOLD);
    return () => clearInterval(t);
  }, []);
  return (
    <section
      ref={section}
      className="relative flex flex-col items-center bg-canvas-2 px-6 pt-[9svh] pb-[330px] lg:min-h-[max(calc(100svh-92px),560px)] lg:justify-center lg:pt-0 lg:pb-[15svh]"
      data-testid="api-hero"
    >
      <Cables section={section} />
      <h1 className="lp-enter relative w-full text-center text-[36px] leading-none font-bold tracking-[-0.04em] text-ink sm:text-[56px] lg:text-[clamp(52px,8svh,72px)]">
        <span className="sr-only">Use Orbit in Claude, ChatGPT or your own app</span>
        <span aria-hidden className="block">
          Use Orbit in
        </span>
        <span aria-hidden className="mx-auto grid h-[1.222em] place-items-center">
          {PLACES.map((p, i) =>
            i === turn.at || i === turn.was ? (
              <span
                key={p.word}
                className={cx(
                  'col-start-1 row-start-1 flex items-center gap-[0.278em] whitespace-nowrap',
                  i !== turn.at ? 'lp-word-out' : turn.was >= 0 && 'lp-word-in',
                )}
              >
                {p.word}
                <span className="flex">
                  <Tile className="-rotate-6 [&>svg]:h-[0.62em] [&>svg]:w-[0.62em]">
                    <Logo size={40} />
                  </Tile>
                  <Tile className="-ml-[0.2em] rotate-6">{p.tile}</Tile>
                </span>
              </span>
            ) : null,
          )}
        </span>
      </h1>
      <Address />
      <div className="relative mt-6" data-plug-up>
        <AddToClaude />
      </div>
    </section>
  );
}

function Tile({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span
      className={cx(
        'flex h-[0.889em] w-[0.889em] items-center justify-center rounded-[0.222em] bg-white shadow-[0_0.04em_0.2em_rgba(0,0,0,0.12)]',
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Copies `text`, and says so for a moment. */
function useCopy(text: string): [done: boolean, copy: () => void] {
  const [done, setDone] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1800);
    return () => clearTimeout(t);
  }, [done]);
  const copy = () => {
    const wrote = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'));
    wrote.then(
      () => setDone(true),
      () => toast.push({ text: "That didn't copy. Select the text and copy it yourself.", tone: 'bad' }),
    );
  };
  return [done, copy];
}

/** The connector's address, in the landing page's search box: the one thing any other app needs. */
function Address() {
  const [done, copy] = useCopy(MCP_URL);
  return (
    <div
      className="lp-enter relative z-10 mt-4 flex w-full max-w-[520px] gap-1.5 rounded-full border border-black/[0.12] bg-[#f1f0ee] p-2 shadow-[inset_0_1px_1.5px_rgba(255,255,255,0.7),inset_0_-1px_1.5px_rgba(0,0,0,0.03)]"
      data-plug
    >
      <div className="flex h-12 min-w-0 flex-1 items-center gap-3 rounded-full border border-black/[0.12] bg-white pr-3 pl-4 sm:h-16 sm:pl-5">
        <Link2 size={22} strokeWidth={1.9} className="shrink-0 text-[#9a9590]" aria-hidden />
        <span
          className="min-w-0 truncate text-[16px] tracking-[-0.02em] select-all sm:text-[20px]"
          data-testid="api-address"
        >
          {MCP_URL.replace('https://', '')}
        </span>
      </div>
      <button
        type="button"
        onClick={copy}
        aria-label={done ? 'Copied' : 'Copy the address'}
        className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-black/[0.12] bg-white text-ink transition-colors hover:border-black/20 hover:bg-canvas-2 sm:h-16 sm:w-16"
        data-testid="api-copy-address"
      >
        {done ? (
          <Check size={22} strokeWidth={1.9} aria-hidden />
        ) : (
          <Copy size={20} strokeWidth={1.9} aria-hidden />
        )}
      </button>
    </div>
  );
}

function AddToClaude() {
  return (
    <Out to={ADD_TO_CLAUDE} testId="api-add">
      Add to Claude
    </Out>
  );
}

/** The black button that opens the assistant in a new tab. */
function Out({ to, testId, children }: { to: string; testId: string; children: ReactNode }) {
  return (
    <a
      href={to}
      target="_blank"
      rel="noreferrer"
      className="inline-flex h-14 items-center justify-center gap-2 rounded-full bg-ink px-7 text-[16px] font-semibold tracking-[-0.02em] whitespace-nowrap text-white transition-[background-color,transform] hover:bg-[#2a2a2a] active:scale-[0.98]"
      data-testid={testId}
    >
      {children}
      <ArrowUpRight size={18} strokeWidth={2.2} aria-hidden />
    </a>
  );
}

const WAYS = ['Claude', 'ChatGPT', 'Any app', 'Code'] as const;
type Way = (typeof WAYS)[number];

const MARKS: Record<Way, ReactNode> = {
  Claude: <ClaudeIcon className="h-[1.15em] w-[1.15em]" />,
  ChatGPT: <ChatGptIcon className="h-[1.15em] w-[1.15em]" />,
  'Any app': <Link2 size="1.15em" strokeWidth={2.2} aria-hidden />,
  Code: <Mark>{'{}'}</Mark>,
};

function Mark({ children }: { children: ReactNode }) {
  return (
    <span className="font-mono text-[0.9em] font-semibold tracking-[-0.08em]" aria-hidden>
      {children}
    </span>
  );
}

/** What a step asks for sits inside it: the button to press, or the words to copy. */
const STEPS: Record<Way, { title: string; text?: string; use?: ReactNode }[]> = {
  Claude: [
    {
      title: 'Add Orbit',
      text: 'Claude opens with Orbit filled in. Press Add, then Connect.',
      use: <AddToClaude />,
    },
    {
      title: 'Check it’s your account',
      text: 'Orbit shows the email it will connect. You need a membership.',
    },
    {
      title: 'Ask it something',
      text: 'It works in Claude Code too, with the same Claude account.',
      use: <Prompts />,
    },
  ],
  ChatGPT: [
    {
      title: 'Open ChatGPT’s plugins',
      text: 'On the web, press +, then Add custom MCP server. You need a Business, Enterprise or Edu plan, and your admin may have to allow it.',
      use: (
        <Out to={CHATGPT_PLUGINS} testId="api-chatgpt">
          Open ChatGPT
        </Out>
      ),
    },
    {
      title: 'Paste this address',
      text: 'Name it Orbit, choose OAuth, then press Create as a plugin.',
      use: <Code text={MCP_URL} wrap />,
    },
    {
      title: 'Check it’s your account',
      text: 'Orbit shows the email it will connect. You need a membership.',
    },
    { title: 'Ask it something', text: 'Type @ and pick Orbit first.', use: <Prompts /> },
  ],
  'Any app': [
    {
      title: 'Paste this address',
      text: 'Look for connectors or MCP in the app’s settings.',
      use: <Code text={MCP_URL} wrap />,
    },
    {
      title: 'Check it’s your account',
      text: 'Orbit shows the email it will connect. You need a membership.',
    },
    { title: 'Ask it something', use: <Prompts /> },
  ],
  Code: [
    { title: 'Use any MCP library', text: 'This one is TypeScript.' },
    {
      title: 'Sign people in with OAuth',
      text: 'Each person connects their own Orbit, and needs a membership.',
    },
    { title: 'Call a tool', text: 'They are all listed below.' },
  ],
};

/** The four ways to connect, one at a time: the steps on the left, what one will see (or the program) on the right. */
function Connect() {
  const [way, setWay] = useState<Way>('Claude');
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const go = (i: number) => {
    const next = (i + WAYS.length) % WAYS.length;
    setWay(WAYS[next]!);
    tabs.current[next]?.focus();
  };
  return (
    <section id="connect" className={cx(COLUMN, 'scroll-mt-10 pt-24 lg:pt-32')} data-testid="api-connect">
      <h2 className={H2}>Connect in a minute</h2>
      <div
        role="tablist"
        aria-label="Where to use Orbit"
        className="mt-8 flex w-full max-w-full overflow-x-auto sm:gap-1 rounded-full bg-canvas-2 p-1.5 [scrollbar-width:none] sm:w-fit [&::-webkit-scrollbar]:hidden"
      >
        {WAYS.map((w, i) => (
          <button
            key={w}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`way-${i}`}
            aria-selected={w === way}
            aria-controls="way-panel"
            tabIndex={w === way ? 0 : -1}
            onClick={(e) => {
              setWay(w);
              e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') go(i + 1);
              if (e.key === 'ArrowLeft') go(i - 1);
            }}
            className={cx(
              'inline-flex h-11 shrink-0 grow items-center justify-center gap-2 rounded-full px-2.5 text-[15px] font-medium tracking-[-0.02em] whitespace-nowrap transition-colors sm:px-5',
              w === way ? 'bg-ink text-white' : 'text-ink-3 hover:text-ink',
            )}
          >
            <span className="hidden sm:contents">{MARKS[w]}</span>
            {w}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="way-panel"
        aria-labelledby={`way-${WAYS.indexOf(way)}`}
        className="mt-8 grid gap-10 lg:mt-12 lg:min-h-[420px] lg:grid-cols-[1fr_1.15fr] lg:gap-16"
      >
        <ol key={way} className="fade-up min-w-0">
          {STEPS[way].map(({ title, text, use }, i, all) => (
            <li key={title} className="relative flex gap-4 pb-10 last:pb-0 sm:gap-5">
              {i < all.length - 1 && (
                <span className="absolute top-10 bottom-2 left-4 w-px bg-line" aria-hidden />
              )}
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-canvas-2 text-[15px] font-medium"
                aria-hidden
              >
                {i + 1}
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <h3 className="text-[22px] leading-[1.15] font-medium tracking-[-0.04em] sm:text-[26px]">
                  {title}
                </h3>
                {text && (
                  <p className="mt-2 text-[16px] leading-[1.4] tracking-[-0.02em] text-ink-3">{text}</p>
                )}
                {use && <div className="mt-4">{use}</div>}
              </div>
            </li>
          ))}
        </ol>
        <div key={`${way} picture`} className="fade-up min-w-0">
          {way === 'Code' ? <Code text={CODE_SAMPLE} /> : <AccountArt way={way} />}
        </div>
      </div>
    </section>
  );
}

/** Orbit's own Connect page, small: which account it is, and one press. The student in it is made up. */
function AccountArt({ way }: { way: Exclude<Way, 'Code'> }) {
  return (
    <div className="overflow-hidden rounded-[12px] bg-canvas-2 [container-type:inline-size]" aria-hidden>
      <div className="relative grid h-[22em] place-items-center text-[4.4cqw] tracking-[-0.02em] sm:h-[23em] sm:text-[2.9cqw]">
        <div className="flex w-[17em] flex-col items-center rounded-[1.5em] bg-white px-[1.6em] pt-[1.8em] pb-[1.5em] text-center shadow-[0_0.4em_2em_rgba(0,0,0,0.07)]">
          <span className="flex">
            <span className="flex h-[3.3em] w-[3.3em] -rotate-6 items-center justify-center rounded-[0.9em] bg-white shadow-[0_0.1em_0.8em_rgba(0,0,0,0.12)] [&>svg]:h-[2.2em] [&>svg]:w-[2.2em]">
              <Logo size={30} />
            </span>
            <span className="-ml-[0.6em] flex h-[3.3em] w-[3.3em] rotate-6 items-center justify-center rounded-[0.9em] bg-white shadow-[0_0.1em_0.8em_rgba(0,0,0,0.12)]">
              <span className="flex text-[1.65em]">{MARKS[way]}</span>
            </span>
          </span>
          <span className="mt-[1em] text-[1.2em] font-medium tracking-[-0.04em] whitespace-nowrap">
            Connect {way === 'Any app' ? 'your app' : way} to Orbit
          </span>
          <span className="mt-[1.1em] flex items-center gap-[0.6em]">
            <img src={demoFace('Maya')} alt="" loading="lazy" className="h-[1.9em] w-[1.9em] rounded-full" />
            maya@example.edu
          </span>
          <span className="mt-[1.4em] flex h-[2.9em] w-full items-center justify-center rounded-full bg-ink font-medium text-white">
            Connect
          </span>
        </div>
      </div>
    </div>
  );
}

/** Questions to start with. Pressing one copies it, ready to paste into the assistant. */
function Prompts() {
  return (
    <ul className="-mt-1">
      {PROMPTS.map((p) => (
        <li key={p} className="border-b border-line last:border-0">
          <Prompt text={p} />
        </li>
      ))}
    </ul>
  );
}

function Prompt({ text }: { text: string }) {
  const [done, copy] = useCopy(text);
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={done ? 'Copied' : `Copy “${text}”`}
      className="group flex min-h-12 w-full items-center justify-between gap-4 py-2.5 text-left text-[17px] leading-[1.35] tracking-[-0.02em]"
    >
      {text}
      <span className="shrink-0 text-ink-3 transition-colors group-hover:text-ink">
        {done ? (
          <Check size={18} strokeWidth={2} aria-hidden />
        ) : (
          <Copy size={17} strokeWidth={1.9} aria-hidden />
        )}
      </span>
    </button>
  );
}

/** Words to copy, on the grey of the page's pictures. What stands in quotes is green, a note is grey. */
function Code({ text, wrap }: { text: string; wrap?: boolean }) {
  const [done, copy] = useCopy(text);
  return (
    <div className="relative rounded-[12px] bg-canvas-2">
      <pre
        className={cx(
          'p-5 font-mono text-[14px] leading-[1.7] tracking-[-0.02em] text-ink sm:p-8 sm:text-[15px]',
          // the program's first lines are short, so only words that wrap have to keep clear of the button
          wrap ? 'pr-16 break-words whitespace-pre-wrap sm:pr-20' : 'overflow-x-auto',
        )}
        // it scrolls sideways, so a keyboard has to be able to reach it
        tabIndex={wrap ? undefined : 0}
        data-testid="api-code"
      >
        <code>
          {text.split(/('[^']*'|\/\/ .*)/g).map((part, i) => (
            <span
              key={i}
              className={part.startsWith("'") ? 'text-[#217130]' : part.startsWith('// ') ? 'text-ink-3' : ''}
            >
              {part}
            </span>
          ))}
        </code>
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label={done ? 'Copied' : 'Copy'}
        className="absolute top-3 right-3 inline-flex h-11 w-11 items-center justify-center rounded-full bg-white text-ink shadow-[0_3px_12px_rgba(0,0,0,0.1)] transition-[background-color,transform] hover:bg-[#faf9f8] active:scale-95 sm:top-5 sm:right-5"
      >
        {done ? (
          <Check size={18} strokeWidth={2} aria-hidden />
        ) : (
          <Copy size={17} strokeWidth={1.9} aria-hidden />
        )}
      </button>
    </div>
  );
}
