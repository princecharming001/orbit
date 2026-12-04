import { describe, expect, it } from 'vitest';
import { introWay } from './warmIntros';

const way = (hops: string[], company: boolean) => introWay({ hops }, company);

describe('how far an intro goes, in plain words (audit F-15)', () => {
  it('names the length of the chain, never how warm it is or that it will work', () => {
    // a company's path ends on the company: You, Amara, Stripe is one person who works there
    expect(way(['You', 'Amara Adeyemi', 'Stripe'], true)).toBe('Works there');
    expect(way(['You', 'Maya Chen', 'Priya Ahmed', 'Stripe'], true)).toBe('Knows someone there');
    // the demo's four step chain that the panel used to call "warm"
    expect(way(['You', 'Ines Rahman', 'Yuki Khan', 'Felix Garcia', 'Stripe'], true)).toBe('A long way in');
    // a person's path ends on the person
    expect(way(['You', 'Maya Chen', 'Dana Lee'], false)).toBe('Knows them');
    expect(way(['You', 'Maya Chen', 'Priya Ahmed', 'Dana Lee'], false)).toBe('Through one person');
    expect(way(['You', 'Ines Rahman', 'Yuki Khan', 'Felix Garcia', 'Dana Lee'], false)).toBe('A long way in');
  });

  it('uses none of the words that read as a promise', () => {
    for (const n of [2, 3, 4, 5, 6]) {
      const hops = ['You', ...Array.from({ length: n - 1 }, (_, i) => `P${i}`), 'End'];
      for (const company of [true, false]) {
        expect(way(hops, company)).not.toMatch(/warm|good|great|will|sure|likely|easy/i);
      }
    }
  });
});
