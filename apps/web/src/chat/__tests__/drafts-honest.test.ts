import type { CoffeeChat, Person, User } from '@orbit/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { keepFile } from '../../engine/files';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { execute } from '../registry';
import { makeCtx, nextToolUseId } from './helpers';

/**
 * Drafts from the chat that say only what is true (QA audit CH-12): a first message is never a cold intro to someone
 * whose call is booked, a second thank-you is warned about, and a draft that says a file is attached carries one (or
 * is not sent).
 */

// Send goes from Orbit in these tests (as it does in the demo and with Gmail's send permission)
vi.mock('../../engine/send', async (orig) => ({
  ...(await orig<typeof import('../../engine/send')>()),
  emailSendsFromOrbit: async () => true,
}));

const NOW = new Date('2026-10-06T10:00:00Z');
const at = '2026-10-01T12:00:00.000Z';

// drafting reads the clock itself: pin it to the day the chats were made on
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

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
    tieBand: 'weak',
    tieExplanation: [],
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    title: 'Software Engineer',
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Stripe',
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
      completedAt: stage === 'completed' ? at : undefined,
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

describe('create_draft keeps to where the chat stands (CH-12)', () => {
  let user: User;
  beforeEach(async () => {
    user = await freshUser();
  });
  const run = (name: string, input: Record<string, unknown>) =>
    execute(name, input, makeCtx(user, { now: NOW, toolUseId: nextToolUseId() }));

  it('a "first message" asked of someone whose call is booked is the reply, not a cold intro', async () => {
    const ethan = await addPerson(user, 'p_ethan', 'Ethan Park', 'scheduled');
    await db.events.put({
      id: 'ev1',
      userId: user.id,
      title: 'Coffee chat',
      startAt: '2026-10-07T15:30:00.000Z',
      endAt: '2026-10-07T16:00:00.000Z',
      status: 'confirmed',
      attendeePersonIds: [ethan.id],
    } as never);
    const env = await run('create_draft', { personId: ethan.id, kind: 'outreach' });
    expect(env.summary).toMatch(/Drafted a reply to Ethan/);
    expect(env.summary).toMatch(/Orbit wrote a reply instead/);
    const body = (env.data as { ui: { body: string } }).ui.body;
    expect(body).not.toMatch(/found you|came across|junior at/i);
  });

  it('a second thank-you is not written: "You already thanked Maya on Oct 2."', async () => {
    const maya = await addPerson(user, 'p_maya', 'Maya Chen', 'completed');
    await db.outbound.put({
      id: 'out_thanks',
      userId: user.id,
      personId: maya.id,
      chatId: 'c_p_maya',
      channel: 'gmail',
      kind: 'thank_you',
      bodyDraft: 'Hi Maya, thank you for making time.',
      status: 'sent',
      sentAt: '2026-10-02T14:00:00.000Z',
      generatedBy: 'template',
      createdAt: at,
    } as never);
    const env = await run('create_draft', { personId: maya.id, kind: 'thank_you' });
    expect(env.kind).toBe('text');
    expect(env.summary).toMatch(/^You already thanked Maya on Oct 2\./);
    expect(await db.outbound.filter((m) => m.status === 'draft').count()).toBe(0);
    // saying so again writes it
    const again = await run('create_draft', { personId: maya.id, kind: 'thank_you', again: true });
    expect(again.kind).toBe('draft');
  });

  it('a thank-you after a new meeting is not blocked by one sent for an earlier meeting', async () => {
    const maya = await addPerson(user, 'p_maya', 'Maya Chen', 'completed');
    await db.outbound.put({
      id: 'out_old',
      userId: user.id,
      personId: maya.id,
      chatId: 'c_p_maya',
      channel: 'gmail',
      kind: 'thank_you',
      bodyDraft: 'Hi Maya, thank you.',
      status: 'sent',
      sentAt: '2026-09-01T14:00:00.000Z',
      generatedBy: 'template',
      createdAt: '2026-09-01T14:00:00.000Z',
    } as never);
    const env = await run('create_draft', { personId: maya.id, kind: 'thank_you' });
    expect(env.kind).toBe('draft');
  });
});

describe('a draft that says a file is attached (CH-12, PP-14)', () => {
  let user: User;
  beforeEach(async () => {
    user = await freshUser();
  });
  const run = (name: string, input: Record<string, unknown>) =>
    execute(name, input, makeCtx(user, { now: NOW, toolUseId: nextToolUseId() }));

  async function resumeAsk(): Promise<Person> {
    const lena = await addPerson(user, 'p_lena', 'Lena Novak', 'replied');
    await db.chats.update('c_p_lena', { threadId: 't1', lastInboundAt: '2026-10-05T12:00:00.000Z' });
    await db.threads.put({
      id: 't1',
      userId: user.id,
      channel: 'gmail',
      subject: 'Coffee chat',
      participantPersonIds: [lena.id],
      lastMessageAt: '2026-10-05T12:00:00.000Z',
    } as never);
    await db.messages.put({
      id: 'm1',
      userId: user.id,
      threadId: 't1',
      direction: 'inbound',
      fromPersonId: lena.id,
      sentAt: '2026-10-05T12:00:00.000Z',
      bodyText: 'Happy to chat. Could you send over your resume?',
      signal: 'reply_positive',
      extraction: { asksOfUser: ['Could you send over your resume?'], proposedTimes: [] },
    } as never);
    return lena;
  }

  it('carries the resume Orbit keeps for the student', async () => {
    const lena = await resumeAsk();
    await keepFile(
      user.id,
      new File([new Uint8Array([37, 80, 68, 70])], 'Alex_Resume.pdf', { type: 'application/pdf' }),
      'resume',
    );
    const env = await run('create_draft', { personId: lena.id, kind: 'reply' });
    const draft = await db.outbound.get((env.data as { ui: { id: string } }).ui.id);
    expect(draft?.body ?? draft?.bodyDraft).toMatch(/attached/i);
    expect(draft?.attachments?.map((a) => a.name)).toEqual(['Alex_Resume.pdf']);
    expect(env.summary).toMatch(/Attached: Alex_Resume\.pdf\./);
  });

  it('without a kept resume it says plainly that nothing is attached yet, and the chat will not send it', async () => {
    const lena = await resumeAsk();
    const env = await run('create_draft', { personId: lena.id, kind: 'reply' });
    expect(env.summary).toMatch(/says a file is attached and none is/);
    const id = (env.data as { ui: { id: string } }).ui.id;
    // sending from Orbit would say something untrue: blocked with the reason, never a quiet send
    const ask = await execute(
      'send_draft',
      { draftId: id },
      makeCtx(user, { now: NOW, toolUseId: nextToolUseId() }),
    );
    expect(ask.kind).toBe('needs_confirmation');
    expect((ask.data as { blockedReason?: string }).blockedReason).toMatch(/file is attached and none is/);
  });
});
