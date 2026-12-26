import { Pause, Play } from 'lucide-react';
import { useState } from 'react';
import { prefersReducedMotion } from './motion';

/** [logo file in /logos, name] */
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

/**
 * The companies students aim for, as one quiet grey line that never stops going by. It claims nothing about who uses
 * Orbit or who got an offer: the marks are only the places students want to work. Moving content that starts by itself
 * needs a way to stop it, so a button pauses the line (so does resting the pointer on it), and it starts still, and
 * scrolls by hand, for anyone who asked their device for less motion.
 */
export function TrustedBy() {
  const [paused, setPaused] = useState(prefersReducedMotion);
  const list = (hidden?: boolean) => (
    <ul
      className="flex shrink-0 items-center gap-14 pr-14 lg:gap-20 lg:pr-20"
      aria-hidden={hidden || undefined}
    >
      {COMPANIES.map(([slug, name]) => (
        <li key={slug} className="flex shrink-0 items-center gap-2.5">
          <img
            src={logo(slug)}
            alt=""
            width={28}
            height={28}
            loading="lazy"
            decoding="async"
            className="h-6 w-6 rounded-[6px] object-contain lg:h-7 lg:w-7"
          />
          <span className="text-[17px] font-medium tracking-[-0.02em] whitespace-nowrap text-ink lg:text-[20px]">
            {name}
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="pt-24 lg:pt-32" data-testid="trusted-by" aria-label="Where students want to work">
      <div className="flex items-center justify-between gap-4 px-4 lg:px-8">
        <p className="text-[17px] font-medium tracking-[-0.02em] text-ink-3 lg:text-[20px]" aria-hidden>
          Where students want to work
        </p>
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          aria-pressed={paused}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2 text-[13px] text-ink-3 hover:text-ink"
          data-testid="trusted-pause"
        >
          {paused ? <Play size={12} aria-hidden /> : <Pause size={12} aria-hidden />}
          {paused ? 'Play' : 'Pause'}
          <span className="sr-only"> the moving logos</span>
        </button>
      </div>
      <div className="trusted-line mt-6 overflow-hidden lg:mt-8" data-testid="trusted-companies">
        <span className="sr-only">{COMPANIES.map(([, n]) => n).join(', ')}</span>
        <div
          className="trusted-climb flex w-max opacity-55 grayscale"
          style={{ animationPlayState: paused ? 'paused' : undefined }}
          data-paused={paused || undefined}
        >
          {list()}
          {list(true)}
        </div>
      </div>
    </section>
  );
}
