import { COACH_TYPES, type CoachSampleInput, coachSample, defaultStyleCard } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { fitSample, trimToFit, wordsOf } from './exampleFit';

const userAt = (school: string) =>
  ({
    firstName: 'Sam',
    fullName: 'Sam Okafor',
    school,
    gradYear: 2028,
    degree: 'BS',
    majors: [],
    targetFunctions: ['pm'],
    targetRoles: [],
    timezone: 'America/New_York',
    cycleLabel: 'Summer 2027 internship',
  }) as unknown as CoachSampleInput['user'];

const SCHOOLS = [
  'Michigan Technological University',
  'University of Michigan - Ann Arbor',
  'Massachusetts Institute of Technology',
  'Northeastern University',
  'Rensselaer Polytechnic Institute',
];

describe('the writing-style example stays inside its channel', () => {
  it('never shows more characters than the cap it says, for any kind and a long school name', () => {
    for (const school of SCHOOLS)
      for (const info of COACH_TYPES) {
        const raw = coachSample(info.id, {
          user: userAt(school),
          styleCard: defaultStyleCard('warm', 'Sam'),
          now: new Date('2026-12-03'),
        });
        const shown = fitSample(raw, info);
        if (info.maxChars) expect(shown.chars, `${school} ${info.id}`).toBeLessThanOrEqual(info.maxChars);
        if (info.maxWords)
          expect(wordsOf(shown.body), `${school} ${info.id}`).toBeLessThanOrEqual(info.maxWords);
        // what is shown is counted as shown
        expect(shown.chars).toBe(shown.body.trim().length);
        // a message that already fits is not touched
        if (raw.chars <= (info.maxChars ?? Infinity) && wordsOf(raw.body) <= (info.maxWords ?? Infinity))
          expect(shown).toBe(raw);
      }
  });

  it('keeps the greeting, the opening, the ask and the sign-off when it drops sentences', () => {
    const body = [
      'Hi Sarah,',
      "I'm Sam, a junior at Michigan Tech. I am recruiting for product roles this summer. I read your post about Notion's onboarding and it changed how I think about first-run screens. I have also been building a small app that tries the same idea. Would you have 15 minutes to talk this week?",
      'Thanks,\nSam',
    ].join('\n\n');
    const out = trimToFit(body, (b) => b.length <= 260);
    expect(out.length).toBeLessThanOrEqual(260);
    expect(out.startsWith('Hi Sarah,\n\n')).toBe(true);
    expect(out).toContain("I'm Sam, a junior at Michigan Tech.");
    expect(out).toContain('Would you have 15 minutes to talk this week?');
    expect(out.endsWith('Thanks,\nSam')).toBe(true);
    // the longest middle sentence went first
    expect(out).not.toContain('I read your post');
  });

  it('gives back what it has when nothing more can be dropped', () => {
    const out = trimToFit('Hi Sarah,\n\nOne sentence only. Another one here.', () => false);
    expect(out).toContain('One sentence only.');
    expect(out).toContain('Another one here.');
  });
});
