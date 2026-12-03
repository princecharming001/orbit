import { Pause, Play } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../ui';

/** [logo file in /logos, name] */
const SCHOOLS: [string, string][] = [
  ['harvard', 'Harvard'],
  ['stanford', 'Stanford'],
  ['mit', 'MIT'],
  ['yale', 'Yale'],
  ['princeton', 'Princeton'],
  ['columbia', 'Columbia'],
  ['penn', 'Penn'],
  ['cornell', 'Cornell'],
  ['berkeley', 'UC Berkeley'],
  ['brown', 'Brown'],
  ['uchicago', 'UChicago'],
  ['dartmouth', 'Dartmouth'],
  ['umich', 'Michigan'],
  ['ucla', 'UCLA'],
  ['duke', 'Duke'],
  ['northwestern', 'Northwestern'],
  ['nyu', 'NYU'],
  ['cmu', 'Carnegie Mellon'],
  ['georgetown', 'Georgetown'],
  ['jhu', 'Johns Hopkins'],
  ['caltech', 'Caltech'],
  ['utexas', 'UT Austin'],
  ['gatech', 'Georgia Tech'],
  ['usc', 'USC'],
  ['uva', 'UVA'],
  ['rice', 'Rice'],
  ['notredame', 'Notre Dame'],
  ['vanderbilt', 'Vanderbilt'],
  ['wustl', 'WashU'],
  ['illinois', 'Illinois'],
];

const COMPANIES: [string, string][] = [
  ['google', 'Google'],
  ['openai', 'OpenAI'],
  ['goldman', 'Goldman Sachs'],
  ['mckinsey', 'McKinsey'],
  ['apple', 'Apple'],
  ['janestreet', 'Jane Street'],
  ['anthropic', 'Anthropic'],
  ['stripe', 'Stripe'],
  ['bcg', 'BCG'],
  ['meta', 'Meta'],
  ['citadel', 'Citadel'],
  ['nvidia', 'NVIDIA'],
  ['blackstone', 'Blackstone'],
  ['figma', 'Figma'],
  ['microsoft', 'Microsoft'],
  ['jpmorgan', 'J.P. Morgan'],
  ['bain', 'Bain'],
  ['databricks', 'Databricks'],
  ['amazon', 'Amazon'],
  ['twosigma', 'Two Sigma'],
  ['ramp', 'Ramp'],
  ['morganstanley', 'Morgan Stanley'],
  ['netflix', 'Netflix'],
  ['palantir', 'Palantir'],
  ['airbnb', 'Airbnb'],
  ['scale', 'Scale AI'],
  ['tesla', 'Tesla'],
  ['notion', 'Notion'],
  ['linear', 'Linear'],
];

const logo = (slug: string) => `${import.meta.env.BASE_URL}logos/${slug}.png`;

function Column({
  items,
  label,
  down,
  testId,
  paused,
}: {
  items: [string, string][];
  label: string;
  down?: boolean;
  testId: string;
  paused: boolean;
}) {
  const list = (hidden?: boolean) => (
    <ul className="flex flex-col gap-2.5 pb-2.5" aria-hidden={hidden || undefined}>
      {items.map(([slug, name]) => (
        <li
          key={slug}
          className="flex h-11 items-center gap-2 rounded-[13px] border border-line/80 bg-canvas px-2.5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] sm:h-12 sm:gap-3 sm:rounded-[14px] sm:px-3.5"
        >
          <img
            src={logo(slug)}
            alt=""
            width={26}
            height={26}
            loading="lazy"
            decoding="async"
            className="h-[22px] w-[22px] shrink-0 rounded-[6px] object-contain sm:h-[26px] sm:w-[26px] sm:rounded-[7px]"
          />
          <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-ink sm:text-[14px]">
            {name}
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="min-w-0">
      <p className="mb-3 px-1 text-[12.5px] text-ink-3" aria-hidden>
        {label}
      </p>
      <div className="trusted-column relative h-[300px] overflow-hidden lg:h-[380px]" data-testid={testId}>
        <span className="sr-only">
          {label}: {items.map(([, n]) => n).join(', ')}
        </span>
        <div
          className={cx('trusted-climb', down && 'trusted-climb-down')}
          style={{
            animationDuration: `${items.length * 3.2}s`,
            animationPlayState: paused ? 'paused' : undefined,
          }}
          data-paused={paused || undefined}
        >
          {list()}
          {list(true)}
        </div>
      </div>
    </div>
  );
}

/** Whether the student asked their device for less motion: the columns then start still. */
function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

/**
 * The universities students study at, going up, and the companies they recruit for roles at, coming down: two columns
 * drifting past each other. It claims nothing about who uses Orbit: the marks are only the places students aim for.
 * Moving content that starts by itself needs a way to stop it, so a button pauses both columns, and they start still
 * for anyone who asked their device for less motion. Sits beside the hero's headline on a wide screen and under it on
 * a phone.
 */
export function TrustedBy() {
  const [paused, setPaused] = useState(prefersReducedMotion);
  return (
    <div className="min-w-0" data-testid="trusted-by" role="group" aria-label="Schools and companies">
      <div className="flex items-center justify-end px-1">
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          aria-pressed={paused}
          className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-[12.5px] text-ink-3 hover:text-ink"
          data-testid="trusted-pause"
        >
          {paused ? <Play size={12} aria-hidden /> : <Pause size={12} aria-hidden />}
          {paused ? 'Play' : 'Pause'}
          <span className="sr-only"> the moving logos</span>
        </button>
      </div>
      <div className="mt-1 grid grid-cols-2 gap-2.5 sm:gap-3">
        <Column items={SCHOOLS} label="Studying at" testId="trusted-schools" paused={paused} />
        <Column
          items={COMPANIES}
          label="Students recruit for roles at"
          down
          testId="trusted-companies"
          paused={paused}
        />
      </div>
    </div>
  );
}
