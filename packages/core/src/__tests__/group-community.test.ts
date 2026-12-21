import { describe, expect, it } from 'vitest';
import {
  BOUNTY_MAX,
  ELO_FLOOR,
  ELO_START,
  ELO_TRUSTED,
  eloLevel,
  eloNext,
  FORUM_TRACK_IDS,
  forumTrack,
  maxStake,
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

  it('a stake never takes the score below the floor, and never passes the cap', () => {
    expect(maxStake(1000)).toBe(BOUNTY_MAX);
    expect(maxStake(950)).toBe(950 - ELO_FLOOR);
    expect(maxStake(900)).toBe(0);
    expect(maxStake(800)).toBe(0);
    expect(maxStake(5000)).toBe(BOUNTY_MAX);
  });
});
