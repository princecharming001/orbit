import { describe, expect, it, vi } from 'vitest';

const rests = vi.hoisted(() => ({ count: 0 }));
// a processor so slow that every school is a stretch of its own: the list is taken in with a rest after each
vi.mock('../engine/breathe', async (real) => {
  const m = await real<typeof import('../engine/breathe')>();
  return {
    ...m,
    pacer: () => ({
      due: () => true,
      rest: () => {
        rests.count++;
        return Promise.resolve();
      },
    }),
  };
});

import { loadSchoolIndex, sameSchool, schoolKey } from './schoolMatch';

describe('taking the school list in (asked for on every opening of an account)', () => {
  it('rests along the way, and ends with the same list: full names, nicknames, and four-year schools first', async () => {
    // before the list: only the same words match
    expect(sameSchool('UC Berkeley', 'University of California, Berkeley')).toBe(false);
    await loadSchoolIndex();
    // one rest for each school's name, and one for each school's nicknames
    expect(rests.count).toBeGreaterThan(1000);
    expect(sameSchool('UC Berkeley', 'University of California, Berkeley')).toBe(true);
    expect(sameSchool('Umich', 'University of Michigan')).toBe(true);
    expect(sameSchool('University of Michigan', 'Michigan State University')).toBe(false);
    expect(schoolKey('MIT')).toBe(schoolKey('Massachusetts Institute of Technology'));
    // asked for again, the same list is handed back and nothing is taken in twice
    const before = rests.count;
    await loadSchoolIndex();
    expect(rests.count).toBe(before);
  });
});
