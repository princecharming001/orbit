import { describe, expect, it } from 'vitest';
import { fadeMask, scrollEdges } from './scrollFade';

describe('a row that scrolls sideways fades where there is more (audit F-16)', () => {
  it('has more on the right at the start, on both sides in the middle, on the left at the end', () => {
    expect(scrollEdges({ scrollLeft: 0, clientWidth: 390, scrollWidth: 790 })).toEqual({
      left: false,
      right: true,
    });
    expect(scrollEdges({ scrollLeft: 200, clientWidth: 390, scrollWidth: 790 })).toEqual({
      left: true,
      right: true,
    });
    expect(scrollEdges({ scrollLeft: 400, clientWidth: 390, scrollWidth: 790 })).toEqual({
      left: true,
      right: false,
    });
  });

  it('a row that fits has no fade, and a pixel of rounding is not "more"', () => {
    expect(scrollEdges({ scrollLeft: 0, clientWidth: 390, scrollWidth: 390 })).toEqual({
      left: false,
      right: false,
    });
    expect(scrollEdges({ scrollLeft: 0, clientWidth: 390, scrollWidth: 391 })).toEqual({
      left: false,
      right: false,
    });
    expect(fadeMask({ left: false, right: false })).toEqual({});
  });

  it('masks only the side that has more', () => {
    const right = fadeMask({ left: false, right: true });
    expect(right.maskImage).toContain('transparent 100%');
    expect(right.maskImage).not.toContain('transparent 0');
    expect(right.WebkitMaskImage).toBe(right.maskImage);
    const left = fadeMask({ left: true, right: false });
    expect(left.maskImage).toContain('transparent 0');
    expect(left.maskImage).not.toContain('transparent 100%');
    const both = fadeMask({ left: true, right: true });
    expect(both.maskImage).toContain('transparent 0');
    expect(both.maskImage).toContain('transparent 100%');
  });
});
