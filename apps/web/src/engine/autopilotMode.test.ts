import type { Person, Suggestion, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { type FakeOrbitApi, withReplies } from '../test/fakeOrbitApi';
import { createLocalUser } from './account';
import {
  answerReply,
  autopilotBriefLine,
  autopilotLine,
  autopilotStatus,
  holdSend,
  LOCAL_AUTOPILOT_NOTE,
  localAutopilotStatus,
  pauseAutopilot,
  setMode,
  syncAutopilotCards,
} from './autopilotMode';
import { acceptPause, bookOffered, runAccountFunnel, runLocalFunnel, undoClose } from './replyFunnel';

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

describe('autopilot in local mode (plan 29 §B5)', () => {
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

  it('the status is read from this browser, with the honest line', async () => {
    await db.settings.update(user.id, { autopilotMode: 'assist', autoKinds: ['bump'] });
    await db.outbound.put({
      id: 'o_q',
      userId: user.id,
      personId: 'p_lena',
      channel: 'gmail',
      kind: 'bump',
      bodyDraft: 'Hi again',
      status: 'queued',
      autopilot: true,
      autoSent: true,
      autoRung: 'bump',
      sendAt: '2026-10-07T12:40:00.000Z',
      generatedBy: 'template',
      createdAt: NOW.toISOString(),
    });
    await db.outbound.put({
      id: 'o_s',
      userId: user.id,
      personId: 'p_dan',
      channel: 'gmail',
      kind: 'thank_you',
      bodyDraft: 'Thanks',
      status: 'sent',
      autoSent: true,
      autoRung: 'thank_you',
      sentAt: '2026-10-06T12:41:00.000Z',
      generatedBy: 'template',
      createdAt: NOW.toISOString(),
    });
    const r = await autopilotStatus(user, NOW);
    expect(r.ok && r.local).toBe(true);
    if (!r.ok) return;
    expect(r.note).toBe(LOCAL_AUTOPILOT_NOTE);
    expect(r.status.mode).toBe('assist');
    expect(r.status.queued.map((q) => [q.personName, q.kind, q.sendAt])).toEqual([
      ['Lena Novak', 'bump', '2026-10-07T12:40:00.000Z'],
    ]);
    expect(r.status.sentToday.map((q) => [q.personName, q.autoRung])).toEqual([
      ['Daniel Okafor', 'thank_you'],
    ]);
    expect(r.status.rungs.find((x) => x.kind === 'bump')).toMatchObject({ unlocked: true, needed: 10 });
    expect(r.status.rungs.find((x) => x.kind === 'first_touch')).toMatchObject({
      needed: 20,
      unlocked: false,
    });
    expect(r.status.caps.usedToday).toBe(1);
    // a hold puts the queued one back as a draft
    expect(await holdSend(user, 'o_q')).toEqual({ ok: true });
    expect((await db.outbound.get('o_q'))!).toMatchObject({ status: 'draft', error: 'held' });
    expect((await localAutopilotStatus(user, NOW)).held.map((h) => h.personName)).toEqual(['Lena Novak']);
  });

  it('a pause holds everything and puts the planned sends back; a goal pause is the breaker key', async () => {
    await db.outbound.put({
      id: 'o_q',
      userId: user.id,
      personId: 'p_lena',
      channel: 'gmail',
      kind: 'bump',
      bodyDraft: 'Hi again',
      status: 'queued',
      autopilot: true,
      sendAt: '2026-10-07T12:40:00.000Z',
      generatedBy: 'template',
      createdAt: NOW.toISOString(),
    });
    const until = '2026-10-13T14:00:00.000Z';
    expect(await pauseAutopilot(user, { until }, NOW)).toEqual({
      ok: true,
      pausedUntil: until,
      cancelled: 1,
    });
    expect((await db.settings.get(user.id))!.autopilotPausedUntil).toBe(until);
    expect((await db.outbound.get('o_q'))!.status).toBe('draft');
    expect(await pauseAutopilot(user, { until: null, goalId: 'g1' }, NOW)).toMatchObject({ ok: true });
    await pauseAutopilot(user, { until: '2026-10-20T00:00:00.000Z', goalId: 'g1' }, NOW);
    const s = await localAutopilotStatus(user, NOW);
    expect(s.pausedUntil).toBe(until);
    expect(s.pausedGoals).toEqual([
      {
        goalId: 'g1',
        title: 'Summer internships',
        until: '2026-10-20T00:00:00.000Z',
        reason: 'You paused it',
      },
    ]);
    expect(await setMode(user, 'autopilot')).toEqual({ ok: true, mode: 'autopilot', goalId: null });
    expect((await db.settings.get(user.id))!.autopilotMode).toBe('autopilot');
    expect(await setMode(user, 'off', 'g1')).toEqual({ ok: true, mode: 'off', goalId: 'g1' });
    expect((await db.userGoals.get('g1'))!.autonomyLevel).toBe(0);
  });

  it('the local funnel: a question raises Needs you, the answer drafts the reply, and an unsubscribe closes and offers the pause', async () => {
    await chatWith('p_dan', 'Happy to. Quick one first: have you applied through the portal yet?', 'g1');
    await chatWith('p_chloe', 'Please stop emailing me.', 'g1');
    const out = await runLocalFunnel(user, NOW);
    expect(out).toMatchObject({ handled: 2, needsYou: 1, closed: 1, breakers: 1 });
    const cards = await db.suggestions
      .where('userId')
      .equals(user.id)
      // the plan's batch card is its own test (pages/settings/Autopilot.test.tsx)
      .filter((c) => c.kind !== 'batch_ready')
      .toArray();
    const q = cards.find((c) => c.kind === 'needs_you' && !c.payload.closed)!;
    expect(q.reasonText).toBe(
      'Daniel Okafor asked: "Quick one first: have you applied through the portal yet?" What should I say?',
    );
    expect(q.payload).toMatchObject({
      question: 'Quick one first: have you applied through the portal yet?',
      messageId: 'm_in_p_dan',
    });
    const closed = cards.find((c) => c.kind === 'needs_you' && c.payload.closed)!;
    expect(closed.reasonText).toBe('Chloe Dubois asked to stop. Moved to Declined and marked do not contact.');
    expect((await db.people.get('p_chloe'))!.doNotContact).toBe(true);
    expect((await db.chats.get('c_p_chloe'))!.stage).toBe('declined');
    // the breaker offers the pause and pauses nothing by itself
    const breaker = cards.find((c) => c.kind === 'breaker')!;
    expect(breaker.reasonText).toBe('Chloe Dubois asked to stop. Pause Ramp first messages?');
    expect(breaker.payload).toMatchObject({ offer: true, goalId: 'g1' });
    expect((await db.settings.get(user.id))!.autopilotPausedGoals ?? {}).toEqual({});
    // the status lists the question, and the brief line counts it
    const status = await localAutopilotStatus(user, NOW);
    expect(status.needsYou.map((n) => [n.personName, n.question])).toEqual([
      ['Daniel Okafor', 'Quick one first: have you applied through the portal yet?'],
    ]);
    expect(await autopilotBriefLine(user.id, NOW)).toBe(
      'Autopilot: sent 0, answered 0 replies, booked 0 calls, 1 needs you',
    );
    // a second pass changes nothing
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 0 });
    // the answer: a reply draft in the thread, the card done, nothing sent
    const a = await answerReply(user, { suggestionId: q.id, answer: 'yes, applied Monday' }, NOW);
    expect(a.ok && a.local).toBe(true);
    if (!a.ok || !a.local) return;
    expect(a.draft.bodyDraft).toContain('yes, applied Monday');
    expect(a.draft).toMatchObject({
      kind: 'reply',
      status: 'draft',
      personId: 'p_dan',
      chatId: 'c_p_dan',
      externalThreadId: 'x_p_dan',
    });
    expect((await db.suggestions.get(q.id))!.status).toBe('done');
    expect(await answerReply(user, { suggestionId: q.id, answer: '  ' }, NOW)).toMatchObject({ ok: false });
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

  it('a plain no moves the chat to Declined and nothing more: no do not contact, the student\'s draft stays, no pause', async () => {
    await chatWith('p_lena', 'Thanks for reaching out, but I will pass on this one.', 'g1');
    await readAs('p_lena', 'decline');
    // a note the student wrote and has not sent, and a bump Orbit had queued to go on its own
    await outbound('o_mine', 'p_lena', { bodyFinal: 'My own words, not sent yet.' });
    await outbound('o_auto', 'p_lena', {
      status: 'queued',
      autopilot: true,
      sendAt: '2026-10-07T12:40:00.000Z',
    });
    const out = await runLocalFunnel(user, NOW);
    expect(out).toMatchObject({ handled: 1, closed: 1, breakers: 0 });
    expect((await db.chats.get('c_p_lena'))!.stage).toBe('declined');
    expect((await db.people.get('p_lena'))!.doNotContact).toBeFalsy();
    expect(await db.outbound.get('o_mine')).toMatchObject({ status: 'draft', bodyFinal: 'My own words, not sent yet.' });
    // nothing goes out on its own to someone who just said no: the queued send waits as a draft
    expect((await db.outbound.get('o_auto'))!.status).toBe('draft');
    expect((await db.settings.get(user.id))!.autopilotPausedGoals ?? {}).toEqual({});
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
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 1, closed: 1, breakers: 1 });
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
    expect(cards.find((c) => c.kind === 'breaker')!.status).toBe('pending');
    expect(await undoClose(user, closed.id, NOW)).toEqual({ ok: true, stage: 'outreach_sent' });
    expect((await db.people.get('p_chloe'))!.doNotContact).toBe(false);
    expect(await db.outbound.get('o_mine')).toMatchObject({ status: 'draft', bodyFinal: 'My own words, not sent yet.' });
    expect((await db.outbound.get('o_mine'))!.error).toBeUndefined();
    expect((await db.chats.get('c_p_chloe'))!.stage).toBe('outreach_sent');
    // the offer to pause that came with it is put away too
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

  it('a second no in a day offers to pause the goal, and only the click pauses it', async () => {
    await chatWith('p_dan', 'I will pass, thanks.', 'g1');
    await chatWith('p_lena', 'Not for me, sorry.', 'g1');
    await readAs('p_dan', 'decline');
    await readAs('p_lena', 'decline');
    // a first message of the goal Orbit had planned for the morning, to someone else
    await outbound('o_plan', 'p_chloe', {
      kind: 'outreach',
      status: 'queued',
      autopilot: true,
      sendAt: '2026-10-07T12:40:00.000Z',
    });
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 2, closed: 2, breakers: 1 });
    expect((await db.settings.get(user.id))!.autopilotPausedGoals ?? {}).toEqual({});
    expect((await db.outbound.get('o_plan'))!.status).toBe('queued');
    const offer = (await funnelCards()).find((c) => c.kind === 'breaker')!;
    expect(offer.reasonText).toMatch(/ declined, the second today\. Pause .+ first messages\?$/);
    expect(offer.payload.offer).toBe(true);
    const r = await acceptPause(user, offer.id, NOW);
    expect(r).toMatchObject({ ok: true, goalId: 'g1' });
    expect((await db.settings.get(user.id))!.autopilotPausedGoals).toMatchObject({
      g1: { reason: 'declines', until: null },
    });
    expect((await db.outbound.get('o_plan'))!.status).toBe('draft');
    expect((await db.suggestions.get(offer.id))!.status).toBe('done');
    // once: the card is done, so a second click finds nothing to pause
    expect(await acceptPause(user, offer.id, NOW)).toMatchObject({ ok: false });
  });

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
  const funnelCards = async () =>
    db.suggestions
      .where('userId')
      .equals(user.id)
      // the plan's batch card is its own test (pages/settings/Autopilot.test.tsx)
      .filter((c) => c.kind !== 'batch_ready')
      .toArray();

  it('autopilot off or assist: a named slot raises a card and no invite goes out until the student books it', async () => {
    for (const mode of ['off', 'assist'] as const) {
      await db.events.clear();
      await db.suggestions.clear();
      await db.outbound.clear();
      await db.kv.clear();
      await setMode(user, mode);
      await lenaPicksATime();
      const out = await runLocalFunnel(user, NOW);
      expect(out, mode).toMatchObject({ booked: 0, offered: 1 });
      // nothing on the calendar, nothing drafted, nothing sent
      expect(await db.events.where('userId').equals(user.id).count(), mode).toBe(0);
      expect(await db.outbound.where('userId').equals(user.id).count(), mode).toBe(0);
      const cards = await funnelCards();
      expect(cards.map((c) => c.kind)).toEqual(['book_call']);
      expect(cards[0]!.reasonText).toBe('Lena picked Thu, Oct 8, 11:00 AM. Book it and send the invite?');
      expect(cards[0]!).toMatchObject({ personId: 'p_lena', chatId: 'c_p_lena', status: 'pending' });
      // a second check asks nothing twice and still books nothing
      expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 0, booked: 0, offered: 0 });
      expect((await funnelCards()).map((c) => c.kind)).toEqual(['book_call']);
      expect(await db.events.where('userId').equals(user.id).count()).toBe(0);
    }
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

  it('on autopilot the local funnel books a named slot once, with the prep card and the confirmation', async () => {
    await setMode(user, 'autopilot');
    await lenaPicksATime();
    const out = await runLocalFunnel(user, NOW);
    expect(out).toMatchObject({ booked: 1, offered: 0 });
    const events = await db.events.where('userId').equals(user.id).toArray();
    expect(events).toHaveLength(1);
    expect(events[0]!.startAt).toBe('2026-10-08T15:00:00.000Z');
    expect(events[0]!.inviteSentAt).toBeTruthy();
    const cards = await funnelCards();
    expect(cards.map((c) => c.kind).sort()).toEqual(['prep_brief', 'schedule_confirm']);
    const confirm = cards.find((c) => c.kind === 'schedule_confirm')!;
    const draft = await db.outbound.get(confirm.outboundMessageId!);
    expect(draft).toMatchObject({ kind: 'schedule', status: 'draft', personId: 'p_lena' });
    expect(draft!.bodyDraft).toContain('works for me, and the calendar invite is on its way');
    // idempotent: a second check books nothing again
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ handled: 0, booked: 0 });
    expect(await db.events.where('userId').equals(user.id).count()).toBe(1);
  });

  it('"Answer simple replies for me" books on its own too; a goal turned off asks first even on autopilot', async () => {
    await db.settings.update(user.id, { autoReplies: true });
    await lenaPicksATime();
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ booked: 1, offered: 0 });
    // the goal's own level wins over the account's
    await db.events.clear();
    await db.suggestions.clear();
    await db.outbound.clear();
    await db.kv.clear();
    await db.settings.update(user.id, { autoReplies: false });
    await setMode(user, 'autopilot');
    await setMode(user, 'off', 'g1');
    await lenaPicksATime();
    expect(await runLocalFunnel(user, NOW)).toMatchObject({ booked: 0, offered: 1 });
    expect(await db.events.where('userId').equals(user.id).count()).toBe(0);
  });

  it('autopilotLine counts sends, answered replies, bookings and open questions', () => {
    expect(autopilotLine({ sentToday: [], needsYou: [] })).toBeUndefined();
    const item = (over: Record<string, unknown>) =>
      ({
        draftId: 'd',
        personId: null,
        personName: 'x',
        company: null,
        kind: 'bump',
        subject: null,
        sendAt: null,
        sentAt: null,
        status: 'sent',
        ...over,
      }) as never;
    expect(
      autopilotLine({
        sentToday: [
          item({}),
          item({ kind: 'reply', replyClass: 'interested' }),
          item({ kind: 'schedule', replyClass: 'scheduling', outcome: 'booked' }),
        ],
        needsYou: [item({ status: 'needs_you' }), item({ status: 'needs_you' })],
      }),
    ).toBe('Autopilot: sent 3, answered 2 replies, booked 1 call, 2 need you');
  });
});

