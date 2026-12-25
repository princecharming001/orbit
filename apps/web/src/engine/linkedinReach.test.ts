/**
 * The one LinkedIn rule in this browser (core linkedin/reach.ts, read from the store by engine/linkedinReach.ts).
 *
 * The owner's case: Robert is 2nd degree, and the student has written back and forth with him on LinkedIn. Orbit
 * treats him as someone the student can write to: one message into that conversation, never a second connection
 * request, on every screen and in the send. A bare note nobody answered still goes as a request. The connector is a
 * fake: nothing here reaches LinkedIn.
 */
import type { CoffeeChat, EmailMessage, EmailThread, OutboundMessage, Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onAskedChannel } from '../chat/tools/drafts';
import { db, wipeDatabase } from '../db/schema';
import { followUpFor, saveFollowUp } from './afterAccept';
import { sendRequestWithoutNote } from './blankRequest';
import { startsWithWarmUp } from './brief';
import { composeDraft } from './drafts';
import { linkedInTaken } from './linkedinPace';
import {
  linkedinFactsFor,
  linkedinFactsForMany,
  linkedinReachFor,
  messageableAmong,
  messageableOnLinkedIn,
} from './linkedinReach';
import { loadNextActions } from './nextActions';
import { approveAndSend, connectionNoteFor, isConnectionNote, sendDueQueued, UNDO_WINDOW_MS } from './send';
import { requestsWaiting } from './sourcing';

const live = vi.hoisted(() => ({
  sends: [] as { text: string; invite: boolean; chatId?: string }[],
}));
vi.mock('./linkedinLive', async (orig) => {
  const real = await orig<typeof import('./linkedinLive')>();
  return {
    ...real,
    linkedInSendWay: async () => ({ inApp: true }),
    linkedInSendActive: async () => true,
    sendLinkedInLive: async (_u: unknown, _p: unknown, text: string, invite: boolean, chatId?: string) => {
      live.sends.push({ text, invite, ...(chatId ? { chatId } : {}) });
      return { ok: true, messageId: 'm1', chatId: chatId ?? 'new-chat' };
    },
  };
});

const AT = '2026-10-02T15:00:00.000Z';
const NOW = new Date('2026-12-04T15:00:00.000Z');
const LONG =
  'Hi Robert, thanks again for the note last month. I saw the associate role open on your team and wanted to ask how the group is set up, what the first year looks like, and whether it makes sense for me to apply now or wait for the spring. I am a junior at State studying finance, and I spent last summer at a small fund working on models for two deals. Happy to send my resume if that helps.';
const user: User = {
  id: 'u1',
  email: 'sam@school.edu',
  fullName: 'Sam Lee',
  firstName: 'Sam',
  lastName: 'Lee',
  school: 'State',
  majors: [],
  timezone: 'America/New_York',
  onboardingStep: 11,
  createdAt: AT,
};
const person = (id: string, name: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: user.id,
    displayName: name,
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1],
    nameNormalized: name.toLowerCase(),
    emails: [],
    linkedinSlug: name.toLowerCase().replace(' ', '-'),
    linkedinUrl: `https://www.linkedin.com/in/${name.toLowerCase().replace(' ', '-')}`,
    relationshipType: 'unknown',
    strength: 0.2,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    ...over,
  }) as Person;

/** 2nd degree, a two-way LinkedIn conversation on file: the owner's case */
const robert = person('p_robert', 'Robert Bell');
/** 2nd degree, only a short note the student sent with a request, never answered */
const nina = person('p_nina', 'Nina Shah');
/** 2nd degree, nothing on LinkedIn at all */
const omar = person('p_omar', 'Omar Diaz');
/** a 1st degree connection */
const kelly = person('p_kelly', 'Kelly Park', { linkedinConnectedOn: '2025-03-02' });

async function thread(
  id: string,
  who: Person[],
  msgs: { dir: 'inbound' | 'outbound'; text: string; at?: string; automated?: boolean }[],
  over: Partial<EmailThread> = {},
) {
  await db.threads.put({
    id,
    userId: user.id,
    externalThreadId: `linkedin:${id}`,
    channel: 'linkedin',
    messageCount: msgs.length,
    participantEmails: [],
    participantPersonIds: who.map((p) => p.id),
    isNetworking: true,
    lastMessageAt: msgs.at(-1)?.at ?? AT,
    ...over,
  } as EmailThread);
  await db.messages.bulkPut(
    msgs.map(
      (m, i) =>
        ({
          id: `${id}_m${i}`,
          userId: user.id,
          threadId: id,
          externalMessageId: `linkedin:${id}_m${i}`,
          channel: 'linkedin',
          direction: m.dir,
          fromEmail: '',
          toEmails: [],
          ccEmails: [],
          sentAt: m.at ?? AT,
          bodyText: m.text,
          headers: {},
          isAutomated: !!m.automated,
        }) as EmailMessage,
    ),
  );
}

