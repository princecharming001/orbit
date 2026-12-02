import { describe, expect, it } from 'vitest';
import { closeReason, closestTo } from '../graph/closeTo';
import { combineTies, type Tie, type TieKind } from '../graph/ties';

const NOW = new Date('2026-12-01T12:00:00Z');
const T = 'naomi';

function tie(other: string, kind: TieKind, weight: number, confidence: number, evidence = {}): Tie {
  const [a, b] = other < T ? [other, T] : [T, other];
  return { id: `${a}|${b}|${kind}`, userId: 'u', aId: a, bId: b, kind, weight, confidence, evidence };
}

const people = (entries: Record<string, number>) =>
  new Map(Object.entries(entries).map(([id, score]) => [id, { score }]));

describe('close to the target', () => {
  const ties = [
    // worked side by side for two years at a mid-sized company: knows her well
    tie('ari', 'co_tenure', 0.85, 0.8, { orgName: 'Ramp', fromYear: 2021, toYear: 2023, overlapMonths: 24 }),
    // emails with her
    tie('bea', 'email_exchange', 0.8, 0.95),
    // a LinkedIn connection only
    tie('cal', 'linkedin_mutual', 0.3, 0.95),
    // the same big employer, nothing else: says too little
    tie('dee', 'same_current_company', 0.35, 0.35, { orgName: 'Google' }),
    // the same school, same years
    tie('eli', 'same_school_cohort', 0.3, 0.6, { school: 'Michigan', year: 2022 }),
    // following each other on Instagram
    tie('fay', 'instagram_mutual', 0.3, 0.9),
    // someone the routes already show
    tie('gus', 'email_exchange', 0.9, 0.95),
  ];
  const pairs = combineTies(ties, NOW);

  it('ranks by how well the target knows them, whether or not the student does, and words each reason', () => {
    const out = closestTo({
      pairs,
      targetId: T,
      targetName: 'Naomi',
      people: people({ ari: 0, bea: 40, cal: 12, dee: 0, eli: 0, fay: 0, gus: 70 }),
      exclude: new Set(['gus']),
      now: NOW,
    });
    expect(out.map((e) => e.personId)).toEqual(['bea', 'ari', 'cal', 'fay', 'eli']);
    const ari = out.find((e) => e.personId === 'ari')!;
    expect(ari.reason).toBe('Worked with Naomi at Ramp, 2021 to 2023');
    expect(ari.youKnow).toBe(false);
    expect(out.find((e) => e.personId === 'bea')).toMatchObject({
      reason: 'Emails with Naomi',
      youKnow: true,
      yourTie: 40,
    });
    // a LinkedIn connection of the student's is someone they can ask
    expect(out.find((e) => e.personId === 'cal')).toMatchObject({
      reason: 'Connected to Naomi on LinkedIn',
      youKnow: true,
    });
    expect(out.find((e) => e.personId === 'fay')!.reason).toBe('Follows Naomi on Instagram, and back');
    expect(out.find((e) => e.personId === 'eli')!.reason).toBe('At Michigan with Naomi, around 2022');
    // never listed twice, and a big employer alone is not enough
    expect(out.some((e) => e.personId === 'gus')).toBe(false);
    expect(out.some((e) => e.personId === 'dee')).toBe(false);
    // ordered, best known first
    for (let i = 1; i < out.length; i++) expect(out[i - 1]!.know).toBeGreaterThanOrEqual(out[i]!.know);
  });

  it('leaves out a blocked pair, someone hidden, and anyone not among the people', () => {
    const out = closestTo({
      pairs,
      targetId: T,
      targetName: 'Naomi',
      people: new Map([
        ['ari', { score: 0 }],
        ['bea', { score: 40, hidden: true }],
        ['cal', { score: 12 }],
      ]),
      blocked: new Set(['ari|naomi']),
      now: NOW,
    });
    expect(out.map((e) => e.personId)).toEqual(['cal']);
  });

  it('keeps to the limit', () => {
    const out = closestTo({
      pairs,
      targetId: T,
      targetName: 'Naomi',
      people: people({ ari: 0, bea: 40, cal: 12, eli: 0, fay: 0, gus: 70 }),
      limit: 2,
      now: NOW,
    });
    expect(out.map((e) => e.personId)).toEqual(['gus', 'bea']);
  });

  it('says each kind in a few words, with no dashes', () => {
    const say = (kind: TieKind, evidence: Record<string, unknown> = {}) =>
      closeReason('x', tie('x', kind, 0.5, 0.9, evidence), 'Naomi');
    expect(say('co_tenure', { orgName: 'Ramp', fromYear: 2022, ongoing: true })).toBe(
      'Worked with Naomi at Ramp, since 2022',
    );
    expect(say('co_tenure', { orgName: 'Ramp', apart: true })).toBe('Also worked at Ramp, at another time');
    expect(say('same_current_company', { orgName: 'Ramp' })).toBe('Works with Naomi at Ramp');
    expect(say('meeting_coattendee', { lastAt: '2026-03-04T00:00:00Z' })).toBe('Met Naomi, Mar 2026');
    expect(say('student_says_close')).toBe('Close to Naomi, you said');
    expect(say('common_contacts', { n: 3 })).toBe('3 contacts in common with Naomi');
    expect(say('x_follow', { followerId: 'naomi' })).toBe('Is followed by Naomi on X');
    for (const k of ['co_tenure', 'email_exchange', 'linkedin_mutual', 'village_path'] as TieKind[])
      expect(say(k)).not.toMatch(/[–—!]/);
  });
});
