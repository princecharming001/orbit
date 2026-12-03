/**
 * What someone said is shown, and cold pitches are never raised (the owner's report: "a" got "John messaged you on
 * LinkedIn today", "What did John say?" got a person card with NEXT STEPS and "a cold sales pitch you can skip").
 *
 * - "what did X say" is show_conversation: a thread card with their real words, both directions, in order;
 * - who is waiting on the student (the greeting, the brief, the chat's context) leaves out anyone who pitched, flagged
 *   or not yet flagged, and keeps the words of a real reply;
 * - a pitcher's name never reaches the model's context for those questions;
 * - a stray key gets one neutral line, never a nudge about someone.
 *
 * No model is called: the router, the tools and the context are read directly.
 */
import type { User } from '@orbit/core';
import { studentColdPitchMark } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { notVolunteeredAmong } from '../../engine/coldPitch';
import { waitingOnYou } from '../../engine/waitingOn';
import { createChatEngine } from '../agent';
import { recentActivityLine } from '../agent/chatContext';
import { routeUtterance } from '../agent/router';
import { routerContextFor } from '../agent/routerContext';
import { STRAY_KEY_LINE } from '../agent/smallTalk';
import { buildSnapshot } from '../agent/snapshot';
import { ChatStore } from '../agent/store';
import { execute, modelResult, registry } from '../registry';
import type { TurnEvent } from '../types';
import type { ThreadData } from '../ui/cards/ThreadCard';
import { makeCtx } from './helpers';

const NOW = new Date('2026-12-03T15:00:00Z');
const at = (daysAgo: number, hour = 12) =>
  new Date(Date.UTC(2026, 11, 3 - daysAgo, hour, 0, 0)).toISOString();
let user: User;

async function person(id: string, name: string, extra: Record<string, unknown> = {}) {
  await db.people.add({
    id,
    userId: user.id,
    displayName: name,
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1],
    nameNormalized: name.toLowerCase(),
    emails: [`${id}@x.com`],
    relationshipType: 'contact',
    strength: 0.5,
    interactionCount: 0,
    sources: [],
    isHuman: true,
    tags: [],
    createdAt: at(300),
    updatedAt: at(300),
    ...extra,
  } as never);
}

let seq = 0;
async function mail(
  personId: string,
  direction: 'inbound' | 'outbound',
  daysAgo: number,
  body: string,
  via: 'linkedin' | 'email' = 'linkedin',
  hour = 12,
) {
  const channel = via === 'linkedin' ? 'linkedin' : undefined;
  const threadId = `t-${personId}${channel ? '-li' : ''}`;
  await db.threads.put({
    id: threadId,
    userId: user.id,
    participantPersonIds: [personId],
    lastMessageAt: at(daysAgo),
    channel,
    isNetworking: true,
  } as never);
  seq++;
  await db.messages.add({
    id: `m${seq}`,
    userId: user.id,
    threadId,
    channel,
    direction,
    fromPersonId: direction === 'inbound' ? personId : undefined,
    toEmails: direction === 'outbound' ? [`${personId}@x.com`] : [],
    ccEmails: [],
    sentAt: at(daysAgo, hour),
    bodyText: body,
    subject: channel ? undefined : 'Coffee',
    isAutomated: false,
  } as never);
}

const MAYA_REPLY =
  'Hi Alex, great to hear from you. I would be glad to talk about the analyst program. Does Thursday at 4 work for a call?';

/** John: a tax strategy pitch, bumped for months, never flagged by anyone (the owner's case). */
async function johnThePitcher() {
  await person('john', 'John Adegbuji', { currentTitle: 'COO', headline: 'COO at WellSprings Financial' });
  await mail(
    'john',
    'inbound',
    220,
    'Hi Alex, great to connect. I work with business owners on tax planning.',
  );
  await mail(
    'john',
    'inbound',
    120,
    'Most business owners overpay the IRS because their CPA only files. Our clients keep $40k a year with a proper tax strategy.',
  );
  await mail(
    'john',
    'inbound',
    90,
    'Following up. Happy to share how our tax strategy works for owners like you.',
  );
  await mail(
    'john',
    'inbound',
    0,
    'Reaching out once more about tax planning before the year ends. Let me know.',
  );
}

/** Maya: a real reply to the student's own note, waiting on an answer. */
async function mayaWaiting() {
  await person('maya', 'Maya Chen', { currentTitle: 'Analyst', currentOrganizationRaw: 'Evercore' });
  await mail(
    'maya',
    'outbound',
    4,
    'Hi Maya, I am a junior at Berkeley. Could I ask you about the analyst program?',
  );
  await mail('maya', 'inbound', 0, MAYA_REPLY, 'linkedin', 9);
}

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', timezone: 'UTC' });
  seq = 0;
});

