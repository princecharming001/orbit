/**
 * The chat's drafts and the 200-character rule (the owner: "the connections you are drafting should not be above the
 * limit: I cannot send if above 200"). The case that showed it: "Draft a LinkedIn message to Robert about the role"
 * ended as a connection note of 266 characters, written by the assistant into the draft through update_draft_body.
 *
 * The REAL engine over the REAL registry, with the scripted Anthropic fetch as the model (no key, no network): the
 * model writes a note of about 300 characters, and what is saved is 200 at most. The student's own words, dictated in
 * their message or typed on the card, stay theirs.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { LINKEDIN_NOTE_TARGET } from '@orbit/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { followUpFor } from '../../engine/afterAccept';
import { refitLongNotes } from '../../engine/connectionNote';
import { loadDemo } from '../../engine/demo';
import { connectionNoteFor } from '../../engine/send';
import { clearPrefs, writePrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { makeChatClient, setChatClientFactoryForTests } from '../agent/client';
import { execute, registry } from '../registry';
import { type FakeAnthropic, type ScriptTurn, scriptedFetch } from '../test/fakeAnthropic';
import type { ChatEngine, TurnEvent } from '../types';
import { makeCtx, NOW } from './helpers';

let user: User;
let engine: ChatEngine;
let fake: FakeAnthropic;
let person: Person;

/** The note of the owner's screenshot, to this test's person: 266 characters with "Robert". */
const longNote = (first: string) =>
  `Hi ${first}, I'm a Berkeley student who's been building product since high school (2 exits), and I'm applying to a role at Anthropic. Would you be open to a 15 min call in the next couple weeks on how your team decides what to build? Totally fine if not. Thanks, Anish`;

let n = 0;
const call = (name: string, input: Record<string, unknown>) => ({ id: `toolu_note_${++n}`, name, input });

/** one student turn: the model calls `rounds` (one round each), then answers `reply` */
async function claude(
  text: string,
  rounds: ReturnType<typeof call>[][],
  reply: string,
  conversationId?: string,
) {
  fake.push(...rounds.map((toolCalls): ScriptTurn => ({ toolCalls })), { text: reply });
  const id = conversationId ?? (await engine.startConversation({ temporary: false })).id;
  const events: TurnEvent[] = [];
  await engine.send(id, text, (e) => events.push(e));
  expect(fake.remaining(), 'every scripted turn was used').toBe(0);
  expect(events.at(-1)?.type, JSON.stringify(events.at(-1))).toBe('done');
  return { id, events };
}

const text = (d: OutboundMessage) => d.bodyFinal ?? d.bodyDraft;

/** A fresh connection-note draft to the test's person, written by Orbit. */
async function noteDraft(): Promise<OutboundMessage> {
  await db.outbound.where('personId').equals(person.id).delete();
  const env = await execute(
    'create_draft',
    { personId: person.id, kind: 'outreach', channel: 'linkedin', warmUp: 'skip' },
    makeCtx(user),
  );
  expect(env.kind, env.summary).toBe('draft');
  const d = (await db.outbound.where('personId').equals(person.id).toArray()).find(
    (o) => o.status === 'draft',
  )!;
  expect(d, JSON.stringify(env.data).slice(0, 300)).toBeTruthy();
  expect(d.channel).toBe('linkedin');
  expect(await connectionNoteFor(d, person)).toBe(true);
  return d;
}

beforeAll(async () => {
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
  writePrefs({ anthropicApiKey: 'sk-ant-test' });
  fake = scriptedFetch();
  setChatClientFactoryForTests((key) => makeChatClient(key, { fetch: fake.fetch, maxRetries: 0 }));
  engine = createChatEngine({ registry, execute, user: () => user, now: () => NOW, prefixMismatch: 'error' });
  // someone with a LinkedIn profile the student is not connected to and has never written to there
  const people = await db.people.where('userId').equals(user.id).toArray();
  for (const p of people) {
    if (!p.linkedinUrl || p.linkedinConnectedOn || p.doNotContact) continue;
    const probe = { channel: 'linkedin', personId: p.id, userId: user.id } as OutboundMessage;
    if (!(await connectionNoteFor(probe, p))) continue;
    if (await db.outbound.where('personId').equals(p.id).count()) continue;
    person = p;
    break;
  }
  expect(person, 'the demo has someone not connected on LinkedIn').toBeTruthy();
}, 90_000);

afterAll(async () => {
  setChatClientFactoryForTests(undefined);
  await clearPrefs();
});

