import type { ForumPost } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { ago, withVote } from './GroupForum';

const post = (up: number, down: number, myVote: -1 | 0 | 1): ForumPost =>
  ({ up, down, score: up - down, myVote, voted: myVote === 1, helpful: up }) as ForumPost;

describe('forum votes on the page', () => {
  it('moves the counts the way the server will, from any vote to any other', () => {
    expect(withVote(post(2, 1, 0), 1)).toMatchObject({ up: 3, down: 1, score: 2, myVote: 1, voted: true });
    expect(withVote(post(3, 1, 1), -1)).toMatchObject({ up: 2, down: 2, score: 0, myVote: -1, voted: false });
    expect(withVote(post(2, 2, -1), 0)).toMatchObject({ up: 2, down: 1, score: 1, myVote: 0 });
    expect(withVote(post(3, 1, 1), 0)).toMatchObject({ up: 2, helpful: 2 });
  });

  it('says when in a few letters', () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const back = (s: number) => new Date(now.getTime() - s * 1000).toISOString();
    expect(ago(back(20), now)).toBe('now');
    expect(ago(back(12 * 60), now)).toBe('12m');
    expect(ago(back(3 * 3600), now)).toBe('3h');
    expect(ago(back(4 * 86_400), now)).toBe('4d');
    expect(ago(back(60 * 86_400), now)).toMatch(/^Oct \d+$/);
  });
});
