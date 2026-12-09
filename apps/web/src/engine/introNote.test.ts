/**
 * Plan 23 §4.3: an intro ask is two texts, the ask in the student's voice and a note about them the introducer can
 * forward unchanged.
 */
import type { Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { requestIntro } from './drafts';
import {
  askLine,
  buildIntroNote,
  checkIntroNote,
  INTRO_NOTE_MAX_WORDS,
  introNoteBase,
  noteForAsk,
} from './introNote';
import { approveAndSend, NOTE_RULE, pendingNoteFor, withNote, withoutNote } from './send';

// LinkedIn as a live connection that Orbit can send through, for the LinkedIn ask
const live = vi.hoisted(() => ({ on: false }));
vi.mock('./linkedinLive', async (orig) => ({
  ...(await orig<typeof import('./linkedinLive')>()),
  linkedInSendActive: async () => live.on,
}));

const NOW = new Date('2026-10-20T15:00:00Z');
const user: User = {
  id: 'u1',
  email: 'ravi@umich.edu',
  fullName: 'Ravi Jain',
  firstName: 'Ravi',
  lastName: 'Jain',
  school: 'University of Michigan',
  graduationYear: 2028,
  majors: ['Computer Science'],
  timezone: 'America/Detroit',
  onboardingStep: 11,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const facets = [
  {
    kind: 'project' as const,
    text: 'Built a campus marketplace used by 800 students; Stripe Checkout integration.',
  },
];
const goals = { targetFunctions: ['swe'], cycleLabel: 'Summer 2027 internships' };
const words = (s: string) => s.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g)?.length ?? 0;

const person = (id: string, name: string, extra: Partial<Person> = {}): Person => {
  const [firstName, ...rest] = name.split(' ');
  return {
    id,
    userId: user.id,
    displayName: name,
    firstName: firstName!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [`${id}@x.com`],
    primaryEmail: `${id}@x.com`,
    relationshipType: 'unknown',
    strength: 0.5,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: user.createdAt,
    updatedAt: user.createdAt,
    ...extra,
  };
};
const KENJI = person('p_kenji', 'Kenji Watanabe', {
  currentOrganizationRaw: 'Lazard',
  currentTitle: 'Analyst',
});
const PRIYA = person('p_priya', 'Priya Raman', {
  currentOrganizationRaw: 'Stripe',
  currentTitle: 'University Recruiter',
});

describe('the note', () => {
  const base = buildIntroNote(user, facets, goals, NOW);

  it('is about the student in the third person, names the goal and one credential, under 90 words', () => {
    expect(base).toMatch(/^Ravi Jain is a \w+ at Michigan studying computer science, recruiting for/);
    expect(base).toContain('internships');
    expect(base).toContain('Ravi built a campus marketplace used by 800 students');
    const note = noteForAsk(base, user, { firstName: 'Priya', title: 'University Recruiter', org: 'Stripe' });
    expect(words(note)).toBeLessThanOrEqual(INTRO_NOTE_MAX_WORDS);
    expect(checkIntroNote(note, user)).toEqual([]);
    expect(note).not.toMatch(/\b(I|I'm|my|me)\b/);
    expect(note).not.toMatch(/[–—]/);
  });

  it('changes only its last line between targets, and names the role when there is a posting', () => {
    const a = noteForAsk(base, user, { firstName: 'Priya', title: 'University Recruiter', org: 'Stripe' });
    const b = noteForAsk(base, user, { firstName: 'Marcus', title: 'Engineering Manager', org: 'Stripe' });
    expect(a.startsWith(`Hi Priya, ${base}`)).toBe(true);
    expect(b.startsWith(`Hi Marcus, ${base}`)).toBe(true);
    expect(a).not.toBe(b);
    expect(
      askLine(
        user,
        { firstName: 'Priya', org: 'Stripe' },
        { role: 'Software Engineer Intern', team: 'Payments' },
      ),
    ).toBe(
      'Ravi is applying for the Software Engineer Intern role at Stripe and would love 15 minutes to hear how the Payments team works.',
    );
  });

  it('catches first person slips, dashes, length and anything from the never-write list', () => {
    expect(checkIntroNote('I am a junior at Michigan.', user)[0]).toMatch(/third person/);
    expect(checkIntroNote('Ravi is a junior — at Michigan.', user)[0]).toMatch(/dash/);
    expect(checkIntroNote(`Ravi ${'word '.repeat(95)}`, user)[0]).toMatch(/90 or fewer/);
    expect(checkIntroNote('Ravi is a junior. Ravi lives at 1200 Market Street.', user)[0]).toMatch(
      /where you live/,
    );
    expect(checkIntroNote('Ravi is married with two kids.', user)[0]).toMatch(/family/);
  });
});

describe('the ask and its note', () => {
  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(user);
    await db.settings.put({
      userId: user.id,
      briefTimeLocal: '07:00',
      briefChannels: ['in_app'],
      quietDays: [],
      weeklyOutreachTarget: 4,
      dailySendCapGmail: 15,
      dailySendCapLinkedin: 10,
      perPersonCooldownHours: 72,
      maxBumps: 2,
      tonePreset: 'warm',
      warmUpEnabled: true,
      warmUpDays: 4,
    });
    await db.people.bulkPut([KENJI, PRIYA]);
  });

  it('one message: the ask, then the note quoted inside it, exactly what goes out; no separate note', async () => {
    const r = (await requestIntro(user, KENJI.id, PRIYA.id, { path: { score: 0.5 }, now: NOW }))!;
    const ask = (await db.outbound.get(r.draft!.id))!;
    expect(ask.bodyDraft).toMatch(
      /if you think Priya would be open to it, here's a short note you could forward:\n\n"Hi Priya, Ravi Jain is /i,
    );
    expect(ask.bodyDraft).toMatch(/15 minutes to hear about your [^"]*"\n\nNo worries at all if not\./);
    expect(ask.bodyDraft).not.toMatch(/note below/i);
    // nothing on the side: the editor shows no second box
    expect(ask.forwardNote).toBeUndefined();
  });

  it('every ask writes the note fresh from the profile: an old saved version is not used', async () => {
    await db.settings.update(user.id, {
      introNote: { text: 'An old note the student once saved.', editedAt: NOW.toISOString() },
    });
    const base = await introNoteBase(user);
    expect(base.saved).toBe(false);
    expect(base.text).toMatch(/^Ravi Jain is /);
    expect(base.text).not.toContain('An old note');
    const r = (await requestIntro(user, KENJI.id, PRIYA.id, { path: { score: 0.5 }, now: NOW }))!;
    expect((await db.outbound.get(r.draft!.id))!.bodyDraft).not.toContain('An old note');
  });

  it('by email it goes as the one message the student read, nothing added', async () => {
    const r = (await requestIntro(user, KENJI.id, PRIYA.id, { path: { score: 0.5 }, now: NOW }))!;
    const ask = (await db.outbound.get(r.draft!.id))!;
    const out = await approveAndSend(user, ask.id, ask.bodyDraft, ask.subject, NOW, { via: 'copy' });
    expect(out.ok).toBe(true);
    const sent = (await db.outbound.get(ask.id))!;
    expect(sent.bodyFinal).toBe(ask.bodyDraft);
    expect(sent.bodyFinal).not.toContain(NOTE_RULE);
  });

  it('an ask from before keeps its note beside it, and it still goes out with the ask', async () => {
    const r = (await requestIntro(user, KENJI.id, PRIYA.id, { path: { score: 0.5 }, now: NOW }))!;
    const note = 'Ravi Jain is a junior at Michigan. Ravi would love 15 minutes with Priya.';
    await db.outbound.update(r.draft!.id, { forwardNote: note });
    const ask = (await db.outbound.get(r.draft!.id))!;
    const out = await approveAndSend(user, ask.id, ask.bodyDraft, ask.subject, NOW, { via: 'copy' });
    expect(out.ok).toBe(true);
    const sent = (await db.outbound.get(ask.id))!;
    expect(sent.bodyFinal).toBe(withNote(ask.bodyDraft, note));
    expect(withoutNote(sent.bodyFinal!, note)).toBe(ask.bodyDraft.trimEnd());
  });

  it('a note that slipped into the first person is not sent', async () => {
    const r = (await requestIntro(user, KENJI.id, PRIYA.id, { path: { score: 0.5 }, now: NOW }))!;
    await db.outbound.update(r.draft!.id, { forwardNote: 'I am Ravi, a junior at Michigan.' });
    const ask = (await db.outbound.get(r.draft!.id))!;
    const out = await approveAndSend(user, ask.id, ask.bodyDraft, ask.subject, NOW, { via: 'copy' });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/note to forward/i);
  });

  it('as a LinkedIn connection note (200 characters at most) the ask goes alone, with no pointer to a note', async () => {
    live.on = true;
    try {
      await db.people.put({ ...KENJI, primaryEmail: undefined, emails: [], linkedinSlug: 'kenji-w' });
      const r = (await requestIntro(user, KENJI.id, PRIYA.id, { path: { score: 0.5 }, now: NOW }))!;
      const ask = (await db.outbound.get(r.draft!.id))!;
      expect(ask.channel).toBe('linkedin');
      expect(ask.bodyDraft).not.toMatch(/short note/i);
      // a note Orbit writes is never over 200 characters, and it still names who the introduction is to
      expect(ask.bodyDraft.length, ask.bodyDraft).toBeLessThanOrEqual(200);
      expect(ask.bodyDraft).toMatch(/^Hi Kenji,/);
      expect(ask.bodyDraft).toContain('Priya');
      expect(ask.forwardNote).toBeUndefined();
      const out = await approveAndSend(user, ask.id, ask.bodyDraft, undefined, NOW);
      expect(out).toMatchObject({ ok: true, status: 'queued' });
      expect((await db.outbound.get(ask.id))!.bodyFinal).toBe(ask.bodyDraft);
      // and nothing waits as a second message
      expect(await pendingNoteFor(ask)).toBeUndefined();
    } finally {
      live.on = false;
    }
  });
});