describe('a connection note the chat writes is at most 200 characters', () => {
  it('the draft Orbit writes for "a LinkedIn message to someone not connected" is a note of 200 at most', async () => {
    const d = await noteDraft();
    expect(text(d).length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(text(d)).toMatch(new RegExp(`^(Hi|Hey) ${person.firstName},`));
  });

  it('the model rewrites the note at 266 characters: what is saved is 200 at most, greeting and ask kept', async () => {
    const d = await noteDraft();
    const long = longNote(person.firstName ?? 'there');
    expect(long.length).toBeGreaterThan(250);
    const c = call('create_draft', { personId: person.id, kind: 'outreach', channel: 'linkedin' });
    const u = call('update_draft_body', { draftId: d.id, body: long });
    await claude(
      `Draft a LinkedIn message to ${person.displayName} about the role`,
      [[c], [u]],
      'Here is the note.',
    );
    const saved = (await db.outbound.get(d.id))!;
    const note = text(saved);
    expect(note.length, note).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(note.startsWith(`Hi ${person.firstName}, I'm a Berkeley student`)).toBe(true);
    expect(note).toContain('Would you be open to a 15 min call');
    expect(note).toMatch(/\?$/);
    expect(note).not.toMatch(/Thanks|fine if not|…|\.\.\./);
    // only courtesies went, so the default follow-up stays: nothing of the message was lost to keep
    expect(await followUpFor(person.id)).toBeUndefined();
  });

  it('a 300-character note that has to lose something it said keeps the whole message for after they accept', async () => {
    const d = await noteDraft();
    const long = `Hi ${person.firstName}, I run the robotics club at Berkeley and we shipped a warehouse picking arm last spring that two local grocers now use every day in their stores. I read your post on how your team tests in the field before the lab. I am applying to the hardware internship. Could we talk for 15 minutes about how you test?`;
    expect(long.length).toBeGreaterThanOrEqual(300);
    const u = call('update_draft_body', { draftId: d.id, body: long });
    const t = await claude('make it more about my robotics work', [[u]], 'Updated.');
    const note = text((await db.outbound.get(d.id))!);
    expect(note.length, note).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(note.startsWith(`Hi ${person.firstName}, `)).toBe(true);
    expect(note).toMatch(/15 minutes/);
    expect(note).not.toMatch(/…|\.\.\.|[,;:]$/);
    // the two-step card's second step: the full message, to send once they accept
    expect((await followUpFor(person.id))?.text).toBe(long);
    // the model is told it was trimmed, so it does not claim the long text was saved
    const result = t.events.flatMap((e) => (e.type === 'tool_result' ? [e.envelope.summary] : [])).join(' ');
    expect(result).toMatch(/connection note, so it is trimmed to \d+ characters/);
    expect(result).not.toMatch(/[—–!]/);
  });

  it("the student's own words stay theirs: dictated in their message, or typed on the card", async () => {
    const d = await noteDraft();
    const mine = longNote(person.firstName ?? 'there');
    // dictated: the message they sent holds the words, the model only carries them
    const u = call('update_draft_body', { draftId: d.id, body: mine });
    await claude(`change it to exactly this: ${mine}`, [[u]], 'Done.');
    expect(text((await db.outbound.get(d.id))!)).toBe(mine);
    // typed on the card: the UI saves what they wrote (the editor counts it, the send refuses over 300)
    const typed = `${mine} One more line of mine.`;
    await execute('update_draft_body', { draftId: d.id, body: typed }, makeCtx(user, { caller: 'ui' }));
    expect(text((await db.outbound.get(d.id))!)).toBe(typed);
  });

  it('with no key, the shortening Orbit does of a note the student typed long is held to 200 too', async () => {
    const d = await noteDraft();
    // their own long note on the card, then "shorten my draft": the no-key router passes Orbit's cut of it
    const mine = `${longNote(person.firstName ?? 'there')} I would also love to hear how you got started there.`;
    await execute('update_draft_body', { draftId: d.id, body: mine }, makeCtx(user, { caller: 'ui' }));
    const cut = longNote(person.firstName ?? 'there');
    await execute(
      'update_draft_body',
      { draftId: d.id, body: cut },
      makeCtx(user, { caller: 'router', said: `shorten my draft to ${person.displayName}` }),
    );
    const note = text((await db.outbound.get(d.id))!);
    expect(note.length, note).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(note).toContain('Would you be open to a 15 min call');
  });

  it('a message to a connection is not a note: the model may write it long', async () => {
    const d = await noteDraft();
    await db.people.update(person.id, { linkedinConnectedOn: '2026-01-10' });
    try {
      const long = longNote(person.firstName ?? 'there');
      const u = call('update_draft_body', { draftId: d.id, body: long });
      await claude('rewrite it', [[u]], 'Done.');
      expect(text((await db.outbound.get(d.id))!)).toBe(long);
    } finally {
      await db.people.update(person.id, { linkedinConnectedOn: undefined });
    }
  });
});

describe('notes saved before the rule', () => {
  it('one Orbit wrote and the student never changed is fitted when the app opens; anything of theirs is left', async () => {
    const d = await noteDraft();
    const long = longNote(person.firstName ?? 'there');
    // as an older version saved it: Orbit's text, over 200, no edit
    await db.outbound.update(d.id, { bodyDraft: long, bodyFinal: undefined });
    // the student's edit on another draft, and a message they typed themselves (no claims on it)
    const edited = { ...d, id: 'out_note_edited', bodyDraft: long, bodyFinal: `${long} Mine.` };
    const typed = { ...d, id: 'out_note_typed', bodyDraft: long, bodyFinal: undefined, claims: undefined };
    await db.outbound.bulkAdd([edited, typed]);

    expect(await refitLongNotes(user)).toBe(1);
    const fitted = (await db.outbound.get(d.id))!;
    expect(fitted.bodyDraft.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(fitted.bodyDraft).toContain('Would you be open to a 15 min call');
    expect(fitted.bodyFinal).toBeUndefined();
    expect((await db.outbound.get('out_note_edited'))!).toMatchObject({
      bodyDraft: long,
      bodyFinal: `${long} Mine.`,
    });
    expect((await db.outbound.get('out_note_typed'))!.bodyDraft).toBe(long);
    // nothing left to do the second time
    expect(await refitLongNotes(user)).toBe(0);
    await db.outbound.bulkDelete(['out_note_edited', 'out_note_typed']);
  });
});
