import { describe, expect, it } from 'vitest';
import { demoFace } from '../../engine/demoFaces';
import { type Box, fit, moment, place, RIDERS, STILL, strands, UNITS } from './circlesLayout';
import { NEXT } from './Hero';

/** The words of the hero, and the space the circles have, as they stand on five screens. */
const box = (middle: number, top: number, width: number, height: number): Box => ({
  left: middle - width / 2,
  right: middle + width / 2,
  top,
  bottom: top + height,
});
const wide = (width: number, height: number) => {
  const line = Math.min(72, Math.max(40, height * 0.063));
  const form = Math.min(480, Math.max(380, height * 0.52));
  const tall = line * 2.222 + 16 + 74 + 24 + 56;
  const y = (height + 60) / 2 - tall / 2;
  const x = width / 2;
  return {
    name: `${width} by ${height}`,
    words: [
      box(x, y, line * 6.42, line),
      box(x, y + line, line * 8.75, line * 1.222),
      box(x, y + line * 2.222 + 16, form, 74),
      box(x, y + line * 2.222 + 114, width < 1024 ? 250 : 140, 56),
    ],
    room: { left: 8, right: width - 8, top: 74, bottom: height - 12 },
  };
};
const SCREENS = [
  wide(1440, 790),
  wide(1440, 900),
  wide(1920, 1080),
  wide(720, 900),
  {
    // a phone: round the headline only
    name: 'phone',
    words: [box(195, 200, 180, 28), box(195, 228, 196, 70)],
    room: { left: 6, right: 384, top: 60, bottom: 438 },
  },
];

describe('the circles round the headline', () => {
  it('every circle is whole on the screen, and no string ever crosses the words', () => {
    for (const s of SCREENS) {
      const f = fit(s.words, s.room);
      const unit = f.radius / UNITS;
      const reach = Math.max(
        ...s.words.flatMap((b) => [b.top, b.bottom].map((v) => Math.hypot(b.right - f.x, v - f.y))),
      );
      const edge = Math.min(f.x - s.room.left, f.y - s.room.top, s.room.bottom - f.y);
      expect(f.count, s.name).toBeGreaterThanOrEqual(3);
      // people included, and nobody bumps into the next circle
      expect(f.radius + (f.count - 1) * f.gap + f.face / 2, s.name).toBeLessThanOrEqual(edge + 4);
      expect(f.face, s.name).toBeLessThanOrEqual(f.gap + 5);
      for (const t of [0.01, 1, STILL, 57, 400]) {
        const { rings, ripple, loose } = moment(t, { count: f.count, gap: f.gap / unit });
        expect(rings).toHaveLength(f.count);
        let nearest = Number.POSITIVE_INFINITY;
        let farthest = 0;
        for (const st of strands()) {
          const r = rings[st.ring];
          if (!r) continue;
          for (let a = 0; a < 6.28; a += 0.05) {
            const at = a - ripple * Math.PI * 2;
            const w =
              1 +
              loose *
                (st.wave * Math.sin(st.waves * at + st.at[0]) +
                  st.wave2 * Math.sin((st.waves + 2) * at + st.at[1]));
            const out = (r.radius + st.off * r.thick) * w;
            const dx = out * Math.cos(a) + st.aside * r.thick;
            const dy = out * st.oval * Math.sin(a) + (st.aside * r.thick) / 2;
            const far = Math.hypot(dx, dy) * unit;
            nearest = Math.min(nearest, far);
            farthest = Math.max(farthest, far);
          }
        }
        expect(nearest, s.name).toBeGreaterThan(reach);
        if (t >= STILL) expect(farthest, s.name).toBeLessThanOrEqual(edge + 6);
      }
    }
  });

  it('a bigger screen has more circles', () => {
    const count = SCREENS.slice(0, 3).map((s) => fit(s.words, s.room).count);
    expect([...count].sort()).toEqual(count);
    expect(count[2]).toBeGreaterThan(count[0]!);
  });

  it('goes round, the inner circles faster, and people stay on their circle', () => {
    const five = { count: 5, gap: 0.6 };
    const a = moment(STILL, five);
    const b = moment(STILL + 10, five);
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
    // nor is anyone beside the word also on a circle
    const all = [...RIDERS.map((r) => r.name), ...NEXT.flatMap((n) => n.faces)].map((n) => demoFace(n));
    expect(new Set(all).size).toBe(all.length);
  });
});
