import { Check } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { Logo } from '../Logo';
import { ClaudeIcon } from './AppIcons';
import { usePlaying } from './motion';

const BEAT = 650;
/** beats one question is on the screen; the answer is whole from beat 5 on */
const BEATS = 12;
const WHOLE = 8;

const ASKS: { ask: string; say: string; art: (beat: number) => ReactNode }[] = [
  {
    ask: 'Who do I know at Stripe?',
    say: 'Three people. You know Maya best.',
    art: (b) => (
      <Rows
        beat={b}
        rows={[
          ['Maya', 'Product', 'Talked last week'],
          ['Noah', 'Engineer', 'Met in October'],
          ['Yuki', 'Designer', 'Same school'],
        ]}
      />
    ),
  },
  {
    ask: 'Who can introduce me to Priya?',
    say: 'Theo. They worked together, and you talk often.',
    art: (b) => <Route beat={b} />,
  },
  {
    ask: 'Ask Theo for the intro',
    say: 'Here it is, in your words.',
    art: (b) => <Draft beat={b} />,
  },
  {
    ask: 'Who should I follow up with today?',
    say: 'These three are waiting.',
    art: (b) => (
      <Rows
        beat={b}
        rows={[
          ['Hannah', 'Replied yesterday', 'Pick a time'],
          ['Grace', 'No reply in 5 days', 'Follow up'],
          ['Daniel', 'You met on Monday', 'Say thank you'],
        ]}
      />
    ),
  },
];

/**
 * A chat with Claude that uses Orbit, one question after another. Pressing a question shows its answer. Everyone in it
 * is made up. Sizes inside the chat are in em, set from its own width, so it is the same picture on every screen.
 */
export function AskClaude() {
  const [ref, on] = usePlaying<HTMLDivElement>();
  const [{ at, beat }, setNow] = useState({ at: 0, beat: WHOLE });
  useEffect(() => {
    if (!on) return;
    setNow((v) => ({ at: v.at, beat: 0 }));
    const t = setInterval(
      () =>
        setNow((v) =>
          v.beat < BEATS ? { at: v.at, beat: v.beat + 1 } : { at: (v.at + 1) % ASKS.length, beat: 0 },
        ),
      BEAT,
    );
    return () => clearInterval(t);
  }, [on]);
  const now = ASKS[at]!;
  return (
    <div ref={ref} className="grid items-center gap-8 lg:grid-cols-[1fr_1.15fr] lg:gap-16">
      <ul className="flex flex-col items-start">
        {ASKS.map((a, i) => (
          <li key={a.ask}>
            <button
              type="button"
              onClick={() => setNow({ at: i, beat: on ? 0 : WHOLE })}
              aria-pressed={i === at}
              className={cx(
                'py-2 text-left text-[22px] leading-[1.2] font-medium tracking-[-0.035em] transition-colors duration-300 sm:text-[28px] lg:py-3 lg:text-[28px] xl:text-[30px]',
                i === at ? 'text-ink' : 'text-[#8d877f] hover:text-ink-2',
              )}
            >
              {a.ask}
            </button>
          </li>
        ))}
      </ul>
      <div className="overflow-hidden rounded-[12px] bg-canvas-2 [container-type:inline-size]" aria-hidden>
        <div className="flex h-[25.5em] flex-col px-[2em] pt-[2em] text-[4.35cqw] tracking-[-0.02em] text-ink sm:h-[26em] sm:px-[3em] sm:text-[3.1cqw]">
          <p
            key={`q${at}`}
            className="fade-up max-w-[88%] self-end rounded-[1.15em] rounded-br-[0.35em] bg-[#e9e7e3] px-[1em] py-[0.65em] leading-[1.35]"
          >
            {now.ask}
          </p>
          <div className="mt-[1.5em] flex items-center gap-[0.7em]">
            <ClaudeIcon className={cx('h-[1.5em] w-[1.5em] shrink-0', beat > 0 && beat < 3 && 'lp-think')} />
            {beat < 3 ? (
              <span
                key="look"
                className={cx(
                  'inline-flex items-center gap-[0.4em] text-ink-3 transition-opacity duration-300 [&>svg]:h-[1.25em] [&>svg]:w-[1.25em]',
                  beat < 1 && 'opacity-0',
                )}
              >
                Looking in <Logo size={18} /> Orbit
              </span>
            ) : (
              <span key="say" className="fade-up font-medium">
                {now.say}
              </span>
            )}
          </div>
          <div
            key={at}
            className={cx(
              'mt-[1.2em] flex-1 rounded-t-[1.3em] bg-white p-[1.2em] shadow-[0_0_2em_rgba(0,0,0,0.05)] transition-[translate,opacity] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]',
              beat < 4 && 'translate-y-[4em] opacity-0',
            )}
          >
            {now.art(beat)}
          </div>
        </div>
      </div>
    </div>
  );
}

