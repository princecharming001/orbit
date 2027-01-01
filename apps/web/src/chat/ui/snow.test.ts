import { describe, expect, it } from 'vitest';
import { createSnow, type LedgeAt } from './snow';

/** The same numbers every run. */
function seeded(seed = 7) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
const box: LedgeAt = { key: 'box', x: 200, y: 400, width: 800, radius: 28, deepest: 22 };
const chip: LedgeAt = { key: 'chip', x: 500, y: 600, width: 160, radius: 20, deepest: 7 };
function snowing(ledges = [box, chip]) {
  const snow = createSnow(seeded());
  snow.resize(1200, 900);
  snow.setLedges(ledges);
  return snow;
}
type Snow = ReturnType<typeof snowing>;
const run = (snow: Snow, seconds: number, hz = 60) => {
  for (let i = 0; i < seconds * hz; i++) snow.step(1 / hz);
};
const depths = (snow: Snow, n = 0) => {
  const p = snow.piles()[n]!;
  return [...p.top].map((t, i) => p.edge[i]! - t);
};
const total = (d: number[]) => d.reduce((a, b) => a + b, 0);

describe('the snow on the chat home', () => {
  it('moves every flake a little on every frame, at any screen speed', () => {
    for (const hz of [60, 120]) {
      const snow = snowing([]);
      const before = snow.flakes().map((f) => f.y);
      snow.step(1 / hz);
      snow.flakes().forEach((f, i) => {
        const fell = f.y - before[i]!;
        if (fell < 0) return; // left the page and started again
        expect(fell).toBeGreaterThan(0);
        expect(fell).toBeLessThan(1);
      });
    }
  });

  it('keeps the count the page has room for, and every flake on the page', () => {
    const snow = snowing();
    const count = snow.flakes().length;
    expect(count).toBeGreaterThan(200);
    run(snow, 30);
    expect(snow.flakes()).toHaveLength(count);
    for (const f of snow.flakes()) {
      expect(f.x).toBeGreaterThanOrEqual(-5);
      expect(f.x).toBeLessThanOrEqual(1205);
      expect(f.y).toBeLessThanOrEqual(905);
    }
  });

  it('piles up on the message box and the buttons, never past the deepest, and bare at the corners', () => {
    const snow = snowing();
    expect(total(depths(snow))).toBe(0);
    run(snow, 20);
    const early = total(depths(snow));
    run(snow, 100);
    expect(early).toBeGreaterThan(0);
    expect(total(depths(snow))).toBeGreaterThan(early * 2);
    expect(total(depths(snow, 1))).toBeGreaterThan(0);
    run(snow, 300, 25);
    for (const [n, l] of [box, chip].entries()) {
      const d = depths(snow, n);
      expect(Math.max(...d)).toBeLessThan(l.deepest * 1.3);
      expect(d[0]).toBeLessThan(0.1);
      expect(d.at(-1)).toBeLessThan(0.1);
    }
  });

  it('starts with some on the box, and keeps it when the box only moves', () => {
    const snow = snowing();
    snow.settle(0.5);
    const had = total(depths(snow));
    expect(had).toBeGreaterThan(1000);
    snow.setLedges([{ ...box, y: 440 }, chip]);
    expect(total(depths(snow))).toBeCloseTo(had, 0);
    expect(snow.piles()[0]!.y).toBe(440);
    // another width is another edge to lie on
    snow.setLedges([{ ...box, width: 600 }]);
    expect(total(depths(snow))).toBe(0);
  });

  it('is brushed aside by the mouse, and only where the mouse goes', () => {
    const snow = snowing();
    snow.settle(0.9);
    const before = depths(snow);
    snow.brush(600, 100, 8);
    expect(depths(snow)).toEqual(before);
    for (let x = 500; x < 600; x += 8) snow.brush(x, 396, 8);
    const after = depths(snow);
    expect(after[175]!).toBeLessThan(before[175]! / 2); // x 550
    expect(after[50]!).toBeCloseTo(before[50]!, 5); // x 300
    expect(snow.loose().length).toBeGreaterThan(0);
    run(snow, 2);
    expect(snow.loose()).toHaveLength(0);
  });

  it('takes a long gap between frames as a short one', () => {
    const snow = snowing([]);
    const before = snow.flakes().map((f) => f.y);
    snow.step(60);
    for (const [i, f] of snow.flakes().entries()) expect(f.y - before[i]!).toBeLessThan(4);
  });

  it('follows the page when its size changes', () => {
    const snow = snowing();
    snow.resize(400, 700);
    expect(snow.flakes().every((f) => f.x <= 404 && f.y <= 704)).toBe(true);
    const small = snow.flakes().length;
    snow.resize(1200, 900);
    expect(snow.flakes().length).toBeGreaterThan(small * 3);
  });
});
