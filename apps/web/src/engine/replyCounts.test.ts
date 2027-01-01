/**
 * The brief's reply numbers ("Replies, last day" and the 30-day reply rate) and its other counts, against what an
 * account's browser actually holds. On an account the server never set a chat's lastInboundAt, so a student with a
 * reply read 0: a reply now counts from the chat's time, or, when that is not set (or there is no chat, as for an
 * intro asked of a friend), from the messages pulled down. A first message is any of the first-message kinds, and a
 * coffee chat on the calendar the server sent counts under "Chats today".
 */
import type { CalendarEvent, CoffeeChat, EmailMessage, OutboundMessage, Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { isChatEvent, morningDeck } from './morning';
import { firstsThisWeek, newestRepliesByPerson, weekStats } from './today';

const NOW = new Date('2026-12-02T09:00:00Z');
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
const USER = 'u_replies';

const user: User = {
  id: USER,
  email: 'sam@example.com',
  firstName: 'Sam',
  lastName: 'Rivera',
  timezone: 'UTC',
  school: 'State University',
  onboardingCompletedAt: at(24 * 30),
  createdAt: at(24 * 60),
} as User;

function person(id: string, name: string): Person {
  return {
    id,
    userId: USER,
    displayName: name,
    firstName: name.split(' ')[0]!,
    emails: [],
    isHuman: true,
    sources: ['gmail'],
    createdAt: at(24 * 40),
    updatedAt: at(24 * 40),
  } as unknown as Person;
}

function chat(id: string, personId: string, o: Partial<CoffeeChat> = {}): CoffeeChat {
  return {
    id,
    userId: USER,
    personId,
    stage: 'outreach_sent',
    stageEnteredAt: at(24 * 3),
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: at(24 * 5),
    updatedAt: at(24 * 3),
    ...o,
  };
}

function sent(id: string, personId: string, hoursAgo: number, kind: OutboundMessage['kind'] = 'outreach') {
  return {
    id,
    userId: USER,
    personId,
    channel: 'linkedin',
    kind,
    bodyDraft: 'Hi, would you have 15 minutes?',
    status: 'sent',
    sentAt: at(hoursAgo),
    generatedBy: 'llm',
    createdAt: at(hoursAgo + 1),
  } as OutboundMessage;
}

/** A message as an account's pull writes it (direction inbound/outbound, the server's ids). */
function message(id: string, threadId: string, o: Partial<EmailMessage>): EmailMessage {
  return {
    id,
    userId: USER,
    threadId,
    externalMessageId: `ext-${id}`,
    channel: 'linkedin',
    direction: 'inbound',
    fromEmail: '',
    toEmails: [],
    ccEmails: [],
    sentAt: at(1),
    bodyText: 'Happy to chat.',
    headers: {},
    isAutomated: false,
    ...o,
  };
}

beforeEach(async () => {
  await wipeDatabase();
  await db.users.put(user);
});

describe('weekStats', () => {
  const people = [person('p_ana', 'Ana Reply'), person('p_ben', 'Ben Quiet'), person('p_cy', 'Cy Msg')];
  const outbound = [sent('o1', 'p_ana', 48), sent('o2', 'p_ben', 48), sent('o3', 'p_cy', 48)];

  it('counts a reply from the chat reply time', () => {
    const chats = [chat('c1', 'p_ana', { lastInboundAt: at(10) }), chat('c2', 'p_ben'), chat('c3', 'p_cy')];
    const w = weekStats(outbound, chats, people, 4, NOW);
    expect(w).toMatchObject({ sent30: 3, replied30: 1, replyRate: 33 });
  });

  it('counts a reply through the messages when the chat has no reply time, or there is no chat', () => {
    const chats = [chat('c1', 'p_ana'), chat('c2', 'p_ben')];
    // Ana answered after the first message; Cy has no chat at all; Ben's only message came before it
    const replies = new Map([
      ['p_ana', at(5)],
      ['p_cy', at(2)],
      ['p_ben', at(72)],
    ]);
    expect(weekStats(outbound, chats, people, 4, NOW, replies)).toMatchObject({
      replied30: 2,
      replyRate: 67,
    });
    expect(weekStats(outbound, chats, people, 4, NOW)).toMatchObject({ replied30: 0, replyRate: 0 });
  });

  it('counts every first-message kind, as the server writes them', () => {
    const mixed = [
      sent('o1', 'p_ana', 2, 'outreach'),
      sent('o2', 'p_ben', 2, 'first_touch'),
      sent('o3', 'p_cy', 2, 'warm_first_touch'),
      sent('o4', 'p_cy', 2, 'bump'),
    ];
    expect(firstsThisWeek(mixed, NOW)).toHaveLength(3);
    expect(weekStats(mixed, [], people, 350, NOW)).toMatchObject({ sentThisWeek: 3, sent30: 3 });
  });
});

describe('the morning brief on an account', () => {
  async function account(o: { lastInboundAt?: string } = {}) {
    await db.people.bulkPut([
      person('p_ana', 'Ana Reply'),
      person('p_ben', 'Ben Quiet'),
      person('p_dee', 'Dee Intro'),
      person('p_eve', 'Eve Early'),
    ]);
    // first messages to Ana and Ben (LinkedIn, Ana's chat at outreach_sent); an intro asked of Dee, who has no chat;
    // Eve wrote first, the student never wrote to her
    await db.chats.bulkPut([
      chat('c_ana', 'p_ana', o.lastInboundAt ? { lastInboundAt: o.lastInboundAt } : {}),
      chat('c_ben', 'p_ben'),
      chat('c_eve', 'p_eve', { stage: 'identified' }),
    ]);
    await db.outbound.bulkPut([
      sent('o_ana', 'p_ana', 30),
      sent('o_ben', 'p_ben', 30),
      sent('o_ben2', 'p_ben', 29, 'first_touch'),
      sent('o_dee', 'p_dee', 40, 'intro_request'),
    ]);
  }

  it('counts the reply from the chat reply time', async () => {
    await account({ lastInboundAt: at(3) });
    const deck = await morningDeck(user, NOW);
    expect(deck.stats.replies).toBe(1);
    expect(deck.stats.replyRate).toBe(33);
    expect(deck.headline).toBe('Someone wrote back.');
  });

  it('counts replies from the messages alone, as an account holds them, once a person', async () => {
    await account();
    await db.messages.bulkPut([
      // Ana answered on LinkedIn, twice (the server had not set her chat's reply time)
      message('m_ana1', 't_ana', { fromPersonId: 'p_ana', sentAt: at(4) }),
      message('m_ana2', 't_ana', { fromPersonId: 'p_ana', sentAt: at(3) }),
      // Dee answered the intro ask: no chat, but the student wrote to her
      message('m_dee', 't_dee', { fromPersonId: 'p_dee', sentAt: at(2) }),
      // Eve wrote first: not a reply
      message('m_eve', 't_eve', { fromPersonId: 'p_eve', sentAt: at(1) }),
      // an out-of-office from Ben is no answer
      message('m_ben', 't_ben', { fromPersonId: 'p_ben', sentAt: at(1), replyClass: 'out_of_office' }),
    ]);
    const deck = await morningDeck(user, NOW);
    expect(deck.stats.replies).toBe(2);
    // the rate is the Chats strip's (outreachFunnel): people written to first (Ana, Ben, and Dee asked for an intro),
    // and of them who wrote back on any channel (Ana, and Dee answering the intro ask): 2 of 3
    expect(deck.stats.replyRate).toBe(67);
    expect(deck.stats.sentThisWeek).toBe(3);
    expect(await newestRepliesByPerson(USER, new Date(NOW.getTime() - 30 * 24 * HOUR))).toEqual(
      new Map([
        ['p_ana', at(3)],
        ['p_dee', at(2)],
        ['p_eve', at(1)],
      ]),
    );
  });

  it('a reply in a conversation the student wrote in counts, even with no message from Orbit', async () => {
    await db.people.put(person('p_fay', 'Fay Thread'));
    await db.messages.bulkPut([
      message('m_out', 't_fay', { direction: 'outbound', sentAt: at(30) }),
      message('m_in', 't_fay', { fromPersonId: 'p_fay', sentAt: at(2) }),
    ]);
    expect((await morningDeck(user, NOW)).stats.replies).toBe(1);
  });

  it('counts a call with one person they talk to, and a booking, though the server sends no coffee-chat mark', async () => {
    await account();
    await db.people.update('p_ana', { currentTitle: 'Analyst' });
    const event = (id: string, o: Partial<CalendarEvent>): CalendarEvent => ({
      id,
      userId: USER,
      externalEventId: `ext-${id}`,
      title: 'Chat',
      startAt: new Date(NOW.getTime() + 2 * HOUR).toISOString(),
      endAt: new Date(NOW.getTime() + 2.5 * HOUR).toISOString(),
      status: 'confirmed',
      attendees: [],
      attendeePersonIds: [],
      ...o,
    });
    const events = [
      // with Ana, whose chat is live: a coffee chat
      event('e_ana', { attendeePersonIds: ['p_ana'] }),
      // a call Orbit booked
      event('e_ben', { attendeePersonIds: ['p_ben'], chatId: 'c_ben' }),
      // with Dee, who has no chat: a meeting, not a chat
      event('e_dee', { attendeePersonIds: ['p_dee'] }),
      // the browser's own reader said no
      event('e_eve', { attendeePersonIds: ['p_eve'], isCoffeeChat: false }),
    ];
    await db.events.bulkPut(events);
    const chats = await db.chats.toArray();
    expect(events.map((e) => isChatEvent(e, chats))).toEqual([true, true, false, false]);
    expect((await morningDeck(user, NOW)).stats.chatsToday).toBe(2);
  });
});
