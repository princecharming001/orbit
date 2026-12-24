import { describe, expect, it } from 'vitest';
import { boxFrom, clip, EDGE_MAX, EDGE_PX, edgeScroller, edgeSpeed, picksOf, touches } from './marquee';

const card = { left: 100, top: 100, right: 300, bottom: 180 };

describe('the box', () => {
  it('is the same box whichever corner the drag began in', () => {
    const box = { left: 10, top: 20, right: 110, bottom: 220 };
    expect(boxFrom(10, 20, 110, 220)).toEqual(box);
    expect(boxFrom(110, 220, 10, 20)).toEqual(box);
    expect(boxFrom(110, 20, 10, 220)).toEqual(box);
    expect(boxFrom(10, 220, 110, 20)).toEqual(box);
  });

  it('picks a card as soon as it is touched, and not when it only meets its edge', () => {
    expect(touches(boxFrom(0, 0, 101, 101), card)).toBe(true);
    expect(touches(boxFrom(0, 0, 100, 100), card)).toBe(false);
    expect(touches(boxFrom(150, 120, 160, 130), card)).toBe(true);
    expect(touches(boxFrom(0, 0, 90, 500), card)).toBe(false);
    // a box dragged straight down, no wider than a line, still picks what it crosses
    expect(touches(boxFrom(200, 0, 200, 300), card)).toBe(true);
  });

  it('is drawn inside the page however far it reaches', () => {
    const view = { left: 200, top: 0, right: 1000, bottom: 600 };
    expect(clip(boxFrom(50, -900, 400, 300), view)).toEqual({ left: 200, top: 0, right: 400, bottom: 300 });
    const past = clip(boxFrom(0, 700, 100, 900), view);
    expect(past.right).toBeGreaterThanOrEqual(past.left);
    expect(past.bottom).toBeGreaterThanOrEqual(past.top);
  });
});

describe('what is picked', () => {
  const base = new Set(['a', 'b']);
  it('starts again, adds with Shift, flips with Cmd, and never changes what it began with', () => {
    expect([...picksOf(base, ['b', 'c'], 'replace')]).toEqual(['b', 'c']);
    expect([...picksOf(base, ['b', 'c'], 'add')]).toEqual(['a', 'b', 'c']);
    expect([...picksOf(base, ['b', 'c'], 'toggle')]).toEqual(['a', 'c']);
    expect([...base]).toEqual(['a', 'b']);
  });
  it('lets go of a card the box has left', () => {
    expect([...picksOf(base, [], 'replace')]).toEqual([]);
    expect([...picksOf(base, [], 'add')]).toEqual(['a', 'b']);
    expect([...picksOf(base, [], 'toggle')]).toEqual(['a', 'b']);
  });
});

describe('scrolling near an edge', () => {
  it('does nothing away from the edges, and is faster the nearer and the further past', () => {
    expect(edgeSpeed(400, 300, 0, 800)).toBe(0);
    const speeds = [800 - EDGE_PX + 1, 780, 799, 820, 800 + EDGE_PX].map((at) => edgeSpeed(at, 300, 0, 800));
    for (let i = 1; i < speeds.length; i++) expect(speeds[i]!).toBeGreaterThan(speeds[i - 1]!);
    expect(speeds[0]!).toBeGreaterThan(0);
    expect(speeds.at(-1)).toBe(EDGE_MAX);
    expect(edgeSpeed(5000, 300, 0, 800)).toBe(EDGE_MAX);
  });
  it('is the same the other way', () => {
    expect(edgeSpeed(10, 300, 0, 800)).toBe(-edgeSpeed(790, 300, 0, 800));
  });
  it('waits for a drag that began beside an edge to head for it', () => {
    expect(edgeSpeed(790, 790, 0, 800)).toBe(0);
    expect(edgeSpeed(785, 790, 0, 800)).toBe(0);
    expect(edgeSpeed(799, 790, 0, 800)).toBeGreaterThan(0);
  });
  it('scrolls the same distance on a slow screen and a fast one, and gently is not never', () => {
    const run = (speed: number, fps: number) => {
      const el = { scrollTop: 0, scrollLeft: 0 } as HTMLElement;
      const scroll = edgeScroller();
      for (let i = 0; i < fps; i++) scroll(el, 'y', speed, 1000 / fps);
      return el.scrollTop;
    };
    for (const speed of [20, 600, -600]) {
      expect(Math.abs(run(speed, 30) - speed)).toBeLessThanOrEqual(1);
      expect(Math.abs(run(speed, 120) - speed)).toBeLessThanOrEqual(1);
    }
  });
  it('does not leap after a pause', () => {
    const el = { scrollTop: 0, scrollLeft: 0 } as HTMLElement;
    edgeScroller()(el, 'y', 1000, 5000);
    expect(el.scrollTop).toBe(50);
  });
});
