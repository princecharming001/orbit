import type { NextAction, Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import type { LoadedPointContext } from './personPoints';
import { insiders, stepBullets } from './stepBullets';

const NOW = new Date('2026-12-20T12:00:00Z');
const person = (o: Partial<Person> & Pick<Person, 'id' | 'displayName'>): Person =>
  ({
    userId: 'u',
    firstName: o.displayName.split(' ')[0],
    isHuman: true,
    sources: ['manual'],
    emails: [],
    tags: [],
    strength: 0,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...o,
  }) as Person;
const lena = person({
  id: 'lena',
  displayName: 'Lena Ortiz',
  currentTitle: 'Product Manager',
  currentOrganizationRaw: 'Google',
});
const ctx = (people: Person[], over: Partial<LoadedPointContext> = {}): LoadedPointContext => ({
  user: { id: 'u', school: 'UC Berkeley' },
  targetCompanies: [],
  mine: [],
  people: new Map(people.map((p) => [p.id, p])),
  affiliations: [],
  facts: [],
  edges: [],
  touchpoints: [],
  dossiers: new Map(),
  forIds: new Set(people.map((p) => p.id)),
  now: NOW,
  ...over,
});
const act = (o: Partial<NextAction>): NextAction => ({
  key: 'first:lena',
  kind: 'linkedin_connect',
  channel: 'linkedin',
  personId: 'lena',
  messageKind: 'outreach',
  label: 'LinkedIn connection request to Lena',
  reason: 'Added today',
  topic: 'their work at Google',
  ...o,
});
const words = (xs: { text: string }[]) => xs.map((x) => x.text);
const job = (o: Record<string, unknown>) =>
  ({ id: `${o.nameRaw}`, personId: 'lena', kind: 'employment', source: 'enrichment', ...o }) as never;

describe('the bullets on a next step', () => {
  it('say who you know there and where they were before, never the day they were added or only their employer', () => {
    const priya = person({
      id: 'priya',
      displayName: 'Priya Raman',
      currentOrganizationRaw: 'Google',
      strength: 0.6,
    });
    const dev = person({
      id: 'dev',
      displayName: 'Dev Shah',
      currentOrganizationRaw: 'Google',
      linkedinConnectedOn: '2025-01-01',
    });
    const out = stepBullets(
      act({}),
      lena,
      ctx([lena, priya, dev], {
        affiliations: [
          job({ nameRaw: 'Google', isCurrent: true }),
          job({ nameRaw: 'McKinsey', isCurrent: false, endDate: '2022-01-01' }),
        ],
      }),
    );
    expect(words(out)).toEqual(['You know Priya and 1 other there', 'Previously at McKinsey']);
    expect(out[0]!.full).toBe('Priya Raman and 1 other you know work at Google too.');
  });

  it('lead with what ties you: the school, then a target company only when little else is known', () => {
    const alum = { ...lena, isAlumni: true, school: 'UC Berkeley' } as Person;
    const target = [{ nameRaw: 'Google', priority: 1 as const, status: 'active' as never }];
    const out = stepBullets(act({}), alum, ctx([alum], { targetCompanies: target }));
    expect(out[0]).toEqual({ text: 'UC Berkeley alum', full: 'Also went to UC Berkeley.' });
    expect(out[1]!.text).toBe('At one of your top targets');
    expect(out[1]!.full).toContain('Google is one of your top target companies');
  });

  it('leave out the year you connected and how long they have worked there', () => {
    const p = { ...lena, linkedinConnectedOn: '2024-03-01' } as Person;
    const out = stepBullets(
      act({}),
      p,
      ctx([p], {
        affiliations: [job({ nameRaw: 'Google', isCurrent: true, startDate: '2023-01-01' })],
        targetCompanies: [{ nameRaw: 'Google', priority: 2, status: 'active' as never }],
      }),
    );
    expect(words(out).join(' ')).not.toMatch(/Connected since|At Google/);
  });

  it('say nothing rather than filler when nothing is known', () => {
    expect(stepBullets(act({}), lena, ctx([lena]))).toEqual([]);
  });

  it('a follow-up says how long it has been quiet, with the date behind it', () => {
    const out = stepBullets(
      act({
        kind: 'follow_up',
        label: 'Follow up with Lena on your Oct 12 LinkedIn message',
        reason: 'No reply in 6 business days',
        topic: undefined,
      }),
      lena,
      ctx([lena], { touchpoints: [{ personId: 'lena', kind: 'linkedin_out', occurredAt: '2026-12-10' }] }),
    );
    expect(out).toEqual([
      {
        text: 'No reply in 6 business days',
        full: 'You sent your LinkedIn message on Oct 12. No reply in 6 business days.',
      },
    ]);
  });

  it('an intro ask names the way in once', () => {
    const maya = person({ id: 'maya', displayName: 'Maya Chen', strength: 0.7 });
    const out = stepBullets(
      act({ kind: 'intro_ask', viaPersonId: 'maya', label: 'Ask Maya to introduce you to Lena' }),
      lena,
      ctx([lena, maya]),
    );
    expect(words(out)).toEqual(['Intro through Maya']);
    expect(out[0]!.full).toContain('Maya Chen');
  });

  it('insiders: one by name, strangers and hidden people left out', () => {
    const a = person({ id: 'a', displayName: 'Ana Ruiz', currentOrganizationRaw: 'Google', strength: 0.5 });
    const stranger = person({ id: 's', displayName: 'Sam Low', currentOrganizationRaw: 'Google' });
    const hidden = { ...a, id: 'h', hiddenAt: '2026-01-01' } as Person;
    expect(insiders(lena, [lena, a, stranger, hidden])).toEqual({
      text: 'You know Ana there',
      full: 'Ana Ruiz works at Google too.',
    });
    expect(insiders(lena, [lena, stranger])).toBeUndefined();
    // Ana is named on the line above already: only how many, or nothing when she is the only one
    const b = { ...a, id: 'b', displayName: 'Ben Wu', firstName: 'Ben' } as Person;
    expect(insiders(lena, [a], [{ text: 'Knows Ana' }])).toBeUndefined();
    expect(insiders(lena, [a, b], [{ text: 'Knows Ana' }])?.text).toBe('You know 2 people there');
  });
});
