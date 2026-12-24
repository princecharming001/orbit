import type { OutboundMessage, Person, User } from '@orbit/core';
import { DRAFT_AFTER_ACCEPT, newId } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { GMAIL_SEND_SCOPE } from '../integrations/google';
import { callApi, setOrbitApiFetchForTests } from '../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { advanceWarmup, type FakeOrbitApi } from '../test/fakeOrbitApi';
import { approvalJobs, keptApprovals } from './approving';
import { sendConnectRequest } from './connectRequest';
import { isScheduled } from './heldForTime';
import { type LateNotice, onLateNotice } from './lateNotice';
import {
  type ConnectPress,
  keepPressed,
  resumePressed,
  type SendNowPress,
  setPullLagForTests,
} from './pressed';
import { cancelSend, sendNow } from './queue';
import { approveAndSend, resumeApprovals, setSendRetryForTests } from './send';
import { pullNow, refreshSyncStatus, writeFromServer } from './serverSync';

/**
 * Presses on something that goes out, kept across a reload: Cancel and Send now on a scheduled message, and Connect.
 * A page that goes away is a request that never got its answer; the next start finishes the press for the same draft.
 */

const ID = '7d1f0c52-5b8e-4a55-9a43-2f1c3b7e9a10';
const P = '7c3e1f2a-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
/** the draft a Connect picked for its words before anything else */
const OUT = newId('out');
const AT = '2026-10-06T12:00:00.000Z';
let api: FakeOrbitApi;
let user: User;
let said: LateNotice[];
let later: string;
let stopListening: () => void;

const row = async (id = ID) => (await db.outbound.get(id))!;
const asked = (route: string) => api.calls.filter((c) => c.route === route);
const kept = () => db.kv.where('key').startsWith('pressed:').count();
const settled = async () => {
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 10));
    if (!approvalJobs.size && !(await kept()) && i > 3) return;
  }
};
/** The server cannot be reached for this route, `times` times; `heard` lets it act and loses only its answer. */
function lose(route: string, times: number, heard = false) {
  setOrbitApiFetchForTests(async (input, init) => {
    if (String(input).endsWith(route) && times-- > 0) {
      if (heard) await api.fetch(input, init);
      throw new TypeError('Failed to fetch');
    }
    return api.fetch(input, init);
  });
}
const serverRow = (over: object = {}) => ({
  id: ID,
  personId: P,
  chatId: null,
  goalId: null,
  channel: 'gmail' as const,
  kind: 'first_touch' as const,
  subject: 'Your talk',
  body: 'Hi Ivy, would you have 15 minutes next week?',
  status: 'approved' as const,
  sendAt: later,
  sentAt: null,
  pickedTime: true,
  validator: null,
  generatedBy: 'template' as const,
  hooks: [],
  needsInput: [],
  createdAt: AT,
  updatedAt: AT,
  ...over,
});
/** the next pull brings this draft */
const pulls = (over: object) => {
  api.state.pages = [
    ...api.state.pages,
    { changes: { drafts: [serverRow(over)] } },
  ] as typeof api.state.pages;
};

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = (await signInToFakeApi()) as unknown as { api: FakeOrbitApi; user: User });
  api.state.status.google.scopes = [GMAIL_SEND_SCOPE];
  api.state.linkedin.status = 'active';
  await refreshSyncStatus();
  later = new Date(Date.now() + 3 * 3_600_000).toISOString();
  await db.people.put({
    id: P,
    userId: user.id,
    displayName: 'Ivy Chen',
    firstName: 'Ivy',
    lastName: 'Chen',
    nameNormalized: 'ivy chen',
    emails: ['ivy@example.com'],
    primaryEmail: 'ivy@example.com',
    linkedinUrl: 'https://www.linkedin.com/in/ivychen',
    linkedinSlug: 'ivychen',
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  } as unknown as Person);
  api.state.drafts.set(ID, serverRow() as never);
  await writeFromServer('drafts', [serverRow()], user.id);
  said = [];
  stopListening = onLateNotice((n) => said.push(n));
  setSendRetryForTests([]);
  setPullLagForTests(0);
});
afterEach(async () => {
  await settled();
  stopListening();
  setSendRetryForTests(undefined);
  setPullLagForTests(undefined);
  await leaveFakeApi();
});

