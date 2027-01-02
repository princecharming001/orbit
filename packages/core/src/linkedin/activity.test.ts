import { describe, expect, it } from 'vitest';
import {
  activityMarkFresh,
  LINKEDIN_ACTIVITY,
  linkedinActivityMark,
  linkedinActivityOf,
  postsOften,
} from './activity';

describe('who is active on LinkedIn', () => {
  const now = new Date('2026-12-14T15:00:00Z');
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const post = (days: number, over: { isRepost?: boolean; ownWords?: boolean } = {}) => ({
    at: ago(days),
    ...over,
  });

  it('keeps the thresholds in one place', () => {
    expect(LINKEDIN_ACTIVITY).toMatchObject({
      minPosts: 2,
      windowDays: 30,
      newestWithinDays: 21,
      reuseDays: 14,
    });
  });

  it('is active with two posts of their own in 30 days, the newest within 21', () => {
    expect(postsOften([post(3), post(20)], now)).toBe(true);
    expect(postsOften([post(21), post(29)], now)).toBe(true);
    // one post is not frequent
    expect(postsOften([post(1)], now)).toBe(false);
    // two, but the newest is older than 21 days
    expect(postsOften([post(22), post(28)], now)).toBe(false);
    // the second is outside the 30 days
    expect(postsOften([post(2), post(31)], now)).toBe(false);
    expect(postsOften([], now)).toBe(false);
  });

  it('does not count a bare repost, and counts a repost with their own words', () => {
    expect(postsOften([post(2, { isRepost: true }), post(5, { isRepost: true }), post(9)], now)).toBe(false);
    expect(postsOften([post(2, { isRepost: true, ownWords: true }), post(9)], now)).toBe(true);
    // a post with no date cannot be called recent
    expect(postsOften([{ at: undefined }, { at: null }, post(4)], now)).toBe(false);
  });

  it('keeps the verdict with what it counted, and forgets it after 14 days', () => {
    const mark = linkedinActivityMark([post(3), post(20), post(50)], now);
    expect(mark).toEqual({ verdict: 'active', at: now.toISOString(), posts: 2, newestAt: ago(3) });
    expect(linkedinActivityMark([], now)).toEqual({
      verdict: 'quiet',
      at: now.toISOString(),
      posts: 0,
      yearQuiet: true,
    });
    const later = (days: number) => new Date(now.getTime() + days * 86_400_000);
    expect(activityMarkFresh(mark, later(13))).toBe(true);
    expect(activityMarkFresh(mark, later(14))).toBe(false);
    expect(linkedinActivityOf({ linkedinActivity: mark }, later(1))).toBe('active');
    expect(linkedinActivityOf({ linkedinActivity: mark }, later(15))).toBe('unknown');
    expect(linkedinActivityOf({}, now)).toBe('unknown');
    expect(linkedinActivityOf(undefined, now)).toBe('unknown');
    expect(linkedinActivityOf({ linkedinActivity: { verdict: 'nonsense', at: 'x' } as never }, now)).toBe(
      'unknown',
    );
  });
});
