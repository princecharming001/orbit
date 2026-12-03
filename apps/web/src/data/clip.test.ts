import { describe, expect, it } from 'vitest';
import { characters, clip } from './clip';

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
