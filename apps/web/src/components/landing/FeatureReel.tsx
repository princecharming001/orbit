import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { Logo } from '../Logo';
import { CalendarIcon, GmailIcon, LinkedInIcon } from './AppIcons';
import { useBeat, usePlaying } from './motion';

/**
 * What Orbit does, as a row of square tiles that scrolls sideways. Each tile plays one small loop drawn in code from
 * the sample network's made-up people. Sizes inside a tile are in em, and the tile sets the em from its own width, so
 * a picture is the same on a phone and a laptop.
 */
export function FeatureReel({ google }: { google: boolean }) {
  const tiles: { title: string; text: string; art: (on: boolean) => ReactNode }[] = [
    {
      title: 'Find the right people',
      text: 'See who is worth meeting at the places you want to go.',
      art: (on) => <FindArt on={on} />,
    },
    {
      title: 'Get a warm intro',
      text: 'See who you already know that can introduce you.',
      art: (on) => <IntroArt on={on} />,
    },
    {
      title: 'Write like yourself',
      text: 'Every message is drafted in your voice. You press send.',
      art: (on) => <WriteArt on={on} />,
    },
    {
      title: 'Keep track of every chat',
      text: 'One board for every conversation, with its next step.',
      art: (on) => <TrackArt on={on} />,
    },
    {
      title: 'Walk in ready',
      text: 'A short prep before each call, so you know what to say.',
      art: (on) => <PrepArt on={on} />,
    },
    google
      ? {
          title: 'Connect your accounts',
          text: 'LinkedIn, Gmail and Calendar, each through its own sign-in.',
          art: (on) => <ConnectArt on={on} google />,
        }
      : {
          title: 'Start with one file',
          text: 'Upload your LinkedIn connections and Orbit does the rest.',
          art: (on) => <ConnectArt on={on} google={false} />,
        },
  ];
  return (
    <section id="features-reel" className="scroll-mt-10 pt-24 lg:pt-32" data-testid="lp-reel">
      <h2 className="px-4 text-[32px] leading-none font-medium tracking-[-0.04em] text-balance text-ink sm:text-[48px] lg:px-8">
        Every coffee chat, without the busywork
      </h2>
      {/* the arrows sit half way down the squares, not the words under them */}
      <SideScroller className="mt-8" band="h-[min(73vw,384px)]" gap={24} testId="lp-reel-row">
        {tiles.map((t) => (
          <Tile key={t.title} {...t} />
        ))}
      </SideScroller>
    </section>
  );
}

/**
 * A row that scrolls sideways, by hand or one item at a time with the two round arrows. `band` is the height of the
 * strip the arrows are centred in, from the top of the row.
 */
export function SideScroller({
  children,
  className,
  band,
  gap,
  testId,
}: {
  children: ReactNode;
  className?: string;
  band: string;
  gap: number;
  testId?: string;
}) {
  const row = useRef<HTMLUListElement>(null);
  const [ends, setEnds] = useState({ start: true, end: false });
  const measure = () => {
    const el = row.current;
    if (el)
      setEnds({
        start: el.scrollLeft < 8,
        end: el.scrollLeft + el.clientWidth > el.scrollWidth - 8,
      });
  };
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const move = (by: 1 | -1) => {
    const el = row.current;
    const item = el?.firstElementChild;
    if (el && item) el.scrollBy({ left: by * (item.clientWidth + gap), behavior: 'smooth' });
  };
  return (
    <div className={cx('relative', className)}>
      <ul
        ref={row}
        onScroll={measure}
        className="flex overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:px-8 [&::-webkit-scrollbar]:hidden"
        style={{ gap }}
        data-testid={testId}
      >
        {children}
      </ul>
      <div
        className={cx(
          'pointer-events-none absolute inset-x-4 top-0 flex items-center justify-between lg:inset-x-8',
          band,
        )}
      >
        <Arrow label="Back" hidden={ends.start} onClick={() => move(-1)}>
          <ChevronLeft size={19} strokeWidth={1.9} aria-hidden />
        </Arrow>
        <Arrow label="More" hidden={ends.end} onClick={() => move(1)}>
          <ChevronRight size={19} strokeWidth={1.9} aria-hidden />
        </Arrow>
      </div>
    </div>
  );
}

