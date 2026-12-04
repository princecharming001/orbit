/**
 * F-5: a first message to someone imported from a LinkedIn file, where little is known about them. It says only what the
 * list says (their role at the company, or just the company), writes the student's school the way a student says it,
 * ends a LinkedIn message with its question (no "Thanks, Name" block), and never frames a subject as "your path to X"
 * for a contact whose title is not known.
 */
import { describe, expect, it } from 'vitest';
import { type DraftContext, generateDraft, schoolShort, suggestedWhyThem } from '../drafts/templates';
import { defaultStyleCard } from '../style/card';

const NOW = new Date('2026-10-06T14:00:00Z');

const ctx = (
  person: Partial<DraftContext['person']> = {},
  over: Partial<DraftContext> = {},
): DraftContext => ({
  user: {
    firstName: 'Jamie',
    lastName: 'Brooks',
    fullName: 'Jamie Brooks',
    school: 'University of Michigan - Dearborn',
    gradYear: 2030,
    degree: 'BS',
    majors: [],
    cycleLabel: 'Summer 2027 internship recruiting',
    targetFunctions: ['swe'],
    timezone: 'America/New_York',
  },
  styleCard: defaultStyleCard('warm', 'Jamie'),
  person: {
    firstName: 'Ines',
    lastName: 'Garcia',
    fullName: 'Ines Garcia',
    title: 'Staff Software Engineer',
    org: 'Google',
    isAlumni: false,
    relationshipType: 'other',
    strength: 0.1,
    linkedinConnected: true,
    linkedinConnectedAt: '2023-02-01T00:00:00Z',
    ...person,
  },
  facts: [],
  kind: 'outreach',
  channel: 'linkedin',
  now: NOW,
  seed: 'ines',
  ...over,
});

describe('the school, said the way a student says it (F-5)', () => {
  it('a campus after a dash keeps the campus and loses the spaced dash', () => {
    expect(schoolShort('University of Michigan - Dearborn')).toBe('Michigan-Dearborn');
    const d = generateDraft(ctx());
    expect(d.body).toContain('Michigan-Dearborn');
    expect(d.body).not.toContain('University of Michigan - Dearborn');
    expect(d.body).not.toMatch(/ [-–—] /);
  });
});

describe('what the opener says about someone known only from a list (F-5)', () => {
  it('their role at the company, when the list has one', () => {
    expect(suggestedWhyThem({ title: 'Staff Software Engineer', org: 'Google' })).toBe(
      "I saw you're a staff software engineer at Google.",
    );
    expect(suggestedWhyThem({ title: 'Engineering Manager', org: 'Stripe' })).toBe(
      "I saw you're an engineering manager at Stripe.",
    );
  });

  it('only where they work, when there is no title; never how Orbit came to look at them', () => {
    expect(suggestedWhyThem({ org: 'McKinsey & Company' })).toBe('I saw you work at McKinsey & Company.');
    expect(suggestedWhyThem({ title: '  ', org: 'Google' })).toBe('I saw you work at Google.');
  });

  it('a title that is not a plain role is not repeated back to them', () => {
    for (const title of [
      'Founder | Ex-Meta',
      'Student at Michigan',
      'Looking for new opportunities',
      '@home',
    ]) {
      expect(suggestedWhyThem({ title, org: 'Google' }), title).toBe('I saw you work at Google.');
    }
  });

  it('nothing known about their work says nothing about it', () => {
    expect(suggestedWhyThem({})).toBeUndefined();
  });
});

describe('a LinkedIn message to a connection (F-5)', () => {
  const d = generateDraft(ctx());

  it('opens with what the list says and ends with its question', () => {
    expect(d.body).toMatch(/^Hi Ines,/);
    expect(d.body).toContain("I saw you're a staff software engineer at Google.");
    expect(d.body).not.toMatch(/came across your profile|looking at people at/);
    expect(d.body.trimEnd()).toMatch(/\?[^?]*$/);
  });

  it('has no sign-off block under it', () => {
    expect(d.body).not.toMatch(/Thanks,\s*\n?\s*Jamie/);
    expect(d.body.trimEnd().endsWith('Jamie')).toBe(false);
    expect(d.subject).toBeUndefined();
  });

  it('a message to a recruiter on LinkedIn has none either', () => {
    const r = generateDraft(
      ctx(
        { firstName: 'Chloe', lastName: 'Muller', fullName: 'Chloe Muller', title: 'University Recruiter' },
        { seed: 'chloe' },
      ),
    );
    expect(r.body).toMatch(/^Hi Chloe,/);
    expect(r.body).not.toMatch(/Thanks,\s*\n?\s*Jamie/);
    expect(r.body.trimEnd().endsWith('Jamie')).toBe(false);
  });

  it('an email to the same person still signs off', () => {
    const mail = generateDraft(ctx({}, { channel: 'gmail' }));
    expect(mail.body).toMatch(/Jamie$/);
  });
});

describe('the subject of an email to someone with no title (F-5)', () => {
  const elena = {
    firstName: 'Elena',
    lastName: 'Petrova',
    fullName: 'Elena Petrova',
    title: undefined,
    org: 'McKinsey & Company',
  };

  it('is never "your path to" them', () => {
    const d = generateDraft(ctx(elena, { channel: 'gmail', seed: 'elena' }));
    expect(d.subject).toBeTruthy();
    expect(d.subject).not.toMatch(/your path/i);
    expect(d.body).toContain('I saw you work at McKinsey & Company.');
    expect(d.body).not.toMatch(/your path/i);
  });

  it('with a title it may still ask about their path', () => {
    const d = generateDraft(
      ctx({ ...elena, title: 'Engagement Manager' }, { channel: 'gmail', seed: 'kwame' }),
    );
    expect(d.subject).toBeTruthy();
    expect(d.body).toContain("I saw you're an engagement manager at McKinsey & Company.");
  });

  it('an alum with no title is not asked about their path either', () => {
    const d = generateDraft(
      ctx({ ...elena, isAlumni: true, relationshipType: 'alumni' }, { channel: 'gmail', seed: 'elena2' }),
    );
    expect(d.subject).not.toMatch(/your path/i);
  });
});
