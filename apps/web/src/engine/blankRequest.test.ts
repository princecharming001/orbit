/**
 * "Send a request without a note" with no Orbit account (LinkedIn connected live in this browser): one request with
 * no note from the student's own LinkedIn, the note kept as their draft to send once the person accepts, the card in
 * Warming up with the request on it. No second request while one is out. The tap approves the kept words for after
 * the accept: when they accept while the app is watching, the note goes on its own 5 to 15 minutes later (queued and
 * checked again at its time); otherwise it is a ready message. The connector is a fake: nothing here reaches LinkedIn.
 */
import type { CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import {
  AFTER_ACCEPT_JITTER_MS,
  AFTER_ACCEPT_MIN_DELAY_MS,
  afterAcceptHash,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  SEND_CAPS,
} from '@orbit/core';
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
import { takeOffPipeline } from './pipelineRemove';
import { cancelSend } from './queue';
import { AFTER_ACCEPT_MISSED_MS, approveAndSend, sendDueQueued } from './send';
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
    linkedInSendActive: async () => true,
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
    expect(blankRequestWords('Jane', 'sent')).toBe(
      'Request sent to Jane. Your message goes out soon after they accept.',
    );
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
  it('sends one request with no note, keeps the note to send after, and leaves Jane in To contact', async () => {
    const r = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(r).toEqual({
      ok: true,
      state: 'waiting',
      text: 'Request sent to Jane. Your message goes out soon after they accept.',
    });
    expect(live.sends).toEqual([{ text: '', invite: true }]);
    const kept = await db.outbound.get(note.id);
    expect(kept).toMatchObject({ status: 'draft', error: DRAFT_AFTER_ACCEPT, bodyFinal: NOTE });
    const c = await db.chats.get(chat.id);
    expect(c?.stage).toBe('identified');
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

  it('holds to Orbit’s own limit of requests a day, since no server counts them here', async () => {
    for (let i = 0; i < SEND_CAPS.linkedinInvitesPerDay; i++)
      await db.chats.add({
        ...chat,
        id: `c_other_${i}`,
        personId: `p_${i}`,
        connectionRequestedAt: NOW.toISOString(),
      });
    expect(await sendRequestWithoutNote(user, note.id, NOTE, NOW)).toMatchObject({
      ok: false,
      code: 'daily_limit',
    });
    expect(live.sends).toEqual([]);
  });

  it('LinkedIn refuses the request too (the weekly limit): nothing changes and the card says why', async () => {
    live.answer = { ok: false, error: 'limit', code: 'invite_limit' };
    const r = await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(r).toEqual({
      ok: false,
      error: 'LinkedIn says you have sent too many connection requests for now. Try again in a few days.',
      code: 'linkedin_limit',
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
  const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

  it('the app was watching: the kept note goes on its own 5 to 15 minutes after, queued, with one notification', async () => {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    // a look ten minutes later finds no accept yet; the next one, ten minutes after, does
    expect(await noticeAcceptedRequests(user, later(10))).toBe(0);
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    expect(await noticeAcceptedRequests(user, later(20))).toBe(1);
    expect(await noticeAcceptedRequests(user, later(21))).toBe(0);
    const o = (await db.outbound.get(note.id))!;
    expect(o).toMatchObject({ status: 'queued', autopilot: true, acceptedAt: later(20).toISOString() });
    const wait = Date.parse(o.sendAt!) - later(20).getTime();
    expect(wait).toBeGreaterThanOrEqual(AFTER_ACCEPT_MIN_DELAY_MS);
    expect(wait).toBeLessThan(AFTER_ACCEPT_MIN_DELAY_MS + AFTER_ACCEPT_JITTER_MS);
    const notes = await db.notifications.where('userId').equals(user.id).toArray();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe('Jane accepted your request');
    expect(notes[0]!.body).toMatch(
      /^Your follow up sends about \d{1,2}:\d\d [ap]m\. Cancel it in Drafts, Scheduled\.$/,
    );
    // nothing went yet: the one request only
    expect(live.sends).toHaveLength(1);
  });

  it('the app was closed when they accepted: no late surprise send, a ready message that asks', async () => {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(await noticeAcceptedRequests(user, later(10))).toBe(0);
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    // the next look is three hours on: the app was closed in between
    expect(await noticeAcceptedRequests(user, later(190))).toBe(1);
    expect(await db.outbound.get(note.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    const notes = await db.notifications.where('userId').equals(user.id).toArray();
    expect(notes.map((n) => [n.title, n.body])).toEqual([
      ['Jane accepted. Send it now?', 'Your follow up is ready in Drafts.'],
    ]);
  });

  it('words changed after the press: a ready message for a tap; nothing is sent', async () => {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    await db.outbound.update(note.id, { bodyFinal: `${NOTE} Thanks.` });
    expect(await noticeAcceptedRequests(user, later(10))).toBe(0);
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    expect(await noticeAcceptedRequests(user, later(20))).toBe(1);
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

  it('Jane was taken off the pipeline before she accepted: nothing goes on its own, it is a ready draft', async () => {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(await noticeAcceptedRequests(user, later(10))).toBe(0);
    const removed = await takeOffPipeline(user, chat.id, later(12));
    // the removal says the kept follow-up is held
    expect(removed).toMatchObject({ ok: true, held: 1 });
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    expect(await noticeAcceptedRequests(user, later(20))).toBe(1);
    expect(await db.outbound.get(note.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    expect(live.sends).toHaveLength(1);
  });

  it('Jane wrote first after accepting: it stays a draft', async () => {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    expect(await noticeAcceptedRequests(user, later(10))).toBe(0);
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    await db.chats.update(chat.id, { lastInboundAt: later(15).toISOString() });
    expect(await noticeAcceptedRequests(user, later(20))).toBe(1);
    expect(await db.outbound.get(note.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
  });
});

/** Without an account, the follow-up's time after the accept, in this browser's outbox while the app is open. */
describe('at its time after the accept (no account)', () => {
  const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
  /** the request went, the app looked 10 minutes on, and Jane's accept was seen 20 minutes on: queued */
  async function queued() {
    await sendRequestWithoutNote(user, note.id, NOTE, NOW);
    await noticeAcceptedRequests(user, later(10));
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    await noticeAcceptedRequests(user, later(20));
    const o = (await db.outbound.get(note.id))!;
    expect(o.status).toBe('queued');
    return new Date(o.sendAt!);
  }

  it('goes at its time through the normal send, and not a moment before', async () => {
    const at = await queued();
    expect(await sendDueQueued(user, new Date(at.getTime() - 30_000))).toEqual([]);
    expect(live.sends).toHaveLength(1);
    const r = await sendDueQueued(user, new Date(at.getTime() + 1000));
    expect(r).toEqual([{ id: note.id, ok: true }]);
    expect(live.sends).toHaveLength(2);
    expect(live.sends[1]).toEqual({ text: NOTE, invite: false });
    expect(await db.outbound.get(note.id)).toMatchObject({ status: 'sent' });
  });

  it('found long after its time (the app was closed): a ready message that asks, not a late send', async () => {
    const at = await queued();
    await sendDueQueued(user, new Date(at.getTime() + AFTER_ACCEPT_MISSED_MS + 60_000));
    expect(live.sends).toHaveLength(1);
    expect(await db.outbound.get(note.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    const asks = (await db.notifications.where('userId').equals(user.id).toArray()).filter(
      (n) => n.title === 'Jane accepted. Send it now?',
    );
    expect(asks).toHaveLength(1);
  });

  it('Jane wrote between the accept and its time: a ready message, nothing sent', async () => {
    const at = await queued();
    await db.chats.update(chat.id, { lastInboundAt: later(22).toISOString() });
    await sendDueQueued(user, new Date(at.getTime() + 1000));
    expect(live.sends).toHaveLength(1);
    expect(await db.outbound.get(note.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
  });

  it('do-not-contact since: a ready message, nothing sent', async () => {
    const at = await queued();
    await db.people.update(jane.id, { doNotContact: true });
    await sendDueQueued(user, new Date(at.getTime() + 1000));
    expect(live.sends).toHaveLength(1);
    expect((await db.outbound.get(note.id))?.status).toBe('draft');
  });

  it('Cancel in Scheduled: a ready message again, and nothing goes at its time', async () => {
    const at = await queued();
    const o = (await db.outbound.get(note.id))!;
    expect(await cancelSend(user, o)).toBe(true);
    expect(await db.outbound.get(note.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    await sendDueQueued(user, new Date(at.getTime() + 1000));
    expect(live.sends).toHaveLength(1);
  });

  it('a tap within 5 minutes of the accept waits until 5 minutes after it, and says when', async () => {
    await db.people.update(jane.id, { linkedinConnectedOn: '2026-12-04' });
    await db.outbound.update(note.id, {
      status: 'draft',
      error: DRAFT_ACCEPTED,
      acceptedAt: later(20).toISOString(),
    });
    const r = await approveAndSend(user, note.id, NOTE, undefined, later(22));
    // 10:20 am in New York was the accept: it goes at 10:25 am
    expect(r).toMatchObject({
      ok: true,
      status: 'queued',
      sendAt: later(25).toISOString(),
      afterAccept: 'Sends at 10:25 am, 5 minutes after Jane accepted',
    });
    expect(live.sends).toHaveLength(0);
    await sendDueQueued(user, later(24));
    expect(live.sends).toHaveLength(0);
    await sendDueQueued(user, new Date(later(25).getTime() + 1000));
    expect(live.sends).toEqual([{ text: NOTE, invite: false }]);
  });

  it('the note sent as a request approves the follow-up kept with it, to wait for the accept', async () => {
    const FOLLOW = 'Thanks for connecting, Jane. Could I ask how your team started onboarding?';
    await db.outbound.update(note.id, { status: 'draft', error: undefined });
    await saveFollowUp(jane.id, FOLLOW, note.id);
    const r = await approveAndSend(user, note.id, NOTE, undefined, NOW, { undoWindowMs: 0 });
    expect(r.ok).toBe(true);
    expect(live.sends).toEqual([{ text: NOTE, invite: true }]);
    const waiting = (await db.outbound.where('personId').equals(jane.id).toArray()).find(
      (o) => o.error === DRAFT_AFTER_ACCEPT,
    )!;
    expect(waiting).toMatchObject({ status: 'draft', channel: 'linkedin', bodyDraft: FOLLOW });
    expect(waiting.afterAccept?.hash).toBe(afterAcceptHash(FOLLOW));
    expect(await db.kv.get(`afteraccept:${jane.id}`)).toBeUndefined();
  });
});
