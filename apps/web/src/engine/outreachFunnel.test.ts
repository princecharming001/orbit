/**
 * The Chats page's three numbers ("Written to", "Replied", "Calls booked", the last 30 days) against what an account's
 * browser holds. The owner wrote to six people and got a reply on LinkedIn, and Replied read 0: the reply was to an
 * intro asked of a friend, which has no chat, and the strip counted a reply only from a chat's lastInboundAt. A reply
 * now counts when the person wrote back on any channel after the first message in the window.
 */
import type { CalendarEvent, CoffeeChat, EmailMessage, OutboundMessage } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { FUNNEL_NOTE, outreachFunnel } from './callsWeek';

const NOW = new Date('2026-12-02T09:00:00Z');
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
const USER = 'u_funnel';

function sent(
  id: string,
  personId: string,
  hoursAgo: number,
  o: Partial<OutboundMessage> = {},
): OutboundMessage {
  return {
    id,
    userId: USER,
    personId,
    channel: 'linkedin',
    kind: 'outreach',
    bodyDraft: 'Hi, would you have 15 minutes?',
    status: 'sent',
    sentAt: at(hoursAgo),
    generatedBy: 'llm',
    createdAt: at(hoursAgo + 1),
    ...o,
  } as OutboundMessage;
}

function chat(id: string, personId: string, o: Partial<CoffeeChat> = {}): CoffeeChat {
  return {
    id,
    userId: USER,
    personId,
    stage: 'outreach_sent',
    stageEnteredAt: at(24 * 9),
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: at(24 * 10),
    updatedAt: at(24 * 9),
    ...o,
  };
}

/** A message as an account's pull writes it: the server's timestamp format, direction inbound/outbound. */
function message(id: string, o: Partial<EmailMessage>): EmailMessage {
  return {
    id,
    userId: USER,
    threadId: 't_li',
    externalMessageId: `ext-${id}`,
    channel: 'linkedin',
    direction: 'inbound',
    fromEmail: '',
    toEmails: [],
    ccEmails: [],
    sentAt: at(1),
    bodyText: 'Happy to help.',
    headers: {},
    isAutomated: false,
    ...o,
  };
}

beforeEach(async () => {
  await wipeDatabase();
});

