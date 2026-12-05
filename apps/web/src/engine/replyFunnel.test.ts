/**
 * The reply funnel in this browser (plan 29 §B2.3, and the clear-choice work): a plain no moves the chat and nothing
 * more, an explicit request to stop marks do not contact and cancels the unsent drafts, Undo puts back exactly what
 * the close changed, and a time someone picks raises a card that books nothing until the student presses Book.
 * Orbit never sends on its own, so nothing here pauses or sends anything. (Moved from the autopilot tests, which went
 * with autopilot.)
 */
import type { Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { type FakeOrbitApi, withReplies } from '../test/fakeOrbitApi';
import { createLocalUser } from './account';
import { bookOffered, runAccountFunnel, runLocalFunnel, undoClose } from './replyFunnel';

// Tuesday Oct 6 2026, 10:00 in New York
const NOW = new Date('2026-10-06T14:00:00.000Z');
let user: User;

const person = (id: string, name: string, org = 'Ramp'): Person =>
  ({
    id,
    userId: user.id,
    displayName: name,
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1],
    nameNormalized: name.toLowerCase(),
    primaryEmail: `${name.split(' ')[0]!.toLowerCase()}@x.com`,
    emails: [`${name.split(' ')[0]!.toLowerCase()}@x.com`],
    currentOrganizationRaw: org,
    relationshipType: 'unknown',
    strength: 0.5,
    tieScore: 55,
    interactionCount: 3,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '',
    updatedAt: '',
    timezone: 'America/New_York',
  }) as Person;

async function chatWith(personId: string, replyBody: string, goalId?: string) {
  const sent = '2026-10-05T14:00:00.000Z';
  const got = '2026-10-06T13:00:00.000Z';
  await db.threads.put({
    id: `t_${personId}`,
    userId: user.id,
    externalThreadId: `x_${personId}`,
    subject: 'Coffee chat',
    participantPersonIds: [personId],
    firstMessageAt: sent,
    lastMessageAt: got,
    messageCount: 2,
    isNetworking: true,
    createdAt: sent,
    updatedAt: got,
  } as never);
  await db.messages.put({
    id: `m_out_${personId}`,
    userId: user.id,
    threadId: `t_${personId}`,
    externalMessageId: `xo_${personId}`,
    direction: 'outbound',
    fromEmail: user.email,
    toEmails: ['x@x.com'],
    ccEmails: [],
    sentAt: sent,
    bodyText: 'Would Thursday Oct 8 at 11am or Friday Oct 9 at 2pm work for a quick call?',
    headers: {},
    isAutomated: false,
  } as never);
  await db.messages.put({
    id: `m_in_${personId}`,
    userId: user.id,
    threadId: `t_${personId}`,
    externalMessageId: `xi_${personId}`,
    direction: 'inbound',
    fromEmail: 'x@x.com',
    fromPersonId: personId,
    toEmails: [user.email],
    ccEmails: [],
    sentAt: got,
    bodyText: replyBody,
    headers: {},
    isAutomated: false,
  } as never);
  await db.chats.put({
    id: `c_${personId}`,
    userId: user.id,
    personId,
    goalId,
    stage: 'outreach_sent',
    stageEnteredAt: sent,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    threadId: `t_${personId}`,
    lastOutboundAt: sent,
    lastInboundAt: got,
    createdAt: sent,
    updatedAt: got,
  });
}

