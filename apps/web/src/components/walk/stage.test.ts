import { describe, expect, it } from 'vitest';
import { shared } from '../mascot/geometry';
import { placeWords } from './place';
import { cardAt, ease, makeStage, orbiOn, type Pose, timeFor } from './stage';

const pose = (n: number, more: Partial<Pose> = {}): Pose => ({
  box: { x: n, y: n * 2, w: 100 + n, h: 50 + n },
  x: n * 3,
  y: n,
  h: 90 + n / 10,
  side: 0,
  scale: 0.82,
  card: 1,
  hole: 1,
  ...more,
});

describe('one clock', () => {
  it('eases from a standstill to a standstill, never back', () => {
    let last = 0;
    for (let i = 0; i <= 200; i++) {
      const e = ease(i / 200);
      expect(e).toBeGreaterThanOrEqual(last);
      last = e;
    }
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
  });
  it('has the light, the card and Orbi equally far along in every frame, and all there in the same one', () => {
    const seen: Pose[] = [];
    const stage = makeStage((p) => seen.push(p));
    const a = pose(0);
    const b = pose(400);
    stage.set(a);
    const ms = timeFor(a, b);
    stage.leave(1000, ms, true);
    // frames that come late or bunched up change nothing: every part is worked out from the same moment
    for (const t of [1000, 1016, 1033, 1160, 1170, 1400, 1000 + ms, 1100 + ms]) stage.draw(t, b);
    for (const p of seen) {
      const k = p.box.x / 400;
      expect(p.x / 1200).toBeCloseTo(k, 6);
      expect(p.box.w).toBeCloseTo(100 + 400 * k, 6);
      expect(orbiOn(p, 396).x - 54).toBeCloseTo(p.x, 6);
    }
    expect(seen.at(-2)).toEqual(b);
    expect(stage.moving).toBe(false);
  });
  it('goes on changing the words when the move is turned on its way', () => {
    let last = 0;
    const stage = makeStage((_, w) => {
      expect(w.now - last).toBeLessThan(0.2);
      last = w.now;
    });
    stage.set(pose(0));
    stage.wait(1);
    stage.leave(0, 500, true);
    for (let t = 0; t <= 900; t += 16) {
      if (t === 160) stage.leave(t, 500, false);
      stage.draw(t, pose(t < 160 ? 300 : 700));
    }
    expect(last).toBe(1);
  });
  it('sets off again from what is on screen, so nothing jumps', () => {
    const stage = makeStage(() => undefined);
    stage.set(pose(0));
    stage.leave(0, 500, false);
    stage.draw(250, pose(400));
    const mid = stage.pose!;
    stage.leave(250, 500, false);
    stage.draw(250, pose(900));
    expect(stage.pose).toEqual(mid);
  });
  it('never shows the old words and the new ones at once', () => {
    const stage = makeStage((_, w) => expect(Math.min(w.old, w.now)).toBe(0));
    stage.set(pose(0));
    stage.wait(1);
    stage.leave(0, 500, true);
    for (let t = 0; t <= 520; t += 10) stage.draw(t, pose(300));
  });
  it('closes the light and the card together and leaves Orbi where it is', () => {
    const stage = makeStage(() => undefined);
    stage.set(pose(100));
    for (let t = 0; t < 400; t += 16) {
      stage.shut(t, false);
      expect(stage.pose!.card).toBe(stage.pose!.hole);
      expect(orbiOn(stage.pose!, 396)).toEqual(orbiOn(pose(100), 396));
    }
    expect(stage.pose!.card).toBe(0);
  });
  it('grows a card out of Orbi without moving Orbi', () => {
    const at = { x: 700, y: 300 };
    expect(orbiOn(pose(0, cardAt(at)), 396)).toEqual(at);
  });
});

it('puts the card on screen and off a button, wherever the button is', () => {
  for (const [w, h, cw] of [
    [1440, 900, 396],
    [390, 844, 362],
  ] as const)
    for (let x = 0; x < w - 160; x += 40)
      for (let y = 0; y < h - 60; y += 40) {
        const size = { w: cw, h: 162 };
        const view = { x: 14, y: 14, w: w - 28, h: h - 98 };
        const p = placeWords({ x, y, w: 160, h: 56 }, size, view);
        expect(shared({ ...p, ...size }, { x, y, w: 160, h: 56 })).toBe(0);
        expect(p.x >= 14 && p.y >= 14 && p.x + cw <= w - 14 && p.y + 162 <= h - 84).toBe(true);
      }
});
