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
  neededByRange,
  neededWords,
  orderPosts,
  sortThreads,
  validNeededBy,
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

describe('the day a bounty is needed by', () => {
  // a Friday
  const now = new Date('2026-12-25T12:00:00Z');
  const label = (day: string, at = now, tz = 'UTC') => neededWords(day, at, tz)?.label;

  it('reads as a weekday this week and a date after it, across the year end', () => {
    expect(neededWords('2026-12-28', now, 'UTC')).toEqual({ label: 'by Mon', soon: false, passed: false });
    expect(label('2026-12-31')).toBe('by Thu');
    // a week on is the same weekday: the date says which
    expect(label('2027-01-01')).toBe('by Jan 1');
    expect(label('2027-01-09')).toBe('by Jan 9');
  });

  it('warns inside three days, and goes quiet once the day is over', () => {
    expect(neededWords('2026-12-27', now, 'UTC')).toEqual({
      label: '2 days left',
      soon: true,
      passed: false,
    });
    expect(label('2026-12-26')).toBe('1 day left');
    expect(neededWords('2026-12-25', now, 'UTC')).toEqual({ label: 'today', soon: true, passed: false });
    expect(neededWords('2026-12-24', now, 'UTC')).toEqual({
      label: 'was by Dec 24',
      soon: false,
      passed: true,
    });
    expect(label('2026-12-31', new Date('2027-01-01T00:00:00Z'))).toBe('was by Dec 31');
    expect(label('2027-01-01', new Date('2026-12-31T23:59:59Z'))).toBe('1 day left');
  });

  it('turns over at midnight where the student is', () => {
    expect(label('2026-12-25', new Date('2026-12-25T23:59:59Z'))).toBe('today');
    expect(label('2026-12-25', new Date('2026-12-26T00:00:00Z'))).toBe('was by Dec 25');
    // still the 25th in California
    expect(label('2026-12-25', new Date('2026-12-26T07:59:00Z'), 'America/Los_Angeles')).toBe('today');
    expect(label('2026-12-25', new Date('2026-12-26T08:00:00Z'), 'America/Los_Angeles')).toBe(
      'was by Dec 25',
    );
  });

  it('says nothing without a day', () => {
    expect(neededWords(undefined, now)).toBeUndefined();
    expect(neededWords(null, now)).toBeUndefined();
    expect(neededWords('soon', now)).toBeUndefined();
  });

  it('may be today to 60 days on, and a real day', () => {
    expect(neededByRange(now, 'UTC')).toEqual({ min: '2026-12-25', max: '2027-02-23' });
    for (const day of ['2026-12-25', '2027-01-01', '2027-02-23'])
      expect(validNeededBy(day, now, 'UTC'), day).toBe(true);
    for (const day of [
      '2026-12-24',
      '2027-02-24',
      '2027-02-30',
      '2027-1-5',
      '2027-01-05T00:00:00Z',
      '',
      null,
      5,
    ])
      expect(validNeededBy(day, now, 'UTC'), String(day)).toBe(false);
    const evening = new Date('2026-12-26T02:00:00Z');
    expect(validNeededBy('2026-12-25', evening, 'America/Los_Angeles')).toBe(true);
    expect(validNeededBy('2026-12-25', evening, 'UTC')).toBe(false);
  });
});

describe('the order of bounties', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  const b = (id: string, status: string, created: string, neededBy?: string) => ({
    id,
    status,
    createdAt: `2026-12-${created}T10:00:00Z`,
    neededBy,
  });

  it('open first: the soonest day that has not passed, then the newest; done last', () => {
    const list = [
      b('done', 'done', '24', '2026-12-26'),
      b('old', 'open', '10'),
      b('expired', 'expired', '02'),
      b('january', 'open', '05', '2027-01-03'),
      b('new', 'claimed', '23'),
      b('passed', 'open', '20', '2026-12-24'),
      b('today', 'open', '01', '2026-12-25'),
      b('january-newer', 'open', '06', '2027-01-03'),
      b('done-newer', 'done', '25'),
    ];
    const want = [
      'today',
      'january-newer',
      'january',
      'new',
      'passed',
      'old',
      'expired',
      'done-newer',
      'done',
    ];
    const ids = (l: typeof list) => [...l].sort((x, y) => bountyOrder(x, y, now, 'UTC')).map((x) => x.id);
    expect(ids(list)).toEqual(want);
    expect(ids([...list].reverse())).toEqual(want);
  });
});
