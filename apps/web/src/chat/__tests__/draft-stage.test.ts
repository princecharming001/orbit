/**
 * V-2: the kind of a chat-written message follows the person's real stage, not the command word. A note that proposes
 * times or answers is only true to someone who wrote back; a chat that took place is followed by its thank-you; and a
 * message already started is opened, never a second one of another kind next to it (also PL-15).
 */
import type { MessageKind, User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { addPersonByHand } from '../../engine/people';
import { clearPrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { type RouterContext, routeUtterance } from '../agent/router';
import { routerContextFor } from '../agent/routerContext';
import { ChatStore } from '../agent/store';
import { execute, registry } from '../registry';
import type { TurnEvent } from '../types';
import { readDrafts, readSaid } from '../ui/cards/shapes';
import { makeCtx, NOW } from './helpers';

let user: User;
beforeAll(async () => {
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
}, 90_000);

const personNamed = async (name: string) =>
  (await db.people.where('userId').equals(user.id).toArray()).find((p) => p.displayName === name)!;

const pendingKinds = async (personId: string): Promise<MessageKind[]> =>
  (await db.outbound.where('userId').equals(user.id).toArray())
    .filter((o) => o.personId === personId && o.status === 'draft')
    .map((o) => o.kind)
    .sort();

/** "schedule coffee with X" as the router turns it into a tool call, then run. */
async function scheduleCoffeeWith(name: string) {
  const routed = routeUtterance(`schedule coffee with ${name}`, {
    registry,
    ...(await routerContextFor(user.id, NOW)),
  } as RouterContext);
  expect(routed).toMatchObject({ kind: 'tool', tool: 'create_draft', input: { kind: 'schedule' } });
  const input = (routed as { input: Record<string, unknown> }).input;
  return execute('create_draft', input, makeCtx(user, { caller: 'router' }));
}

const said = (env: { data?: unknown }) => readSaid(env.data) ?? '';

describe('"schedule coffee with X" by where the chat stands', () => {
  it('has not replied (first message sent): the follow-up already started opens, no time proposed', async () => {
    const daniel = await personNamed('Daniel Okafor');
    const before = await pendingKinds(daniel.id);
    expect(before).toEqual(['bump']);
    const env = await scheduleCoffeeWith('Dan');
    expect(env.kind, env.summary).toBe('draft');
    expect(env.summary).toMatch(/^Reopened the follow-up to Daniel/);
    expect(said(env)).toMatch(/^Daniel has not replied yet\./);
    const body = readDrafts({ drafts: [env.data] })[0]?.text ?? '';
    expect(body).not.toMatch(/Thanks for getting back to me|Thank you for the reply|slow reply/);
    expect(await pendingKinds(daniel.id)).toEqual(['bump']);
  });

  it('has not replied and nothing started: a follow-up is written, never "Thanks for getting back to me"', async () => {
    const daniel = await personNamed('Daniel Okafor');
    // what was started is dropped, so the stage alone decides
    await db.outbound
      .where('personId')
      .equals(daniel.id)
      .filter((o) => o.status === 'draft')
      .modify({ status: 'cancelled' });
    const env = await execute('create_draft', { personId: daniel.id, kind: 'schedule' }, makeCtx(user));
    expect(env.kind, env.summary).toBe('draft');
    const made = (await db.outbound.where('personId').equals(daniel.id).toArray()).filter(
      (o) => o.status === 'draft',
    );
    expect(made.map((o) => o.kind)).toEqual(['bump']);
    expect(made[0]!.bodyDraft).not.toMatch(/Thanks for getting back to me|Thank you for the reply/);
    expect(said(env)).toMatch(/^Daniel has not replied yet\. Here is a follow-up instead\./);
  });

  it('only an out-of-office reply came back: still no time, but the follow-up, and it says they are away', async () => {
    const jonah = await personNamed('Jonah Reyes');
    const env = await execute('create_draft', { personId: jonah.id, kind: 'schedule' }, makeCtx(user));
    expect(env.kind, env.summary).toBe('draft');
    expect(said(env)).toMatch(/^Jonah is away\. A follow-up fits best from /);
    expect(await pendingKinds(jonah.id)).toEqual(['bump']);
  });

  it('never written to: the first message, not a time', async () => {
    const jordan = (await addPersonByHand(
      user.id,
      { name: 'Jordan Lee', company: 'Figma', email: 'j@figma.test' },
      user.school,
    ))!.person;
    const env = await execute('create_draft', { personId: jordan.id, kind: 'schedule' }, makeCtx(user));
    expect(env.kind, env.summary).toBe('draft');
    expect(await pendingKinds(jordan.id)).toEqual(['outreach']);
  });

  it('wrote back (replied): the times message they are waiting for, reopened', async () => {
    const hannah = await personNamed('Hannah Brooks');
    const before = await pendingKinds(hannah.id);
    expect(before).toContain('schedule');
    const env = await scheduleCoffeeWith('Hannah');
    expect(env.kind, env.summary).toBe('draft');
    expect(env.summary).toMatch(/^Reopened the scheduling to Hannah/);
    expect(said(env)).toBe('');
    expect(await pendingKinds(hannah.id)).toEqual(before);
  });

  it('is scheduling a time: the reply already started opens, never a second draft of another kind', async () => {
    const omar = await personNamed('Omar Haddad');
    const before = await pendingKinds(omar.id);
    expect(before).toEqual(['reply']);
    const env = await scheduleCoffeeWith('Omar');
    expect(env.kind, env.summary).toBe('draft');
    expect(env.summary).toMatch(/^Reopened the reply to Omar/);
    expect(await pendingKinds(omar.id)).toEqual(before);
  });

  it('has a chat booked: it says so and writes nothing', async () => {
    const ethan = await personNamed('Ethan Park');
    const before = await pendingKinds(ethan.id);
    const env = await scheduleCoffeeWith('Ethan');
    expect(env.kind, env.summary).toBe('text');
    expect(env.summary).toMatch(/^You already have a chat with Ethan on /);
    expect(await pendingKinds(ethan.id)).toEqual(before);
  });

  it('had the chat (its time has passed, the stage not moved yet): the thank-you, never "10am has already passed"', async () => {
    const ethan = await personNamed('Ethan Park');
    const chat = (await db.chats.where('personId').equals(ethan.id).toArray()).find(
      (c) => c.stage === 'scheduled',
    )!;
    const ev = (await db.events.where('chatId').equals(chat.id).toArray())[0]!;
    await db.events.update(ev.id, {
      startAt: new Date(NOW.getTime() - 3 * 3_600_000).toISOString(),
      endAt: new Date(NOW.getTime() - 2.5 * 3_600_000).toISOString(),
    });
    const env = await execute('create_draft', { personId: ethan.id, kind: 'schedule' }, makeCtx(user));
    expect(env.kind, env.summary).toBe('draft');
    expect(await pendingKinds(ethan.id)).toContain('thank_you');
    expect(await pendingKinds(ethan.id)).not.toContain('reply');
    expect(said(env)).toMatch(/^You already talked with Ethan\./);
    const bodies = (await db.outbound.where('personId').equals(ethan.id).toArray())
      .filter((o) => o.status === 'draft')
      .map((o) => o.bodyDraft);
    for (const b of bodies) expect(b).not.toMatch(/already passed|slow reply/);
  });

  it('had the chat (Completed) and the thank-you is waiting: that one opens', async () => {
    const lena = await personNamed('Lena Novak');
    const before = await pendingKinds(lena.id);
    expect(before).toEqual(['thank_you']);
    const env = await scheduleCoffeeWith('Lena');
    expect(env.kind, env.summary).toBe('draft');
    expect(env.summary).toMatch(/^Reopened the thank-you to Lena/);
    expect(await pendingKinds(lena.id)).toEqual(before);
  });
});

describe('a message to a group follows each person, not the word', () => {
  it('"draft a follow up to everyone I met this week" asks for the thank-you, which is reused', async () => {
    const ctx = await routerContextFor(user.id, NOW);
    const routed = routeUtterance('draft a follow up to everyone I met this week', {
      registry,
      ...ctx,
    } as RouterContext);
    expect(routed.kind).toBe('tool');
    const r = routed as { tool: string; input: Record<string, unknown> };
    expect(r.input).toMatchObject({ kind: 'thank_you' });
    expect((ctx.metThisWeek ?? []).length).toBeGreaterThan(0);
    const names = (ctx.metThisWeek ?? []).map((m) => m.personId);
    const before = await db.outbound.where('userId').equals(user.id).count();
    const env = await execute(r.tool, r.input, makeCtx(user, { caller: 'router' }));
    expect(['draft', 'drafts', 'text']).toContain(env.kind);
    // nothing new beside what is waiting: the thank-yous that were waiting are the ones shown
    for (const id of names) {
      const kinds = await pendingKinds(id);
      expect(kinds.filter((k) => k === 'thank_you').length).toBeLessThanOrEqual(1);
      expect(kinds).not.toContain('reply');
    }
    expect(await db.outbound.where('userId').equals(user.id).count()).toBe(before);
  });

  it.each([
    'follow up with everyone I met this week',
    'check in with everyone I met this week',
    'reply to everyone I met this week',
    'write to everyone I met this week',
  ])('%s is the thank-you for each chat that happened', async (text) => {
    const routed = routeUtterance(text, {
      registry,
      ...(await routerContextFor(user.id, NOW)),
    } as RouterContext);
    expect(routed.kind).toBe('tool');
    expect((routed as { input: Record<string, unknown> }).input).toMatchObject({ kind: 'thank_you' });
  });

  it('a group asked in a batch (create_drafts) never writes a time to someone who has not replied', async () => {
    const people = await Promise.all(['Daniel Okafor', 'Jonah Reyes'].map(personNamed));
    const env = await execute(
      'create_drafts',
      { personIds: people.map((p) => p.id), kind: 'schedule' },
      makeCtx(user),
    );
    expect(['drafts', 'text']).toContain(env.kind);
    for (const p of people) expect(await pendingKinds(p.id)).not.toContain('schedule');
  });

  it('a thank-you named outright stays a thank-you', async () => {
    const lena = await personNamed('Lena Novak');
    const env = await execute('create_draft', { personId: lena.id, kind: 'thank_you' }, makeCtx(user));
    expect(env.summary).toMatch(/^Reopened the thank-you to Lena/);
  });
});

describe('a note is a note while a draft card is open (V-9)', () => {
  it('"schedule coffee with Dan" shows his draft, then "add a note about Dan: he likes climbing" saves the note', async () => {
    const engine = createChatEngine({
      registry,
      execute,
      user: () => user,
      store: new ChatStore(),
      now: () => NOW,
      client: () => undefined,
    });
    const c = await engine.startConversation({ temporary: false });
    const turn = async (text: string) => {
      const events: TurnEvent[] = [];
      await engine.send(c.id, text, (e) => events.push(e));
      return events;
    };
    const first = await turn('schedule coffee with Dan');
    expect(first.some((e) => e.type === 'tool_result' && e.envelope.kind === 'draft')).toBe(true);
    const notesBefore = await db.notes.where('userId').equals(user.id).count();
    const second = await turn('add a note about Dan: he likes climbing');
    const result = second.find((e) => e.type === 'tool_result');
    expect(result && result.type === 'tool_result' && result.envelope.kind).toBe('note');
    expect(await db.notes.where('userId').equals(user.id).count()).toBe(notesBefore + 1);
    const said = second
      .filter((e): e is Extract<TurnEvent, { type: 'text' }> => e.type === 'text')
      .map((e) => e.delta)
      .join('');
    expect(said).not.toMatch(/needs the AI|Rewriting/);
  });
});
