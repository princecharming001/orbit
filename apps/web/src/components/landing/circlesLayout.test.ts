import { describe, expect, it } from 'vitest';
import { demoFace } from '../../engine/demoFaces';
import { type Box, fit, moment, place, RIDERS, STILL, strands, UNITS } from './circlesLayout';
import { NEXT } from './Hero';

/** The words of the hero, as they stand on six screens. The circles' layer is as tall as the screen. */
const box = (middle: number, top: number, width: number, height: number): Box => ({
  left: middle - width / 2,
  right: middle + width / 2,
  top,
  bottom: top + height,
});
const screen = (width: number, height: number, line: number, form = 520, high = 82) => {
  const tall = line * 2.222 + 24 + high + 32 + 56;
  const y = height * 0.47 - tall / 2;
  const x = width / 2;
  return {
    name: `${width} by ${height}`,
    width,
    height,
    words: [
      box(x, y, line * 6.42, line),
      box(x, y + line, line * 6.5, line * 1.222),
      box(x, y + line * 2.222 + 24, form, high),
      box(x, y + line * 2.222 + 56 + high, width < 1024 ? 250 : 140, 56),
    ],
  };
};
const SCREENS = [
  screen(1440, 790, 63),
  screen(1440, 900, 72),
  screen(1920, 1080, 72),
  screen(1280, 640, 52),
  screen(720, 900, 56),
  screen(390, 760, 32, 358, 66),
];

describe('the circles round the headline', () => {
  it('every circle closes above the end of the first screen, and no string ever crosses the words', () => {
    for (const s of SCREENS) {
      const bottom = s.height - 8;
      const f = fit(s.words, s, bottom);
      const unit = f.radius / UNITS;
      // as big as the true circles they were, and never taller than wide
      expect(f.radius, s.name).toBeGreaterThanOrEqual(Math.min(0.39 * s.height, 0.46 * s.width));
      expect(
        [...f.tall].sort((p, q) => p - q),
        s.name,
      ).toEqual(f.tall);
      for (const t of [0.01, 1, STILL, 57, 400]) {
        const { rings, ripple } = moment(t, f.tall);
        for (const r of rings) expect(r.flat).toBeLessThanOrEqual(1);
        let lowest = 0;
        let crossed = 0;
        for (const st of strands()) {
          const r = rings[st.ring]!;
          for (let a = 0; a < 6.28; a += 0.02) {
            const at = a - ripple * Math.PI * 2;
            const w =
              1 +
              st.wave * Math.sin(st.waves * at + st.at[0]) +
              st.wave2 * Math.sin((st.waves + 2) * at + st.at[1]);
            const out = (r.radius + st.off * r.thick) * w;
            const x = f.x + (out * Math.cos(a) + st.aside * r.thick) * unit;
            const y = f.y + (out * st.oval * r.flat * Math.sin(a) + (st.aside * r.thick) / 2) * unit;
            lowest = Math.max(lowest, y);
            if (s.words.some((b) => x > b.left && x < b.right && y > b.top && y < b.bottom)) crossed++;
          }
        }
        expect(crossed, `${s.name} at ${t}`).toBe(0);
        expect(lowest, `${s.name} at ${t}`).toBeLessThanOrEqual(bottom + 4);
        // the people on them too
        for (const p of RIDERS)
          expect(f.y + place(p, rings)[1] * unit + f.face / 2, s.name).toBeLessThanOrEqual(bottom + 1);
      }
    }
  });

  it('goes round, the inner circles faster, and people stay on their circle', () => {
    const tall = [4, 4.4, 4.8, 5.2, 5.6];
    const a = moment(STILL, tall);
    const b = moment(STILL + 10, tall);
    const went = b.rings.map((r, i) => r.turned - a.rings[i]!.turned);
    expect(went.every((w) => w > 0)).toBe(true);
    expect([...went].sort((p, q) => q - p)).toEqual(went);
    for (const r of RIDERS) {
      const [x, y] = place(r, b.rings);
      const on = b.rings[r.ring]!;
      expect(Math.hypot(x, y / on.flat)).toBeCloseTo(on.radius);
    }
    // all in by the time it is a still picture
    expect(a.faces).toBe(1);
    expect(a.drawn).toBe(1);
  });

  it('is the same picture every time, with a made-up face for everyone in it', () => {
    expect(strands()).toEqual(strands());
    // nor is anyone beside the word also on a circle
    const all = [...RIDERS.map((r) => r.name), ...NEXT.flatMap((n) => n.faces)].map((n) => demoFace(n));
    expect(new Set(all).size).toBe(all.length);
  });
});
