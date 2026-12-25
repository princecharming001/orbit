import { describe, expect, it } from 'vitest';
import { type AskAbout, askText } from './askText';

const them = (over: Partial<AskAbout> = {}): AskAbout => ({
  personId: 'p1',
  displayName: 'Dan Lee',
  company: 'Stripe',
  ...over,
});
const many = (over: Partial<AskAbout> = {}) =>
  Array.from({ length: 12 }, (_, i) => askText('Ana', them({ personId: `p${i}`, ...over })));

describe('what an ask to a friend starts as', () => {
  it('is a short text to the friend, in the first person, that names who they want to meet', () => {
    for (const t of many()) {
      expect(t).toMatch(/^Hey Ana, .*Dan Lee/);
      expect(t).toMatch(/\b(I|me|us)\b/);
      expect(t).toContain('Stripe');
      expect(t.split(/\s+/).length).toBeLessThanOrEqual(32);
      expect(t).not.toMatch(/[!\u2013\u2014]|forward|note|https?:/i);
    }
  });

  it('is the same for one person each time, and not the same line for everyone', () => {
    expect(askText('Ana', them())).toBe(askText('Ana', them()));
    expect(new Set(many()).size).toBe(3);
  });

  it('never talks about a school, a headline or nothing as a place to work', () => {
    for (const company of ['UC Berkeley', 'Founder | Investor | Speaker', null])
      for (const t of many({ company })) {
        expect(t).toMatch(/^Hey Ana, .*Dan Lee/);
        expect(t).not.toMatch(/Berkeley|Founder|null|undefined| at /);
      }
  });
});
