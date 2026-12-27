/**
 * How the mascot moves: a body with weight, not a picture slid along a line. It gathers speed, leans into the way it
 * goes, stretches as it hurries, swings a little past and settles, with its ring a beat behind. A flight is worked out
 * whole before it starts, so the browser can play it by itself while the page under it is busy opening; a new place
 * part way there is planned from the speed it already has, so it turns in the air and never jumps.
 */
import { clamp, far, type Spot } from './geometry';

/** A value on a spring, and how fast it is changing. */
type Sprung = [value: number, speed: number];

export interface Body {
  /** the point it chases, itself on a spring: that is what makes setting off gentle */
  lead: { x: Sprung; y: Sprung };
  x: Sprung;
  y: Sprung;
  scale: Sprung;
  /** degrees it leans by */
  lean: Sprung;
  /** degrees the ring is behind the body */
  ring: Sprung;
  /** stretch along the way it goes: the two parts of a symmetric matrix, so a turn is as smooth as the rest */
  p: Sprung;
  q: Sprung;
}

export const FPS = 60;
const SUB = 4;
const MAX_S = 2.8;

export const still = (at: Spot, scale: number): Body => ({
  lead: { x: [at.x, 0], y: [at.y, 0] },
  x: [at.x, 0],
  y: [at.y, 0],
  scale: [scale, 0],
  lean: [0, 0],
  ring: [0, 0],
  p: [0, 0],
  q: [0, 0],
});
export const spotOf = (b: Body): Spot => ({ x: b.x[0], y: b.y[0] });
export const speedOf = (b: Body) => Math.hypot(b.x[1], b.y[1]);

function pull(s: Sprung, to: number, stiff: number, damp: number, dt: number): Sprung {
  const v = s[1] + (stiff * stiff * (to - s[0]) - 2 * damp * stiff * s[1]) * dt;
  return [s[0] + v * dt, v];
}

function step(b: Body, to: Spot, scale: number, dt: number): Body {
  const lead = { x: pull(b.lead.x, to.x, 6.6, 1, dt), y: pull(b.lead.y, to.y, 6.6, 1, dt) };
  const x = pull(b.x, lead.x[0], 13, 0.8, dt);
  const y = pull(b.y, lead.y[0], 13, 0.8, dt);
  const v = Math.hypot(x[1], y[1]);
  const much = Math.min(0.15, v / 12_000);
  const ux = v > 1 ? x[1] / v : 0;
  const uy = v > 1 ? y[1] / v : 0;
  return {
    lead,
    x,
    y,
    scale: pull(b.scale, scale, 9, 0.85, dt),
    lean: pull(b.lean, clamp(x[1] / 85, -17, 17), 13, 0.42, dt),
    ring: pull(b.ring, clamp(-x[1] / 110 + y[1] / 160, -13, 13), 9, 0.26, dt),
    p: pull(b.p, much * (ux * ux - uy * uy), 21, 0.36, dt),
    q: pull(b.q, much * 2 * ux * uy, 21, 0.36, dt),
  };
}

/** The body carried to `to` by something else (the walkthrough's card): only how it leans and stretches is its own. */
export function carry(b: Body, to: Spot, scale: number, dt: number): Body {
  const vx = (to.x - b.x[0]) / dt;
  const vy = (to.y - b.y[0]) / dt;
  const v = Math.hypot(vx, vy);
  const much = Math.min(0.12, v / 14_000);
  const ux = v > 1 ? vx / v : 0;
  const uy = v > 1 ? vy / v : 0;
  let { lean, ring, p, q } = b;
  const steps = Math.max(1, Math.ceil(dt * FPS * SUB));
  for (let i = 0; i < steps; i++) {
    const d = dt / steps;
    lean = pull(lean, clamp(vx / 110, -13, 13), 13, 0.62, d);
    ring = pull(ring, clamp(-vx / 130 + vy / 180, -12, 12), 10, 0.42, d);
    p = pull(p, much * (ux * ux - uy * uy), 21, 0.6, d);
    q = pull(q, much * 2 * ux * uy, 21, 0.6, d);
  }
  const x: Sprung = [to.x, vx];
  const y: Sprung = [to.y, vy];
  return { lead: { x, y }, x, y, scale: [scale, 0], lean, ring, p, q };
}

