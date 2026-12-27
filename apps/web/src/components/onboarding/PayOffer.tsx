import {
  dollars,
  type MembershipPlan,
  perMonth,
  planLength,
  savedPercent,
} from '../../engine/membershipPlans';
import { cx } from '../../ui';
import blue from './mini-stars/star-blue.webp';
import blueStill from './mini-stars/star-blue-still.webp';
import gold from './mini-stars/star-gold.webp';
import goldStill from './mini-stars/star-gold-still.webp';
import green from './mini-stars/star-green.webp';
import greenStill from './mini-stars/star-green-still.webp';
import purple from './mini-stars/star-purple.webp';
import purpleStill from './mini-stars/star-purple-still.webp';
import red from './mini-stars/star-red.webp';
import redStill from './mini-stars/star-red-still.webp';

/** What a member gets, each beside a small star of its own colour (made in Blender: scripts/mini-stars.py). */
const FEATURES = [
  { star: blue, still: blueStill, what: "Search your friends' networks", how: 'all at once' },
  { star: red, still: redStill, what: 'Know who you are closest to', how: 'before you ask' },
  { star: gold, still: goldStill, what: 'Messages in your own words', how: 'ready to send' },
  { star: purple, still: purpleStill, what: 'Warm-ups and follow-ups', how: 'always on time' },
  { star: green, still: greenStill, what: 'Call prep and a morning brief', how: 'done for you' },
];

export function PayFeatures() {
  return (
    <ul className="mt-2 md:mt-6" data-testid="ob-pay-features">
      {FEATURES.map((f) => (
        <li
          key={f.what}
          className="flex items-center gap-2.5 py-1 text-[13.5px] leading-[20px] tracking-[-0.01em] text-ink-3 max-[379px]:text-[12.5px] md:gap-3 md:py-2 md:text-[15.5px]"
        >
          {/* the turning star; one that stands still for a student who asked for less motion */}
          <picture className="shrink-0">
            <source srcSet={f.still} media="(prefers-reduced-motion: reduce)" />
            <img src={f.star} alt="" width={78} height={78} className="size-[26px] md:size-8" />
          </picture>
          <span>
            <b className="font-semibold text-ink">{f.what}</b> {f.how}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The plans side by side in one bar of glass; the piece over the picked one slides to the next. */
export function PayPlans({
  plans,
  picked,
  onPick,
}: {
  plans: MembershipPlan[];
  picked?: string;
  onPick: (id: string) => void;
}) {
  const at = plans.findIndex((p) => p.id === picked);
  const columns = { gridTemplateColumns: `repeat(${plans.length}, minmax(0, 1fr))` };
  return (
    <fieldset
      className="pay-glass relative mt-5 grid rounded-[22px] md:mt-8"
      style={columns}
      data-testid="ob-pay-plans"
    >
      <legend className="sr-only">How long to join for</legend>
      <span
        aria-hidden
        className={cx('pay-glass-picked absolute inset-y-0 left-0 rounded-[22px]', at < 0 && 'hidden')}
        style={{ width: `${100 / plans.length}%`, transform: `translateX(${at * 100}%)` }}
      />
      {plans.map((p) => {
        const saved = savedPercent(p, plans);
        return (
          <label
            key={p.id}
            className="relative cursor-pointer rounded-[22px] py-3 text-center text-[14px] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
            data-testid={`ob-pay-plan-${p.id}`}
          >
            <input
              type="radio"
              name="ob-pay-plan"
              checked={p.id === picked}
              onChange={() => onPick(p.id)}
              className="sr-only"
            />
            {saved > 0 ? (
              <span className="absolute -top-[9px] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink px-2 py-[3px] text-[11px] font-medium leading-none text-white">
                Save {saved}%
              </span>
            ) : null}
            <span className="block font-semibold text-ink">
              {p.months === 1 ? 'Monthly' : planLength(p.months)}
            </span>
            <span className="block text-ink-2">{dollars(perMonth(p))} a month</span>
          </label>
        );
      })}
    </fieldset>
  );
}
