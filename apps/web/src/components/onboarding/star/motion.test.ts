import { describe, expect, it } from 'vitest';
import {
  COLORS,
  FINALE_END,
  finaleShown,
  type StarState,
  type StarTarget,
  settled,
  starAt,
  starOpening,
  stepStar,
} from './motion';

const at = (colors: number): StarTarget => ({ colors, finale: false });
const END: StarTarget = { colors: COLORS, finale: true };
const DT = 1 / 60;

/** Runs the star for `s` seconds, checking at every frame that nothing jumps and nothing is where it cannot be. */
function run(from: StarState, target: StarTarget, s: number): StarState {
  let state = from;
  for (let t = 0; t < s; t += DT) {
    const next = stepStar(state, target, DT);
    for (let i = 0; i < COLORS; i++) {
      expect(next.fly[i]).toBeGreaterThanOrEqual(0);
      expect(next.fly[i]).toBeLessThanOrEqual(1);
      // no string is ever moved in one frame further than its fastest flight
      expect(Math.abs(next.fly[i]! - state.fly[i]!)).toBeLessThan(0.02);
    }
    expect(Math.abs(next.finale - state.finale)).toBeLessThan(1.3);
    // a string is a closed loop whenever the ending has hold of it
    if (next.finale > 34) expect(next.fly.every((f) => f === 1)).toBe(true);
    // the round goes on, forward, whatever else happens
    expect((next.phase - state.phase + 1) % 1).toBeGreaterThan(0);
    state = next;
  }
  return state;
}

describe('the onboarding star', () => {
  it('flies one string in a step and is then at rest, a closed loop that goes on turning', () => {
    let s = run(starAt(at(0)), at(1), 5);
    expect(s.fly).toEqual([1, 0, 0, 0, 0, 0]);
    expect(settled(s, at(1))).toBe(true);
    s = run(s, at(2), 1);
    expect(s.fly[1]).toBeGreaterThan(0.1);
    expect(s.fly[1]).toBeLessThan(0.5);
  });

  it('clicked through faster than the strings fly: all are on their way at once, and none is left behind', () => {
    let s = starAt(at(0));
    for (let step = 1; step <= COLORS; step++) s = run(s, at(step), 0.15);
    // several are in the air together
    expect(s.fly.filter((f) => f > 0 && f < 1).length).toBeGreaterThan(3);
    // the older ones hurry, so the star has caught up in about the time one string takes
    s = run(s, at(COLORS), 4.5);
    expect(settled(s, at(COLORS))).toBe(true);
  });

  it('Back sends the string out again the way it came, from wherever it had got to', () => {
    const half = run(starAt(at(2)), at(3), 1.5);
    expect(half.fly[2]).toBeGreaterThan(0.2);
    const out = run(half, at(2), 2);
    expect(settled(out, at(2))).toBe(true);
    // and several steps back take several strings
    expect(settled(run(starAt(at(5)), at(1), 2.5), at(1))).toBe(true);
  });

  it('turns round smoothly when Back and Continue are pressed one after the other', () => {
    let s = starAt(at(1));
    for (let i = 0; i < 12; i++) s = run(s, at(i % 2 ? 1 : 2), 0.2);
    s = run(s, at(2), 5);
    expect(settled(s, at(2))).toBe(true);
  });

  it('the ending waits for every string to close, then opens by itself in about eight seconds', () => {
    // straight from the first step to the last: every string still has to come in
    let s = run(starAt(at(0)), END, 1);
    expect(s.finale).toBeLessThanOrEqual(34);
    s = run(s, END, 9);
    expect(s.finale).toBe(FINALE_END);
    expect(finaleShown(s)).toBe(true);
    expect(settled(s, END)).toBe(true);
  });

  it('comes back out of the ending, from the middle of it too, and only then lets strings go', () => {
    const mid = run(starAt(at(COLORS)), END, 4.4);
    expect(mid.finale).toBeGreaterThan(90);
    const back = run(mid, at(5), 4);
    expect(back.finale).toBe(0);
    expect(settled(back, at(5))).toBe(true);
    // and forward again
    expect(run(back, END, 10).finale).toBe(FINALE_END);
  });

  it('a page opened on a step has what came before, with this step own string flying in; the ending is just there', () => {
    expect(starOpening(at(3)).fly).toEqual([1, 1, 0, 0, 0, 0]);
    expect(starOpening(at(0)).fly).toEqual([0, 0, 0, 0, 0, 0]);
    expect(starOpening(END).finale).toBe(FINALE_END);
  });
});
