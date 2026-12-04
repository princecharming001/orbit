/**
 * "Send a request without a note" with no Orbit account (LinkedIn connected live in this browser): one request with
 * no note from the student's own LinkedIn, the note kept as their draft to send once the person accepts, the card in
 * Warming up with the request on it. No second request while one is out; nothing sends on its own; when they accept,
 * the note is a ready message. The connector is a fake: nothing here reaches LinkedIn.
 */
import type { CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import { DRAFT_ACCEPTED, DRAFT_AFTER_ACCEPT } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { saveFollowUp } from './afterAccept';
import {
  blankRequestWords,
  forgetNoteLimit,
  NOTE_LIMIT_DAYS,
  noteLimitKnown,
  noticeAcceptedRequests,
  rememberNoteLimit,
  sendRequestWithoutNote,
} from './blankRequest';
import { linkedinSendError, requestTrouble } from './linkedinSendWords';
import { approveAndSend } from './send';
import { waitingFrom } from './waiting';

const live = vi.hoisted(() => ({
  sends: [] as { text: string; invite: boolean }[],
  answer: { ok: true } as { ok: true } | { ok: false; error: string; code?: string },
}));
vi.mock('./linkedinLive', async (orig) => {
  const real = await orig<typeof import('./linkedinLive')>();
  return {
    ...real,
    linkedInSendWay: async () => ({ inApp: true }),
    sendLinkedInLive: async (_u: unknown, _p: unknown, text: string, invite: boolean) => {
      live.sends.push({ text, invite });
      return live.answer;
    },
  };
});

const AT = '2026-12-01T12:00:00.000Z';
const NOW = new Date('2026-12-04T15:00:00.000Z');
const NOTE = 'Hi Jane, I read your piece on onboarding and would love to hear how your team started it.';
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
const jane = {
  id: 'p_jane',
  userId: user.id,
  displayName: 'Jane Rhee',
  firstName: 'Jane',
  lastName: 'Rhee',
  nameNormalized: 'jane rhee',
  emails: [],
  linkedinSlug: 'jane-rhee',
  linkedinUrl: 'https://www.linkedin.com/in/jane-rhee',
  relationshipType: 'unknown',
  strength: 0.2,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
} as Person;
const chat = {
  id: 'c_jane',
  userId: user.id,
  personId: jane.id,
  stage: 'identified',
  stageEnteredAt: AT,
  bumpCount: 0,
  createdAt: AT,
  updatedAt: AT,
} as unknown as CoffeeChat;
const note = {
  id: 'o_note',
  userId: user.id,
  personId: jane.id,
  chatId: chat.id,
  channel: 'linkedin',
  kind: 'outreach',
  bodyDraft: NOTE,
  status: 'failed',
  error: 'LinkedIn did not take the note. Free accounts can add a note to only a few requests a month.',
  generatedBy: 'template',
  createdAt: AT,
} as OutboundMessage;

beforeEach(async () => {
  await wipeDatabase();
  await db.users.put(user);
  await db.people.put(jane);
  await db.chats.put(chat);
  await db.outbound.put(note);
  live.sends = [];
  live.answer = { ok: true };
});
afterEach(() => vi.clearAllMocks());

describe('what LinkedIn said, told apart', () => {
  it('the note limit, a request already out, and the weekly limit each read as what they are', () => {
    expect(requestTrouble('linkedin_note_limit')).toBe('note_limit');
    expect(requestTrouble(linkedinSendError('linkedin_note_limit'))).toBe('note_limit');
    expect(requestTrouble('linkedin_already_invited')).toBe('already_invited');
    expect(requestTrouble(linkedinSendError('linkedin_already_invited'))).toBe('already_invited');
    expect(requestTrouble('linkedin_invite_limit')).toBeUndefined();
    expect(requestTrouble('unipile_422')).toBeUndefined();
    expect(requestTrouble(undefined)).toBeUndefined();
    for (const code of ['linkedin_note_limit', 'linkedin_already_invited', 'linkedin_invite_limit'])
      expect(linkedinSendError(code)).not.toMatch(/[—!]|would not take this message/);
  });

  it('the words for the card: short, plain, no dashes or exclamation marks', () => {
    for (const o of ['sent', 'already', 'unconfirmed', 'connected'] as const)
      expect(blankRequestWords('Jane', o)).not.toMatch(/[—!]/);
    expect(blankRequestWords('Jane', 'sent')).toBe('Request sent. Your message waits until Jane accepts.');
  });
});

describe('the note limit, remembered', () => {
  it('for a month after LinkedIn refused a note, then Orbit tries the note again', async () => {
    expect(await noteLimitKnown(user.id, NOW)).toBe(false);
    await rememberNoteLimit(user.id, NOW);
    expect(await noteLimitKnown(user.id, new Date(NOW.getTime() + 86_400_000))).toBe(true);
    expect(await noteLimitKnown(user.id, new Date(NOW.getTime() + NOTE_LIMIT_DAYS * 86_400_000 + 1))).toBe(
      false,
    );
    await forgetNoteLimit(user.id);
    expect(await noteLimitKnown(user.id, NOW)).toBe(false);
  });
});

describe('Send a request without a note (no account)', () => {
  it('sends one request with no note, keeps the note to send after, and puts Jane in Warming up', async () => {
    const r = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(r).toEqual({
      ok: true,
      state: 'waiting',
      text: 'Request sent. Your message waits until Jane accepts.',
    });
    expect(live.sends).toEqual([{ text: '', invite: true }]);
    const kept = await db.outbound.get(note.id);
    expect(kept).toMatchObject({ status: 'draft', error: DRAFT_AFTER_ACCEPT, bodyFinal: NOTE });
    const c = await db.chats.get(chat.id);
    expect(c?.stage).toBe('warming');
    expect(c?.connectionRequestedAt).toBe(NOW.toISOString());
    expect(c?.lastOutboundAt).toBeUndefined();
  });

  it('a second press sends no second request, and a waiting message cannot be sent', async () => {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    const again = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(again).toMatchObject({ ok: true, state: 'waiting' });
    expect(live.sends).toHaveLength(1);
    // Send on the waiting message would be a second request: it is refused with why
    const send = await approveAndSend(user, note.id, NOTE, undefined, NOW);
    expect(send).toMatchObject({
      ok: false,
      error: 'Your request to Jane is still waiting. Send this once they accept.',
    });
    expect(live.sends).toHaveLength(1);
    // and it is not counted as a draft to send today
    const outbound = await db.outbound.toArray();
    const people = new Map([[jane.id, jane]]);
    expect(waitingFrom({ suggestions: [], outbound, people, now: NOW }).count).toBe(0);
  });

  it('LinkedIn says a request is already out: no error, the note waits all the same', async () => {
    live.answer = { ok: false, error: 'already', code: 'already_invited' };
    const r = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(r).toMatchObject({ ok: true, state: 'waiting' });
    expect((await db.outbound.get(note.id))?.error).toBe(DRAFT_AFTER_ACCEPT);
  });

  it('LinkedIn refuses the request too (the weekly limit): nothing changes and the card says why', async () => {
    live.answer = { ok: false, error: 'limit', code: 'invite_limit' };
    const r = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(r).toEqual({
      ok: false,
      error: 'LinkedIn says you have sent too many connection requests for now. Try again in a few days.',
    });
    expect((await db.outbound.get(note.id))?.status).toBe('failed');
    expect((await db.chats.get(chat.id))?.stage).toBe('identified');
  });

  it('already a connection: nothing is sent, the message is ready now', async () => {
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-11-30' });
    const r = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(r).toMatchObject({ ok: true, state: 'ready' });
    expect(live.sends).toEqual([]);
    expect((await db.outbound.get(note.id))?.error).toBe(DRAFT_ACCEPTED);
  });

  it('the follow-up kept for after they accept goes with the note as one message', async () => {
    await saveFollowUp(jane.id, 'Would you have 15 minutes next week?', note.id);
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect((await db.outbound.get(note.id))?.bodyFinal).toBe(
      `${NOTE}\n\nWould you have 15 minutes next week?`,
    );
  });

  it('never for someone who asked not to be contacted', async () => {
    await db.people.update(jane.id, { doNotContact: true });
    const r = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(r.ok).toBe(false);
    expect(live.sends).toEqual([]);
  });
});

describe('when they accept', () => {
  it('the kept note becomes a ready message with one notification; nothing is sent', async () => {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(await noticeAcceptedRequests(user)).toBe(0);
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    expect(await noticeAcceptedRequests(user)).toBe(1);
    expect(await noticeAcceptedRequests(user)).toBe(0);
    expect((await db.outbound.get(note.id))?.error).toBe(DRAFT_ACCEPTED);
    const notes = await db.notifications.where('userId').equals(user.id).toArray();
    expect(notes.map((n) => [n.title, n.body])).toEqual([
      ['Jane accepted your request', 'Your message is ready to send.'],
    ]);
    expect(live.sends).toHaveLength(1);
    // it is a message now, with no note cap, and counted as one to send
    const outbound = await db.outbound.toArray();
    const people = new Map([[jane.id, { ...jane, linkedinConnectedOn: '2026-12-04' }]]);
    expect(waitingFrom({ suggestions: [], outbound, people, now: NOW }).count).toBe(1);
  });
});
