import { ArrowLeft } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type ComponentProps,
  type CSSProperties,
  Fragment,
  type ReactNode,
  type SelectHTMLAttributes,
  useId,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router-dom';
import type { StepStatus } from '../../pages/onboardingSteps';
import { cx, Select } from '../../ui';
import type { StarTarget } from './star/motion';
import { StarStage } from './star/StarStage';

/**
 * Orbit's mark, whose ring fills in as setup goes on: the progress, without a bar or a number to read.
 */
function ProgressMark({ fill }: { fill: number }) {
  const ring = { cx: 16, cy: 16, rx: 13, ry: 6.2, transform: 'rotate(-25 16 16)', strokeWidth: 1.8 };
  return (
    <svg viewBox="0 0 32 32" width={36} height={36} fill="none" aria-hidden className="text-ink">
      <ellipse {...ring} stroke="var(--color-line)" />
      <ellipse
        {...ring}
        className="ob-progress-ring"
        stroke="currentColor"
        pathLength={1}
        strokeDasharray={`${fill} 1.001`}
      />
      <circle cx="16" cy="16" r="3.6" fill="currentColor" />
      <circle cx="23.4" cy="8.3" r="2.5" fill="currentColor" />
    </svg>
  );
}

/**
 * The setup frame: one question on a white page, and beside it (above it on a phone) the star that grows with the
 * answers. The star is behind everything and stays put while the steps slide past it; the last screen gives the whole
 * page to it, with the words at the foot.
 */
export function OnboardingLayout({
  steps,
  index,
  optional,
  stepKey,
  direction = 'forward',
  onBack,
  star,
  keepStar,
  children,
}: {
  /** each shown step's title and state, in order */
  steps: { title: string; status: StepStatus }[];
  /**
   * the current step's position in `steps`; -1 before the first one (Welcome) and `steps.length` after the last (Ready),
   * where there is no "step N of M" to say
   */
  index: number;
  optional?: boolean;
  /** changes with the step, so the column slides in again */
  stepKey: number | string;
  /** where the step came from: forward slides in from the right, back from the left */
  direction?: 'forward' | 'back';
  onBack?: () => void;
  star: StarTarget;
  /**
   * a step longer than the others: on a phone the star keeps the room it has beside them, and the page scrolls a little
   * where the screen is short, instead of the star shrinking to make way
   */
  keepStar?: boolean;
  /** the step; on the last screen it is told whether the star has opened, so its words can wait for it */
  children: (opened: boolean) => ReactNode;
}) {
  const fill = steps.length ? Math.max(0, Math.min(1, (index + 1) / steps.length)) : 0;
  // the framing screens around the steps are not themselves a step: there is no count to announce
  const inSteps = index >= 0 && index < steps.length;
  const slot = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const progress = inSteps
    ? ({
        role: 'progressbar',
        'aria-label': 'Setup progress',
        'aria-valuemin': 1,
        'aria-valuemax': steps.length,
        'aria-valuenow': index + 1,
      } as const)
    : ({ 'aria-hidden': true } as const);
  return (
    // opaque and positioned, so the body's fixed colour blobs (z-index -1) are covered on these pages
    <div className="relative z-0 min-h-dvh bg-white" data-testid="ob-layout">
      <StarStage target={star} slot={slot} onShown={setOpened} />
      <div className="relative flex min-h-dvh flex-col md:grid md:grid-cols-2">
        <header className="absolute inset-x-0 top-0 z-10 flex h-20 items-center justify-center md:right-1/2">
          {onBack ? <ObBack onClick={onBack} /> : null}
          {/* the landing page: /welcome shows it to someone mid-setup too ("/" would send them back into setup) */}
          <Link
            to="/welcome"
            className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20"
            title="Back to the Orbit home page"
            aria-label="Orbit"
            data-testid="ob-home"
          >
            <span className="block" {...progress} data-testid="ob-progress-bar">
              <ProgressMark fill={fill} />
            </span>
          </Link>
          {inSteps ? (
            <p className="sr-only" data-testid="ob-progress">
              Step {index + 1} of {steps.length}
              {optional ? ' · Optional' : null}
            </p>
          ) : null}
          <ol className="sr-only" aria-label="Setup steps">
            {steps.map((s, i) => (
              <li
                key={s.title}
                aria-current={s.status === 'current' ? 'step' : undefined}
                data-testid={`ob-step-${i + 1}`}
                data-status={s.status}
              >
                {s.title}:{' '}
                {s.status === 'current' ? 'current step' : s.status === 'todo' ? 'not started' : s.status}
              </li>
            ))}
          </ol>
        </header>
        {/* the star's place on the page: what is left above the form on a phone, the right half of a wide screen */}
        <div
          ref={slot}
          aria-hidden
          className={cx(
            'mt-14 md:sticky md:top-0 md:col-start-2 md:row-start-1 md:mt-0 md:h-dvh',
            keepStar ? 'h-[max(220px,calc(100dvh-484px))] shrink-0' : 'min-h-[220px] flex-1',
          )}
        />
        <main
          className={cx(
            'flex flex-col items-center overflow-x-clip px-6 md:col-start-1 md:row-start-1 md:justify-center md:py-24',
            star.finale
              ? // the foot of the whole page: the rings have the rest of it. The white behind the words comes in with
                // them, so it never lies over the star while that is still on its way
                cx(
                  'absolute inset-x-0 bottom-0 isolate pt-28 pb-12 md:pb-14',
                  "before:absolute before:inset-0 before:-z-10 before:bg-gradient-to-t before:from-white before:from-55% before:to-transparent before:transition-opacity before:duration-700 before:content-['']",
                  !opened && 'before:opacity-0',
                )
              : 'pb-10',
          )}
        >
          <div
            key={stepKey}
            className={cx(
              'w-full',
              star.finale ? 'max-w-[560px]' : 'max-w-[360px]',
              direction === 'back' ? 'ob-in-prev' : 'ob-in-next',
            )}
            data-direction={direction}
          >
            {children(opened)}
          </div>
        </main>
      </div>
    </div>
  );
}

