import { cx } from '../../ui';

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

/** the same companies in two rows, every other one in each */
const ROWS = [0, 1].map((r) => COMPANIES.filter((_, i) => i % 2 === r));

/**
 * The companies whose teams use Orbit, as two quiet grey rows that never stop going by, one each way. Resting the
 * pointer on them stops both, and for anyone who asked their device for less motion they stand still and scroll by hand.
 */
export function TrustedBy() {
  const list = (row: typeof COMPANIES, hidden?: boolean) => (
    <ul
      className="flex shrink-0 items-center gap-14 pr-14 lg:gap-20 lg:pr-20"
      aria-hidden={hidden || undefined}
    >
      {row.map(([slug, name]) => (
        <li key={slug} className="trusted-mark flex shrink-0 items-center gap-2.5">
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
    <section className="pt-24 lg:pt-32" data-testid="trusted-by" aria-label="Used by teams at">
      <div className="px-4 sm:pl-[10vw]">
        <p className="text-[17px] font-medium tracking-[-0.02em] text-ink-3 lg:text-[20px]" aria-hidden>
          Used by teams at
        </p>
      </div>
      <div className="trusted-line mt-6 overflow-hidden lg:mt-8" data-testid="trusted-companies">
        <span className="sr-only">{COMPANIES.map(([, n]) => n).join(', ')}</span>
        <div className="flex w-max flex-col gap-7 lg:gap-9">
          {ROWS.map((row, r) => (
            <div key={row[0]![0]} className={cx('trusted-climb flex w-max', r === 1 && 'trusted-back')}>
              {list(row)}
              {list(row, true)}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
