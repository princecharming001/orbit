/**
 * The frame loop: every frame moves the run, whatever the screen's rate, and a late frame catches up in small steps.
 */
import { describe, expect, it } from 'vitest';
import { seeded } from './game';
import { createLoop, MAX_CATCH_UP, MAX_STEP } from './loop';

function harness() {
  let clock = 0;
  let next: ((now: number) => void) | undefined;
  const loop = createLoop(
    {
      ctx: null,
      now: () => clock,
      frame: (cb) => {
        next = cb;
        return 1;
      },
      cancel: () => {
        next = undefined;
      },
      report: () => {},
    },
    { width: 320, best: 0, reduced: false, random: seeded(5) },
  );
  const frame = (ms: number) => {
    clock += ms;
    const cb = next;
    next = undefined;
    cb?.(clock);
  };
  return { loop, frame };
}

describe('the frame loop', () => {
  it('moves the run on every frame of a 144 Hz screen (no frame where nothing moved)', () => {
    const { loop, frame } = harness();
    loop.start();
    loop.press();
    let before = loop.game.distance;
    for (let i = 0; i < 144; i++) {
      frame(1000 / 144);
      expect(loop.game.distance).toBeGreaterThan(before);
      before = loop.game.distance;
    }
  });

  it('flies the same distance in a second at 60 Hz as at 144 Hz', () => {
    const a = harness();
    const b = harness();
    for (const h of [a, b]) {
      h.loop.start();
      h.loop.press();
    }
    for (let i = 0; i < 60; i++) a.frame(1000 / 60);
    for (let i = 0; i < 144; i++) b.frame(1000 / 144);
    expect(Math.abs(a.loop.game.distance - b.loop.game.distance)).toBeLessThan(1);
  });

  it('catches up a late frame in steps no longer than MAX_STEP, and at most MAX_CATCH_UP', () => {
    const { loop, frame } = harness();
    loop.start();
    loop.press();
    frame(16);
    const t0 = loop.game.elapsed;
    frame(2000);
    expect(loop.game.elapsed - t0).toBeCloseTo(MAX_CATCH_UP, 5);
    expect(MAX_STEP).toBeLessThanOrEqual(1 / 120);
  });
});