function Arrow({
  label,
  hidden,
  onClick,
  children,
}: {
  label: string;
  hidden: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={hidden}
      className="pointer-events-auto inline-flex h-10 w-10 items-center justify-center rounded-full bg-white text-ink shadow-[0_3px_12px_rgba(0,0,0,0.1)] transition-[opacity,transform,background-color] hover:bg-canvas-2 active:scale-95 disabled:pointer-events-none disabled:opacity-0"
    >
      {children}
    </button>
  );
}

function Tile({ title, text, art }: { title: string; text: string; art: (on: boolean) => ReactNode }) {
  const [ref, on] = usePlaying<HTMLLIElement>();
  return (
    <li ref={ref} className="w-[min(73vw,384px)] shrink-0" data-testid="lp-reel-tile">
      <div className="aspect-square overflow-hidden rounded-[12px] bg-canvas-2 [container-type:inline-size]">
        <div className="relative h-full w-full text-[4.1667cqw] text-ink" aria-hidden>
          {art(on)}
        </div>
      </div>
      <h3 className="mt-5 text-[22px] leading-[1.15] font-medium tracking-[-0.04em] text-ink sm:text-[26px]">
        {title}
      </h3>
      <p className="mt-2 text-[16px] leading-[1.4] tracking-[-0.02em] text-ink-3">{text}</p>
    </li>
  );
}

const EASE = 'duration-500 ease-[cubic-bezier(0.3,1.2,0.5,1)]';
const logo = (file: string) => `${import.meta.env.BASE_URL}logos/${file}.png`;

function Face({ name, size, className }: { name: string; size: number; className?: string }) {
  // the sample network's Priya at Figma is its second Priya
  const nth = name === 'Priya' ? 2 : 1;
  return (
    <img
      src={demoFace(name, nth)}
      alt=""
      loading="lazy"
      className={cx('shrink-0 rounded-full object-cover', className)}
      style={{ width: `${size}em`, height: `${size}em` }}
    />
  );
}

function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cx(
        'inline-flex h-[2.6em] items-center gap-[0.5em] rounded-[0.8em] bg-black/[0.055] px-[0.7em] font-medium tracking-[-0.03em]',
        className,
      )}
    >
      {children}
    </span>
  );
}

const PLACES: { file: string; name: string; people: string[] }[] = [
  { file: 'stripe', name: 'Stripe', people: ['Maya', 'Noah', 'Yuki', 'Amara', 'Felix', 'Mei'] },
  { file: 'figma', name: 'Figma', people: ['Hannah', 'Priya', 'Zara', 'Omar', 'Lucas', 'Ava'] },
  { file: 'notion', name: 'Notion', people: ['Jonah', 'Caleb', 'Grace', 'Mateo', 'Ruth', 'Kai'] },
];
const SPOTS: [x: number, y: number, size: number][] = [
  [-6.4, -5.2, 4.4],
  [0.6, -7.2, 3.6],
  [6.8, -4.4, 4.8],
  [6, 5.4, 3.8],
  [-0.4, 7, 4.8],
  [-6.8, 4.4, 3.6],
];

/** A company's name, then the people there. */
function FindArt({ on }: { on: boolean }) {
  const i = useBeat(on, PLACES.length * 4, 850, 1);
  const place = PLACES[Math.floor(i / 4)]!;
  const out = i % 4 === 1 || i % 4 === 2;
  return (
    <div className="absolute inset-0 grid place-items-center">
      {SPOTS.map(([x, y, size], k) => (
        <span
          key={size + x}
          className={cx('col-start-1 row-start-1 transition-[transform,opacity]', EASE)}
          style={{
            transform: out ? `translate(${x}em, ${y}em)` : 'scale(0.2)',
            opacity: out ? 1 : 0,
            transitionDelay: `${k * 35}ms`,
          }}
        >
          <Face name={place.people[k]!} size={size} />
        </span>
      ))}
      <Pill className="relative col-start-1 row-start-1 bg-[#eae8e5]">
        <img src={logo(place.file)} alt="" className="h-[1.4em] w-[1.4em] rounded-[0.35em] object-contain" />
        <span className="text-[1.15em]">{place.name}</span>
      </Pill>
    </div>
  );
}

