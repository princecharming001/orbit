import { describe, expect, it } from 'vitest';
import { previewText } from './previewText';

/** PP-27: a preview never ends "buried...." (a full stop and an ellipsis); it is cut at a word, and only when needed. */
describe('previewText', () => {
  it('leaves a short message whole', () => {
    expect(previewText('Hi Maya, thanks again.\n\nAlex', 100)).toBe('Hi Maya, thanks again.\n\nAlex');
  });

  it('cuts at a word and adds one ellipsis', () => {
    const t = 'Hi Maya, I would love to hear how you got into the team and what the first year was like.';
    const p = previewText(t, 40);
    expect(p).toBe('Hi Maya, I would love to hear how you…');
    expect(p.length).toBeLessThanOrEqual(41);
  });

  it('drops the full stop when the cut lands right after one: no "...." and no ".…"', () => {
    const t = 'Hi Maya, I wanted to follow up in case my note got buried. I would still love to talk.';
    const p = previewText(t, 58);
    expect(p).toBe('Hi Maya, I wanted to follow up in case my note got buried…');
    expect(p).not.toMatch(/\.\.|\.…/);
  });

  it('drops a trailing comma, colon or dash before the ellipsis', () => {
    expect(previewText('Thanks for your time, and for the intro to Priya, who was so kind', 36)).toBe(
      'Thanks for your time, and for the…',
    );
    expect(previewText('I have two questions: the first is about the team and the second is not', 24)).toBe(
      'I have two questions…',
    );
  });

  it('breaks inside a very long word rather than lose most of the text', () => {
    const p = previewText(`${'a'.repeat(60)} tail`, 30);
    expect(p).toBe(`${'a'.repeat(30)}…`);
  });
});