describe('Cancel on a scheduled message', () => {
  it('is a draft on the press, and stays one after the server has stopped it', async () => {
    expect(isScheduled(await row())).toBe(true);
    expect(await cancelSend(user, await row(), { background: true })).toBe(true);
    expect(await row()).toMatchObject({ status: 'draft' });
    await settled();
    expect(api.state.drafts.get(ID)!.status).toBe('cancelled');
    pulls({ status: 'cancelled', cancelReason: 'user' });
    await pullNow(user.id);
    expect((await row()).status).toBe('draft');
    expect((await row()).sendAt).toBeUndefined();
    expect(await keptApprovals(user.id)).toEqual([]);
    expect(said).toEqual([]);
  });

  it('that never reached the server is carried out at the next start, and does not read as scheduled until then', async () => {
    lose('/drafts/cancel', 1);
    await cancelSend(user, await row(), { background: true });
    await settled();
    expect(api.state.drafts.get(ID)!.status).toBe('approved');
    expect(said[0]!.text).toMatch(/could not reach its server to stop your email to Ivy\. .* still goes /);
    // what the server still says does not put it back in the list
    pulls({});
    await pullNow(user.id);
    expect((await row()).status).toBe('draft');
    await resumeApprovals(user);
    await settled();
    expect(asked('/drafts/cancel').map((c) => c.body.draftId)).toEqual([ID]);
    expect(api.state.drafts.get(ID)!.status).toBe('cancelled');
    expect(await keptApprovals(user.id)).toEqual([]);
    await resumeApprovals(user);
    await settled();
    expect(asked('/drafts/cancel')).toHaveLength(1);
  });

  it('whose answer was lost: asked again, already cancelled counts as done', async () => {
    lose('/drafts/cancel', 1, true);
    await cancelSend(user, await row(), { background: true });
    await settled();
    said.length = 0;
    await resumeApprovals(user);
    await settled();
    expect((await row()).status).toBe('draft');
    expect(await keptApprovals(user.id)).toEqual([]);
    expect(said).toEqual([]);
  });

  it('too late: the student is told it went out', async () => {
    setOrbitApiFetchForTests(async (input, init) =>
      String(input).endsWith('/drafts/cancel')
        ? new Response(JSON.stringify({ error: { code: 'too_late', message: 'it has already gone out' } }), {
            status: 409,
          })
        : api.fetch(input, init),
    );
    pulls({ status: 'sent', sentAt: new Date().toISOString() });
    await cancelSend(user, await row(), { background: true });
    await settled();
    await pullNow(user.id);
    expect(said.map((n) => n.text)).toEqual(['Too late, your email to Ivy already went out.']);
    expect((await row()).status).toBe('sent');
    expect(await keptApprovals(user.id)).toEqual([]);
  });

  it('sent again before the server heard of the Cancel: the new send holds', async () => {
    lose('/drafts/cancel', 1);
    await cancelSend(user, await row(), { background: true });
    await settled();
    const d = await row();
    await approveAndSend(user, ID, d.bodyFinal ?? d.bodyDraft, d.subject, new Date());
    await resumeApprovals(user);
    await settled();
    expect(asked('/drafts/cancel')).toHaveLength(0);
    expect(api.state.drafts.get(ID)!.status).toBe('approved');
  });
});