const draftTo = (p: Person, body: string, over: Partial<OutboundMessage> = {}): OutboundMessage =>
  ({
    id: `o_${p.id}`,
    userId: user.id,
    personId: p.id,
    channel: 'linkedin',
    kind: 'outreach',
    bodyDraft: body,
    status: 'draft',
    generatedBy: 'template',
    createdAt: '2026-12-04T12:00:00.000Z',
    ...over,
  }) as OutboundMessage;

beforeEach(async () => {
  await wipeDatabase();
  await db.users.put(user);
  await db.people.bulkPut([robert, nina, omar, kelly]);
  await thread(
    'chat-robert',
    [robert],
    [
      { dir: 'outbound', text: LONG, at: '2026-10-02T15:00:00.000Z' },
      { dir: 'inbound', text: 'Happy to talk. Send me a note next week.', at: '2026-10-03T15:00:00.000Z' },
    ],
  );
  await thread('chat-nina', [nina], [{ dir: 'outbound', text: 'Hi Nina, would love to connect.' }]);
  live.sends = [];
});
afterEach(() => vi.clearAllMocks());

describe('what the store says about LinkedIn with someone', () => {
  it('reads each conversation: who wrote, the longest message of the student, and the chat id LinkedIn knows', async () => {
    expect((await linkedinFactsFor(robert)).threads).toEqual([
      {
        chatId: 'chat-robert',
        inbound: 1,
        outbound: 1,
        longestOutbound: LONG.length,
        contentType: undefined,
        group: false,
        lastAt: '2026-10-03T15:00:00.000Z',
      },
    ]);
    const many = await linkedinFactsForMany(user.id, [robert.id, nina.id, omar.id]);
    expect(many.get(nina.id)?.threads).toHaveLength(1);
    expect(many.get(omar.id)).toEqual({ threads: [], chats: [] });
  });

  it('an automated message, a group chat, an ad and an email thread are not a conversation with them', async () => {
    await thread('chat-auto', [omar], [{ dir: 'inbound', text: 'Omar is hiring', automated: true }]);
    await thread('chat-group', [omar, kelly], [{ dir: 'inbound', text: 'Welcome everyone' }]);
    await thread('chat-ad', [omar], [{ dir: 'inbound', text: 'Try Premium' }], { contentType: 'sponsored' });
    await thread('mail-omar', [omar], [{ dir: 'inbound', text: 'Sure, call me' }], {
      channel: undefined,
      externalThreadId: 'gmail-1',
    });
    expect(await messageableOnLinkedIn(omar)).toBe(false);
    expect((await linkedinReachFor(omar)).move).toBe('connect');
  });
});

describe('who the student can write to', () => {
  it('a connection, and a 2nd degree person with an open conversation; not a bare note, not a stranger', async () => {
    expect(await messageableOnLinkedIn(kelly)).toBe(true);
    expect(await messageableOnLinkedIn(robert)).toBe(true);
    expect(await messageableOnLinkedIn(nina)).toBe(false);
    expect(await messageableOnLinkedIn(omar)).toBe(false);
    expect([...(await messageableAmong([robert, nina, omar, kelly]))].sort()).toEqual([kelly.id, robert.id]);
    expect(await linkedinReachFor(robert)).toEqual({
      move: 'message',
      messageable: true,
      why: 'they_wrote',
      chatId: 'chat-robert',
    });
  });

  it("only the student's own long message in the conversation is enough: LinkedIn took a real message", async () => {
    await thread('chat-omar', [omar], [{ dir: 'outbound', text: LONG }]);
    expect(await linkedinReachFor(omar)).toMatchObject({
      move: 'message',
      why: 'you_wrote',
      chatId: 'chat-omar',
    });
  });

  it('a draft to them is one message, not a connection note', async () => {
    expect(await connectionNoteFor(draftTo(robert, LONG), robert)).toBe(false);
    expect(await connectionNoteFor(draftTo(nina, 'Hi Nina'), nina)).toBe(true);
    expect(await connectionNoteFor(draftTo(omar, 'Hi Omar'), omar)).toBe(true);
    expect(await connectionNoteFor(draftTo(kelly, 'Hi Kelly'), kelly)).toBe(false);
    // the same answer from facts already read (the editor reads them live)
    expect(isConnectionNote(draftTo(robert, LONG), robert, await linkedinFactsFor(robert))).toBe(false);
    expect(isConnectionNote(draftTo(robert, LONG), robert)).toBe(true);
    expect(isConnectionNote({ channel: 'gmail' }, robert)).toBe(false);
  });

  it('someone they write with is never a stranger to warm up to, however low the tie reads', async () => {
    // the nightly look at ties can put a person added by hand under the line
    for (const p of [robert, nina, kelly]) await db.people.update(p.id, { strength: 0.05 });
    expect(await startsWithWarmUp(user, robert.id)).toBe(false);
    expect((await composeDraft(user, robert.id, 'outreach')).kind).toBe('draft');
    // a bare note nobody answered, and a connection never written to, are still strangers
    expect(await startsWithWarmUp(user, nina.id)).toBe(true);
    // a stranger still gets the message when one is asked for: a warm-up is only ever an option beside it
    expect((await composeDraft(user, nina.id, 'outreach')).kind).toBe('draft');
    expect(await db.chats.where('personId').equals(nina.id).count()).toBe(0);
    expect(await startsWithWarmUp(user, kelly.id)).toBe(true);
  });

  it('the suggestion strip offers a message to them, and a connection request only to a stranger', async () => {
    const actions = await loadNextActions(user.id, NOW);
    const of = (p: Person) => actions.find((a) => a.personId === p.id);
    expect(of(robert)).toMatchObject({ kind: 'linkedin_message', label: 'Message Robert on LinkedIn' });
    expect(of(kelly)).toMatchObject({ kind: 'linkedin_message' });
    expect(of(nina)).toMatchObject({
      kind: 'linkedin_connect',
      label: 'LinkedIn connection request to Nina',
    });
    expect(of(omar)).toMatchObject({ kind: 'linkedin_connect' });
  });
});