/** Someone you know, the person they know, and where that person works, one after another. */
function IntroArt({ on }: { on: boolean }) {
  const i = useBeat(on, 7, 700, 5);
  const line = (k: number) =>
    cx(
      'flex items-center gap-[0.45em] transition-[transform,opacity,filter]',
      EASE,
      (i < k || i === 6) && 'translate-y-[0.8em] opacity-0 blur-[6px]',
    );
  return (
    <div className="absolute inset-0 flex flex-col justify-center gap-[0.35em] pl-[5.2em] text-[1.3em] tracking-[-0.03em]">
      <div className={line(0)}>
        <Pill>
          <Face name="Theo" size={1.6} /> Theo
        </Pill>
        knows
      </div>
      <div className={line(1)}>
        <Pill>
          <Face name="Priya" size={1.6} /> Priya
        </Pill>
        at
      </div>
      <div className={line(2)}>
        <Pill>
          <img src={logo('figma')} alt="" className="h-[1.4em] w-[1.4em] rounded-[0.35em] object-contain" />
          Figma
        </Pill>
      </div>
    </div>
  );
}

const NOTE = 'Hi Theo, how is the new team? I saw you worked with Priya. Could you introduce us?'.split(' ');

/** A message writes itself, and waits for the student to press Send. */
function WriteArt({ on }: { on: boolean }) {
  const i = useBeat(on, 44, 150, NOTE.length + 2);
  const press = i === 26 || i === 27;
  const sent = i > 27;
  return (
    <div className="absolute inset-x-[3em] top-[3.4em] bottom-0 flex flex-col rounded-t-[1.5em] bg-white p-[1.3em] shadow-[0_0_2em_rgba(0,0,0,0.05)]">
      <div className="flex items-center gap-[0.6em] font-medium tracking-[-0.02em]">
        <Face name="Theo" size={2.2} /> Theo
      </div>
      <p className="mt-[1.1em] h-[9.4em] text-[1.12em] leading-[1.5] tracking-[-0.02em]">
        {NOTE.map((w, k) => (
          <span
            // the same word can come twice: its place in the sentence is what tells it apart
            key={k}
            className={cx('transition-opacity duration-300', k > i && 'opacity-0')}
          >
            {w}{' '}
          </span>
        ))}
      </p>
      <span
        className={cx(
          'mt-[0.6em] inline-flex h-[2.7em] items-center gap-[0.4em] self-end rounded-full bg-ink px-[1.3em] font-medium text-white transition-transform duration-200',
          press && 'scale-90',
        )}
      >
        {sent && <Check size="1.1em" strokeWidth={2.5} />}
        {sent ? 'Sent' : 'Send'}
      </span>
    </div>
  );
}

const STAGES: { name: string; people: [name: string, next: string][] }[] = [
  {
    name: 'Sent',
    people: [
      ['Noah', 'Follow up Thursday'],
      ['Grace', 'Follow up Friday'],
      ['Kai', 'Sent today'],
    ],
  },
  {
    name: 'Replied',
    people: [
      ['Hannah', 'Pick a time'],
      ['Daniel', 'Pick a time'],
      ['Zara', 'Write back'],
    ],
  },
  {
    name: 'Met',
    people: [
      ['Maya', 'Say thank you'],
      ['Jonah', 'Check in next month'],
      ['Lena', 'Check in next month'],
    ],
  },
];