describe('show_conversation: what someone actually said', () => {
  it('returns a thread card with their real words, both directions, oldest first, and Reply', async () => {
    await mayaWaiting();
    const env = await execute('show_conversation', { personId: 'maya' }, makeCtx(user, { now: NOW }));
    expect(env.kind).toBe('thread');
    const ui = (env.data as { ui: ThreadData }).ui;
    expect(ui.name).toBe('Maya Chen');
    expect(ui.role).toBe('Analyst at Evercore');
    expect(ui.messages.map((m) => [m.out, m.channel])).toEqual([
      [true, 'linkedin'],
      [false, 'linkedin'],
    ]);
    // the card shows the message itself, never a paraphrase
    expect(ui.messages.at(-1)!.text).toBe(MAYA_REPLY);
    expect(ui.waiting).toBe(true);
    expect(ui.href).toBe('/people/maya');
    expect(ui.fullHref).toBe('/people/maya?tab=conversation');
    expect(env.summary).toMatch(/Maya Chen wrote last/);
    // the model reads the words wrapped as untrusted text, for a one-line gist, and is told not to paste them
    const model = modelResult('show_conversation', env).data as {
      messages: { from: string; text: string }[];
      note: string;
    };
    expect(model.messages.map((m) => m.from)).toEqual(['student', 'Maya']);
    expect(model.messages[1]!.text).toContain('Thursday at 4');
    expect(model.messages[1]!.text).toMatch(/^<untrusted/);
    expect(model.note).toMatch(/never paste/);
  });

  it('keeps only the last few, says how many came before, and strips the quoted thread under an email', async () => {
    await person('dan', 'Dan Park');
    for (let i = 8; i >= 1; i--) await mail('dan', i % 2 ? 'inbound' : 'outbound', i, `note ${i}`, 'email');
    await mail(
      'dan',
      'inbound',
      0,
      'Sounds good.\n\nOn Mon, Dec 1, 2026 at 9:00 AM Alex Rivera <alex@x.com> wrote:\n> earlier words',
      'email',
    );
    const env = await execute('show_conversation', { personId: 'dan' }, makeCtx(user, { now: NOW }));
    const ui = (env.data as { ui: ThreadData }).ui;
    expect(ui.messages).toHaveLength(5);
    expect(ui.total).toBe(9);
    expect(ui.messages.at(-1)!.text).toBe('Sounds good.');
    expect(ui.messages.at(-1)!.channel).toBe('email');
  });

  it('asked by name, a pitcher is shown plainly like anyone else', async () => {
    await johnThePitcher();
    const env = await execute('show_conversation', { personId: 'john' }, makeCtx(user, { now: NOW }));
    const ui = (env.data as { ui: ThreadData }).ui;
    expect(ui.messages.at(-1)!.text).toContain('tax planning before the year ends');
    expect(JSON.stringify(modelResult('show_conversation', env))).not.toMatch(/pitch|skip/i);
  });

  it('the router sends "what did X say" and its other wordings to it, never to a person card', async () => {
    await mayaWaiting();
    const ctx = await routerContextFor(user.id, NOW);
    for (const said of [
      'what did Maya say',
      'what did Maya say?',
      'What did Maya write back',
      'show my chat with Maya',
      'show me the conversation with Maya Chen',
      'what was the last message from Maya',
      "read me Maya's message",
    ]) {
      const r = routeUtterance(said, { registry, ...ctx, firstName: 'Alex' });
      expect(r, said).toMatchObject({ kind: 'tool', tool: 'show_conversation', input: { personId: 'maya' } });
    }
    // other readings keep their tools
    expect(routeUtterance('what did people say back', { registry, ...ctx })).not.toMatchObject({
      tool: 'show_conversation',
    });
    expect(routeUtterance("what's ready to send", { registry, ...ctx })).not.toMatchObject({
      tool: 'show_conversation',
    });
  });
});

