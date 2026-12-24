import type { Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { GMAIL_SEND_SCOPE } from '../integrations/google';
import { setOrbitApiFetchForTests } from '../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { approvalJobs, keepApproving, keptApprovals } from './approving';
import { type LateNotice, onLateNotice } from './lateNotice';
import { approveAndSend, resumeApprovals, setSendRetryForTests, undoQueued } from './send';
import { refreshSyncStatus, writeFromServer } from './serverSync';

/**
 * Plan 29 §B2.1: for an account, the server is the sender. An approved email goes to /drafts/approve with the words as
 * the student left them and the undo window, comes back as the server's draft, and an undo stops it there. Without a
 * server Gmail that may send, the browser's own path is unchanged.
 */

const DRAFT_ID = '7d1f0c52-5b8e-4a55-9a43-2f1c3b7e9a10';
let api: FakeOrbitApi;
let user: User;

beforeEach(async () => {
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  user = signedIn.user as unknown as User;
  const at = '2026-10-06T12:00:00.000Z';
  await db.people.put({
    id: 'p_ivy',
    userId: user.id,
    displayName: 'Ivy Chen',
    firstName: 'Ivy',
    lastName: 'Chen',
    nameNormalized: 'ivy chen',
    emails: ['ivy@example.com'],
    primaryEmail: 'ivy@example.com',
    tieScore: 60,
    relationshipType: 'unknown',
    strength: 0.6,
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  const draft = {
    id: DRAFT_ID,
    personId: 'p_ivy',
    chatId: null,
    goalId: null,
    channel: 'gmail' as const,
    kind: 'first_touch' as const,
    subject: 'Your talk on payments retries',
    body: 'Hi Ivy,\n\nYour talk on payments retries was the clearest thing I read this term. Would you have 15 minutes next week for two questions about how your team picks what to automate?\n\nBest,\nMaya',
    status: 'draft' as const,
    sendAt: null,
    sentAt: null,
    validator: { ok: true, issues: [], words: 40, grade: 7 },
    generatedBy: 'template' as const,
    hooks: [],
    needsInput: [],
    createdAt: at,
    updatedAt: at,
  };
  api.state.drafts.set(DRAFT_ID, { ...draft });
  await writeFromServer('drafts', [{ ...draft, toEmail: 'ivy@example.com' }], user.id);
});
afterEach(async () => {
  await leaveFakeApi();
});

describe('an account approves email on the server (plan 29 §B2.1)', () => {
  it('a send the student scheduled (Schedule send) goes to the server with the time they picked, not the undo window', async () => {
    api.state.status.google.scopes = [GMAIL_SEND_SCOPE];
    await refreshSyncStatus();
    const local = (await db.outbound.get(DRAFT_ID))!;
    const at = new Date('2026-10-07T12:40:00.000Z');
    const r = await approveAndSend(
      user,
      DRAFT_ID,
      local.bodyDraft,
      local.subject,
      new Date('2026-10-06T18:00:00Z'),
      {
        scheduleAt: at,
        pickedTime: true,
      },
    );
    expect(r).toMatchObject({ ok: true, status: 'scheduled', sendAt: at.toISOString() });
    expect(api.state.drafts.get(DRAFT_ID)?.sendAt).toBe(at.toISOString());
    expect(api.state.drafts.get(DRAFT_ID)?.pickedTime).toBe(true);
  });

  it('a server draft with no address here says what to connect, never that the person has no email', async () => {
    const local = (await db.outbound.get(DRAFT_ID))!;
    const person = (await db.people.get(local.personId))!;
    await db.outbound.update(DRAFT_ID, { toEmail: undefined });
    await db.people.update(person.id, { primaryEmail: undefined });
    const r = await approveAndSend(user, DRAFT_ID, local.bodyDraft, local.subject);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/connect Gmail with permission to send/);
    await db.people.update(person.id, { primaryEmail: person.primaryEmail });
  });

  it("a server draft with no address here goes to the person's own address", async () => {
    const local = (await db.outbound.get(DRAFT_ID))!;
    const person = (await db.people.get(local.personId))!;
    expect(person.primaryEmail).toBeTruthy();
    await db.outbound.update(DRAFT_ID, { toEmail: undefined });
    const r = await approveAndSend(user, DRAFT_ID, local.bodyDraft, local.subject);
    expect(r.ok).toBe(true);
    expect((await db.outbound.get(DRAFT_ID))!.toEmail).toBe(person.primaryEmail);
  });

  it('goes to /drafts/approve with the words and the undo window; undo stops it there', async () => {
    api.state.status.google.scopes = [GMAIL_SEND_SCOPE];
    await refreshSyncStatus();
    const local = (await db.outbound.get(DRAFT_ID))!;
    const body = `${local.bodyDraft}\n`;
    const r = await approveAndSend(user, DRAFT_ID, body, local.subject);
    expect(r).toMatchObject({ ok: true, status: 'scheduled' });
    expect(api.routes()).toContain('/drafts/approve');
    // the browser holds the server's answer and sends nothing itself
    const after = (await db.outbound.get(DRAFT_ID))!;
    expect(after.status).toBe('approved');
    expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('approved');
    // ten seconds, as the browser's own undo window
    const wait = Date.parse(after.sendAt!) - Date.now();
    expect(wait).toBeGreaterThan(5_000);
    expect(wait).toBeLessThanOrEqual(10_500);
    expect(await undoQueued(user, DRAFT_ID)).toBe(true);
    expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('cancelled');
    // the student's draft again here, as the page says; the server takes it when they send it again
    expect((await db.outbound.get(DRAFT_ID))!.status).toBe('draft');
  });

  it('without a server Gmail that may send, the browser path is unchanged', async () => {
    api.state.status.google.scopes = [];
    await refreshSyncStatus();
    const local = (await db.outbound.get(DRAFT_ID))!;
    const r = await approveAndSend(user, DRAFT_ID, local.bodyDraft, local.subject);
    expect(r.ok).toBe(true);
    expect(r.ok && r.status).not.toBe('scheduled');
    expect(api.routes()).not.toContain('/drafts/approve');
  });
});

describe("the page's Send on an account's email reads as sent at once, and the server hears of it behind", () => {
  let notices: LateNotice[];
  let stop: () => void;
  /** every /drafts/approve waits until `release`, as a slow connection does; `down` makes it unreachable */
  function slowApprove() {
    const real = api.fetch as typeof fetch;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const state = { down: 0, asked: 0 };
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/drafts/approve')) {
        state.asked++;
        await gate;
        if (state.down > 0) {
          state.down--;
          throw new TypeError('Failed to fetch');
        }
      }
      return real(input, init);
    });
    return { release, state };
  }
  const settled = async () => {
    for (let i = 0; i < 100 && approvalJobs.size; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 20));
  };
  const row = async () => (await db.outbound.get(DRAFT_ID))!;
  const press = async (more: Parameters<typeof approveAndSend>[5] = {}) => {
    const d = await row();
    return approveAndSend(user, DRAFT_ID, d.bodyFinal ?? d.bodyDraft, d.subject, new Date(), {
      background: true,
      ...more,
    });
  };
  beforeEach(async () => {
    api.state.status.google.scopes = [GMAIL_SEND_SCOPE];
    await refreshSyncStatus();
    notices = [];
    stop = onLateNotice((n) => notices.push(n));
    setSendRetryForTests([0, 0]);
  });
  afterEach(async () => {
    await settled();
    stop();
    setSendRetryForTests(undefined);
  });

  it('answers before the server has, with the undo window running', async () => {
    const net = slowApprove();
    const r = await press();
    expect(r).toMatchObject({ ok: true, status: 'scheduled' });
    expect((await row()).status).toBe('approved');
    expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('draft');
    // a second press while it is on its way finds nothing to send
    expect(await press()).toMatchObject({ ok: false });
    net.release();
    await settled();
    expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('approved');
    expect((await row()).status).toBe('approved');
    expect(net.state.asked).toBe(1);
    expect(await keptApprovals(user.id)).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('a check that fails here is said on the spot, and nothing is asked of the server', async () => {
    const net = slowApprove();
    const r = await approveAndSend(user, DRAFT_ID, '   ', 'x', new Date(), { background: true });
    expect(r).toMatchObject({ ok: false, error: 'The message is empty.' });
    expect(net.state.asked).toBe(0);
    net.release();
  });

  it('puts the draft back with the reason when the server refuses, in the place of the countdown', async () => {
    const net = slowApprove();
    await press();
    api.state.drafts.delete(DRAFT_ID);
    net.release();
    await settled();
    expect((await row()).status).toBe('draft');
    expect((await row()).sendAt).toBeUndefined();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ tone: 'bad', about: `send:${DRAFT_ID}` });
    expect(notices[0]!.text).toContain('Your email to Ivy did not go.');
    expect(await keptApprovals(user.id)).toEqual([]);
  });

  it('asks again when the server could not be reached, then puts it back and says so', async () => {
    const net = slowApprove();
    net.state.down = 1;
    await press();
    net.release();
    await settled();
    expect(net.state.asked).toBe(2);
    expect((await row()).status).toBe('approved');
    expect(notices).toEqual([]);

    await undoQueued(user, DRAFT_ID);
    const off = slowApprove();
    off.state.down = 9;
    off.release();
    await press();
    await settled();
    expect(off.state.asked).toBe(3);
    expect((await row()).status).not.toBe('approved');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain('did not go');
  });

  it('Undo while it is on its way: the draft is back at once and the server is told to stop', async () => {
    const net = slowApprove();
    await press();
    await new Promise((r) => setTimeout(r, 20));
    expect(await undoQueued(user, DRAFT_ID, { background: true })).toBe(true);
    expect((await row()).status).toBe('draft');
    net.release();
    await settled();
    expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('cancelled');
    expect((await row()).status).not.toBe('approved');
    expect(await keptApprovals(user.id)).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('sent again after an Undo on the way: the second one goes after the first is stopped', async () => {
    const net = slowApprove();
    await press();
    await new Promise((r) => setTimeout(r, 20));
    await undoQueued(user, DRAFT_ID, { background: true });
    expect(await press()).toMatchObject({ ok: true });
    net.release();
    await settled();
    expect(api.routes().filter((r) => /drafts\/(approve|cancel)/.test(r))).toEqual([
      '/drafts/approve',
      '/drafts/cancel',
      '/drafts/approve',
    ]);
    expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('approved');
    expect((await row()).status).toBe('approved');
  });

  it('Undo after the server has it: back at once, stopped behind', async () => {
    await press();
    await settled();
    expect(await undoQueued(user, DRAFT_ID, { background: true })).toBe(true);
    expect((await row()).status).toBe('draft');
    await settled();
    expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('cancelled');
  });

  describe('Orbit closed in the middle', () => {
    const left = async (at: Date, step: 'approve' | 'cancel' = 'approve') => {
      const d = await row();
      await keepApproving({
        id: DRAFT_ID,
        userId: user.id,
        personId: 'p_ivy',
        serverId: DRAFT_ID,
        at: at.toISOString(),
        step,
        body: d.bodyDraft,
        typed: d.bodyDraft,
        subject: d.subject,
        undoMs: 10_000,
        who: 'Ivy',
        was: { status: 'draft' },
      });
      if (step === 'approve')
        await db.outbound.update(DRAFT_ID, { status: 'approved', sendAt: at.toISOString() });
    };
    it('a send of a moment ago is finished', async () => {
      await left(new Date(Date.now() - 60_000));
      await resumeApprovals(user);
      await settled();
      expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('approved');
      expect(await keptApprovals(user.id)).toEqual([]);
    });
    it('an old one is never sent late: a draft again with the reason', async () => {
      await left(new Date(Date.now() - 3 * 3_600_000));
      await resumeApprovals(user);
      expect(api.routes()).not.toContain('/drafts/approve');
      const d = await row();
      expect(d.status).toBe('failed');
      expect(d.error).toContain('Orbit was closed before this email went');
      expect(notices).toHaveLength(1);
      expect(await keptApprovals(user.id)).toEqual([]);
    });
    it('an Undo that never got through is carried out', async () => {
      api.state.drafts.get(DRAFT_ID)!.status = 'approved';
      await left(new Date(Date.now() - 60_000), 'cancel');
      await resumeApprovals(user);
      await settled();
      expect(api.state.drafts.get(DRAFT_ID)!.status).toBe('cancelled');
      expect(await keptApprovals(user.id)).toEqual([]);
    });
  });
});
