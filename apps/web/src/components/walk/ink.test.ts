import { describe, expect, it } from 'vitest';
import { arrow, write } from './ink';

const view = { x: 12, y: 12, w: 1256, h: 690 };
const things = [
  { name: 'a button', x: 640, y: 420, w: 130, h: 32 },
  { name: 'a button low on the page', x: 940, y: 600, w: 110, h: 40 },
  { name: 'an icon', x: 300, y: 200, w: 18, h: 18 },
  { name: 'a wide box', x: 200, y: 300, w: 700, h: 90 },
  { name: 'a tab at the edge', x: 1130, y: 90, w: 110, h: 26 },
];
/** whether someone who follows the head on from its tip ends up in the thing */
const hits = (a: ReturnType<typeof arrow>, t: { x: number; y: number; w: number; h: number }) => {
  const d = Math.hypot(a.to.x - a.c.x, a.to.y - a.c.y);
  for (let s = 0; s < 40; s++) {
    const x = a.to.x + ((a.to.x - a.c.x) / d) * s;
    const y = a.to.y + ((a.to.y - a.c.y) / d) * s;
    if (x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h) return true;
  }
  return false;
};

describe('the arrows', () => {
  for (const t of things)
    it(`point into ${t.name} from wherever the note ends up`, () => {
      for (let seed = 0; seed < 3; seed++)
        for (let in_ = 0; in_ < 6; in_++) {
          const taken = Array.from({ length: in_ }, (_, k) => ({
            x: t.x + k * 60 - 150,
            y: t.y - 90 + k * 40,
            w: 120,
            h: 30,
          }));
          const quiet = { box: { x: 40, y: 640, w: 30, h: 30 }, w: 120, h: 40 };
          const all = [...Array.from({ length: seed }, () => quiet), { box: t, w: 190, h: 48 }];
          const put = write(all, taken, view, [])[seed]!;
          const a = arrow({ x: put.x, y: put.y, w: 190, h: 48 }, t, seed);
          expect(hits(a, t), `${t.name} ${seed} ${in_} ${put.line}`).toBe(true);
          expect(a.into).toBeGreaterThan(14);
        }
    });

  it('stay under a button that has others beside it, whatever else is there', () => {
    const send = { x: 1290, y: 685, w: 130, h: 32 };
    const beside = [
      { x: 1428, y: 685, w: 32, h: 32 },
      { x: 1480, y: 690, w: 110, h: 22 },
    ];
    for (let k = 0; k < 8; k++) {
      const first = { box: { x: 1290, y: 300, w: 300, h: 200 + k * 20 }, w: 190, h: 70 };
      const put = write(
        [first, { box: send, w: 190, h: 24, under: true }],
        beside,
        { ...view, w: 1700, h: 836 },
        [],
      );
      expect(put[1]!.y).toBeGreaterThanOrEqual(send.y + send.h);
    }
  });
});
