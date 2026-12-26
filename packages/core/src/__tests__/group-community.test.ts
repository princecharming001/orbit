import { describe, expect, it } from 'vitest';
import {
  bountyOrder,
  ELO_START,
  ELO_TRUSTED,
  eloLevel,
  eloNext,
  FORUM_TRACK_IDS,
  forumTrack,
  hotScore,
  orderPosts,
  sortThreads,
  wilson,
} from '../text/groupCommunity';

describe('group community', () => {
  it('names the seven recruiting tracks', () => {
    expect(FORUM_TRACK_IDS).toEqual([
      'banking',
      'consulting',
      'pm',
      'software',
      'vc',
      'startups',
      'research',
    ]);
    expect(forumTrack('pm')?.name).toBe('Product');
    expect(forumTrack('law')).toBeUndefined();
  });

  it('levels step up at 1010, 1050, 1120 and 1250', () => {
    expect(eloLevel(ELO_START)).toBe('Member');
    expect(eloLevel(1009)).toBe('Member');
    expect(eloLevel(1010)).toBe('Regular');
    expect(eloLevel(ELO_TRUSTED)).toBe('Trusted');
    expect(eloLevel(1119)).toBe('Trusted');
    expect(eloLevel(1120)).toBe('Insider');
    expect(eloLevel(1250)).toBe('Pillar');
    expect(eloLevel(850)).toBe('Member');
  });

  it('says how far the next level is, and nothing at the top', () => {
    expect(eloNext(1000)).toEqual({ name: 'Regular', away: 10 });
    expect(eloNext(1049)).toEqual({ name: 'Trusted', away: 1 });
    expect(eloNext(1250)).toBeUndefined();
  });
});

describe('forum ranking', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  const thread = (id: string, score: number, posts: number, lastHours: number, createdHours = lastHours) => ({
    id,
    score,
    posts,
    lastPostAt: hoursAgo(lastHours),
    createdAt: hoursAgo(createdHours),
  });

  it('Hot cools with time: a fresh thread beats a better one nobody has touched for days', () => {
    const fresh = thread('fresh', 1, 2, 1);
    const old = thread('old', 8, 6, 96);
    expect(hotScore(fresh, now)).toBeGreaterThan(hotScore(old, now));
    expect(sortThreads([old, fresh], 'hot', now).map((t) => t.id)).toEqual(['fresh', 'old']);
  });

  it('Hot weighs votes and replies at the same age, and a downvoted thread never counts below zero', () => {
    expect(hotScore(thread('a', 5, 1, 3), now)).toBeGreaterThan(hotScore(thread('b', 0, 1, 3), now));
    expect(hotScore(thread('a', 0, 6, 3), now)).toBeGreaterThan(hotScore(thread('b', 0, 1, 3), now));
    expect(hotScore(thread('a', -4, 1, 3), now)).toBe(hotScore(thread('b', 0, 1, 3), now));
  });

  it('New is the newest thread first; Top is the most votes, then the most posts', () => {
    const a = thread('a', 3, 2, 1, 50);
    const b = thread('b', 3, 5, 10, 5);
    const c = thread('c', 9, 1, 30, 30);
    expect(sortThreads([a, b, c], 'new', now).map((t) => t.id)).toEqual(['b', 'c', 'a']);
    expect(sortThreads([a, b, c], 'top', now).map((t) => t.id)).toEqual(['c', 'b', 'a']);
  });

  it('Wilson: many votes and a few against beat two votes and none against', () => {
    expect(wilson(0, 0)).toBe(0);
    expect(wilson(40, 5)).toBeGreaterThan(wilson(2, 0));
    expect(wilson(2, 0)).toBeGreaterThan(wilson(2, 2));
  });

  it('a thread reads first post, then replies by Top or New, each with its answers under it, oldest first', () => {
    const p = (id: string, mins: number, up = 0, down = 0, parentId: string | null = null) => ({
      id,
      createdAt: new Date(now.getTime() + mins * 60_000).toISOString(),
      up,
      down,
      score: up - down,
      parentId,
    });
    const posts = [
      p('op', 0, 1),
      p('weak', 1, 0, 2),
      p('good', 2, 6),
      p('ans2', 5, 0, 0, 'good'),
      p('ans1', 3, 0, 0, 'good'),
      p('toOp', 4, 0, 0, 'op'),
      p('orphan', 6, 0, 0, 'gone'),
    ];
    const top = orderPosts(posts, 'top').map((x) => `${x.post.id}${x.depth ? '>' : ''}`);
    expect(top).toEqual(['op', 'good', 'ans1>', 'ans2>', 'toOp', 'orphan', 'weak']);
    const fresh = orderPosts(posts, 'new').map((x) => x.post.id);
    expect(fresh).toEqual(['op', 'orphan', 'toOp', 'good', 'ans1', 'ans2', 'weak']);
    expect(orderPosts([], 'top')).toEqual([]);
  });
});

describe('the order of bounties', () => {
  const b = (id: string, status: string, created: string, urgency?: number) => ({
    id,
    status,
    createdAt: `2026-12-${created}T10:00:00Z`,
    urgency,
  });

  it('open first: the most urgent, then the newest; done last', () => {
    const list = [
      b('done', 'done', '24', 5),
      b('no rush', 'open', '25', 1),
      b('expired', 'expired', '02', 5),
      b('urgent', 'open', '05', 5),
      b('unset', 'claimed', '23'),
      b('medium', 'open', '10', 3),
      b('urgent-newer', 'open', '06', 5),
      b('done-newer', 'done', '25', 1),
    ];
    const want = ['urgent-newer', 'urgent', 'unset', 'medium', 'no rush', 'expired', 'done-newer', 'done'];
    const ids = (l: typeof list) => [...l].sort(bountyOrder).map((x) => x.id);
    expect(ids(list)).toEqual(want);
    expect(ids([...list].reverse())).toEqual(want);
  });
});
