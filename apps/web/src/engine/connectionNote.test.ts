/**
 * Every LinkedIn connection note Orbit writes is at most 200 characters, on every drafting path of the app (the
 * owner: "the connections you are drafting should not be above the limit: I cannot send if above 200"). The rule
 * itself is tested in @orbit/core (note-fit.test.ts, note-guard.test.ts); here the app's own writers are run on the
 * demo: every kind of message, to people the student is not connected to on LinkedIn.
 */
import type { MessageKind, OutboundMessage, Person, User } from '@orbit/core';
import { DRAFT_AFTER_ACCEPT, LINKEDIN_NOTE_TARGET } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { followUpFor } from './afterAccept';
import { draftMessage, regenerateDraft } from './brief';
import { goesAsNote, keepFullForAfterAccept, orbitWords } from './connectionNote';
import { loadDemo } from './demo';
import { connectionNoteFor } from './send';

let user: User;
let strangers: Person[];

beforeAll(async () => {
  user = await loadDemo({ reset: true });
  const people = await db.people.where('userId').equals(user.id).toArray();
  strangers = [];
  for (const p of people) {
    if (!p.linkedinUrl || p.linkedinConnectedOn || p.doNotContact) continue;
    const probe = { channel: 'linkedin', personId: p.id, userId: user.id } as OutboundMessage;
    if (await connectionNoteFor(probe, p)) strangers.push(p);
  }
}, 60_000);

const KINDS: MessageKind[] = ['outreach', 'bump', 'nurture', 'congratulate', 'referral_ask', 'thank_you'];

describe('what the app drafts as a connection note', () => {
  it('is at most 200 characters for every kind of message, and still opens with their name', async () => {
    expect(strangers.length, 'the demo has people not connected on LinkedIn').toBeGreaterThan(3);
    let notes = 0;
    for (const p of strangers.slice(0, 10))
      for (const kind of KINDS) {
        await db.outbound.where('personId').equals(p.id).delete();
        const d = await draftMessage(user, p.id, kind, 'linkedin', null);
        if (!(await goesAsNote(d, p))) continue;
        notes++;
        const label = `${kind} to ${p.displayName}: ${d.bodyDraft}`;
        expect(d.bodyDraft.length, label).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
        expect(d.bodyDraft, label).toMatch(/^(Hi|Hey|Hello|Dear) /);
        expect(d.bodyDraft, label).not.toMatch(/…|\.\.\.|[,;:(]$/);
        expect(d.bodyFinal).toBeUndefined();
      }
    // more than the first messages alone: the other kinds go as notes to a stranger too
    expect(notes).toBeGreaterThan(strangers.slice(0, 10).length);
  }, 120_000);

  it('a redraft with a long line of the student stays a note of 200 at most', async () => {
    const p = strangers[0]!;
    await db.outbound.where('personId').equals(p.id).delete();
    const d = await draftMessage(user, p.id, 'outreach', 'linkedin', null);
    const line =
      'We were both on the panel about how first-generation students find their way into quantitative research at the national convention in Salt Lake City last October';
    const re = (await regenerateDraft(user, d.id, { connection: line }))!;
    expect(await goesAsNote(re, p)).toBe(true);
    expect(re.bodyDraft.length, re.bodyDraft).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(re.bodyDraft).toMatch(/^(Hi|Hey) /);
  });
});

describe('orbitWords: the one place a draft meets the rule', () => {
  const draft = { channel: 'linkedin' } as OutboundMessage;
  const long = (first: string) =>
    `Hi ${first}, I run the robotics club at Cornell and we shipped a warehouse picking arm last spring that two local grocers now use every day in their stores. I read your post on how your team tests in the field before the lab. I am applying to the hardware internship. Could we talk for 15 minutes about how you test?`;

  it('a note that had to lose something it said hands the whole message over for after they accept', async () => {
    const p = strangers[1]!;
    const whole = long(p.firstName ?? 'there');
    const words = await orbitWords(whole, draft, p);
    expect(words.body.length, words.body).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(words.full).toBe(whole);
    await db.outbound.where('personId').equals(p.id).delete();
    const note = await draftMessage(user, p.id, 'outreach', 'linkedin', null);
    await keepFullForAfterAccept(p.id, note.id, words.full);
    expect((await followUpFor(p.id))?.text).toBe(whole);
    // one kept already stays while its note is there: a later draft does not write over what the student may have
    // changed in step 2 of the card
    await keepFullForAfterAccept(p.id, 'out_note_2', `${whole} Again.`);
    expect((await followUpFor(p.id))?.text).toBe(whole);
    // once that note is gone, the follow-up kept for it gives way to the new note's
    await db.outbound.delete(note.id);
    await keepFullForAfterAccept(p.id, 'out_note_2', `${whole} Again.`);
    expect(await followUpFor(p.id)).toMatchObject({ text: `${whole} Again.`, noteDraftId: 'out_note_2' });
  });

  it('a note that only lost its courtesies keeps nothing aside', async () => {
    const p = strangers[2]!;
    const whole = `Hi ${p.firstName}, I'm a Cornell student who's been building product since high school, and I'm applying to a role on your team. Would you be open to a 15 min call on how your team decides what to build? Totally fine if not. Thanks, Alex`;
    expect(whole.length).toBeGreaterThan(LINKEDIN_NOTE_TARGET);
    const words = await orbitWords(whole, draft, p);
    expect(words.body.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(words.body).not.toMatch(/Thanks|fine if not/);
    expect(words.full).toBeUndefined();
  });

  it('leaves alone what is not a note: an email, a message to a connection, one kept for after they accept', async () => {
    const p = strangers[2]!;
    const whole = long(p.firstName ?? 'there');
    expect((await orbitWords(whole, { channel: 'gmail' } as OutboundMessage, p)).body).toBe(whole);
    expect((await orbitWords(whole, draft, { ...p, linkedinConnectedOn: '2026-02-01' })).body).toBe(whole);
    const kept = { channel: 'linkedin', error: DRAFT_AFTER_ACCEPT } as OutboundMessage;
    expect((await orbitWords(whole, kept, p)).body).toBe(whole);
    // and a note already short enough is returned as it is
    const short = `Hi ${p.firstName}, could we talk for 15 minutes about your team?`;
    expect(await orbitWords(short, draft, p)).toEqual({ body: short });
  });
});
