import { DRAFT_AFTER_ACCEPT, OVER_CAPS, type Person, SEND_CAPS } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BatchRow, db, wipeDatabase } from '../db/schema';
import { demoSend, setConnectorsMockForTests } from '../integrations/connectorsMock';
import { addChat, addDraft, addPeople, makeBatch, student } from '../test/outreachWorld';
import { invitesRoom } from './invitesRoom';
import { NOTE_LIMIT_TEXT } from './linkedinSendWords';
import {
  defaultSendPick,
  outreachRoom,
  outreachStatus,
  outreachSummary,
  overSafe,
  type Standing,
  sendOutreach,
  summarize,
} from './outreachSend';

const live = vi.hoisted(() => ({
  sends: [] as { id: string; text: string; invite: boolean }[],
  answer: undefined as undefined | ((text: string, invite: boolean) => object | undefined),
}));
vi.mock('./linkedinLive', async (orig) => ({
  ...(await orig<typeof import('./linkedinLive')>()),
  linkedInSendWay: async () => ({ inApp: true }),
  linkedInSendActive: async () => true,
  sendLinkedInLive: async (_u: unknown, p: { id: string }, text: string, invite: boolean) => {
    live.sends.push({ id: p.id, text, invite });
    return live.answer?.(text, invite) ?? { ok: true, invited: invite };
  },
}));

const names = (n: number, tag = 'P') => Array.from({ length: n }, (_, i) => `${tag}${i} Person`);
const ids = (people: Person[]) => people.map((p) => p.id);
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const connected = { linkedinConnectedOn: '2025-01-01' };

beforeEach(async () => {
  await wipeDatabase();
  setConnectorsMockForTests(true);
  demoSend.direct = true;
  live.sends = [];
  live.answer = undefined;
  await db.users.put(student);
});
afterEach(() => {
  setConnectorsMockForTests(undefined);
  demoSend.direct = false;
});

/** A batch where everyone has a message ready. */
async function ready(
  channel: 'email' | 'linkedin',
  groups: Parameters<typeof makeBatch>[1],
  over: Parameters<typeof makeBatch>[2] = {},
): Promise<BatchRow> {
  const b = await makeBatch(channel, groups, over);
  for (const p of b.personIds) await addDraft(b, p);
  return (await db.batches.get(b.id))!;
}

