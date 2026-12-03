/**
 * The brief card's words from the owner's screenshot: "6 of 4 first messages this week" read as if short of the goal,
 * and a Needs you row quoted a summary written about the reply ("Curious what Anish is building; asks whether he
 * needs help...") as if it were the person's words. Past the goal the count and the goal are said apart; a question
 * is the person's own sentence where Orbit holds their message, else a clean one-line gist.
 */
import { describe, expect, it } from 'vitest';
import { decisionActions } from '../../../engine/morning';
import { askedInTheirWords, readsAsSummary } from '../../../engine/replyFunnel';
import { weekStats } from '../../../engine/today';
import { weekLine } from './ResultCard';

describe('the week line', () => {
  it('says the count against the goal, and past it, the two apart', () => {
    expect(weekLine(2, 4)).toBe('2 of 4 first messages this week');
    expect(weekLine(0, 4)).toBe('0 of 4 first messages this week');
    expect(weekLine(4, 4)).toBe('4 first messages this week, goal of 4 met');
    expect(weekLine(6, 4)).toBe('6 first messages this week, goal of 4 met');
    expect(weekLine(1, 1)).toBe('1 first message this week, goal of 1 met');
    for (const s of [weekLine(6, 4), weekLine(1, 3)]) expect(s).not.toMatch(/[—–!]/);
  });

  it('takes the reply rate from the funnel when given, so it matches the Chats strip', () => {
    const now = new Date('2026-12-02T09:00:00Z');
    // no first message the old rule counts, but the funnel saw three people written to and two who wrote back
    const w = weekStats([], [], [], 4, now, undefined, { wrote: 3, replied: 2 });
    expect(w).toMatchObject({ sent30: 3, replied30: 2, replyRate: 67 });
    // too few to say a rate
    expect(weekStats([], [], [], 4, now, undefined, { wrote: 2, replied: 2 }).replyRate).toBeUndefined();
  });
});

describe('what a reply asked', () => {
  const summary = 'Curious what Anish is building; asks whether he needs help with UX given the hiring push';

  it('is the question in their own message when Orbit holds it', () => {
    const body =
      'Hey Anish, great to meet you last week. Curious what you are building. Do you need help with UX given the hiring push?\n\nOn Tue, Anish wrote:\n> hi';
    expect(askedInTheirWords(body, summary)).toBe('Do you need help with UX given the hiring push?');
    expect(askedInTheirWords('What do you do?', 'What do you do?')).toBe('What do you do?');
  });

  it('keeps a kept question that reads as theirs, and makes a summary one clean line', () => {
    expect(readsAsSummary(summary)).toBe(true);
    expect(readsAsSummary('How much is rent?')).toBe(false);
    expect(askedInTheirWords(undefined, 'How much is rent?')).toBe('How much is rent?');
    expect(askedInTheirWords(undefined, summary)).toBe('Curious what Anish is building');
    expect(askedInTheirWords(undefined, 'Asks whether he needs help with UX')).toBe(
      'Whether you need help with UX',
    );
    for (const q of [
      askedInTheirWords(undefined, summary),
      askedInTheirWords(undefined, 'Asks if she wants intros'),
    ])
      expect(q).not.toMatch(/\basks (whether|if)\b/i);
  });

  it('is the start of their words when their message has no question mark', () => {
    expect(askedInTheirWords('Happy to help with UX if you need it', summary)).toBe(
      'Happy to help with UX if you need it',
    );
  });
});

describe('a question in the morning deck', () => {
  it('opens their messages to answer, never a slide with only Tomorrow', () => {
    const a = decisionActions({ kind: 'needs_you', chatId: 'c1' }, { firstName: 'Robin', hasDraft: false });
    expect(a.map((x) => x.id)).toEqual(['answer', 'tomorrow']);
    expect(a.filter((x) => x.primary)).toHaveLength(1);
    expect(a[0]).toMatchObject({ label: 'Answer', effect: 'page' });
  });
});
