import type { CoffeeChat, Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { createChatEngine } from '../agent';
import { ChatStore } from '../agent/store';
import { execute, registry } from '../registry';
import { makeCtx, nextToolUseId } from './helpers';

const at = '2026-10-06T12:00:00.000Z';

async function addPerson(user: User, id: string, name: string, stage?: CoffeeChat['stage']): Promise<Person> {
  const [first, ...rest] = name.split(' ');
  const p = {
    id,
    userId: user.id,
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [`${first!.toLowerCase()}@example.com`],
    primaryEmail: `${first!.toLowerCase()}@example.com`,
    relationshipType: 'unknown',
    strength: 0.3,
    tieScore: 30,
    tieBand: 'faint',
    tieExplanation: [],
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person;
  await db.people.put(p);
  if (stage)
    await db.chats.put({
      id: `c_${id}`,
      userId: user.id,
      personId: id,
      stage,
      stageEnteredAt: at,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: at,
      updatedAt: at,
    } as CoffeeChat);
  return p;
}

async function freshUser(): Promise<User> {
  await wipeDatabase();
  setOrbitApiBaseForTests(null);
  return createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
}

describe('add_note from the chat (CH-03, CH-17)', () => {
  let user: User;
  beforeEach(async () => {
    user = await freshUser();
  });
  const run = (name: string, input: Record<string, unknown>) =>
    execute(name, input, makeCtx(user, { toolUseId: nextToolUseId() }));

  it('a plain note only saves a fact: no Completed, no thank-you, no "last contact just now"', async () => {
    const mei = await addPerson(user, 'p_mei', 'Mei Silva', 'outreach_sent');
    const env = await run('add_note', { text: 'likes jazz', personId: mei.id });
    expect(env.kind).toBe('note');
    expect(env.summary).toMatch(/^Saved on Mei Silva's page\./);
    expect(env.summary).not.toMatch(/Moved|thank-you draft is ready/);
    expect(env.summary).toMatch(/Did you two talk\?/);
    expect((await db.chats.get('c_p_mei'))?.stage).toBe('outreach_sent');
    expect(await db.suggestions.filter((s) => s.kind === 'thank_you').count()).toBe(0);
    expect(await db.touchpoints.where('personId').equals(mei.id).count()).toBe(0);
    expect(await db.outbound.count()).toBe(0);
    expect((await db.notes.toArray())[0]?.noteKind).toBe('mention');
  });

  it('a note about someone with no open chat does not open one', async () => {
    const mei = await addPerson(user, 'p_mei', 'Mei Silva');
    const env = await run('add_note', { text: 'likes jazz', personId: mei.id });
    expect(env.summary).not.toMatch(/Did you two talk/);
    expect(await db.chats.where('personId').equals(mei.id).count()).toBe(0);
  });

  it('a note that says they talked still moves the chat and drafts the thank-you', async () => {
    const mei = await addPerson(user, 'p_mei', 'Mei Silva', 'scheduled');
    const env = await run('add_note', {
      text: 'Coffee chat with Mei. She offered to refer me in January.',
      personId: mei.id,
    });
    expect(env.summary).toMatch(/Moved Mei to Completed\./);
    expect(env.summary).not.toMatch(/Did you two talk/);
    expect((await db.chats.get('c_p_mei'))?.stage).toBe('completed');
  });

  it('"yes we talked" (rematch with talked) moves the chat on and drafts the thank-you', async () => {
    const mei = await addPerson(user, 'p_mei', 'Mei Silva', 'outreach_sent');
    const first = await run('add_note', { text: 'likes jazz', personId: mei.id });
    const noteId = (first.data as { ui: { noteId: string } }).ui.noteId;
    const env = await run('rematch_note', { noteId, personId: mei.id, talked: true });
    expect(env.summary).toMatch(/Moved Mei to Completed\./);
    expect((await db.chats.get('c_p_mei'))?.stage).toBe('completed');
    expect((await db.notes.get(noteId))?.noteKind).toBe('meeting');
  });

  it('"from my chat with Lena:" is a command leftover: it picks Lena and is not in the note', async () => {
    const lena = await addPerson(user, 'p_lena', 'Lena Novak', 'scheduled');
    const env = await run('add_note', {
      text: 'from my chat with Lena: she leads approvals, I will send my resume by Friday',
    });
    const note = (await db.notes.toArray())[0]!;
    expect(note.rawText).toBe('She leads approvals, I will send my resume by Friday');
    expect(note.personIds).toEqual([lena.id]);
    expect(note.matchStatus).not.toBe('unmatched');
    // one sentence, no contradiction
    expect(env.summary).not.toMatch(/not sure|match card/i);
    expect(env.summary.match(/Saved/g)).toHaveLength(1);
    expect(env.summary).toMatch(/Lena Novak's page/);
  });

  it('a guess names the person once and asks a plain question', async () => {
    await addPerson(user, 'p_lena', 'Lena Novak', 'scheduled');
    const env = await run('add_note', { text: 'Lena leads approvals at Ramp' });
    expect(env.summary).toBe(
      "Saved in your notes, not on a person yet. Is it about Lena Novak? Say yes and I will put it on Lena's page.",
    );
  });

  it('a leading "that" is dropped from the saved note', async () => {
    const priya = await addPerson(user, 'p_priya', 'Priya Ahmed', 'outreach_sent');
    await run('add_note', { text: 'that Priya Ahmed is training for a marathon', personId: priya.id });
    const facts = await db.facts.where('personId').equals(priya.id).toArray();
    for (const f of facts) expect(f.text).not.toMatch(/^that /i);
    expect((await db.notes.toArray())[0]?.rawText).toBe('Priya Ahmed is training for a marathon');
  });
});

describe('remember and recall (CH-18)', () => {
  let user: User;
  beforeEach(async () => {
    user = await freshUser();
  });
  const run = (name: string, input: Record<string, unknown>) =>
    execute(name, input, makeCtx(user, { toolUseId: nextToolUseId() }));

  it('"remember that" with nothing after it does not say Saved', async () => {
    const env = await run('remember', { text: 'that', kind: 'note' });
    expect(env.summary).toMatch(/^What should I remember\?/);
    expect(env.summary).not.toMatch(/Saved/);
    expect(await db.memories.count()).toBe(0);
  });

  it('drops a leading "that" when saving', async () => {
    await run('remember', { text: 'that I hate monday meetings', kind: 'preference' });
    expect((await db.memories.toArray())[0]?.text).toBe('I hate monday meetings');
  });

  it('what do you remember about Maya finds the note and the fact saved about Maya', async () => {
    const maya = await addPerson(user, 'p_maya', 'Maya Chen', 'outreach_sent');
    await run('add_note', { text: 'she suggested I look at the Connect team', personId: maya.id });
    const env = await run('recall', { query: 'Maya Chen', personId: maya.id });
    expect(env.summary).toBe('Here is what you know about Maya.');
    const rows = (env.data as { ui: { items: { text: string }[] } }).ui.items;
    expect(rows.some((r) => /Connect team/.test(r.text))).toBe(true);
    // asked without the id: the name in the question finds her too
    const named = await run('recall', { query: 'what do you remember about Maya Chen' });
    expect((named.data as { ui: { items: unknown[] } }).ui.items.length).toBeGreaterThan(0);
  });

  it('says plainly when nothing is saved about the person', async () => {
    const maya = await addPerson(user, 'p_maya', 'Maya Chen');
    const env = await run('recall', { query: 'Maya Chen', personId: maya.id });
    expect(env.summary).toMatch(/^Nothing saved about Maya yet\./);
  });
});

describe('a temporary chat saves nothing (CH-02)', () => {
  it('remember, add_note and fact edits say so and write nothing; a normal chat still saves', async () => {
    const user = await freshUser();
    await addPerson(user, 'p_priya', 'Priya Ahmed', 'outreach_sent');
    const engine = createChatEngine({
      registry,
      execute,
      user,
      store: new ChatStore(),
      now: () => new Date('2026-10-06T14:00:00'),
    });
    const temp = await engine.startConversation({ temporary: true });
    const saved = await engine.startConversation({ temporary: false });
    const events = async (cid: string, text: string) => {
      const out: { type: string; envelope?: { summary: string; kind: string } }[] = [];
      await engine.send(cid, text, (e) => out.push(e as never));
      return out;
    };
    const t1 = await events(temp.id, 'remember that I hate monday meetings');
    expect(t1.find((e) => e.type === 'tool_result')?.envelope?.summary).toMatch(
      /^Nothing is saved in a temporary chat/,
    );
    await events(temp.id, 'note about Priya Ahmed: loves hiking');
    expect(await db.memories.count()).toBe(0);
    expect(await db.notes.count()).toBe(0);
    expect(await db.facts.count()).toBe(0);
    await events(saved.id, 'remember that I hate monday meetings');
    expect(await db.memories.count()).toBe(1);
  });
});