/** The arrow that goes back a step, in the corner. */
export function ObBack({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Back"
      title="Back"
      className="absolute left-4 grid h-10 w-10 place-items-center rounded-full text-ink-2 transition-colors hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 md:left-6"
    >
      <ArrowLeft size={19} strokeWidth={1.7} aria-hidden />
    </button>
  );
}

/**
 * A title that reveals word by word, each word rising out of a soft blur, about 40ms apart. The words are plain text
 * to a screen reader; with reduced motion it is just the title.
 */
export function RevealText({ text, delay = 0 }: { text: string; delay?: number }) {
  const words = text.split(/\s+/).filter(Boolean);
  return (
    <span className="reveal-words">
      {words.map((w, i) => (
        // the words of one title never change order, so their position is their identity
        <Fragment key={i}>
          {i ? ' ' : null}
          <span style={{ '--i': i, '--d': `${delay}ms` } as CSSProperties}>{w}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** The step's question, revealed word by word, and at most one line under it. */
export function ObHeader({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
  const words = title.split(/\s+/).length;
  return (
    <div className="mb-6 text-center">
      <h1 className="text-balance text-[22px] font-semibold leading-[1.25] tracking-[-0.02em] text-ink">
        <RevealText text={title} />
      </h1>
      {subtitle ? (
        <p
          className="ob-rise mt-1.5 text-balance text-[14.5px] leading-[1.5] text-ink-3"
          style={{ '--d': `${160 + words * 40}ms` } as CSSProperties}
        >
          {subtitle}
        </p>
      ) : null}
    </div>
  );
}

const field =
  'h-[50px] w-full rounded-[16px] border border-line bg-white px-4 text-[15px] text-ink placeholder:text-[#a59f97] transition-[border-color,box-shadow] hover:border-[#d4d2ce] focus:outline-none focus:border-[#a8a5a0] focus:ring-4 focus:ring-ink/[0.05]';

export function ObInput({ className, ...rest }: ComponentProps<'input'>) {
  return <input className={cx(field, className)} {...rest} />;
}

/** A choice from a list: Orbit's own menu (ui/Select), never the system's, sized like the other fields. */
export function ObSelect({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <Select
      className={cx(
        'h-[50px] w-full rounded-[16px] bg-white text-[15px] [&_button]:rounded-[16px] [&_button]:pl-4 [&_button]:pr-3.5',
        className,
      )}
      {...rest}
    />
  );
}

/**
 * The one strong action on a step: full width, black. `waiting` says what is still missing: the button then does not go
 * on, and says so once it is pressed, instead of a line that is always there.
 */
export function ObPrimary({
  className,
  waiting,
  onClick,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { waiting?: string }) {
  const [asked, setAsked] = useState(false);
  const say = useId();
  // what was missing is there now: it is said again only if it is pressed too soon again
  if (asked && !waiting) setAsked(false);
  return (
    <>
      {asked && waiting ? (
        <p
          id={say}
          role="status"
          className="mt-4 text-center text-[13px] text-ink-2"
          data-testid="ob-missing"
        >
          {waiting}
        </p>
      ) : null}
      <button
        type="button"
        aria-disabled={waiting ? true : undefined}
        aria-describedby={asked && waiting ? say : undefined}
        onClick={(e) => {
          if (!waiting) return onClick?.(e);
          e.preventDefault();
          setAsked(true);
        }}
        className={cx(
          'mt-3 inline-flex h-[50px] w-full items-center justify-center gap-2.5 rounded-full bg-ink text-[15px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#262626] active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-[#d6d4d0] aria-disabled:bg-[#b9b6b1] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/25',
          className,
        )}
        {...rest}
      />
    </>
  );
}

/** A second choice beside the primary one: full width, outlined. */
export function ObSecondary({ className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cx(
        'h-[50px] w-full inline-flex items-center justify-center gap-2 rounded-full border border-line bg-white text-ink text-[15px] font-medium shadow-[var(--shadow-pill)] transition-colors hover:bg-canvas-2 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ink/15',
        className,
      )}
      {...rest}
    />
  );
}

/** A quiet text link under the button: the way past a step. */
export function ObQuiet({ className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cx(
        'mx-auto mt-3 block rounded-md px-2 py-1 text-[13.5px] text-ink-3 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
        className,
      )}
      {...rest}
    />
  );
}