describe('Send now on a scheduled message', () => {
  const pressed = async (at: Date): Promise<SendNowPress> => {
    const p: SendNowPress = {
      kind: 'send_now',
      id: `send_now:${ID}`,
      userId: user.id,
      at: at.toISOString(),
      who: 'Ivy',
      draftId: ID,
      personId: P,
      channel: 'gmail',
      sendAt: later,
    };
    await keepPressed(p);
    await db.outbound.update(ID, { sendAt: p.at });
    return p;
  };

  it('does not read as scheduled from the press on, and asks once', async () => {
    const going = sendNow(user, await row());
    await new Promise((r) => setTimeout(r, 0));
    expect(await going).toBe(true);
    expect(isScheduled(await row())).toBe(false);
    expect(asked('/drafts/approve').map((c) => c.body)).toEqual([{ draftId: ID, undoSec: 0 }]);
    expect(await kept()).toBe(0);
  });

  it('could not reach the server: it waits for its own time again', async () => {
    lose('/drafts/approve', 1);
    expect(await sendNow(user, await row())).toBe(false);
    expect((await row()).sendAt).toBe(later);
    expect(await kept()).toBe(0);
  });

  it('cut off by a reload: asked again for the same draft, and not shown as scheduled meanwhile', async () => {
    await pressed(new Date(Date.now() - 2000));
    pulls({});
    await resumePressed(user);
    await settled();
    expect(asked('/drafts/approve').map((c) => c.body)).toEqual([{ draftId: ID, undoSec: 0 }]);
    expect(isScheduled(await row())).toBe(false);
    expect(said).toEqual([]);
  });

  it('that the server already sent is not asked for again', async () => {
    await pressed(new Date(Date.now() - 2000));
    pulls({ status: 'sent', sentAt: new Date().toISOString() });
    await resumePressed(user);
    await settled();
    expect(asked('/drafts/approve')).toEqual([]);
    expect((await row()).status).toBe('sent');
    expect(said).toEqual([]);
  });

  it('nothing is asked before the server has said what it knows', async () => {
    await pressed(new Date(Date.now() - 2000));
    lose('/sync/pull', 2);
    pulls({ status: 'sent', sentAt: new Date().toISOString() });
    await resumePressed(user);
    await settled();
    expect(asked('/drafts/approve')).toEqual([]);
    expect((await row()).status).toBe('sent');
  });

  it('that failed there is told, never asked for again', async () => {
    await pressed(new Date(Date.now() - 2000));
    pulls({ status: 'failed', error: 'gmail_unconfirmed' });
    await resumePressed(user);
    await settled();
    expect(asked('/drafts/approve')).toEqual([]);
    expect(said).toHaveLength(1);
  });

  it('pressed long ago: it waits for its time, and the student is told', async () => {
    await pressed(new Date(Date.now() - 3_600_000));
    await resumePressed(user);
    await settled();
    expect(asked('/drafts/approve')).toEqual([]);
    expect((await row()).sendAt).toBe(later);
    expect(said[0]!.text).toContain('It is still scheduled for');
  });
});

