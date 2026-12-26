/**
 * How urgent a bounty is: five steps, all in the color of the level reached, green to red. The form's row is the same
 * mark made large enough to press, so what is set there is what the card shows.
 */
import { BOUNTY_URGENCY, BOUNTY_URGENCY_DEFAULT, BOUNTY_URGENCY_MAX, type Bounty } from '@orbit/core';
import { type PointerEvent, useRef, useState } from 'react';
import { cx } from '../../ui';

/** The color of each level, lowest first: Orbit's green up to red. */
const COLORS = ['var(--color-accent)', '#6b8a2f', '#dba514', '#e4701b', 'var(--color-bad)'] as const;

const wordFor = (level: number) => BOUNTY_URGENCY[level - 1] ?? BOUNTY_URGENCY[BOUNTY_URGENCY_DEFAULT - 1]!;

/** The level a bounty is at; one from a server older than urgency reads as the default. */
export const urgencyOf = (b: Pick<Bounty, 'urgency'>) => b.urgency ?? BOUNTY_URGENCY_DEFAULT;

/** On the card, on the line under the ask. */
export function UrgencySteps({ level }: { level: number }) {
  const words = `Urgency: ${wordFor(level)}`;
  return (
    <span
      className="mt-1 flex h-[17px] items-center justify-end gap-[3px]"
      role="img"
      aria-label={words}
      title={words}
      data-testid="bounty-urgency"
      data-level={level}
    >
      {COLORS.map((color, i) => (
        <span
          key={color}
          className="h-1 w-2 rounded-[2px] bg-line"
          style={i < level ? { background: COLORS[level - 1] } : undefined}
        />
      ))}
    </span>
  );
}

/** In the form: press a step, or slide across them; the arrow keys move it too. */
export function UrgencyPicker({ value, onChange }: { value: number; onChange: (level: number) => void }) {
  const steps = useRef<HTMLDivElement>(null);
  /** the step under a mouse, shown as if it were pressed */
  const [over, setOver] = useState<number>();
  const at = over ?? value;
  const levelAt = (e: PointerEvent) => {
    const box = steps.current!.getBoundingClientRect();
    const n = Math.ceil(((e.clientX - box.left) / box.width) * BOUNTY_URGENCY_MAX);
    return Math.min(BOUNTY_URGENCY_MAX, Math.max(1, n || 1));
  };
  const pick = (level: number) => {
    const next = Math.min(BOUNTY_URGENCY_MAX, Math.max(1, level));
    if (next !== value) onChange(next);
  };
  return (
    <>
      <div
        ref={steps}
        role="slider"
        tabIndex={0}
        aria-label="Urgency"
        aria-valuemin={1}
        aria-valuemax={BOUNTY_URGENCY_MAX}
        aria-valuenow={value}
        aria-valuetext={wordFor(value)}
        className="peer flex h-full min-w-0 flex-1 cursor-pointer touch-pan-y select-none items-center gap-1 outline-none"
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          pick(levelAt(e));
        }}
        onPointerMove={(e) => {
          const level = levelAt(e);
          if (e.buttons & 1) pick(level);
          if (e.pointerType === 'mouse') setOver(level);
        }}
        onPointerLeave={() => setOver(undefined)}
        onKeyDown={(e) => {
          const to = {
            ArrowRight: value + 1,
            ArrowUp: value + 1,
            ArrowLeft: value - 1,
            ArrowDown: value - 1,
            Home: 1,
            End: BOUNTY_URGENCY_MAX,
          }[e.key];
          if (to === undefined) return;
          e.preventDefault();
          setOver(undefined);
          pick(to);
        }}
        data-testid="bounty-urgency-pick"
        data-level={value}
      >
        {COLORS.map((color, i) => (
          <span
            key={color}
            className="h-1.5 min-w-0 flex-1 rounded-[3px] bg-line transition-colors duration-150 motion-reduce:transition-none"
            style={i < at ? { background: COLORS[at - 1] } : undefined}
          />
        ))}
      </div>
      <span
        className={cx(
          // the keyboard's place is an underline, never a box
          'w-14 shrink-0 text-right text-[13px] font-medium underline-offset-4 peer-focus-visible:underline',
          at !== value && 'text-ink-3',
        )}
        aria-hidden
        data-testid="bounty-urgency-word"
      >
        {wordFor(at)}
      </span>
    </>
  );
}