/** The board's stages in a phone: the black pill moves on, and the people under it change. */
function TrackArt({ on }: { on: boolean }) {
  const i = useBeat(on, STAGES.length, 1900, 1);
  return (
    <div className="absolute inset-x-[3.4em] top-[3em] bottom-0 rounded-t-[1.5em] bg-white p-[0.9em] pt-[1.6em] shadow-[0_0_2em_rgba(0,0,0,0.05)]">
      <div className="relative grid h-[3em] grid-cols-3 items-center rounded-full border border-black/[0.07] p-[0.25em]">
        <span
          className={cx(
            'absolute inset-y-[0.25em] left-[0.25em] rounded-full bg-ink transition-transform',
            EASE,
          )}
          style={{ width: 'calc((100% - 0.5em) / 3)', transform: `translateX(${i * 100}%)` }}
        />
        {STAGES.map((s, k) => (
          <span
            key={s.name}
            className={cx(
              'relative text-center text-[0.92em] font-medium transition-colors duration-300',
              k === i && 'text-white',
            )}
          >
            {s.name}
          </span>
        ))}
      </div>
      <div className="relative mt-[1em]">
        {STAGES.map((s, k) => (
          <div
            key={s.name}
            className={cx(
              'absolute inset-x-0 top-0 transition-[transform,opacity,filter] duration-500',
              k !== i && 'translate-y-[0.8em] opacity-0 blur-[5px]',
            )}
          >
            {s.people.map(([name, next]) => (
              <div key={name} className="flex items-center gap-[0.8em] px-[0.4em] py-[0.65em]">
                <Face name={name} size={2.8} />
                <span className="leading-[1.3] tracking-[-0.02em]">
                  <span className="block font-medium">{name}</span>
                  <span className="block text-[0.86em] text-ink-3">{next}</span>
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const PREP: [label: string, line: string][] = [
  ['In common', 'You both went to Cornell'],
  ['Ask about', 'Moving from Vercel to Figma'],
  ['Last time', 'Offered to look at your portfolio'],
];

/** Three prep cards in a stack; the front one goes to the back. */
function PrepArt({ on }: { on: boolean }) {
  const i = useBeat(on, PREP.length, 2000, 0);
  return (
    <div className="absolute inset-0 grid place-items-center">
      {PREP.map(([label, line], k) => {
        const at = (k - i + PREP.length) % PREP.length;
        return (
          <div
            key={label}
            className={cx(
              'col-start-1 row-start-1 flex h-[9.4em] w-[15.5em] flex-col justify-between rounded-[1.2em] bg-white p-[1.2em] shadow-[0_0.4em_2em_rgba(0,0,0,0.07)] transition-[transform,opacity]',
              EASE,
            )}
            style={{
              transform: `translateY(${at * -1.5 + 1.2}em) scale(${1 - at * 0.08})`,
              zIndex: PREP.length - at,
              opacity: 1 - at * 0.25,
            }}
          >
            <span className="flex items-center gap-[0.6em] text-[0.92em] text-ink-3">
              <Face name="Priya" size={2} /> {label}
            </span>
            <span className="text-[1.3em] leading-[1.2] font-medium tracking-[-0.03em]">{line}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Orbit in the middle, and what it reads going round it. */
function ConnectArt({ on, google }: { on: boolean; google: boolean }) {
  const app = (icon: ReactNode) => (
    <span className="inline-flex h-[3.6em] w-[3.6em] items-center justify-center rounded-[1em] bg-white shadow-[0_0.2em_1em_rgba(0,0,0,0.07)] [&>svg]:h-[1.9em] [&>svg]:w-[1.9em]">
      {icon}
    </span>
  );
  const face = (n: string) => <Face name={n} size={3.2} />;
  const around: [key: string, node: ReactNode][] = google
    ? [
        ['linkedin', app(<LinkedInIcon />)],
        ['maya', face('Maya')],
        ['gmail', app(<GmailIcon />)],
        ['omar', face('Omar')],
        ['calendar', app(<CalendarIcon />)],
        ['hannah', face('Hannah')],
      ]
    : [
        ['linkedin', app(<LinkedInIcon />)],
        ['maya', face('Maya')],
        ['omar', face('Omar')],
        ['hannah', face('Hannah')],
        ['daniel', face('Daniel')],
        ['zara', face('Zara')],
      ];
  const play = { animationPlayState: on ? 'running' : 'paused' } as const;
  return (
    <div className="absolute inset-0 grid place-items-center">
      <span className="col-start-1 row-start-1 h-[14em] w-[14em] rounded-full border border-black/[0.08]" />
      <span className="col-start-1 row-start-1 [&>svg]:h-[3.4em] [&>svg]:w-[3.4em]">
        <Logo size={54} />
      </span>
      <div className="lp-turn relative col-start-1 row-start-1 h-[14em] w-[14em]" style={play}>
        {around.map(([key, node], k) => {
          const a = (k / around.length) * Math.PI * 2 - Math.PI / 2;
          return (
            <span
              key={key}
              className="absolute -translate-x-1/2 -translate-y-1/2"
              style={{ left: `${50 + 50 * Math.cos(a)}%`, top: `${50 + 50 * Math.sin(a)}%` }}
            >
              <span className="lp-turn-back block" style={play}>
                {node}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