describe('outreachFunnel', () => {
  it('counts a LinkedIn reply to an intro request, which has no chat (the owner’s "Replied 0")', async () => {
    // as on the live account: two emails and three LinkedIn notes with chats or not, and one intro asked of a
    // friend on LinkedIn with no chat, who wrote back twice in the same conversation
    await db.outbound.bulkPut([
      sent('o1', 'p1', 24 * 9, { channel: 'gmail', chatId: 'c1' }),
      sent('o2', 'p2', 24 * 8, { channel: 'gmail', chatId: 'c2' }),
      sent('o3', 'p3', 24 * 7, { chatId: 'c3' }),
      sent('o4', 'p4', 24 * 6, { chatId: 'c4' }),
      sent('o5', 'p5', 24 * 5),
      sent('o6', 'p6', 24 * 4, { kind: 'intro_request' }),
    ]);
    await db.chats.bulkPut([chat('c1', 'p1'), chat('c2', 'p2'), chat('c3', 'p3'), chat('c4', 'p4')]);
    await db.messages.bulkPut([
      message('m_out', { direction: 'outbound', sentAt: at(24 * 4) }),
      message('m1', { fromPersonId: 'p6', sentAt: at(24 * 3) }),
      message('m2', { fromPersonId: 'p6', sentAt: at(24 * 2) }),
    ]);
    expect(await outreachFunnel(USER, NOW)).toEqual({ wrote: 6, replied: 1, booked: 0 });
  });

  it('a reply is a message from them after the first message, on any channel, and not an automated one', async () => {
    await db.outbound.bulkPut([
      sent('o1', 'p_email', 48, { channel: 'gmail' }),
      sent('o2', 'p_before', 48),
      sent('o3', 'p_auto', 48, { channel: 'gmail' }),
      sent('o4', 'p_ooo', 48, { channel: 'gmail' }),
      sent('o5', 'p_other', 48),
    ]);
    await db.messages.bulkPut([
      // the server writes "+00:00", not "Z": compared as instants
      message('m1', { fromPersonId: 'p_email', channel: undefined, sentAt: '2026-12-01T20:00:00+00:00' }),
      message('m2', { fromPersonId: 'p_before', sentAt: at(72) }),
      message('m3', { fromPersonId: 'p_auto', isAutomated: true, sentAt: at(5) }),
      message('m4', { fromPersonId: 'p_ooo', replyClass: 'out_of_office', sentAt: at(5) }),
      message('m5', { fromPersonId: 'p_other', userId: 'someone_else', sentAt: at(5) }),
    ]);
    expect(await outreachFunnel(USER, NOW)).toEqual({ wrote: 5, replied: 1, booked: 0 });
  });

  it('a reply is also the chat’s reply time, or the chat moving on to replied or later, after the first message', async () => {
    await db.outbound.bulkPut([
      sent('o1', 'p_time', 48, { kind: 'first_touch' }),
      sent('o2', 'p_stage', 48, { kind: 'warm_first_touch' }),
      sent('o3', 'p_old', 48, { kind: 'bump' }),
      sent('o4', 'p_draft', 48, { status: 'draft', sentAt: undefined }),
      sent('o5', 'p_long_ago', 24 * 40),
    ]);
    await db.chats.bulkPut([
      chat('c1', 'p_time', { lastInboundAt: at(10) }),
      chat('c2', 'p_stage', { stage: 'replied', stageEnteredAt: at(10) }),
      // replied long before this bump: not a reply to it
      chat('c3', 'p_old', { stage: 'replied', stageEnteredAt: at(24 * 20), lastInboundAt: at(24 * 20) }),
    ]);
    expect(await outreachFunnel(USER, NOW)).toEqual({ wrote: 3, replied: 2, booked: 0 });
  });

  it('a call booked after the first message is booked and replied, so booked is never more than replied', async () => {
    await db.outbound.bulkPut([sent('o1', 'p_call', 48), sent('o2', 'p_quiet', 48)]);
    await db.events.put({
      id: 'ev1',
      userId: USER,
      externalEventId: 'g1',
      title: 'Coffee chat',
      startAt: at(-48),
      endAt: at(-47.5),
      status: 'confirmed',
      attendees: [],
      attendeePersonIds: ['p_call'],
      inviteSentAt: at(20),
      isCoffeeChat: true,
    } as CalendarEvent);
    expect(await outreachFunnel(USER, NOW)).toEqual({ wrote: 2, replied: 1, booked: 1 });
  });

  it('PL-4: a reply on a chat with no first message of ours is not in the strip, and the note says what is counted', async () => {
    // one message sent through Orbit with no reply; a chat on the board that replied to a message sent elsewhere
    await db.outbound.bulkPut([sent('o1', 'p_orbit', 48)]);
    await db.chats.put({
      id: 'c_elsewhere',
      userId: USER,
      personId: 'p_elsewhere',
      stage: 'replied',
      stageEnteredAt: at(30),
      lastInboundAt: at(30),
      source: 'detected',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: at(300),
      updatedAt: at(30),
    } as CoffeeChat);
    expect(await outreachFunnel(USER, NOW)).toEqual({ wrote: 1, replied: 0, booked: 0 });
    expect(FUNNEL_NOTE).toMatch(/people you wrote first to/);
    expect(FUNNEL_NOTE).not.toMatch(/—|!/);
  });

  it('V-4: a first message seen in the mail app or LinkedIn counts, so replies are never "nobody written to"', async () => {
    // Caleb and Hannah answered a first message sent outside Orbit (the chat holds its time); Omar has not; Ana wrote
    // first long ago
    await db.chats.bulkPut([
      chat('c1', 'caleb', {
        firstOutreachAt: at(24 * 10),
        stage: 'replied',
        stageEnteredAt: at(24 * 8),
        lastInboundAt: at(24 * 8),
      }),
      chat('c2', 'hannah', { firstOutreachAt: at(24 * 6), lastInboundAt: at(24 * 5) }),
      chat('c3', 'omar', { firstOutreachAt: at(24 * 3) }),
      chat('c4', 'ana', { firstOutreachAt: at(24 * 60), lastInboundAt: at(24 * 59) }),
    ]);
    const { outreachFunnelWho } = await import('./callsWeek');
    const f = await outreachFunnelWho(USER, NOW);
    expect(f.wrote).toBe(3);
    expect(f.replied).toBe(2);
    expect(f.repliedIds.sort()).toEqual(['caleb', 'hannah']);
    expect(f.wroteIds.sort()).toEqual(['caleb', 'hannah', 'omar']);
    // the counts alone are the same numbers, for Home and the Chats strip
    expect(await outreachFunnel(USER, NOW)).toEqual({ wrote: 3, replied: 2, booked: 0 });
  });

  it('V-4: a person written to through Orbit and seen in the mail is one person, counted from the earlier message', async () => {
    await db.outbound.bulkPut([sent('o1', 'p1', 24 * 2, { channel: 'gmail' })]);
    await db.chats.bulkPut([chat('c1', 'p1', { firstOutreachAt: at(24 * 5), lastInboundAt: at(24 * 4) })]);
    const f = await outreachFunnel(USER, NOW);
    // the reply came after the earlier first message
    expect(f).toEqual({ wrote: 1, replied: 1, booked: 0 });
  });
});