describe('autopilot with an account (plan 29 §B5, fake orbit-api)', () => {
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

  it("the server's status is read and its cards written here; hold, pause and answer are one call each", async () => {
    const r = await autopilotStatus(user, NOW);
    expect(r.ok && !r.local).toBe(true);
    if (!r.ok) return;
    expect(r.status.queued.map((q) => q.personName)).toEqual(['Grace Liu', 'Omar Haddad']);
    const cards = await db.suggestions
      .where('userId')
      .equals(user.id)
      // the plan's batch card is its own test (pages/settings/Autopilot.test.tsx)
      .filter((c) => c.kind !== 'batch_ready')
      .toArray();
    expect(cards.map((c) => [c.kind, c.payload.personName])).toEqual([['needs_you', 'Daniel Okafor']]);
    expect(cards[0]!.payload.question).toBe('Have you applied through the portal yet?');
    const held = await holdSend(user, 'draft_ap_grace');
    expect(held.ok && held.item?.status).toBe('held');
    expect(api.state.autopilot.held.map((h) => h.personName)).toEqual(['Priya Shah', 'Grace Liu']);
    const a = await answerReply(user, { suggestionId: cards[0]!.id, answer: 'yes, applied Monday' }, NOW);
    expect(a.ok && !a.local && a.draft.body.includes('yes, applied Monday')).toBe(true);
    expect(api.state.autopilot.needsYou).toEqual([]);
    expect((await db.suggestions.get(cards[0]!.id))!.status).toBe('done');
    const paused = await pauseAutopilot(user, { until: '2026-10-20T00:00:00.000Z' }, NOW);
    expect(paused).toMatchObject({ ok: true, pausedUntil: '2026-10-20T00:00:00.000Z' });
    expect(api.state.autopilot.pausedUntil).toBe('2026-10-20T00:00:00.000Z');
    expect(api.state.autopilot.queued).toEqual([]);
    expect(await setMode(user, 'assist')).toEqual({ ok: true, mode: 'assist', goalId: null });
    expect(api.state.autopilot.mode).toBe('assist');
    // the brief line reads the cached status when the server is not asked again
    const line = await autopilotBriefLine(user.id, NOW);
    expect(line).toMatch(/^Autopilot: sent 3, answered 1 reply, booked 0 calls, 1 needs you$/);
  });

  it("the account funnel mirrors the server's replies: Needs you, the closed threads, the offer to pause, and a booked slot", async () => {
    const out = await runAccountFunnel(user, NOW);
    expect(out).toMatchObject({ needsYou: 1, closed: 2, booked: 1 });
    expect(api.routes()).toContain('/calendar/book');
    const book = api.calls.find((c) => c.route === '/calendar/book')!;
    expect(book.body).toEqual({ draftId: 'draft_lena_slots', slotStart: '2026-10-08T15:00:00Z' });
    expect(api.state.replies.find((r) => r.personName === 'Lena Novak')!.outcome).toBe('booked');
    expect(api.state.autopilot.sentToday.find((i) => i.personName === 'Lena Novak')!.outcome).toBe('booked');
    const cards = await db.suggestions
      .where('userId')
      .equals(user.id)
      // the plan's batch card is its own test (pages/settings/Autopilot.test.tsx)
      .filter((c) => c.kind !== 'batch_ready')
      .toArray();
    const kinds = cards
      .map((c) => `${c.kind}:${c.payload.personName ?? ''}${c.payload.closed ? ':closed' : ''}`)
      .sort();
    expect(kinds).toEqual(
      [
        'breaker:Chloe Dubois',
        'needs_you:Chloe Dubois:closed',
        'needs_you:Daniel Okafor',
        'needs_you:Jonah Reyes:closed',
        'prep_brief:Lena Novak',
      ].sort(),
    );
    // the server had not paused the goal, so this browser does not either: it offers, and the click pauses
    const offer = cards.find((c) => c.kind === 'breaker')!;
    expect(offer.reasonText).toBe('Chloe Dubois asked to stop. Pause Ramp first messages?');
    expect(api.state.autopilot.pausedGoals).toEqual([]);
    expect(api.routes()).not.toContain('/autopilot/pause');
    expect(cards.find((c) => c.payload.closed && c.payload.personName === 'Jonah Reyes')!.reasonText).toBe(
      'Jonah Reyes said no.',
    );
    expect(await acceptPause(user, offer.id, NOW)).toMatchObject({ ok: true, text: 'Paused Ramp first messages.' });
    expect(api.state.autopilot.pausedGoals.map((g) => g.goalId)).toEqual(['goal_internships']);
    const prep = cards.find((c) => c.kind === 'prep_brief')!;
    expect(prep.signals.startAt).toBe('2026-10-08T15:00:00.000Z');
    expect(prep.chatId).toBeUndefined();
    // once is enough: the second pass books nothing and raises nothing
    expect(await runAccountFunnel(user, NOW)).toMatchObject({ handled: 0, booked: 0 });
    expect(api.calls.filter((c) => c.route === '/calendar/book')).toHaveLength(1);
  });

  it('with autopilot off the account funnel asks before booking, and the click books through the server once', async () => {
    api.state.autopilot.mode = 'off';
    const out = await runAccountFunnel(user, NOW);
    expect(out).toMatchObject({ booked: 0, offered: 1 });
    expect(api.routes()).not.toContain('/calendar/book');
    expect(await db.events.where('userId').equals(user.id).count()).toBe(0);
    const ask = (await db.suggestions.where('userId').equals(user.id).toArray()).find(
      (c) => c.kind === 'book_call',
    )!;
    expect(ask.reasonText).toBe('Lena picked Thu, Oct 8, 11:00 AM. Book it and send the invite?');
    expect(ask.payload).toMatchObject({ draftId: 'draft_lena_slots', slotStart: '2026-10-08T15:00:00Z' });
    // asked once: another check raises nothing and books nothing
    expect(await runAccountFunnel(user, NOW)).toMatchObject({ handled: 0, booked: 0, offered: 0 });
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

  it('syncAutopilotCards marks a question done once the server no longer lists it', async () => {
    const r = await autopilotStatus(user, NOW);
    if (!r.ok) throw new Error('status');
    const [card] = await db.suggestions
      .where('userId')
      .equals(user.id)
      // the plan's batch card is its own test (pages/settings/Autopilot.test.tsx)
      .filter((c) => c.kind !== 'batch_ready')
      .toArray();
    await syncAutopilotCards(user.id, { ...r.status, needsYou: [] }, NOW);
    expect((await db.suggestions.get(card!.id))!.status).toBe('done');
    const again = (
      await db.suggestions
        .where('userId')
        .equals(user.id)
        // the plan's batch card is its own test (pages/settings/Autopilot.test.tsx)
        .filter((c) => c.kind !== 'batch_ready')
        .toArray()
    ).filter((s) => s.status === 'pending');
    expect(again).toEqual([] as Suggestion[]);
  });
});

describe('the weekly review line (plan 29 §B1)', () => {
  it('says the week on autopilot in one line, in the plan words, and nothing on a quiet week', async () => {
    const { autopilotWeekLine } = await import('./autopilotMode');
    expect(autopilotWeekLine({ sent: 9, replies: 4, calls: 2, pushbacks: 1, paused: ['Stripe'] })).toBe(
      'On autopilot this week: 9 sent, 4 replies, 2 calls, 1 pushback at Stripe',
    );
    // who tripped it, so "which one was that" is read from the status
    expect(
      autopilotWeekLine({
        sent: 9,
        replies: 4,
        calls: 2,
        pushbacks: 1,
        paused: ['Ramp'],
        who: [{ personName: 'Chloe Dubois', reason: 'unsubscribe' }],
      }),
    ).toBe(
      'On autopilot this week: 9 sent, 4 replies, 2 calls, 1 pushback at Ramp (Chloe Dubois asked to stop)',
    );
    expect(autopilotWeekLine({ sent: 1, replies: 1, calls: 1, pushbacks: 0, paused: [] })).toBe(
      'On autopilot this week: 1 sent, 1 reply, 1 call, 0 pushbacks',
    );
    expect(autopilotWeekLine({ sent: 0, replies: 0, calls: 0, pushbacks: 0, paused: [] })).toBeUndefined();
    expect(autopilotWeekLine(undefined)).toBeUndefined();
  });

  it('the modes and the rules are worded as Settings prints them, with no dash or exclamation mark', async () => {
    const { AUTOPILOT_MODE_TEXT, AUTOPILOT_RULES, FIRST_TOUCH_RUNG_RULE } = await import('./autopilotMode');
    for (const t of [
      ...Object.values(AUTOPILOT_MODE_TEXT).flatMap((m) => [m.body, m.summary]),
      ...AUTOPILOT_RULES,
      FIRST_TOUCH_RUNG_RULE,
    ])
      expect(t).not.toMatch(/[–—!]/);
    expect(AUTOPILOT_RULES).toContain('At most 5 sends a day on its own, 12 first messages a week.');
  });
});