function Face({ name, size }: { name: string; size: number }) {
  return (
    <img
      // the sample network's Priya at Figma is its second Priya
      src={demoFace(name, name === 'Priya' ? 2 : 1)}
      alt=""
      loading="lazy"
      className="shrink-0 rounded-full object-cover"
      style={{ width: `${size}em`, height: `${size}em` }}
    />
  );
}

function Rows({ rows, beat }: { rows: [name: string, about: string, next: string][]; beat: number }) {
  return (
    <div className="flex flex-col">
      {rows.map(([name, about, next], k) => (
        <div
          key={name}
          className={cx(
            'flex items-center gap-[0.9em] py-[0.7em] transition-[translate,opacity] duration-500 ease-out',
            beat < 4 + k * 0.5 && 'translate-y-[0.6em] opacity-0',
          )}
          style={{ transitionDelay: `${k * 90}ms` }}
        >
          <Face name={name} size={2.9} />
          <span className="min-w-0 leading-[1.3]">
            <span className="block font-medium">{name}</span>
            <span className="block text-[0.88em] text-ink-3">{about}</span>
          </span>
          <span className="ml-auto text-[0.88em] whitespace-nowrap text-ink-3">{next}</span>
        </div>
      ))}
    </div>
  );
}

/** You, the person you know, and who they know, on one string. */
function Route({ beat }: { beat: number }) {
  const stops: [string, string][] = [
    ['Maya', 'You'],
    ['Theo', 'Theo'],
    ['Priya', 'Priya'],
  ];
  return (
    <div className="relative mt-[2.4em] flex items-start justify-between px-[1.2em]">
      <svg
        viewBox="0 0 300 40"
        preserveAspectRatio="none"
        className="absolute inset-x-[3em] top-[0.7em] h-[2.6em] w-[calc(100%-6em)]"
        fill="none"
        aria-hidden
      >
        {['#d4367c', '#f769ab', '#9139ba', '#f6b823', '#3573c0', '#2a8a3d'].map((c, i) => (
          <path
            key={c}
            d={`M0 20C50 ${4 + i * 6} 100 ${36 - i * 6} 150 20S250 ${2 + i * 7} 300 20`}
            stroke={c}
            strokeWidth="1.4"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            strokeDasharray="1"
            strokeDashoffset={beat < 5 ? 1 : 0}
            className="transition-[stroke-dashoffset] duration-1000 ease-out"
            style={{ transitionDelay: `${i * 60}ms` }}
          />
        ))}
      </svg>
      {stops.map(([face, name], k) => (
        <span
          key={name}
          className={cx(
            'relative flex w-[4.4em] flex-col items-center gap-[0.6em] text-center transition-[scale,opacity] duration-500',
            beat < 4 + k && 'scale-75 opacity-0',
          )}
        >
          <span className="rounded-full border-[0.2em] border-white">
            {name === 'You' ? (
              <span className="flex h-[3.7em] w-[3.7em] items-center justify-center rounded-full bg-ink font-medium text-white">
                You
              </span>
            ) : (
              <Face name={face} size={3.7} />
            )}
          </span>
          {name !== 'You' && (
            <span className="leading-[1.3]">
              <span className="block font-medium">{name}</span>
              <span className="block text-[0.88em] text-ink-3">{name === 'Theo' ? 'Vercel' : 'Figma'}</span>
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

const NOTE = 'Hi Theo, how is the new team? I saw you worked with Priya. Could you introduce us?'.split(' ');

/** The Send box: the words arrive, and wait for the press. */
function Draft({ beat }: { beat: number }) {
  const sent = beat > 10;
  return (
    <div className="flex h-full flex-col">
      <span className="flex items-center gap-[0.7em] font-medium">
        <Face name="Theo" size={2.3} /> Theo
      </span>
      <p className="mt-[1em] text-[1.08em] leading-[1.5]">
        {NOTE.map((w, k) => (
          <span
            key={k}
            className={cx('transition-opacity duration-300', beat < 5 && 'opacity-0')}
            style={{ transitionDelay: `${k * 45}ms` }}
          >
            {w}{' '}
          </span>
        ))}
      </p>
      <span
        className={cx(
          'mt-[1.2em] inline-flex h-[2.7em] items-center gap-[0.4em] self-end rounded-full bg-ink px-[1.4em] font-medium text-white transition-transform duration-200',
          beat === 10 && 'scale-90',
        )}
      >
        {sent && <Check size="1.1em" strokeWidth={2.5} />}
        {sent ? 'Sent' : 'Send'}
      </span>
    </div>
  );
}