describe('the send', () => {
  const send = async (d: OutboundMessage) => {
    await db.outbound.put(d);
    const r = await approveAndSend(user, d.id, d.bodyDraft, undefined, NOW);
    if (r.ok && r.status === 'queued')
      await sendDueQueued(user, new Date(NOW.getTime() + UNDO_WINDOW_MS + 1000));
    return r;
  };

  it('a long message to Robert goes into the conversation they already have, never as a request', async () => {
    const d = draftTo(robert, LONG);
    // a follow-up kept for "when Robert accepts" from before the conversation was known is let go
    await saveFollowUp(robert.id, 'Thanks for connecting, Robert.', d.id);
    const r = await send(d);
    expect(r).toMatchObject({ ok: true });
    expect(live.sends).toEqual([{ text: LONG, invite: false, chatId: 'chat-robert' }]);
    expect(await db.outbound.get(d.id)).toMatchObject({ status: 'sent' });
    expect(await followUpFor(robert.id)).toBeUndefined();
    // no request was recorded on the card
    const chats = await db.chats.where('personId').equals(robert.id).toArray();
    expect(chats.some((c) => c.connectionRequestedAt)).toBe(false);
  });

  it('a message longer than a note to a stranger is still refused: it would go as a request', async () => {
    const r = await send(draftTo(omar, LONG));
    expect(r.ok).toBe(false);
    expect(live.sends).toEqual([]);
  });

  it('a short note to a stranger still goes as a connection request', async () => {
    const r = await send(draftTo(omar, 'Hi Omar, would love to connect.'));
    expect(r).toMatchObject({ ok: true });
    expect(live.sends).toEqual([{ text: 'Hi Omar, would love to connect.', invite: true }]);
  });

  it('"Send a request without a note" is refused for someone the student can already write to', async () => {
    const d = draftTo(robert, LONG);
    await db.outbound.put(d);
    const r = await sendRequestWithoutNote(user, d.id, LONG, NOW);
    expect(r).toEqual({
      ok: false,
      error: 'You can already message Robert on LinkedIn. Send this as a message.',
    });
    expect(live.sends).toEqual([]);
  });

  it('a send to them counts as a message, not as one of the few requests a day', async () => {
    await db.outbound.bulkPut([
      draftTo(robert, LONG, { status: 'sent', sentAt: NOW.toISOString() }),
      draftTo(omar, 'Hi Omar', { status: 'sent', sentAt: NOW.toISOString() }),
    ]);
    const taken = await linkedInTaken(user.id, user.timezone, NOW);
    const invites = taken.filter((t) => t.invite);
    expect(taken).toHaveLength(2);
    expect(invites).toHaveLength(1);
  });
});

describe('a request that is waiting', () => {
  const asked = (p: Person): CoffeeChat =>
    ({
      id: `c_${p.id}`,
      userId: user.id,
      personId: p.id,
      stage: 'warming',
      stageEnteredAt: AT,
      bumpCount: 0,
      connectionRequestedAt: '2026-12-01T12:00:00.000Z',
      createdAt: AT,
      updatedAt: AT,
    }) as unknown as CoffeeChat;

  it('reads as waiting for a stranger, and not for someone who wrote back without accepting', async () => {
    await db.chats.bulkPut([asked(omar), asked(robert), asked(kelly)]);
    expect([...(await requestsWaiting([omar.id, robert.id, kelly.id]))]).toEqual([omar.id]);
    // the rule says so itself: wait for Omar (never a second request), write to Robert
    expect((await linkedinReachFor(omar)).move).toBe('wait');
    expect((await linkedinReachFor(robert)).move).toBe('message');
  });

  it('the chat says what a LinkedIn draft is: a message, a connection note, or kept while a request waits', async () => {
    const said = async (p: Person) => (await onAskedChannel({ user }, p, draftTo(p, 'Hi'), 'linkedin')).note;
    // someone the student can write to: a plain message, nothing to add
    expect(await said(robert)).toBeUndefined();
    expect(await said(kelly)).toBeUndefined();
    expect(await said(nina)).toBe('a connection note, you are not connected yet');
    // a request already out: never a second one
    await db.chats.put(asked(omar));
    expect(await said(omar)).toBe(
      'your connection request to them is still waiting, so this is kept for when they accept; no second request goes',
    );
    expect(await said(omar)).not.toMatch(/[\u2014!]/);
  });
});
