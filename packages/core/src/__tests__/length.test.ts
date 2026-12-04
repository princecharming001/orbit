import { describe, expect, it } from 'vitest';
import { COACH_TYPES, type CoachType, coachSample } from '../drafts/coach';
import { lengthOfCard, shapeLength } from '../drafts/length';
import { MAX_WORDS } from '../drafts/templates';
import { defaultStyleCard } from '../style/card';

const NOW = new Date('2026-10-22T14:00:00Z');
const USER = {
  firstName: 'Alex',
  lastName: 'Rivera',
  fullName: 'Alex Rivera',
  school: 'Cornell University',
  gradYear: 2028,
  majors: ['Computer Science'],
  cycleLabel: 'Summer 2027 internship',
  targetFunctions: ['product'],
  timezone: 'America/New_York',
};
const at = (type: CoachType, words: number, over: Record<string, unknown> = {}) =>
  coachSample(type, {
    user: USER,
    styleCard: { ...defaultStyleCard('warm', 'Alex'), avgMessageWords: words, custom: true, ...over },
    now: NOW,
  });
const plainCard = (type: CoachType, words: number) =>
  coachSample(type, {
    user: USER,
    styleCard: { ...defaultStyleCard('warm', 'Alex'), avgMessageWords: words },
    now: NOW,
  });

describe('Length in Writing style is a true preview (PL-38)', () => {
  it('reads a card as Shorter under 70 words and Longer over 115', () => {
    expect(lengthOfCard({ avgMessageWords: 55 })).toBe('shorter');
    expect(lengthOfCard({ avgMessageWords: 90 })).toBe('standard');
    expect(lengthOfCard({ avgMessageWords: 140 })).toBe('longer');
  });

  it('a cold email gets shorter and longer, and keeps its ask in both', () => {
    const shorter = at('cold_email', 55);
    const standard = at('cold_email', 90);
    const longer = at('cold_email', 140);
    expect(shorter.words).toBeLessThan(standard.words);
    expect(longer.words).toBeGreaterThan(standard.words);
    const SOFT = /Completely understand|Whatever time suits|Happy to work around/;
    expect(standard.body).toMatch(SOFT);
    expect(shorter.body).not.toMatch(SOFT);
    expect(longer.body).toMatch(/I know your time is limited/);
    for (const s of [shorter, standard, longer]) {
      expect(s.body).toMatch(/15 minutes/);
      expect(s.body).toMatch(/\?/);
      expect(s.body).not.toMatch(/[—–!]/);
    }
    // the sign-off is still last
    expect(longer.body.trim().endsWith('Alex')).toBe(true);
  });

  it('a reply, a follow-up and a LinkedIn message shorten by their courtesy line', () => {
    expect(at('reply', 55).body).not.toMatch(/If neither does/);
    expect(at('reply', 90).body).toMatch(/If neither does/);
    expect(at('follow_up', 55).body).not.toMatch(/understand if now/);
    expect(at('follow_up', 55).body).toMatch(/15 minutes/);
    expect(at('linkedin_message', 55).body).not.toMatch(/A few lines here/);
    expect(at('linkedin_message', 90).body).toMatch(/A few lines here/);
  });

  it('Longer never runs a message past its kind limit', () => {
    for (const t of COACH_TYPES) {
      const s = at(t.id, 140);
      const kind = {
        cold_email: 'outreach',
        linkedin_message: 'outreach',
        follow_up: 'bump',
        reply: 'schedule',
      }[t.id as string] as keyof typeof MAX_WORDS | undefined;
      if (!kind) continue;
      expect(s.words, t.id).toBeLessThanOrEqual(MAX_WORDS[kind]);
    }
  });

  it('a LinkedIn note keeps its own 300-character limit at every length', () => {
    const a = at('linkedin_note', 55).body;
    expect(at('linkedin_note', 140).body).toBe(a);
    expect(a.length).toBeLessThanOrEqual(300);
  });

  it('a card the student has not set by hand keeps the drafts as they were, whatever its length', () => {
    const base = plainCard('cold_email', 90).body;
    expect(plainCard('cold_email', 55).body).toBe(base);
    expect(plainCard('cold_email', 140).body).toBe(base);
  });

  it('a phrase the student never uses is not brought in by Longer', () => {
    const s = at('cold_email', 140, { avoid: ['time is limited'] });
    expect(s.body).not.toMatch(/time is limited/);
  });

  it('shapeLength leaves a kind it does not cover alone', () => {
    const body = 'Hi Sam,\n\nCongrats on the offer. Completely understand if you are busy.\n\nThanks,\nAlex';
    const card = { ...defaultStyleCard('warm', 'Alex'), avgMessageWords: 55, custom: true };
    expect(shapeLength(body, card, 'congratulate', 70)).toBe(body);
    expect(shapeLength(body, card, 'outreach', 100)).not.toMatch(/Completely understand/);
  });
});
