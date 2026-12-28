import { describe, expect, it } from 'vitest';
import { LINES, type Says, says, waysTo } from './voice';

const all = Object.entries(LINES) as [Says, readonly string[]][];

describe('how Orbi talks', () => {
  it('says each thing every way it can before it says one again, and never one twice in a row', () => {
    for (const [what, lines] of all) {
      const round = lines.map(() => says(what));
      expect(new Set(round).size, what).toBe(lines.length);
      if (lines.length > 1) expect(says(what), what).not.toBe(round.at(-1));
    }
  });

  it('carries the same facts in every wording', () => {
    const facts = (l: string) => [...l.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [what, lines] of all)
      for (const l of lines) expect(facts(l), l).toEqual(facts(LINES[what][0]!));
    // whether it went is never left to be guessed
    for (const l of waysTo('held')) expect(l).toMatch(/not sent|didn't send/i);
    for (const l of waysTo('notSent')) expect(l).toMatch(/not sent/i);
    for (const what of ['held', 'notSent', 'pulled', 'backInDrafts'] as const)
      for (const l of waysTo(what)) expect(l).toContain('Drafts');
  });

  it('keeps to short plain words: no dashes, no emoji, nothing shouted', () => {
    for (const [, lines] of all)
      for (const l of lines) {
        expect(l).not.toMatch(/[!–—]| - |\p{Extended_Pictographic}/u);
        expect(l.length, l).toBeLessThan(100);
      }
  });

  it('starts with a capital, whatever it is filled with', () => {
    for (const l of waysTo('page', { what: 'your map' })) expect(l).toMatch(/^[A-Z].*[.]$/);
  });
});