describe('who is waiting on the student: pitches left out, real replies with their words', () => {
  it('the waiting list keeps a real reply with its text and leaves out an unflagged pitcher and a flagged one', async () => {
    await johnThePitcher();
    await mayaWaiting();
    await person('rob', 'Rob Seller', { coldPitch: studentColdPitchMark(true, NOW) });
    await mail('rob', 'inbound', 1, 'Quick question for you.');
    // answered: not waiting
    await person('ana', 'Ana Ruiz');
    await mail('ana', 'inbound', 3, 'Here is the deck.');
    await mail('ana', 'outbound', 2, 'Thanks Ana.');
    const rows = await waitingOnYou(user.id, NOW);
    expect(rows.map((r) => r.personId)).toEqual(['maya']);
    expect(rows[0]!.text).toBe(MAYA_REPLY);
    expect(rows[0]!.channel).toBe('linkedin');
    expect([...(await notVolunteeredAmong(user.id, ['john', 'maya', 'rob', 'ana']))].sort()).toEqual([
      'john',
      'rob',
    ]);
  });

  it("the student's own word that someone is not a pitch brings them back", async () => {
    await johnThePitcher();
    await db.people.update('john', { coldPitch: studentColdPitchMark(false, NOW) });
    expect((await waitingOnYou(user.id, NOW)).map((r) => r.personId)).toEqual(['john']);
  });

  it("a pitcher's name never reaches the model's context: not the recent messages, not the snapshot", async () => {
    await johnThePitcher();
    await mayaWaiting();
    const line = (await recentActivityLine(user.id, NOW, 'UTC'))!;
    expect(line).toContain('Maya Chen [maya]');
    expect(line).not.toMatch(/John|Adegbuji|\[john\]/);
    expect(line).toContain('call show_conversation for what was said');
    const snap = await buildSnapshot(user.id, NOW);
    expect(snap.text).not.toMatch(/John|Adegbuji|\[john\]/);
    expect(snap.text).toContain('Maya Chen');
  });

  it("the brief tool says who wrote, with a gist, and leaves the pitcher's card and name out", async () => {
    await johnThePitcher();
    await mayaWaiting();
    await db.suggestions.add({
      id: 's-john',
      userId: user.id,
      personId: 'john',
      kind: 'reply_needed',
      status: 'pending',
      priorityScore: 0.9,
      reasonText: 'John is waiting on a reply',
      payload: {},
      createdAt: at(0),
      updatedAt: at(0),
    } as never);
    const env = await execute('get_today_brief', {}, makeCtx(user, { now: NOW }));
    const model = modelResult('get_today_brief', env).data as {
      wroteToYou: { personId: string; gist: string }[];
      cards: unknown[];
    };
    expect(model.wroteToYou.map((w) => w.personId)).toEqual(['maya']);
    expect(model.wroteToYou[0]!.gist).toContain('Thursday at 4');
    expect(JSON.stringify(model)).not.toMatch(/John|Adegbuji|s-john/);
  });

  it('the greeting shows what the one person waiting said, at once, and never names a pitcher', async () => {
    await johnThePitcher();
    await mayaWaiting();
    const ctx = await routerContextFor(user.id, NOW);
    expect(ctx.replyWaiting?.map((w) => w.personId)).toEqual(['maya']);
    const r = routeUtterance('hey', { registry, ...ctx, firstName: 'Alex' });
    expect(r).toMatchObject({ kind: 'tool', tool: 'show_conversation', input: { personId: 'maya' } });
    expect(r.kind === 'tool' && r.lead).toMatch(/Maya wrote to you today\./);
    expect(JSON.stringify(r)).not.toMatch(/John/);
  });

  it('with only a pitcher writing, the greeting says nothing about anyone waiting', async () => {
    await johnThePitcher();
    const ctx = await routerContextFor(user.id, NOW);
    expect(ctx.replyWaiting).toEqual([]);
    const r = routeUtterance('hey', { registry, ...ctx, firstName: 'Alex' });
    expect(JSON.stringify(r)).not.toMatch(/John|wrote to you|waiting to hear/);
  });
});

describe('a stray key', () => {
  it('gets one neutral line from the router, never a nudge about someone', async () => {
    await mayaWaiting();
    const ctx = await routerContextFor(user.id, NOW);
    for (const k of ['a', 'j', 'Q', '7']) {
      const r = routeUtterance(k, { registry, ...ctx, firstName: 'Alex' });
      expect(r, k).toEqual({ kind: 'text', text: STRAY_KEY_LINE });
    }
    // a lone "k" is "okay", "y" and "n" answer a question: not stray
    for (const k of ['k', 'y', 'n'])
      expect(routeUtterance(k, { registry, ...ctx, firstName: 'Alex' }), k).not.toEqual({
        kind: 'text',
        text: STRAY_KEY_LINE,
      });
  });

  it('is answered without the model even when a Claude client is there', async () => {
    await mayaWaiting();
    let asked = 0;
    const engine = createChatEngine({
      registry,
      execute,
      user: () => user,
      store: new ChatStore(),
      now: () => NOW,
      client: () => {
        asked++;
        return undefined;
      },
    });
    const c = await engine.startConversation({ temporary: false });
    const events: TurnEvent[] = [];
    await engine.send(c.id, 'a', (e) => events.push(e));
    expect(asked).toBe(0);
    const said = events
      .filter((e): e is Extract<TurnEvent, { type: 'text' }> => e.type === 'text')
      .map((e) => e.delta)
      .join('');
    expect(said).toBe(STRAY_KEY_LINE);
    expect(said).not.toMatch(/Maya/);
  });
});