const quiet = (b: Body, scale: number) =>
  Math.abs(b.lean[0]) < 0.25 &&
  Math.abs(b.ring[0]) < 0.35 &&
  Math.abs(b.ring[1]) < 4 &&
  Math.abs(b.p[0]) + Math.abs(b.q[0]) < 0.003 &&
  Math.abs(b.scale[0] - scale) < 0.003;

export interface Flight {
  /** the body at every frame, FPS a second */
  frames: Body[];
  /** the frame it is there; what follows is the ring and the body settling */
  arrives: number;
  to: Spot;
  scale: number;
}

/**
 * The whole way from how it is now to `to`. From a standstill it dips back a touch and takes a curved way, bowed
 * upwards, or towards `middle` when it goes straight up or down.
 */
export function plan(from: Body, to: Spot, scale: number, middle: Spot): Flight {
  let b = from;
  const at = spotOf(from);
  const d = far(at, to);
  if (d > 40 && speedOf(from) < 60) {
    const u = { x: (to.x - at.x) / d, y: (to.y - at.y) / d };
    let n = { x: -u.y, y: u.x };
    const steep = Math.abs(u.y) > 0.85;
    if (steep ? n.x * (middle.x - at.x) < 0 : n.y > 0) n = { x: -n.x, y: -n.y };
    const bow = Math.min(110, d * 0.18) * 20;
    const dip = Math.min(150, d * 0.6);
    b = {
      ...from,
      lead: {
        x: [from.lead.x[0], from.lead.x[1] + n.x * bow],
        y: [from.lead.y[0], from.lead.y[1] + n.y * bow],
      },
      x: [from.x[0], from.x[1] - u.x * dip],
      y: [from.y[0], from.y[1] - u.y * dip],
    };
  }
  const frames = [from];
  let arrives = 0;
  for (let i = 1; i <= MAX_S * FPS; i++) {
    for (let k = 0; k < SUB; k++) b = step(b, to, scale, 1 / FPS / SUB);
    frames.push(b);
    const there = far(spotOf(b), to) < 1.5 && speedOf(b) < 25;
    if (!there) arrives = i + 1;
    else if (quiet(b, scale)) break;
  }
  return { frames, arrives: Math.min(arrives, frames.length - 1), to, scale };
}

/** The body `s` seconds into a flight, between two frames as the browser draws it. */
export function bodyAt(f: Flight, s: number): Body {
  const i = clamp(s * FPS, 0, f.frames.length - 1);
  const a = f.frames[Math.floor(i)]!;
  const b = f.frames[Math.ceil(i)]!;
  const k = i - Math.floor(i);
  if (!k) return a;
  const mix = (u: Sprung, v: Sprung): Sprung => [u[0] + (v[0] - u[0]) * k, u[1] + (v[1] - u[1]) * k];
  return {
    lead: { x: mix(a.lead.x, b.lead.x), y: mix(a.lead.y, b.lead.y) },
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    scale: mix(a.scale, b.scale),
    lean: mix(a.lean, b.lean),
    ring: mix(a.ring, b.ring),
    p: mix(a.p, b.p),
    q: mix(a.q, b.q),
  };
}

const n = (v: number, digits = 2) => v.toFixed(digits);
/** What each part is drawn with. */
export const css = {
  bot: (b: Body) =>
    `translate3d(${n(b.x[0])}px,${n(b.y[0])}px,0) rotate(${n(b.lean[0])}deg) scale(${n(b.scale[0], 4)})`,
  body: (b: Body) => `matrix(${n(1 + b.p[0], 4)},${n(b.q[0], 4)},${n(b.q[0], 4)},${n(1 - b.p[0], 4)},0,0)`,
  ring: (b: Body) => `rotate(${n(b.ring[0])}deg)`,
};
