import type { OutboundMessage, Person, User } from '@orbit/core';
import { LINKEDIN_PACE, zonedParts } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type IntegrationAccount, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import {
  linkedInTaken,
  type PacedPlanItem,
  pacedProgress,
  paceLinkedIn,
  paceWords,
  planLinkedInFor,
  progressWords,
} from './linkedinPace';
import { cancelSend, isScheduled, moveToNextDay, sendNow } from './queue';
import { approveAndSend, sendDueQueued } from './send';
import { refreshSyncStatus, writeFromServer } from './serverSync';

// pacing is switched off in the live version (PACING_ENABLED in core, docs/pacing.md); these tests keep it working, with
// the switch on, for when it comes back
vi.mock('@orbit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core')>()),
  PACING_ENABLED: true,
}));

/**
 * Send to many's one click on LinkedIn in the app: the words of the pop-up and the progress line, the approvals the
 * click makes on an account (the server holds each for its time, and the queue's actions are the student's own press
 * again), and this browser's outbox for a student without an account: one at a time at the pace, checked right before
 * each goes, never a burst. LinkedIn is the demo's made-up one or the fake server: nothing is sent anywhere.
 */

const TZ = 'America/New_York';
/** Tuesday 6 October 2026, 10:00 in New York */
const NOW = new Date('2026-10-06T14:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;
const AT = '2026-10-01T12:00:00.000Z';
const BODY = 'Hi, would you have 15 minutes in the next couple of weeks to tell me how you got into product?';

function person(id: string, userId: string, name: string, org = 'Stripe'): Person {
  const [first, last] = name.split(' ');
  return {
    id,
    userId,
    displayName: name,
    firstName: first!,
    lastName: last,
    nameNormalized: name.toLowerCase(),
    emails: [],
    linkedinSlug: name.toLowerCase().replace(' ', '-'),
    linkedinUrl: `https://www.linkedin.com/in/${name.toLowerCase().replace(' ', '-')}`,
    linkedinConnectedOn: '2025-01-10',
    currentOrganizationRaw: org,
    tieScore: 30,
    relationshipType: 'unknown',
    strength: 0.3,
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  } as Person;
}

describe('the words', () => {
  it('the progress line: how many went, and when the next goes', () => {
    const p = {
      total: 12,
      sent: 3,
      waiting: 9,
      stopped: 0,
      nextAt: new Date(NOW.getTime() + 70 * SEC).toISOString(),
    };
    expect(progressWords(p, NOW, TZ)).toBe('3 of 12 sent. Next in about 1 minute.');
    expect(progressWords({ ...p, nextAt: new Date(NOW.getTime() + 8 * MIN).toISOString() }, NOW, TZ)).toBe(
      '3 of 12 sent. Next in about 8 minutes.',
    );
    // one already due reads as about a minute, never "0 minutes" or a time past
    expect(progressWords({ ...p, nextAt: new Date(NOW.getTime() - 5 * SEC).toISOString() }, NOW, TZ)).toBe(
      '3 of 12 sent. Next in about 1 minute.',
    );
    expect(progressWords({ ...p, sent: 10, waiting: 2, nextAt: '2026-10-07T13:04:00.000Z' }, NOW, TZ)).toBe(
      '10 of 12 sent. Next tomorrow at 9:04 am.',
    );
    expect(progressWords({ ...p, sent: 12, waiting: 0 }, NOW, TZ)).toBe('All 12 sent.');
    expect(progressWords({ ...p, sent: 10, waiting: 0, stopped: 2 }, NOW, TZ)).toBe(
      '10 of 12 sent. 2 were held back.',
    );
  });

  it('the pop-up’s words for an early morning click wait for the student’s day', () => {
    const early = new Date('2026-10-06T11:00:00Z'); // 7:00
    const w = paceWords(
      [{ at: new Date('2026-10-06T13:04:00Z') }, { at: new Date('2026-10-06T13:06:00Z') }],
      { now: early, zone: TZ, server: true },
    );
    expect(w.lines[1]).toBe('The first goes at 9:04 am, when your day starts; the last at 9:06 am.');
  });
});

describe('on an account: the server holds each for its time', () => {
  let api: FakeOrbitApi;
  let user: User;
  const ids = ['3a1f6c2e-8b4d-4e57-9c10-6d2e1f0a9b31', '3a1f6c2e-8b4d-4e57-9c10-6d2e1f0a9b32'];
  const people = ['5b1f6c2e-8b4d-4e57-9c10-6d2e1f0a9b31', '5b1f6c2e-8b4d-4e57-9c10-6d2e1f0a9b32'];

  beforeEach(async () => {
    // the page's clock and the fake server's read the same Tuesday morning
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    await wipeDatabase();
    const signedIn = await signInToFakeApi();
    api = signedIn.api;
    user = { ...(signedIn.user as unknown as User), timezone: TZ };
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    for (const [i, name] of ['Sam Lee', 'Noor Haddad'].entries()) {
      await db.people.put(person(people[i]!, user.id, name, i ? 'Figma' : 'Stripe'));
      const draft = {
        id: ids[i]!,
        personId: people[i]!,
        chatId: null,
        goalId: null,
        channel: 'linkedin' as const,
        kind: 'outreach' as const,
        subject: null,
        body: BODY,
        status: 'draft' as const,
        sendAt: null,
        sentAt: null,
        validator: { ok: true, issues: [], words: 20, grade: 6 },
        generatedBy: 'template' as const,
        hooks: [],
        needsInput: [],
        createdAt: AT,
        updatedAt: AT,
      };
      api.state.drafts.set(draft.id, { ...draft });
      await writeFromServer('drafts', [{ ...draft }], user.id);
    }
  });
  afterEach(async () => {
    await leaveFakeApi();
    vi.useRealTimers();
  });

  const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');

  it('the click approves each with its time, as the student’s paced approval; the first goes now', async () => {
    const drafts = (await db.outbound.bulkGet(ids)) as OutboundMessage[];
    const plan = await planLinkedInFor(user, drafts, NOW);
    expect(plan.map((p) => p.at.getTime() - NOW.getTime())[0]).toBe(0);
    const gap = plan[1]!.at.getTime() - plan[0]!.at.getTime();
    expect(gap).toBeGreaterThanOrEqual(LINKEDIN_PACE.gapSec.min * SEC);
    expect(gap).toBeLessThanOrEqual(LINKEDIN_PACE.gapSec.max * SEC);
    const out = await paceLinkedIn(user, undefined, plan, NOW);
    expect(out.every((o) => o.ok)).toBe(true);
    const calls = approvals();
    expect(calls).toHaveLength(2);
    for (const [i, c] of calls.entries())
      expect(c.body).toMatchObject({
        draftId: plan[i]!.id,
        confirm: true,
        paced: true,
        sendAt: plan[i]!.at.toISOString(),
        clickedAt: NOW.toISOString(),
      });
    // the first went at the click; the second waits for its time, under Drafts, Scheduled
    const [first, second] = (await db.outbound.bulkGet(plan.map((p) => p.id))) as OutboundMessage[];
    expect(first!.status).toBe('sent');
    expect(second!.status).toBe('approved');
    expect(second!.sendAt).toBe(plan[1]!.at.toISOString());
    expect(isScheduled(second!, NOW.getTime())).toBe(true);
    expect(await pacedProgress(plan.map((p) => p.id))).toMatchObject({ total: 2, sent: 1, waiting: 1 });
    // what the plan counts next time: the one still waiting (with a gap kept after it)
    expect((await linkedInTaken(user.id, TZ, NOW)).map((t) => t.at.toISOString())).toContain(
      plan[1]!.at.toISOString(),
    );
  });

  it('Next day is the student’s own press again, in their daytime; Cancel stops it on the server', async () => {
    const drafts = (await db.outbound.bulkGet(ids)) as OutboundMessage[];
    const plan = await planLinkedInFor(user, drafts, NOW);
    await paceLinkedIn(user, undefined, plan, NOW);
    const waiting = (await db.outbound.get(plan[1]!.id))!;
    expect(waiting.status).toBe('approved');
    vi.setSystemTime(new Date(NOW.getTime() + 30 * SEC));
    const moved = await moveToNextDay(user, waiting);
    expect(moved).toBeDefined();
    expect(zonedParts(moved!, TZ).key).toBe('2026-10-07');
    const p = zonedParts(moved!, TZ);
    expect(p.hour).toBeGreaterThanOrEqual(LINKEDIN_PACE.day.start.hour);
    expect(p.hour).toBeLessThan(LINKEDIN_PACE.day.end.hour);
    expect(approvals().at(-1)!.body).toMatchObject({
      draftId: waiting.id,
      confirm: true,
      paced: true,
      sendAt: moved!.toISOString(),
    });
    const after = (await db.outbound.get(plan[1]!.id))!;
    expect(after.status).toBe('approved');
    expect(await cancelSend(user, after)).toBe(true);
    expect(api.calls.filter((c) => c.route === '/drafts/cancel')).toHaveLength(1);
    // stopped by the student: theirs to approve again from Drafts, as an email the server held
    expect((await db.outbound.get(plan[1]!.id))!.status).toBe('cancelled');
    expect(api.state.drafts.get(plan[1]!.id)!.status).toBe('cancelled');
  });

  it('Send now asks the server to send it now, as the student’s paced approval', async () => {
    const drafts = (await db.outbound.bulkGet(ids)) as OutboundMessage[];
    const plan = await planLinkedInFor(user, drafts, NOW);
    await paceLinkedIn(user, undefined, plan, NOW);
    const waiting = (await db.outbound.get(plan[1]!.id))!;
    expect(await sendNow(user, waiting)).toBe(true);
    const call = approvals().at(-1)!;
    expect(call.body).toMatchObject({ draftId: waiting.id, confirm: true, paced: true });
    expect(
      Date.parse(String(call.body.sendAt)) - Date.parse(String(call.body.clickedAt)),
    ).toBeLessThanOrEqual(5_000);
  });

  it('a LinkedIn message gets a time only from the one click', async () => {
    const r = await approveAndSend(user, ids[0]!, BODY, undefined, NOW, {
      scheduleAt: new Date(NOW.getTime() + 10 * MIN),
    });
    expect(r.ok).toBe(false);
    expect(approvals()).toHaveLength(0);
  });
});

describe('without an account: this browser’s outbox keeps the pace', () => {
  const user = { id: 'u_paced_local', timezone: TZ, firstName: 'Maya', email: 'maya@example.com' } as User;
  const ids = ['out_a', 'out_b', 'out_c'];

  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
    await db.integrations.put({
      id: 'int_li',
      userId: user.id,
      provider: 'linkedin_live',
      externalAccountId: 'acc_local',
      accessToken: 'tok_local',
      status: 'active',
      scopes: [],
      syncState: {},
      connectedAt: AT,
    } as IntegrationAccount);
    for (const [i, name] of ['Ann Ames', 'Ben Burr', 'Cy Cole'].entries()) {
      const pid = `p_${i}`;
      await db.people.put(person(pid, user.id, name, ['Stripe', 'Ramp', 'Figma'][i]));
      await db.outbound.put({
        id: ids[i]!,
        userId: user.id,
        personId: pid,
        channel: 'linkedin',
        kind: 'outreach',
        bodyDraft: BODY,
        status: 'draft',
        generatedBy: 'template',
        createdAt: AT,
      });
    }
  });
  afterEach(() => {
    setConnectorsMockForTests(undefined);
  });

  async function clicked(): Promise<PacedPlanItem[]> {
    const drafts = (await db.outbound.bulkGet(ids)) as OutboundMessage[];
    const plan = await planLinkedInFor(user, drafts, NOW);
    const out = await paceLinkedIn(user, undefined, plan, NOW);
    expect(out.every((o) => o.ok)).toBe(true);
    return plan;
  }
  const statuses = async () => (await db.outbound.bulkGet(ids)).map((o) => o?.status);

  it('each waits in the outbox for its time and goes then, a gap apart', async () => {
    const plan = await clicked();
    expect(await statuses()).toEqual(['queued', 'queued', 'queued']);
    // the first goes at the click
    let r = await sendDueQueued(user, new Date(NOW.getTime() + SEC));
    expect(r).toEqual([{ id: plan[0]!.id, ok: true }]);
    // the second at its time, not before
    r = await sendDueQueued(user, new Date(plan[1]!.at.getTime() - SEC));
    expect(r).toEqual([]);
    r = await sendDueQueued(user, new Date(plan[1]!.at.getTime() + SEC));
    expect(r).toEqual([{ id: plan[1]!.id, ok: true }]);
    const sent = (await db.outbound.bulkGet([plan[0]!.id, plan[1]!.id])) as OutboundMessage[];
    expect(Date.parse(sent[1]!.sentAt!) - Date.parse(sent[0]!.sentAt!)).toBeGreaterThanOrEqual(
      LINKEDIN_PACE.gapSec.min * SEC,
    );
  });

  it('a backlog (Orbit was closed) never goes in a burst: one, then the next a gap later', async () => {
    const plan = await clicked();
    const late = new Date(NOW.getTime() + 60 * MIN);
    const r = await sendDueQueued(user, late);
    expect(r).toHaveLength(1);
    const rest = (await db.outbound.bulkGet(plan.slice(1).map((p) => p.id))) as OutboundMessage[];
    for (const o of rest) {
      expect(o.status).toBe('queued');
      expect(Date.parse(o.sendAt!) - late.getTime()).toBeGreaterThanOrEqual(LINKEDIN_PACE.gapSec.min * SEC);
    }
  });

  it('at night it waits for the student’s morning', async () => {
    await clicked();
    const night = new Date('2026-10-07T02:30:00Z'); // 22:30
    expect(await sendDueQueued(user, night)).toEqual([]);
    for (const o of (await db.outbound.bulkGet(ids)) as OutboundMessage[]) {
      expect(o.status).toBe('queued');
      expect(zonedParts(new Date(o.sendAt!), TZ).hour).toBe(LINKEDIN_PACE.day.start.hour);
    }
  });

  it('right before it goes: do-not-contact, a reply since, or a cold pitch hold it back as a draft', async () => {
    const plan = await clicked();
    await db.people.update('p_0', { doNotContact: true });
    await db.chats.put({
      id: 'chat_b',
      userId: user.id,
      personId: 'p_1',
      stage: 'replied',
      stageEnteredAt: NOW.toISOString(),
      lastInboundAt: NOW.toISOString(),
      bumpCount: 0,
      createdAt: AT,
      updatedAt: NOW.toISOString(),
    } as never);
    await db.people.update('p_2', {
      coldPitch: { verdict: 'pitch', by: 'orbit', at: NOW.toISOString() },
    } as never);
    const r = await sendDueQueued(user, new Date(plan[2]!.at.getTime() + 5 * MIN));
    expect(r.map((x) => x.ok)).toEqual([false, false, false]);
    expect(await statuses()).toEqual(['draft', 'draft', 'draft']);
    const errors = (await db.outbound.bulkGet(ids)).map((o) => o?.error);
    expect(errors[0]).toMatch(/asked not to be contacted/);
    expect(errors[1]).toMatch(/wrote back since/);
    expect(errors[2]).toMatch(/pitched you something/);
  });

  it('over today’s LinkedIn limit it moves to the next morning, still approved', async () => {
    const plan = await clicked();
    for (let i = 0; i < 10; i++)
      await db.outbound.put({
        id: `out_earlier_${i}`,
        userId: user.id,
        personId: 'p_earlier',
        channel: 'linkedin',
        kind: 'outreach',
        bodyDraft: 'earlier',
        status: 'sent',
        sentAt: new Date(NOW.getTime() - (i + 2) * 10 * MIN).toISOString(),
        generatedBy: 'template',
        createdAt: AT,
      });
    expect(await sendDueQueued(user, new Date(NOW.getTime() + SEC))).toEqual([]);
    const first = (await db.outbound.get(plan[0]!.id))!;
    expect(first.status).toBe('queued');
    expect(zonedParts(new Date(first.sendAt!), TZ).key).toBe('2026-10-07');
  });

  it('a cancelled one never goes', async () => {
    const plan = await clicked();
    expect(await cancelSend(user, (await db.outbound.get(plan[0]!.id))!)).toBe(true);
    expect(await sendDueQueued(user, new Date(NOW.getTime() + SEC))).toEqual([]);
    expect((await db.outbound.get(plan[0]!.id))!.status).toBe('draft');
  });
});