describe('email', () => {
  it('picks in group order up to today’s room, and says how many are over', async () => {
    const a = await addPeople(names(10, 'A'));
    const z = await addPeople(names(10, 'B'));
    const b = await ready('email', [
      { name: 'Z', people: z },
      { name: 'A', people: a },
    ]);
    const pick = await defaultSendPick(b.id);
    expect(pick).toEqual([...ids(z), ...ids(a).slice(0, SEND_CAPS.gmailPerDay - 10)]);
    expect(await overSafe(b.id, pick)).toEqual({ email: 0, message: 0, request: 0 });
    expect(await overSafe(b.id, b.personIds)).toEqual({ email: 5, message: 0, request: 0 });
  });

  it('sends to exactly who was picked, never on LinkedIn, and keeps the rest as drafts', async () => {
    const people = await addPeople(names(4));
    const b = await ready('email', [{ name: 'A', people }]);
    const r = await sendOutreach(b.id, { personIds: [people[2]!.id, people[0]!.id] });
    expect(r).toEqual({ sent: [people[0]!.id, people[2]!.id], requested: [], failed: [], left: [] });
    expect(live.sends).toEqual([]);
    expect(await outreachSummary(b.id)).toEqual({
      replied: [],
      waiting: [people[0]!.id, people[2]!.id],
      notAccepted: [],
      notSent: [people[1]!.id, people[3]!.id],
    });
  });

  it('stops at the safe amount, takes the next people another day, and goes past it only when told', async () => {
    const people = await addPeople(names(20));
    const b = await ready('email', [{ name: 'A', people }]);
    const first = await sendOutreach(b.id, { personIds: b.personIds });
    expect(first.sent).toEqual(ids(people).slice(0, 15));
    expect(first.left).toEqual(ids(people).slice(15));
    expect(await defaultSendPick(b.id)).toEqual([]);
    expect(await overSafe(b.id, first.left)).toMatchObject({ email: 5 });
    const tomorrow = new Date(Date.now() + 26 * 3_600_000);
    expect(await defaultSendPick(b.id, tomorrow)).toEqual(ids(people).slice(15));
    const past = await sendOutreach(b.id, { personIds: first.left, pastSafe: true });
    expect(past.sent).toEqual(ids(people).slice(15));
    expect(await outreachRoom(student.id, 'email', new Date(), { pastSafe: true })).toMatchObject({
      email: OVER_CAPS.gmailPerDay - 20,
    });
  });

  it('keeps every other check past the safe amount', async () => {
    const people = await addPeople(names(3));
    const b = await ready('email', [{ name: 'A', people }]);
    await db.people.update(people[0]!.id, { doNotContact: true });
    await addChat(people[1]!.id, { stage: 'replied', lastInboundAt: hoursAgo(1) });
    const r = await sendOutreach(b.id, { personIds: b.personIds, pastSafe: true });
    expect(r.sent).toEqual([people[2]!.id]);
    expect(r.failed.map((f) => f.personId)).toEqual([people[0]!.id, people[1]!.id]);
  });

  it('stops when the student says so', async () => {
    const people = await addPeople(names(3));
    const b = await ready('email', [{ name: 'A', people }]);
    const stop = new AbortController();
    const r = await sendOutreach(b.id, {
      personIds: b.personIds,
      signal: stop.signal,
      onProgress: () => stop.abort(),
    });
    expect(r).toMatchObject({ stopped: true, sent: [people[0]!.id], left: ids(people).slice(1) });
  });

  it('leaves out a message that still has a gap or no address', async () => {
    const people = await addPeople(names(3));
    const b = await makeBatch('email', [{ name: 'A', people }]);
    await addDraft(b, people[0]!.id, { bodyFinal: 'Hi {company}' });
    await addDraft(b, people[1]!.id);
    await db.people.update(people[1]!.id, { primaryEmail: undefined, emails: [] });
    expect(await defaultSendPick(b.id)).toEqual([]);
    expect((await outreachStatus(b.id))!.total).toMatchObject({
      total: 3,
      needs_line: 1,
      needs_address: 1,
      to_write: 1,
    });
  });
});

