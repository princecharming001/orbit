import { describe, expect, it } from 'vitest';
import { freshPhoto, isLinkedInPhoto } from './photos';

const old = 'https://media.licdn.com/dms/image/v2/a/profile.jpg?e=1700000000';
const neu = 'https://media.licdn.com/dms/image/v2/a/profile.jpg?e=1800000000';

describe('LinkedIn photos', () => {
  it('a newer LinkedIn link replaces an expiring one; the student’s own photo stays', () => {
    expect(isLinkedInPhoto(old)).toBe(true);
    expect(isLinkedInPhoto('data:image/png;base64,AAAA')).toBe(false);
    expect(freshPhoto(undefined, neu)).toBe(neu);
    expect(freshPhoto(old, neu)).toBe(neu);
    expect(freshPhoto('https://example.com/me.jpg', neu)).toBe('https://example.com/me.jpg');
    expect(freshPhoto(old, undefined)).toBe(old);
  });

  it('a larger LinkedIn photo that still works is kept over a smaller one, and gives way once it has expired', () => {
    const link = (size: number, e: number) =>
      `https://media.licdn.com/dms/image/v2/a/profile-displayphoto-scale_${size}_${size}/0/1?e=${e}`;
    const soon = Math.floor(Date.now() / 1000) + 10 * 86_400;
    expect(freshPhoto(link(400, soon), link(100, soon + 604_800))).toBe(link(400, soon));
    expect(freshPhoto(link(100, soon), link(400, soon))).toBe(link(400, soon));
    expect(freshPhoto(link(400, 1_700_000_000), link(100, soon))).toBe(link(100, soon));
  });
});
