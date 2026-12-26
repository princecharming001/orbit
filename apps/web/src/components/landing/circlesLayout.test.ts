import { describe, expect, it } from 'vitest';
import { demoFace } from '../../engine/demoFaces';
import { type Box, fit, moment, place, RIDERS, STILL, strands, UNITS } from './circlesLayout';

/** The words of the hero as they stand on four screens (measured in a browser). */
const box = (middle: number, top: number, width: number, height: number): Box => ({
  left: middle - width / 2,
  right: middle + width / 2,
  top,
  bottom: top + height,
});
const SCREENS = [
  { width: 1440, height: 900, line: 72, form: 520, bar: 82 },
  { width: 1000, height: 700, line: 56, form: 520, bar: 82 },
  { width: 720, height: 900, line: 56, form: 520, bar: 82 },
  { width: 390, height: 844, line: 32, form: 358, bar: 66 },
].map(({ width, height, line, form, bar }) => {
  const x = width / 2;
  const y = 200;
  return {
    width,
    height,
    parts: [
      box(x, y, line * 6.42, line),
      box(x, y + line, line * 7, line * 1.222),
      box(x, y + line * 2.222 + 16, form, bar),
      box(x, y + line * 2.222 + 16 + bar + 32, 280, 56),
    ],
  };
});

describe('the circles behind the headline', () => {
  it('no string ever crosses the words, on any screen', () => {
    for (const s of SCREENS) {
      const { x, y, radius } = fit(s.parts, s);
      const unit = radius / UNITS;
      const reach = Math.max(
        ...s.parts.flatMap((b) => [b.top, b.bottom].map((v) => Math.hypot(b.right - x, v - y))),
      );
      for (const t of [0.01, 1, STILL, 57, 400]) {
        const { rings, ripple } = moment(t);
        let nearest = Number.POSITIVE_INFINITY;
        for (const st of strands()) {
          const r = rings[st.ring]!;
          for (let a = 0; a < 6.28; a += 0.05) {
            const at = a - ripple * Math.PI * 2;
            const w =
              1 +
              st.wave * Math.sin(st.waves * at + st.at[0]) +
              st.wave2 * Math.sin((st.waves + 2) * at + st.at[1]);
            const out = (r.radius + st.off * r.thick) * w;
            const dx = out * Math.cos(a) + st.aside * r.thick;
            const dy = out * st.oval * Math.sin(a) + (st.aside * r.thick) / 2;
            nearest = Math.min(nearest, Math.hypot(dx, dy) * unit);
          }
        }
        expect(nearest).toBeGreaterThan(reach);
      }
    }
  });

  it('opens to fill a big screen, and closes to the words on a small one', () => {
    const moved = SCREENS[0]!.parts.map((b) => ({ ...b, left: b.left + 560, right: b.right + 560 }));
    const big = fit(moved, { width: 2560, height: 1440 });
    expect(big.radius).toBeCloseTo(0.39 * 1440);
    expect(fit(SCREENS[3]!.parts, SCREENS[3]!).radius).toBeLessThan(250);
  });

  it('goes round, the inner circles faster, and people stay on their circle', () => {
    const a = moment(STILL);
    const b = moment(STILL + 10);
    const went = b.rings.map((r, i) => r.turned - a.rings[i]!.turned);
    expect(went.every((w) => w > 0)).toBe(true);
    expect([...went].sort((p, q) => q - p)).toEqual(went);
    for (const r of RIDERS) expect(Math.hypot(...place(r, b.rings))).toBeCloseTo(b.rings[r.ring]!.radius);
    // all in by the time it is a still picture
    expect(a.faces).toBe(1);
    expect(a.drawn).toBe(1);
  });

  it('is the same picture every time, with a made-up face for everyone in it', () => {
    expect(strands()).toEqual(strands());
    expect(new Set(RIDERS.map((r) => demoFace(r.name))).size).toBe(RIDERS.length);
  });
});