describe('Connect with a note', () => {
  const note = 'Hi Ivy, I liked your talk on payments. Would be glad to connect.';
  const followUp = 'Thanks for connecting, Ivy. Would you have 15 minutes next week?';
  const drafts = async () =>
    (await db.outbound.where('personId').equals(P).toArray()).filter((o) => o.id !== ID);
  /** requests as the server was asked for them, not the follow-ups they approve */
  const requests = () => asked('/drafts/approve').filter((c) => c.body.afterAccept !== true);
  /** the page as it was cut off: the draft claimed here, no answer */
  const cut = async (over: Partial<ConnectPress> = {}, status: OutboundMessage['status'] = 'sending') => {
    const at = over.at ?? new Date(Date.now() - 2000).toISOString();
    const p: ConnectPress = {
      kind: 'connect',
      id: OUT,
      userId: user.id,
      at,
      who: 'Ivy',
      personId: P,
      note,
      followUp,
      ...over,
    };
    await keepPressed(p);
    await db.outbound.put({
      id: p.id,
      userId: user.id,
      personId: P,
      channel: 'linkedin',
      kind: 'outreach',
      bodyDraft: note,
      status,
      sendAt: at,
      generatedBy: 'template',
      createdAt: AT,
    } as OutboundMessage);
    await db.kv.put({
      key: `afteraccept:${P}`,
      value: { personId: P, text: followUp, noteDraftId: p.id, savedAt: AT },
    });
    return p;
  };
  beforeEach(async () => {
    await db.outbound.delete(ID);
  });

  it('is kept while it is on its way and forgotten once the server has answered', async () => {
    let during = 0;
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/drafts/approve')) during = Math.max(during, await kept());
      return api.fetch(input, init);
    });
    const r = await sendConnectRequest(user, { personId: P }, { note, followUp });
    expect(r).toMatchObject({ ok: true, noteWent: true });
    expect(during).toBe(1);
    expect(await kept()).toBe(0);
  });

  it("a card's own Send on a note is kept the same way; a message to a connection never is", async () => {
    const during: number[] = [];
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/drafts/approve')) during.push(await kept());
      return api.fetch(input, init);
    });
    const send = async () => {
      const id = newId('out');
      await db.outbound.put({
        id,
        userId: user.id,
        personId: P,
        channel: 'linkedin',
        kind: 'outreach',
        bodyDraft: note,
        status: 'draft',
        generatedBy: 'template',
        createdAt: AT,
      } as OutboundMessage);
      const r = await approveAndSend(user, id, note, undefined, new Date(), { background: true });
      expect(r.ok).toBe(true);
      for (let i = 0; i < 200 && (await row(id)).status !== 'sent'; i++)
        await new Promise((go) => setTimeout(go, 10));
      expect((await row(id)).status).toBe('sent');
    };
    await send();
    expect(during).toEqual([1]);
    await settled();
    await db.people.update(P, { linkedinConnectedOn: '2026-01-01' });
    await db.outbound.clear();
    await db.chats.clear();
    during.length = 0;
    await send();
    expect(during).toEqual([0]);
  });

  it('cut off by a reload: the same draft is asked for once, and its follow-up approved', async () => {
    await cut();
    await resumePressed(user);
    await settled();
    expect(requests()).toHaveLength(1);
    expect(requests()[0]!.body).toMatchObject({ body: note, confirm: true });
    const mine = await drafts();
    expect(mine.filter((o) => o.status === 'sent').map((o) => o.id)).toEqual([OUT]);
    expect(mine.filter((o) => o.error === DRAFT_AFTER_ACCEPT)).toHaveLength(1);
    expect(mine).toHaveLength(2);
    expect(said).toEqual([]);
    await resumePressed(user);
    await settled();
    expect(requests()).toHaveLength(1);
  });

  it('that already went: nothing is asked for again but the follow-up the page never got to', async () => {
    await cut();
    await db.outbound.update(OUT, { status: 'sent', sentAt: AT });
    await resumePressed(user);
    await settled();
    expect(requests()).toEqual([]);
    expect((await drafts()).filter((o) => o.error === DRAFT_AFTER_ACCEPT)).toHaveLength(1);
  });

  it('LinkedIn never confirmed it: told, not asked for again', async () => {
    await cut();
    await db.outbound.update(OUT, { status: 'failed', error: 'LinkedIn did not confirm it.' });
    await resumePressed(user);
    await settled();
    expect(requests()).toEqual([]);
    expect(said.map((n) => n.text)).toEqual(['Your request to Ivy did not go. LinkedIn did not confirm it.']);
  });

  it('pressed long ago: never sent late on its own', async () => {
    await cut({ at: new Date(Date.now() - 3_600_000).toISOString() }, 'draft');
    await resumePressed(user);
    await settled();
    expect(requests()).toEqual([]);
    expect(said[0]!.text).toContain('Orbit was closed before it was sent. Its words are in Drafts.');
  });

  it('someone from a search who was still being saved: told, and nobody is saved again', async () => {
    await cut({ personId: undefined });
    await resumePressed(user);
    await settled();
    expect(api.routes()).not.toContain('/source/add');
    expect(requests()).toEqual([]);
    expect(said[0]!.text).toContain('Press Connect again.');
  });
});

describe('Warm up', () => {
  const pressedWarmUp = (knew: string[] = []) =>
    keepPressed({
      kind: 'warmup',
      id: `warmup:${P}`,
      userId: user.id,
      at: new Date(Date.now() - 2000).toISOString(),
      who: 'Ivy',
      personId: P,
      source: 'manual',
      knew,
    });
  const started = async () => {
    const r = await callApi('/warmups/go', { personId: P, source: 'manual', needsRequest: true });
    if (!r.ok || !r.value.ok || !r.value.run) throw new Error('not started');
    return r.value.run;
  };

  it('cut off by a reload, and over before the next start: its request shows, and no second one starts', async () => {
    const run = await started();
    advanceWarmup(api, run.id, { steps: 5 });
    await pressedWarmUp();
    await resumePressed(user);
    await settled();
    await expect
      .poll(async () => (await db.chats.where('personId').equals(P).first())?.warmUp?.auto?.runId)
      .toBe(run.id);
    expect(asked('/warmups/go')).toHaveLength(1);
    const chat = (await db.chats.where('personId').equals(P).toArray())[0]!;
    expect(chat.warmUp!.actions.find((a) => a.kind === 'connect')?.doneAt).toBeTruthy();
    expect(chat.connectionRequestedAt).toBeTruthy();
  });

  it('that the server never heard of is asked for once, whatever ended before the press', async () => {
    const before = await started();
    advanceWarmup(api, before.id, { stop: 'cancelled' });
    await pressedWarmUp([before.id]);
    await resumePressed(user);
    await expect.poll(() => asked('/warmups/go').length).toBe(2);
    await settled();
    expect(asked('/warmups/go')).toHaveLength(2);
    expect(await db.warmups.where('personId').equals(P).count()).toBe(2);
  });
});
