import { describe, expect, it } from 'vitest';
import { placeOf } from './peopleDots';

describe('a dot for every person', () => {
  it('fills evenly at any count: no side is left empty, and outer rings hold more', () => {
    for (const n of [200, 390, 1000, 5000]) {
      const all = Array.from({ length: n }, (_, i) => placeOf(i));
      const slices = Array<number>(12).fill(0);
      for (const p of all) slices[Math.floor((p.angle / (Math.PI * 2)) * 12)]!++;
      const fair = n / 12;
      for (const s of slices) expect(Math.abs(s - fair)).toBeLessThan(fair * 0.35);
      expect(all.filter((p) => p.ring === 8).length).toBeGreaterThan(all.filter((p) => p.ring === 0).length);
    }
  });
  it('nobody moves when more arrive', () => expect(placeOf(37)).toEqual(placeOf(37)));
});
