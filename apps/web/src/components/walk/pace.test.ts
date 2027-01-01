import { describe, expect, it } from 'vitest';
import { arrowAfter, readFor, WORD_MS } from './pace';
import { SCENES } from './scenes';

const notes = SCENES.flatMap((s) => s.notes);

describe('the pace of the notes', () => {
  it('leaves each one long enough to be read and never drags', () => {
    for (const { text } of notes) {
      const perWord = readFor(text) / text.split(/\s+/).length;
      expect(readFor(text)).toBeLessThanOrEqual(2400);
      // nobody reads faster than about 400 words a minute
      expect(perWord).toBeGreaterThan(150);
    }
  });
  it('has a note and its arrow finished before the next one starts', () => {
    for (const { text } of notes) {
      const written = text.split(/\s+/).length * WORD_MS + 200;
      expect(Math.max(written, arrowAfter(text) + 700)).toBeLessThan(readFor(text) + 250);
    }
  });
  it('has every note of a page up within six seconds', () => {
    for (const s of SCENES)
      expect(s.notes.slice(0, -1).reduce((t, n) => t + readFor(n.text), 0)).toBeLessThan(6000);
  });
});
