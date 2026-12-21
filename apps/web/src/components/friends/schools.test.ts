import { describe, expect, it } from 'vitest';
import { cardLine, compactCount, facesLine, groupLine, memberLine, SCHOOL_LOOK } from './Schools';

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

  it('the card keeps to the one fact that matters most, short enough never to be cut', () => {
    const lines = [
      cardLine(group()),
      cardLine(group({ yours: false })),
      cardLine(group({ members: 3 })),
      cardLine(group({ members: 3, yours: false })),
      cardLine(group({ members: 4, people: 8449 })),
      cardLine(group({ members: 4, people: 8449, yours: false })),
      cardLine(group({ joined: true, members: 1 })),
      cardLine(group({ joined: true, members: 5 })),
      cardLine(group({ joined: true, members: 5, people: 123 })),
    ];
    expect(lines).toEqual([
      'Be the first one in',
      'Nobody in yet',
      '3 classmates',
      '3 members',
      'Reach 8.4K people',
      '4 members',
      'Just you so far',
      'You and 4 others',
      'Reach 123 people',
    ]);
    for (const l of lines) expect(l.length, l).toBeLessThanOrEqual(19);
  });

  it('the faces are named by first name, with the rest counted', () => {
    const faces = ['Dev Shah', 'Priya Raman', 'Leo Martins'].map((name, i) => ({
      userId: `u${i}`,
      name,
      avatarUrl: null,
    }));
    expect(facesLine({ faces: [], members: 0, joined: false })).toBe('');
    expect(facesLine({ faces: faces.slice(0, 1), members: 1, joined: false })).toBe('Dev');
    expect(facesLine({ faces: faces.slice(0, 2), members: 2, joined: false })).toBe('Dev and Priya');
    expect(facesLine({ faces, members: 3, joined: false })).toBe('Dev, Priya and 1 other');
    expect(facesLine({ faces, members: 12, joined: false })).toBe('Dev, Priya and 10 others');
    // joined: the student is not one of the others
    expect(facesLine({ faces, members: 13, joined: true })).toBe('Dev, Priya and 10 others');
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
