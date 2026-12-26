/**
 * Where the onboarding star is and where it is going, as a few plain numbers, so it can be sent anywhere at any moment:
 * forward, back, three steps at once, or the other way half way through. Nothing here is a clip that has to finish.
 *
 * `fly` has one number a colour: 0 is off the screen, 1 is a closed loop round the ball, and between them the string is
 * on its way in (or, going down, on its way out by the same road). `finale` is the ending on its own clock, in frames of
 * the scene it was designed in: 0 is the star, `FINALE_END` the rings, and it runs backward too. `phase` is how many
 * times everything has gone round.
 */
export const COLORS = 6;
/** seconds a loop round the ball takes, and a string takes to fly in and close */
export const LOOP_S = 4;
/** the scene's own frame rate: the finale's marks below are in its frames */
const FPS = 24;
export const FINALE_END = 192;
/** the strings start to be drawn in here: from this frame on every loop has to be closed */
const SQUEEZE_FROM = 34;
/** how much faster it all spins at the height of the finale */
const SPIN = 6.72;
/** a string that is no longer the newest hurries, so clicking ahead never leaves a queue behind */
const HURRY = 3;
/** a string that leaves does so faster than it came */
const LEAVE = 2.4;
/** the way back out of the ending */
const REWIND = 3;
/** how soon a change of mind shows: speeds ease to their new value over about this long */
const TURN_S = 0.12;

export interface StarTarget {
  /** how many colours are round the ball */
  colors: number;
  /** the ending: the star has burst into rings */
  finale: boolean;
}

export interface StarState {
  fly: number[];
  speed: number[];
  finale: number;
  phase: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smooth = (x: number) => {
  const k = clamp01(x);
  return k * k * (3 - 2 * k);
};

/** The star already at rest where `target` says, with nothing moving in. */
export function starAt(target: StarTarget): StarState {
  const n = target.finale ? COLORS : target.colors;
  return {
    fly: Array.from({ length: COLORS }, (_, i) => (i < n ? 1 : 0)),
    speed: new Array<number>(COLORS).fill(0),
    finale: target.finale ? FINALE_END : 0,
    phase: 0,
  };
}

/** The star as a step opens on a fresh page: what came before is there, and this step's own string flies in. */
export function starOpening(target: StarTarget): StarState {
  return starAt(target.finale ? target : { ...target, colors: Math.max(0, target.colors - 1) });
}

/** Moves the star `dt` seconds toward `target`. */
export function stepStar(s: StarState, target: StarTarget, dt: number): StarState {
  const want = target.finale ? COLORS : target.colors;
  // the strings leave only once they are loops again: the ending is undone first
  const undone = s.finale <= SQUEEZE_FROM;
  const fly = [...s.fly];
  const speed = [...s.speed];
  for (let i = 0; i < COLORS; i++) {
    const at = fly[i]!;
    let go = 0;
    if (i < want) go = at >= 1 ? 0 : (i === want - 1 && !target.finale ? 1 : HURRY) / LOOP_S;
    else if (undone) go = at <= 0 ? 0 : -LEAVE / LOOP_S;
    speed[i] = speed[i]! + (go - speed[i]!) * (1 - Math.exp(-dt / TURN_S));
    fly[i] = clamp01(at + speed[i]! * dt);
    if (fly[i] === 0 || fly[i] === 1) speed[i] = 0;
  }
  const closed = fly.every((f) => f === 1);
  let finale = s.finale + (target.finale ? 1 : -REWIND) * FPS * dt;
  if (target.finale && !closed) finale = Math.min(finale, Math.max(s.finale, SQUEEZE_FROM));
  finale = Math.min(FINALE_END, Math.max(0, finale));
  return { fly, speed, finale, phase: (s.phase + (spin(finale) * dt) / LOOP_S) % 1 };
}

/** How fast everything goes round: once a loop, and several times that while the finale winds up. */
function spin(finale: number): number {
  return 1 + SPIN * smooth(finale / 62) * (1 - smooth((finale - 100) / 62));
}

/** The finale's own movements, from its clock. */
export function finaleParts(finale: number) {
  return {
    squeeze: smooth((finale - SQUEEZE_FROM) / 58),
    burst: 1 - (1 - clamp01((finale - 100) / 80)) ** 3.2,
    /** the flash as it opens */
    pop: Math.exp(-(((finale - 104) / 7) ** 2)),
    /** the view goes from the star's own place to the middle of the screen */
    travel: smooth((finale - 20) / 72),
  };
}

/** The ending has opened far enough for its words. */
export const finaleShown = (s: StarState) => s.finale >= 150;

/** Nothing is on its way anywhere: only the loops go on. */
export const settled = (s: StarState, target: StarTarget) =>
  s.finale === (target.finale ? FINALE_END : 0) &&
  s.fly.every((f, i) => f === (target.finale || i < target.colors ? 1 : 0));
