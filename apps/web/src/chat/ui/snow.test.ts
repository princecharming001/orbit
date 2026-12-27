import { describe, expect, it } from 'vitest';
import { CELL, createSnow } from './snow';

/** The same numbers every run. */
function seeded(seed = 7) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
const box = { left: 200, right: 1000, top: 400, bottom: 520 };
function snowing() {
  const snow = createSnow(seeded());
  snow.resize(1200, 900);
  snow.setBox(box, 28);
  return snow;
}

describe('the snow behind the chat home', () => {
  it('keeps every flake on the grid and on the page, and the count the page has room for', () => {
    const snow = snowing();
    const count = snow.flakes().length;
    expect(count).toBeGreaterThan(200);
    for (let i = 0; i < 600; i++) snow.step();
    expect(snow.flakes()).toHaveLength(count);
    for (const f of snow.flakes()) {
      expect(f.x % CELL).toBe(0);
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.x).toBeLessThanOrEqual(1200 + CELL);
      expect(f.y).toBeLessThanOrEqual(900 + CELL);
    }
  });

  it('rests on the message box and never falls through it', () => {
    const snow = snowing();
    for (let i = 0; i < 400; i++) snow.step(); // what started inside the box has left it
    let landed = 0;
    for (let i = 0; i < 400; i++) {
      snow.step();
      for (const f of snow.flakes()) {
        const across = f.x > box.left + 40 && f.x < box.right - 40;
        if (across && f.y > box.top + CELL && f.y < box.bottom - CELL)
          throw new Error(`inside at ${f.x},${f.y}`);
        if (across && f.y > box.top - 2 * CELL && f.y <= box.top) landed++;
      }
    }
    expect(landed).toBeGreaterThan(100);
  });

  it('follows the page when its size changes', () => {
    const snow = snowing();
    snow.resize(400, 700);
    expect(snow.flakes().every((f) => f.x <= 400 + CELL && f.y <= 700 + CELL)).toBe(true);
    const small = snow.flakes().length;
    snow.resize(1200, 900);
    expect(snow.flakes().length).toBeGreaterThan(small * 3);
  });
});
