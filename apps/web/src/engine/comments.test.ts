/**
 * Plan 46: the Comments tab's plain helpers. How a post is cut before "see more", what the focus box suggests, the
 * focus a student starts on, and the small words on a card.
 */
import { describe, expect, it } from 'vitest';
import {
  agoShort,
  dmBlockingProblem,
  dmFallback,
  errorWords,
  focusCheck,
  focusSuggestions,
  isSent,
  postPreview,
  profileFocus,
  whoLine,
} from './comments';

describe('postPreview', () => {
  it('keeps a short post whole', () => {
    expect(postPreview('Hiring two design interns. DM me.')).toEqual({
      text: 'Hiring two design interns. DM me.',
      cut: false,
    });
  });

  it('cuts a long post at a word, never mid-word', () => {
    const body = 'We are growing the data platform team and want curious people. '.repeat(8);
    const p = postPreview(body);
    expect(p.cut).toBe(true);
    expect(p.text.length).toBeLessThanOrEqual(280);
    expect(body.startsWith(p.text)).toBe(true);
    expect(body[p.text.length]).toMatch(/[\s.]/);
  });

  it('cuts after four lines, as LinkedIn does', () => {
    const p = postPreview('one\ntwo\nthree\nfour\nfive');
    expect(p).toEqual({ text: 'one\ntwo\nthree\nfour', cut: true });
  });
});

describe('focusSuggestions', () => {
  it('puts the student’s own targets first, then the list, starts before contains', () => {
    const s = focusSuggestions('data', ['Databricks'], []).map((x) => x.value);
    expect(s[0]).toBe('Databricks');
    expect(s).toContain('Data science');
    expect(s).toContain('Data analytics');
  });

  it('matches a later word and leaves out what is chosen', () => {
    const s = focusSuggestions('york', [], []).map((x) => x.value);
    expect(s).toContain('New York');
    expect(focusSuggestions('new york', [], ['New York']).map((x) => x.value)).not.toContain('New York');
  });

  it('with nothing typed, offers only the student’s own', () => {
    expect(focusSuggestions('', ['Stripe', 'Ramp'], ['ramp']).map((x) => x.value)).toEqual(['Stripe']);
  });
});

describe('focusCheck', () => {
  it('lets words spelled wrong through and turns mash away gently', () => {
    expect(focusCheck('machine lerning', [])).toBeUndefined();
    expect(focusCheck('qwertyuiop', [])).toMatch(/does not look like/);
    expect(focusCheck('12345', [])).toBeTruthy();
  });
});

describe('profileFocus', () => {
  it('starts from roles, places and companies, most wanted company first', () => {
    expect(
      profileFocus(
        { school: 'Columbia University', majors: ['Economics'], currentCity: 'Boston' },
        {
          targetRoles: ['Product Manager'],
          targetFunctions: [],
          targetIndustries: [],
          targetLocations: ['New York, NY'],
        },
        [
          { nameRaw: 'Ramp', priority: 2 },
          { nameRaw: 'Stripe', priority: 1 },
        ],
      ),
    ).toEqual(['Product Manager', 'New York', 'Stripe', 'Ramp', 'Columbia University']);
  });

  it('with no setup, gives nothing', () => {
    expect(profileFocus(undefined, undefined, [])).toEqual([]);
  });
});

describe('card words', () => {
  it('agoShort and whoLine', () => {
    const now = new Date('2026-12-09T12:00:00Z');
    expect(agoShort('2026-12-09T11:59:30Z', now)).toBe('Just now');
    expect(agoShort('2026-12-09T09:00:00Z', now)).toBe('3h');
    expect(agoShort('2026-12-07T12:00:00Z', now)).toBe('2d');
    expect(whoLine({ name: 'A', headline: 'Recruiter at Stripe | Hiring' })).toBe(
      'Recruiter at Stripe | Hiring',
    );
    expect(whoLine({ name: 'A', role: 'Recruiter', company: 'Stripe' })).toBe('Recruiter at Stripe');
  });

  it('a message is short enough for a connection note, and the plain one uses the first name', () => {
    expect(dmBlockingProblem('')).toBeTruthy();
    expect(dmBlockingProblem('x'.repeat(301))).toMatch(/300/);
    expect(dmBlockingProblem('Hi, would you be open to a short chat?')).toBeUndefined();
    const text = dmFallback({
      id: '1',
      status: 'ready',
      author: { name: 'Maya Chen' },
      ask: 'dm',
      summary: '',
      body: '',
      score: 50,
    });
    expect(text).toMatch(/^Hi Maya, /);
    expect(text.length).toBeLessThanOrEqual(300);
    expect(text).not.toMatch(/!|—/);
  });

  it('a comment the server held back says why in its own words; queued reads as sent', () => {
    expect(errorWords('held:You already commented on this person this week.')).toBe(
      'You already commented on this person this week.',
    );
    expect(errorWords('unsure')).toMatch(/nothing is posted twice/);
    expect(errorWords('rejected')).toMatch(/would not take that comment/);
    expect(errorWords(undefined)).toBe('');
    expect(isSent('queued')).toBe(true);
    expect(isSent('posted')).toBe(true);
    expect(isSent('ready')).toBe(false);
    expect(isSent('failed')).toBe(false);
  });
});
