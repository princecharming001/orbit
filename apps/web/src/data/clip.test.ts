import { describe, expect, it } from 'vitest';
import { characters, clip, clipWords } from './clip';

/** True when no lone half of a surrogate pair is left in the text. */
const whole = (s: string) =>
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe('clip', () => {
  it('leaves short text alone', () => {
    expect(clip('Land a product internship', 44)).toBe('Land a product internship');
    expect(clip('x'.repeat(44), 44)).toBe('x'.repeat(44));
  });

  it('cuts long text to the length, the dots counted, and trims the space before them', () => {
    const out = clip(`${'word '.repeat(20)}end`, 44);
    expect([...out].length).toBeLessThanOrEqual(44);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toMatch(/\s…$/);
  });

  it('never ends in half an emoji', () => {
    // each of these is two UTF-16 units; a slice at 43 units lands in the middle of one
    const text = `${'a'.repeat(42)}${'😀'.repeat(10)}`;
    const naive = text.slice(0, 43);
    expect(whole(naive)).toBe(false);
    const out = clip(text, 44);
    expect(whole(out)).toBe(true);
    expect(out.endsWith('…')).toBe(true);
    expect(characters(out).length).toBeLessThanOrEqual(44);
  });

  it('keeps a family or a flag as one character', () => {
    const family = '👨‍👩‍👧‍👦';
    const flag = '🇺🇸';
    const text = `${'a'.repeat(41)}${family}${flag}${'b'.repeat(10)}`;
    const out = clip(text, 44);
    expect(whole(out)).toBe(true);
    // 41 letters, the family and the flag are 43 characters; the 44th is the dots
    expect(out).toBe(`${'a'.repeat(41)}${family}${flag}…`);
  });

  it('counts a letter with its accent as one', () => {
    const text = `${'é'.repeat(30)}`;
    expect(characters(text)).toHaveLength(30);
    expect(clip(text, 44)).toBe(text);
  });
});

describe('clipWords', () => {
  it('leaves short text alone', () => {
    expect(clipWords('Land a product internship', 44)).toBe('Land a product internship');
  });

  it('cuts at a whole word, never in the middle of one', () => {
    const goal = 'A summer internship in consulting or finance, ideally in New York, and a return offer';
    for (const max of [30, 44, 50, 60]) {
      const out = clipWords(goal, max);
      expect(characters(out).length, String(max)).toBeLessThanOrEqual(max);
      expect(out.endsWith('…')).toBe(true);
      const words = out.slice(0, -1).split(' ');
      // every word before the dots is a whole word of the goal
      for (const w of words)
        expect(goal.split(' ').map((g) => g.replace(/,$/, ''))).toContain(w.replace(/,$/, ''));
    }
    expect(clipWords(goal, 44)).toBe('A summer internship in consulting or…');
  });

  it('keeps no comma or space before the dots', () => {
    expect(clipWords('Consulting or finance, then more words after that', 24)).toBe('Consulting or finance…');
    expect(clipWords('one two three four five', 12)).toBe('one two…');
  });

  it('cuts one long word as clip does, and never in half an emoji', () => {
    expect(clipWords('x'.repeat(60), 20)).toBe(`${'x'.repeat(19)}…`);
    expect(whole(clipWords(`${'a'.repeat(10)}${'😀'.repeat(20)}`, 12))).toBe(true);
  });
});
