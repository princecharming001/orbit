import { describe, expect, it } from 'vitest';
import {
  answeredOnLinkedin,
  canMessageOnLinkedIn,
  type LinkedInChatFact,
  type LinkedInThreadFact,
  linkedinReach,
} from '../linkedin/reach';

const second = { linkedinUrl: 'https://www.linkedin.com/in/robert-b', linkedinSlug: 'robert-b' };
const first = { ...second, linkedinConnectedOn: '2026-03-02' };
const thread = (over: Partial<LinkedInThreadFact>): LinkedInThreadFact => ({
  chatId: 'chat-1',
  inbound: 0,
  outbound: 0,
  lastAt: '2026-10-02T15:00:00.000Z',
  ...over,
});
const chat = (over: Partial<LinkedInChatFact>): LinkedInChatFact => ({ stage: 'identified', ...over });

describe('linkedinReach: who the student can write to on LinkedIn', () => {
  it('a 1st degree connection gets a message', () => {
    expect(linkedinReach(first)).toEqual({ move: 'message', messageable: true, why: 'connected' });
    expect(canMessageOnLinkedIn(first)).toBe(true);
  });

  it('a 1st degree connection with a chat on file gets the message in that chat', () => {
    expect(linkedinReach(first, { threads: [thread({ inbound: 1, outbound: 1 })] }).chatId).toBe('chat-1');
  });

  it('a 2nd degree person with a two-way conversation is written to like a connection, in that conversation', () => {
    const r = linkedinReach(second, { threads: [thread({ inbound: 2, outbound: 3, longestOutbound: 900 })] });
    expect(r).toEqual({ move: 'message', messageable: true, why: 'they_wrote', chatId: 'chat-1' });
  });

  it('one message from them is enough, whatever the student wrote', () => {
    expect(canMessageOnLinkedIn(second, { threads: [thread({ inbound: 1 })] })).toBe(true);
    // an InMail they sent: the student can answer it
    expect(canMessageOnLinkedIn(second, { threads: [thread({ inbound: 1, contentType: 'inmail' })] })).toBe(
      true,
    );
  });

  it("a 2nd degree person with only the student's own real message in a conversation is messageable", () => {
    // one message longer than a note can be
    expect(linkedinReach(second, { threads: [thread({ outbound: 1, longestOutbound: 640 })] })).toEqual({
      move: 'message',
      messageable: true,
      why: 'you_wrote',
      chatId: 'chat-1',
    });
    // two short ones: a note is only ever one
    expect(canMessageOnLinkedIn(second, { threads: [thread({ outbound: 2, longestOutbound: 80 })] })).toBe(
      true,
    );
  });

  it('a bare connection note with no answer is not a conversation: the move is still to connect', () => {
    const note = thread({ outbound: 1, longestOutbound: 240 });
    // the chat is still named: should LinkedIn take a message there after all, that is where it goes
    expect(linkedinReach(second, { threads: [note] })).toEqual({
      move: 'connect',
      messageable: false,
      chatId: 'chat-1',
    });
    // exactly at the note limit is still a note
    expect(canMessageOnLinkedIn(second, { threads: [thread({ outbound: 1, longestOutbound: 300 })] })).toBe(
      false,
    );
    // the note Orbit sent as a request, still waiting: wait, never a second request
    expect(
      linkedinReach(second, {
        threads: [note],
        chats: [chat({ stage: 'identified', connectionRequestedAt: '2026-10-01T10:00:00.000Z' })],
      }),
    ).toEqual({ move: 'wait', messageable: false, chatId: 'chat-1' });
  });

  it('an InMail nobody answered takes no second message', () => {
    expect(
      canMessageOnLinkedIn(second, {
        threads: [thread({ outbound: 1, longestOutbound: 900, contentType: 'inmail' })],
      }),
    ).toBe(false);
  });

  it('ads, LinkedIn offers and group chats are never a conversation with them', () => {
    expect(
      canMessageOnLinkedIn(second, { threads: [thread({ inbound: 3, contentType: 'sponsored' })] }),
    ).toBe(false);
    expect(
      canMessageOnLinkedIn(second, { threads: [thread({ inbound: 3, contentType: 'linkedin_offer' })] }),
    ).toBe(false);
    expect(
      canMessageOnLinkedIn(second, { threads: [thread({ inbound: 3, outbound: 3, group: true })] }),
    ).toBe(false);
  });

  it('an empty thread does not make them messageable', () => {
    expect(linkedinReach(second, { threads: [thread({})] }).move).toBe('connect');
    // a chat Orbit holds for someone with no profile on file is still a way to reach them
    expect(linkedinReach({}, { threads: [thread({})] }).move).toBe('connect');
  });

  it('no LinkedIn at all: nothing to do there', () => {
    expect(linkedinReach({})).toEqual({ move: 'none', messageable: false });
    expect(linkedinReach({}, { threads: [], chats: [] }).move).toBe('none');
  });

  it('a conversation on another channel only says nothing about LinkedIn', () => {
    // they answered by email: the chat started on email, so LinkedIn still needs a request
    const email = chat({
      stage: 'replied',
      outreachChannel: 'gmail',
      lastInboundAt: '2026-10-03T10:00:00.000Z',
    });
    expect(linkedinReach(second, { chats: [email] })).toEqual({ move: 'connect', messageable: false });
    // and with no LinkedIn profile either, there is no LinkedIn move
    expect(linkedinReach({}, { chats: [email] }).move).toBe('none');
  });

  it('a chat that started on LinkedIn and was answered means they accepted', () => {
    const answered = chat({ stage: 'replied', outreachChannel: 'linkedin' });
    expect(linkedinReach(second, { chats: [answered] })).toEqual({
      move: 'message',
      messageable: true,
      why: 'answered',
    });
    expect(
      answeredOnLinkedin(chat({ stage: 'archived', outreachChannel: 'linkedin', completedAt: 'x' })),
    ).toBe(true);
    expect(answeredOnLinkedin(chat({ stage: 'outreach_sent', outreachChannel: 'linkedin' }))).toBe(false);
  });

  it("the student's request is waiting: wait, whoever says so", () => {
    expect(linkedinReach(second, { requestOut: true })).toEqual({ move: 'wait', messageable: false });
    const asked = chat({ stage: 'identified', connectionRequestedAt: '2026-10-01T10:00:00.000Z' });
    expect(linkedinReach(second, { chats: [asked] }).move).toBe('wait');
    // an archived chat's old request is not waiting any more
    expect(
      linkedinReach(second, { chats: [{ ...asked, archivedAt: '2026-11-01T10:00:00.000Z' }] }).move,
    ).toBe('connect');
    // they wrote back without accepting: the conversation wins over the waiting request
    expect(
      linkedinReach(second, { requestOut: true, threads: [thread({ inbound: 1, outbound: 1 })] }).move,
    ).toBe('message');
  });

  it('their request is waiting: accept it, never send one back', () => {
    expect(linkedinReach(second, { requestIn: true })).toEqual({ move: 'accept', messageable: false });
    expect(linkedinReach(second, { requestIn: true, requestOut: true }).move).toBe('accept');
    expect(linkedinReach(first, { requestIn: true }).move).toBe('message');
  });

  it('the message goes into the latest conversation Orbit has an id for', () => {
    const r = linkedinReach(second, {
      threads: [
        thread({ chatId: 'old', inbound: 1, lastAt: '2025-01-01T00:00:00.000Z' }),
        thread({ chatId: 'new', inbound: 1, outbound: 2, lastAt: '2026-10-02T00:00:00.000Z' }),
        thread({ chatId: 'group', inbound: 9, group: true, lastAt: '2026-11-02T00:00:00.000Z' }),
        thread({ chatId: undefined, inbound: 1, lastAt: '2026-12-01T00:00:00.000Z' }),
      ],
    });
    expect(r.chatId).toBe('new');
    // a connection with a group chat and an ad on file: neither is where a message to them goes
    expect(
      linkedinReach(first, {
        threads: [
          thread({ chatId: 'group', inbound: 2, group: true }),
          thread({ chatId: 'ad', inbound: 1, contentType: 'sponsored' }),
        ],
      }).chatId,
    ).toBeUndefined();
  });

  it('with nothing known the answer is the careful one: a request', () => {
    expect(linkedinReach(second)).toEqual({ move: 'connect', messageable: false });
    expect(linkedinReach(undefined).move).toBe('connect');
  });
});