describe('the reply funnel in local mode', () => {
  beforeEach(async () => {
    await wipeDatabase();
    user = await createLocalUser({
      fullName: 'Ravi Jain',
      email: 'ravi@umich.edu',
      timezone: 'America/New_York',
    });
    setConnectorsMockForTests(true);
    await db.people.bulkPut([
      person('p_dan', 'Daniel Okafor', 'Goldman Sachs'),
      person('p_chloe', 'Chloe Dubois'),
      person('p_lena', 'Lena Novak'),
    ]);
    await db.userGoals.put({
      id: 'g1',
      userId: user.id,
      kind: 'recruiting',
      title: 'Summer internships',
      targets: { organizations: [], roles: [], geographies: [], people: [] },
      criteria: {},
      priority: 2,
      status: 'active',
      source: 'user',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
  });

  /** A reply the check reads as one class, whatever its words. */
  const readAs = (personId: string, cls: 'decline' | 'unsubscribe') =>
    db.messages.update(`m_in_${personId}`, { replyClass: cls } as never);
  const outbound = (id: string, personId: string, over: Record<string, unknown>) =>
    db.outbound.put({
      id,
      userId: user.id,
      personId,
      chatId: `c_${personId}`,
      goalId: 'g1',
      channel: 'gmail',
      kind: 'bump',
      bodyDraft: 'Circling back on this.',
      status: 'draft',
      generatedBy: 'template',
      createdAt: NOW.toISOString(),
      ...over,
    } as never);

  const funnelCards = async () => db.suggestions.where('userId').equals(user.id).toArray();

  /** Lena names a time Ravi offered; the demo connector stands in for Google Calendar. */
  async function lenaPicksATime() {
    await db.integrations.put({
      id: 'int_demo',
      userId: user.id,
      provider: 'demo',
      status: 'active',
      scopes: [],
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    } as never);
    await chatWith(
      'p_lena',
      'Thursday Oct 8 at 11 works for me. Send a calendar invite and I will be there.',
      'g1',
    );
  }
  it('a sales question from a stranger raises no Needs you card; a real question does', async () => {
    await chatWith('p_dan', 'Great to hear from you. Are you applying to the summer analyst program?');
    // Chloe only ever wrote first, with a vendor's hook question, and the student never answered
    await chatWith(
      'p_chloe',
      'Hi Ravi, was wondering if payroll is mostly automated for your team, or does it still take a lot of time?',
    );
    await db.messages.delete('m_out_p_chloe');
    await db.chats.update('c_p_chloe', { source: 'detected', lastOutboundAt: undefined } as never);
    const out = await runLocalFunnel(user, NOW);
    const asks = (await funnelCards()).filter((s) => s.kind === 'needs_you');
    expect(asks.map((s) => s.personId)).toEqual(['p_dan']);
    expect(out.needsYou).toBe(1);
  });

  it("a plain no moves the chat to Declined and nothing more: no do not contact, the student's draft stays", async () => {
    await chatWith('p_lena', 'Thanks for reaching out, but I will pass on this one.', 'g1');
    await readAs('p_lena', 'decline');
    // a note the student wrote and has not sent, and a bump the student set to go tomorrow
    await outbound('o_mine', 'p_lena', { bodyFinal: 'My own words, not sent yet.' });
    await outbound('o_auto', 'p_lena', {
      status: 'queued',
      autopilot: true,
      sendAt: '2026-10-07T12:40:00.000Z',
    });
    const out = await runLocalFunnel(user, NOW);
    expect(out).toMatchObject({ handled: 1, closed: 1 });
    expect((await db.chats.get('c_p_lena'))!.stage).toBe('declined');
    expect((await db.people.get('p_lena'))!.doNotContact).toBeFalsy();
    expect(await db.outbound.get('o_mine')).toMatchObject({
      status: 'draft',
      bodyFinal: 'My own words, not sent yet.',
    });
    // nothing goes out later to someone who just said no: the queued send waits as a draft
    expect((await db.outbound.get('o_auto'))!.status).toBe('draft');
    const cards = await funnelCards();
    expect(cards.map((c) => c.kind)).toEqual(['needs_you']);
    expect(cards[0]!.reasonText).toBe('Lena Novak said no. Moved to Declined.');
    expect(cards[0]!.payload.undo).toEqual({
      chatId: 'c_p_lena',
      fromStage: 'outreach_sent',
      unqueuedIds: ['o_auto'],
    });
    // Undo: back to the stage it was in, and the next check does not close it again
    expect(await undoClose(user, cards[0]!.id, NOW)).toEqual({ ok: true, stage: 'outreach_sent' });
    expect((await db.chats.get('c_p_lena'))!.stage).toBe('outreach_sent');
    expect((await db.suggestions.get(cards[0]!.id))!.status).toBe('dismissed');
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 0, closed: 0 });
    expect((await db.chats.get('c_p_lena'))!.stage).toBe('outreach_sent');
    // a second Undo changes nothing
    expect(await undoClose(user, cards[0]!.id, NOW)).toEqual({ ok: true });
  });

  it('an explicit request to stop marks do not contact and cancels the unsent drafts, and Undo puts the stage, the drafts and the flag back', async () => {
    await chatWith('p_chloe', 'Please stop emailing me.', 'g1');
    await outbound('o_mine', 'p_chloe', { bodyFinal: 'My own words, not sent yet.' });
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 1, closed: 1 });
    expect((await db.people.get('p_chloe'))!.doNotContact).toBe(true);
    expect(await db.outbound.get('o_mine')).toMatchObject({ status: 'cancelled', error: 'unsubscribe' });
    expect((await db.chats.get('c_p_chloe'))!.stage).toBe('declined');
    const cards = await funnelCards();
    const closed = cards.find((c) => c.kind === 'needs_you')!;
    expect(closed.payload.undo).toEqual({
      chatId: 'c_p_chloe',
      fromStage: 'outreach_sent',
      doNotContact: true,
      cancelledDraftIds: ['o_mine'],
    });
    // nothing is paused or offered: Orbit never sends on its own
    expect(cards.map((c) => c.kind)).toEqual(['needs_you']);
    expect(await undoClose(user, closed.id, NOW)).toEqual({ ok: true, stage: 'outreach_sent' });
    expect((await db.people.get('p_chloe'))!.doNotContact).toBe(false);
    expect(await db.outbound.get('o_mine')).toMatchObject({
      status: 'draft',
      bodyFinal: 'My own words, not sent yet.',
    });
    expect((await db.outbound.get('o_mine'))!.error).toBeUndefined();
    expect((await db.chats.get('c_p_chloe'))!.stage).toBe('outreach_sent');
    // the card is put away
    expect((await funnelCards()).filter((c) => c.status === 'pending')).toEqual([]);
  });

  it('someone already marked do not contact stays marked after Undo: only what the close changed goes back', async () => {
    await db.people.update('p_chloe', { doNotContact: true });
    await chatWith('p_chloe', 'Please stop emailing me.', 'g1');
    await runLocalFunnel(user, NOW);
    const closed = (await funnelCards()).find((c) => c.kind === 'needs_you')!;
    expect((closed.payload.undo as { doNotContact?: boolean }).doNotContact).toBeUndefined();
    await undoClose(user, closed.id, NOW);
    expect((await db.people.get('p_chloe'))!.doNotContact).toBe(true);
  });

  it('a named slot raises a card and no invite goes out until the student books it', async () => {
    await lenaPicksATime();
    const out = await runLocalFunnel(user, NOW);
    expect(out).toMatchObject({ offered: 1 });
    // nothing on the calendar, nothing drafted, nothing sent
    expect(await db.events.where('userId').equals(user.id).count()).toBe(0);
    expect(await db.outbound.where('userId').equals(user.id).count()).toBe(0);
    const cards = await funnelCards();
    expect(cards.map((c) => c.kind)).toEqual(['book_call']);
    expect(cards[0]!.reasonText).toBe('Lena picked Thu, Oct 8, 11:00 AM. Book it and send the invite?');
    expect(cards[0]!).toMatchObject({ personId: 'p_lena', chatId: 'c_p_lena', status: 'pending' });
    // a second check asks nothing twice and still books nothing
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 0, offered: 0 });
    expect((await funnelCards()).map((c) => c.kind)).toEqual(['book_call']);
    expect(await db.events.where('userId').equals(user.id).count()).toBe(0);
    // the student's click books it: the invite goes, the prep card and the confirmation draft follow
    const [ask] = await funnelCards();
    expect(await bookOffered(user, ask!.id, NOW)).toEqual({ ok: true });
    const events = await db.events.where('userId').equals(user.id).toArray();
    expect(events).toHaveLength(1);
    expect(events[0]!.startAt).toBe('2026-10-08T15:00:00.000Z');
    expect(events[0]!.inviteSentAt).toBeTruthy();
    expect((await db.suggestions.get(ask!.id))!.status).toBe('done');
    const after = (await funnelCards()).filter((c) => c.status === 'pending');
    expect(after.map((c) => c.kind).sort()).toEqual(['prep_brief', 'schedule_confirm']);
    // the confirmation waits for the student
    const confirm = after.find((c) => c.kind === 'schedule_confirm')!;
    const draft = await db.outbound.get(confirm.outboundMessageId!);
    expect(draft).toMatchObject({ kind: 'schedule', status: 'draft', personId: 'p_lena' });
    expect(draft!.bodyDraft).toContain('works for me, and the calendar invite is on its way');
    // a second click (or another tab) never sends a second invite
    expect(await bookOffered(user, ask!.id, NOW)).toMatchObject({ ok: false });
    expect(await db.events.where('userId').equals(user.id).count()).toBe(1);
  });

  it('two clicks at once on Book and send invite book one call', async () => {
    await lenaPicksATime();
    await runLocalFunnel(user, NOW);
    const [ask] = await funnelCards();
    const both = await Promise.all([bookOffered(user, ask!.id, NOW), bookOffered(user, ask!.id, NOW)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.events.where('userId').equals(user.id).count()).toBe(1);
  });
});