describe('LinkedIn', () => {
  it('messages connections and sends everyone else a request, each on its own amount', async () => {
    const known = await addPeople(names(12, 'K'), connected);
    const fresh = await addPeople(names(17, 'N'));
    const b = await ready('linkedin', [
      { name: 'Connected', people: known },
      { name: 'Not connected', people: fresh },
    ]);
    const pick = await defaultSendPick(b.id);
    expect(pick).toEqual([...ids(known).slice(0, 10), ...ids(fresh).slice(0, 15)]);
    expect(await overSafe(b.id, b.personIds)).toEqual({ email: 0, message: 2, request: 2 });
    const r = await sendOutreach(b.id, { personIds: b.personIds });
    expect(r.sent).toEqual(ids(known).slice(0, 10));
    expect(r.requested).toEqual(ids(fresh).slice(0, 15));
    expect(r.left).toHaveLength(4);
    // a request goes with no words in it
    expect(live.sends.filter((s) => s.invite).every((s) => s.text === '')).toBe(true);
    expect((await outreachStatus(b.id))!.groups['g_Not connected']).toMatchObject({
      requested: 15,
      ready: 2,
    });
    expect((await outreachSummary(b.id))!.notAccepted).toEqual(ids(fresh).slice(0, 15));
    expect((await invitesRoom(student.id)).room).toBe(0);
    // the next day takes the next people, never the ones whose request is out
    expect(await defaultSendPick(b.id, new Date(Date.now() + 26 * 3_600_000))).toEqual([
      ...ids(known).slice(10),
      ...ids(fresh).slice(15),
    ]);
  });

  it('puts someone who accepted first, and counts their message as a message', async () => {
    const people = await addPeople(names(3));
    const b = await ready('linkedin', [{ name: 'A', people }]);
    await sendOutreach(b.id, { personIds: [people[2]!.id] });
    await db.people.update(people[2]!.id, connected);
    expect((await outreachStatus(b.id))!.total).toMatchObject({ accepted: 1, ready: 2 });
    expect((await defaultSendPick(b.id))[0]).toBe(people[2]!.id);
    expect((await outreachSummary(b.id))!.notSent).toContain(people[2]!.id);
  });

  it('waits between sends, and stops cleanly at LinkedIn’s own limit', async () => {
    const people = await addPeople(names(4));
    const b = await ready('linkedin', [{ name: 'A', people }]);
    const gaps: string[] = [];
    live.answer = () =>
      live.sends.length > 2 ? { ok: false, error: 'too many', code: 'invite_limit' } : undefined;
    const r = await sendOutreach(b.id, {
      personIds: b.personIds,
      gap: (kind) => {
        gaps.push(kind);
        return 0;
      },
    });
    expect(r).toMatchObject({ requested: ids(people).slice(0, 2), left: ids(people).slice(2), failed: [] });
    expect(r.limitText).toBeTruthy();
    expect(live.sends).toHaveLength(3);
    expect(gaps).toEqual(['request', 'request']);
  });

  it('sends the rest without a note once LinkedIn takes no more notes', async () => {
    const people = await addPeople(names(2));
    const b = await ready('linkedin', [{ name: 'A', people }], { withNote: true });
    live.answer = (text) => (text ? { ok: false, error: NOTE_LIMIT_TEXT, code: 'note_limit' } : undefined);
    const r = await sendOutreach(b.id, { personIds: b.personIds });
    expect(r.requested).toEqual(ids(people));
    expect(live.sends.map((s) => !!s.text)).toEqual([true, false, false]);
    const kept = await db.outbound.bulkGet((await db.batches.get(b.id))!.draftIds);
    expect(kept.map((d) => d!.error)).toEqual([DRAFT_AFTER_ACCEPT, DRAFT_AFTER_ACCEPT]);
  });

  it('sends messages and requests from one group, by the person', async () => {
    const [ana] = await addPeople(['Ana One'], connected);
    const [bo] = await addPeople(['Bo Two']);
    const b = await ready('linkedin', [{ name: 'Investors', people: [ana!, bo!] }], { by: 'role' });
    expect(await defaultSendPick(b.id)).toEqual([ana!.id, bo!.id]);
    const r = await sendOutreach(b.id, { personIds: b.personIds });
    expect([r.sent, r.requested]).toEqual([[ana!.id], [bo!.id]]);
    expect(live.sends.map((s) => s.invite)).toEqual([false, true]);
  });

  it('counts requests over a day and a week', async () => {
    const people = await addPeople(names(61));
    await Promise.all(
      people.map((p, i) => addChat(p.id, { connectionRequestedAt: hoursAgo(i < 5 ? 2 : 50) })),
    );
    expect(await invitesRoom(student.id)).toEqual({ room: 0, today: 10, week: 0 });
    expect(await invitesRoom(student.id, new Date(), { pastSafe: true })).toEqual({
      room: 45,
      today: 45,
      week: 89,
    });
  });
});

describe('the summary', () => {
  it('puts each person in one list', () => {
    const all: Standing[] = [
      'replied',
      'sent',
      'requested',
      'accepted',
      'failed',
      'ready',
      'needs_line',
      'to_write',
      'needs_address',
      'no_address',
    ];
    expect(summarize(new Map(all.map((s) => [s, s])))).toEqual({
      replied: ['replied'],
      waiting: ['sent'],
      notAccepted: ['requested'],
      notSent: all.slice(3),
    });
  });

  it('reads a reply after the message as a reply', async () => {
    const [p] = await addPeople(['Ana One']);
    const b = await makeBatch('email', [{ name: 'A', people: [p!] }]);
    await addDraft(b, p!.id, { status: 'sent', sentAt: hoursAgo(5) });
    await addChat(p!.id, { lastInboundAt: hoursAgo(9) });
    expect((await outreachSummary(b.id))!.waiting).toEqual([p!.id]);
    await db.chats.update(`c_${p!.id}`, { lastInboundAt: hoursAgo(1) });
    expect((await outreachSummary(b.id))!.replied).toEqual([p!.id]);
  });
});
