/**
 * The picture on the welcome card: a small piece of Orbit itself, one question and the people it finds, running off
 * the bottom edge into the words below. The people and their faces are made up. Decoration only, so screen readers skip it.
 */
import { demoFace } from '../../engine/demoFaces';
import { Avatar, cx } from '../../ui';
import { Logo } from '../Logo';

const FOUND = [
  { name: 'Priya Raman', line: 'Product manager', how: 'You know well', close: true },
  { name: 'Daniel Okafor', line: 'Software engineer', how: 'Through Maya', close: false },
  { name: 'Sofia Lindqvist', line: 'Design lead', how: 'Same school', close: false },
] as const;

export function WelcomeScene() {
  return (
    <div
      aria-hidden
      className="relative h-[252px] overflow-hidden rounded-t-[22px] bg-[linear-gradient(180deg,#e6efea_0%,#f1f5f2_55%,#ffffff_100%)]"
      data-testid="tour-scene"
    >
      <div className="absolute inset-x-7 top-6 max-sm:inset-x-4">
        <div className="tour-rise ml-auto w-fit rounded-[16px] rounded-br-[5px] bg-accent px-3.5 py-2 text-[13px] font-medium text-white shadow-[0_6px_18px_-8px_rgba(15,61,46,0.55)]">
          Who do I know at Stripe?
        </div>
        <div className="tour-rise mt-3 rounded-[16px] bg-canvas shadow-[0_0_0_1px_rgba(15,61,46,0.06),0_18px_40px_-18px_rgba(15,61,46,0.35)] [animation-delay:220ms]">
          <div className="flex items-center gap-2 px-4 pb-1.5 pt-3 text-[12px] text-ink-3">
            <Logo size={15} />
            <span className="font-medium text-ink-2">3 people at Stripe</span>
          </div>
          <ul className="px-2 pb-3">
            {FOUND.map((p, n) => (
              <li
                key={p.name}
                className="tour-rise flex items-center gap-3 rounded-[10px] px-2 py-2"
                style={{ animationDelay: `${380 + n * 110}ms` }}
              >
                <Avatar name={p.name} src={demoFace(p.name.split(' ')[0])} size={34} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium leading-tight text-ink">
                    {p.name}
                  </span>
                  <span className="block truncate text-[12px] leading-tight text-ink-3">{p.line}</span>
                </span>
                <span
                  className={cx(
                    'shrink-0 rounded-full px-2 py-1 text-[11.5px] font-medium leading-none',
                    p.close ? 'bg-accent-soft text-accent' : 'bg-canvas-2 text-ink-2',
                  )}
                >
                  {p.how}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {/* the picture melts into the card, so it reads as a peek at the app and not a boxed illustration */}
      <div className="absolute inset-x-0 bottom-0 h-14 bg-[linear-gradient(0deg,#ffffff_15%,rgba(255,255,255,0))]" />
    </div>
  );
}