describe('the reply funnel with an account (fake orbit-api)', () => {
  let api: FakeOrbitApi;
  beforeEach(async () => {
    await wipeDatabase();
    ({ api, user } = await signInToFakeApi({ now: NOW.getTime() }));
    await db.people.bulkPut([
      person('p_dan', 'Daniel Okafor', 'Goldman Sachs'),
      person('p_lena', 'Lena Novak'),
    ]);
    withReplies(
      api,
      { id: user.id, firstName: user.firstName ?? 'Maya' },
      [
        { id: 'p_dan', displayName: 'Daniel Okafor', currentOrganizationRaw: 'Goldman Sachs' },
        { id: 'p_lena', displayName: 'Lena Novak', currentOrganizationRaw: 'Ramp' },
      ],
      NOW.getTime(),
    );
  });
  afterEach(async () => {
    await leaveFakeApi();
  });

  it('the account funnel asks before booking, and the click books through the server once', async () => {
    const out = await runAccountFunnel(user, NOW);
    expect(out).toMatchObject({ offered: 1 });
    expect(api.routes()).not.toContain('/calendar/book');
    expect(await db.events.where('userId').equals(user.id).count()).toBe(0);
    const ask = (await db.suggestions.where('userId').equals(user.id).toArray()).find(
      (c) => c.kind === 'book_call',
    )!;
    expect(ask.reasonText).toBe('Lena picked Thu, Oct 8, 11:00 AM. Book it and send the invite?');
    expect(ask.payload).toMatchObject({ draftId: 'draft_lena_slots', slotStart: '2026-10-08T15:00:00Z' });
    // asked once: another check raises nothing and books nothing
    expect(await runAccountFunnel(user, NOW)).toMatchObject({ handled: 0, offered: 0 });
    expect(api.routes()).not.toContain('/calendar/book');
    expect(await bookOffered(user, ask.id, NOW)).toEqual({ ok: true });
    const book = api.calls.filter((c) => c.route === '/calendar/book');
    expect(book).toHaveLength(1);
    expect(book[0]!.body).toEqual({ draftId: 'draft_lena_slots', slotStart: '2026-10-08T15:00:00Z' });
    expect((await db.suggestions.get(ask.id))!.status).toBe('done');
    expect(await db.events.where('userId').equals(user.id).count()).toBe(1);
    const prep = (await db.suggestions.where('userId').equals(user.id).toArray()).find(
      (c) => c.kind === 'prep_brief',
    );
    expect(prep?.payload.personName).toBe('Lena Novak');
    expect(await bookOffered(user, ask.id, NOW)).toMatchObject({ ok: false });
    expect(api.calls.filter((c) => c.route === '/calendar/book')).toHaveLength(1);
  });

  it('two funnel runs at once raise one Needs you card per question, never two', async () => {
    await Promise.all([
      runAccountFunnel(user, NOW),
      runAccountFunnel(user, NOW),
      runAccountFunnel(user, NOW),
    ]);
    const cards = await db.suggestions
      .where('userId')
      .equals(user.id)
      .filter((x) => x.kind === 'needs_you')
      .toArray();
    const keys = cards.map((c) => c.dedupeKey);
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
