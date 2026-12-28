import { describe, expect, it } from 'vitest';
import { cardLine, compactCount, groupLine, memberLine, SCHOOL_LOOK } from './Schools';

const group = (o: Partial<Parameters<typeof groupLine>[0]> = {}) => ({
  joined: false,
  members: 0,
  people: 0,
  yours: true,
  short: 'Berkeley',
  ...o,
});

describe('school group cards', () => {
  it('counts fit on a card', () => {
    expect([0, 7, 999, 1000, 1240, 8449, 12_300, 250_000, 1_200_000].map(compactCount)).toEqual([
      '0',
      '7',
      '999',
      '1K',
      '1.2K',
      '8.4K',
      '12.3K',
      '250K',
      '1.2M',
    ]);
  });

  it('the line under the name says who is in and what joining opens, in full', () => {
    expect(groupLine(group())).toBe('Be the first one in');
    expect(groupLine(group({ yours: false }))).toBe('Nobody in yet');
    expect(groupLine(group({ members: 1 }))).toBe('1 classmate');
    expect(groupLine(group({ members: 4, people: 123 }))).toBe('4 classmates \u00b7 123 people to reach');
    // another school is a number and nothing more
    expect(groupLine(group({ members: 4, people: 123, yours: false }))).toBe('4 members');
    // joined: the student is one of the members
    expect(groupLine(group({ joined: true, members: 1 }))).toBe('You are the first one in');
    expect(groupLine(group({ joined: true, members: 5, people: 1 }))).toBe(
      'You and 4 classmates \u00b7 1 person to reach',
    );
  });

  it('the card says how many people its members know, and how it stands while there is nobody to count', () => {
    expect(cardLine({ ...group({ members: 3 }), connections: 9840 })).toBe('9,840 connections');
    expect(cardLine({ ...group({ joined: true, members: 1 }), connections: 1 })).toBe('1 connection');
    expect(cardLine({ ...group({ yours: false, members: 48 }), connections: 12_480 })).toBe(
      '12,480 connections',
    );
    expect(cardLine(group())).toBe('Be the first one in');
    expect(cardLine(group({ yours: false }))).toBe('Nobody in yet');
    expect(cardLine(group({ members: 3 }))).toBe('3 members');
    expect(cardLine(group({ joined: true, members: 1 }))).toBe('Just you so far');
    expect(cardLine(group({ joined: true, members: 5 }))).toBe('5 members');
  });

  it('a member reads by class and what they share', () => {
    expect(memberLine({ gradYear: 2027, shares: 64, isFriend: false })).toBe(
      "Class of '27 \u00b7 shares 64 people",
    );
    expect(memberLine({ gradYear: null, shares: 1, isFriend: true })).toBe('Friend \u00b7 shares 1 person');
    expect(memberLine({ gradYear: 2028, shares: 0, isFriend: false })).toBe(
      "Class of '28 \u00b7 nobody to search yet",
    );
    expect(memberLine({ gradYear: null, shares: 0, isFriend: false })).toBe('Nobody to search yet');
  });

  it('a member row says how big their network is when the server knows it', () => {
    expect(memberLine({ gradYear: 2027, shares: 64, isFriend: false, network: 7882 })).toBe(
      "Class of '27 \u00b7 7.8K connections",
    );
    expect(memberLine({ gradYear: null, shares: 0, isFriend: true, network: 1 })).toBe(
      'Friend \u00b7 1 connection',
    );
    expect(memberLine({ gradYear: null, shares: 0, isFriend: false, network: 0 })).toBe('No network yet');
  });

  it('each school has its own colours and seal', () => {
    expect(SCHOOL_LOOK.berkeley).toMatchObject({ domain: 'berkeley.edu' });
    expect(SCHOOL_LOOK.stanford).toMatchObject({ domain: 'stanford.edu' });
    expect(SCHOOL_LOOK.berkeley.field).not.toBe(SCHOOL_LOOK.stanford.field);
    expect(SCHOOL_LOOK.berkeley.seal).toBeTruthy();
    expect(SCHOOL_LOOK.stanford.seal).toBeTruthy();
    expect(SCHOOL_LOOK.berkeley.seal).not.toBe(SCHOOL_LOOK.stanford.seal);
  });
});
