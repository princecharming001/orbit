import { describe, expect, it } from 'vitest';
import { learnedFrom } from './Voice';

describe('where the style was learned from, said with the right number', () => {
  it('says one example, not "1 examples"', () => {
    expect(
      learnedFrom({
        builtFromCount: 66,
        sources: { email: 60, linkedin: 5, orbit: 0, pasted: 1 },
      }),
    ).toBe('60 sent emails, 5 LinkedIn messages and 1 example you pasted');
  });

  it('says one of each in the singular, and many in the plural', () => {
    expect(learnedFrom({ builtFromCount: 1, sources: { email: 1, linkedin: 0, orbit: 0, pasted: 0 } })).toBe(
      '1 sent email',
    );
    expect(learnedFrom({ builtFromCount: 2, sources: { email: 0, linkedin: 1, orbit: 1, pasted: 0 } })).toBe(
      '1 LinkedIn message and 1 message you edited in Orbit',
    );
    expect(learnedFrom({ builtFromCount: 9, sources: { email: 0, linkedin: 0, orbit: 0, pasted: 3 } })).toBe(
      '3 examples you pasted',
    );
  });

  it('without a breakdown, counts the messages', () => {
    expect(learnedFrom({ builtFromCount: 1, sources: undefined })).toBe('1 message you wrote');
    expect(learnedFrom({ builtFromCount: 12, sources: undefined })).toBe('12 messages you wrote');
  });
});
