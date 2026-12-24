/** Only what the student wants now is ever sent: a message from before a change waits to be written again. */
import type { Person } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BatchRow, db, wipeDatabase } from '../db/schema';
import { demoSend, setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { addDraft, addPeople, makeBatch, student } from '../test/outreachWorld';
import { OVER_LIMIT, saveBatchEdit } from './batch';
import { approveSample, rewriteOne, sampleSays, writeGroup, writeSample } from './outreachBatch';
import {
  draftsOf,
  isCurrent,
  movePeople,
  removeGroup,
  setGroupMode,
  setGroupSay,
  setGroupTemplate,
  setPersonNote,
} from './outreachGroups';
import { defaultSendPick, mayHaveGone, outreachStatus, sendOutreach, standings } from './outreachSend';
import { type AddedGroup, addGroup, undoAddGroup, undoable, undoSplit } from './outreachSplit';
import { emailHeldError } from './send';
import { refreshSyncStatus } from './serverSync';

const live = vi.hoisted(() => ({ sends: [] as string[] }));
vi.mock('./linkedinLive', async (orig) => ({
  ...(await orig<typeof import('./linkedinLive')>()),
  linkedInSendWay: async () => ({ inApp: true }),
  linkedInSendActive: async () => true,
  sendLinkedInLive: async (_u: unknown, p: { id: string }, _t: string, invite: boolean) => {
    live.sends.push(p.id);
    return { ok: true, invited: invite };
  },
}));

let b: BatchRow;
let people: Person[];
const now = async () => (await db.batches.get(b.id))!;
const drafts = async () => draftsOf(await now());
const words = async (id: string) => {
  const d = (await drafts()).get(id);
  return d && (d.bodyFinal ?? d.bodyDraft);
};
const [ANA, BO, CY, DI] = ['p_ana-one', 'p_bo-two', 'p_cy-three', 'p_di-four'] as const;

/** Group A (Ana, Bo, Cy) sampled, approved and written; group B is Di. */
async function written(): Promise<void> {
  const s = await writeSample(b.id, 'g_A');
  if (!s.ok) throw new Error(s.error);
  await approveSample(b.id, 'g_A');
  expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 2 });
}

describe('without an account', () => {
  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
    demoSend.direct = true;
    live.sends = [];
    await db.users.put(student);
    people = await addPeople(['Ana One', 'Bo Two', 'Cy Three', 'Di Four']);
    b = await makeBatch('email', [
      { name: 'A', people: people.slice(0, 3), over: { say: 'I would like to hear how your team hires' } },
      { name: 'B', people: people.slice(3), over: { say: 'Ask about their product' } },
    ]);
  });
  afterEach(() => {
    setConnectorsMockForTests(undefined);
    demoSend.direct = false;
  });

  it('never sends what was written for an old ask, and writes it all again once the new one is approved', async () => {
    await written();
    expect(await defaultSendPick(b.id)).toEqual([ANA, BO, CY]);
    await setGroupSay(b.id, 'g_A', 'I built an app for recruiters');
    // the old sample cannot be approved for the new words
    expect(await approveSample(b.id, 'g_A')).toBe(false);
    expect(await defaultSendPick(b.id)).toEqual([]);
    expect((await outreachStatus(b.id))!.groups.g_A).toMatchObject({ to_write: 3, ready: 0 });
    // picked anyway (another tab): still not sent
    expect(await sendOutreach(b.id, { personIds: [ANA, BO] })).toMatchObject({ sent: [] });
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ ok: false });

    const s = await writeSample(b.id, 'g_A');
    if (!s.ok) throw new Error(s.error);
    expect(s.personId).toBe(ANA);
    expect(s.draft.bodyDraft).toContain('I built an app for recruiters');
    await approveSample(b.id, 'g_A');
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 2, left: 0 });
    expect(await words(BO)).toContain('I built an app for recruiters');
    expect(await words(BO)).not.toContain('how your team hires');
    expect(await defaultSendPick(b.id)).toEqual([ANA, BO, CY]);
  });

  it('takes an edit or a change to an approved sample to everyone, and asks for no writing when nothing changed', async () => {
    await written();
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 0 });
    await approveSample(b.id, 'g_A');
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 0 });

    const id = (await now()).groups![0]!.sample!.draftId;
    await saveBatchEdit(b.id, id, { body: 'Hi Ana,\n\nMine now.\n\nSam' });
    // the sample reads differently from what the rest follow, so its step is not done
    expect((await now()).groups![0]!.sample!.said).not.toBe(sampleSays((await db.outbound.get(id))!));
    await approveSample(b.id, 'g_A');
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 2 });
    expect(await words(CY)).toBe('Hi Cy,\n\nMine now.\n\nSam');
  });

  it('asks for a new sample, for someone else, when the first one already went', async () => {
    await written();
    await sendOutreach(b.id, { personIds: [ANA] });
    await setPersonNote(b.id, ANA, 'A line');
    // nothing the group is told changed: the sample that went is still the one
    expect(await writeSample(b.id, 'g_A')).toMatchObject({ ok: true, personId: ANA });
    await setGroupSay(b.id, 'g_A', 'I built an app for recruiters');
    const s = await writeSample(b.id, 'g_A');
    expect(s).toMatchObject({ ok: true, personId: BO });
    expect(s.ok && s.draft.bodyDraft).toContain('I built an app for recruiters');
    await approveSample(b.id, 'g_A');
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 1 });
    expect(await words(CY)).toContain('I built an app for recruiters');
    expect(await defaultSendPick(b.id)).toEqual([BO, CY]);
    expect(await words(ANA)).toContain('how your team hires');
  });

  it('leaves a message the student edited alone, and sends it', async () => {
    await written();
    await saveBatchEdit(b.id, (await drafts()).get(BO)!.id, { body: 'My own words' });
    await setGroupSay(b.id, 'g_A', 'Something else');
    expect(await defaultSendPick(b.id)).toEqual([BO]);
    expect(await words(BO)).toBe('My own words');
  });

  it('gives a changed message for all to everyone who has the old one', async () => {
    await setGroupMode(b.id, 'g_A', 'same');
    await written();
    const id = (await now()).groups![0]!.sample!.draftId;
    await saveBatchEdit(b.id, id, { subject: 'New', body: 'Hi Ana, new words' });
    await approveSample(b.id, 'g_A');
    expect(await words(CY)).toBe('Hi Cy, new words');
    expect(await words(ANA)).toBe('Hi Ana, new words');
    expect(await defaultSendPick(b.id)).toEqual([ANA, BO, CY]);
  });

  it('writes one person again when a line about them came later', async () => {
    await written();
    await setPersonNote(b.id, BO, 'We met at the mixer');
    expect(await defaultSendPick(b.id)).toEqual([ANA, CY]);
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 1 });
    expect(await defaultSendPick(b.id)).toEqual([ANA, BO, CY]);
  });

  it('stops when the group is told something else on the way', async () => {
    const s = await writeSample(b.id, 'g_A');
    if (!s.ok) throw new Error(s.error);
    await approveSample(b.id, 'g_A');
    const r = await writeGroup(b.id, 'g_A', {
      onProgress: (n) => {
        if (n === 1) void setGroupSay(b.id, 'g_A', 'New');
      },
    });
    expect(r).toMatchObject({ written: 1, left: 1, stopped: true });
    expect(await defaultSendPick(b.id)).toEqual([]);
  });

  it('never gives someone the old group’s message, whenever they are moved while it is written', async () => {
    for (const ticks of [0, 2, 5, 9, 14, 20, 30]) {
      await setGroupSay(b.id, 'g_A', `Ask ${ticks}`);
      const s = await writeSample(b.id, 'g_A');
      if (!s.ok) throw new Error(s.error);
      await approveSample(b.id, 'g_A');
      const writing = writeGroup(b.id, 'g_A');
      for (let i = 0; i < ticks; i++) await db.batches.count();
      await movePeople(b.id, [BO], 'g_B');
      await writing;
      const d = (await drafts()).get(BO);
      expect(!d || !isCurrent(await now(), d), `after ${ticks}`).toBe(true);
      expect((await standings(await now())).get(BO)).toBe('to_write');
      await movePeople(b.id, [BO], 'g_A');
    }
  });

  it('keeps the student’s own message while Orbit writes, and gives it back', async () => {
    const own = { subject: 'Hello', body: 'Hi {first}, mine' };
    await setGroupMode(b.id, 'g_A', 'mine');
    await setGroupTemplate(b.id, 'g_A', own);
    await setGroupMode(b.id, 'g_A', 'each');
    expect((await now()).groups![0]!.template).toBeUndefined();
    await setGroupMode(b.id, 'g_A', 'mine');
    expect((await now()).groups![0]!.template).toEqual(own);
  });

  it('undoes a move and a removal with the messages, the sample and what the group was told', async () => {
    await written();
    const before = await now();
    for (const change of [() => movePeople(b.id, [ANA, BO], 'g_B'), () => removeGroup(b.id, 'g_A')]) {
      const undo = await undoable(b.id, change);
      expect((await now()).groupOf).not.toEqual(before.groupOf);
      expect(await undoSplit(b.id, undo!)).toBe(true);
      const after = await now();
      expect({ ...after, draftIds: [...after.draftIds].sort() }).toEqual({
        ...before,
        draftIds: [...before.draftIds].sort(),
      });
      expect(await defaultSendPick(b.id)).toEqual([ANA, BO, CY]);
    }
  });

  it('brings a sample back unapproved when its group was told something else since', async () => {
    await db.people.update(ANA, { currentTitle: 'Partner' });
    await written();
    const r = (await addGroup(b.id, 'Partners')) as AddedGroup;
    expect(r.moved).toEqual([{ personId: ANA, from: 'g_A' }]);
    await setGroupSay(b.id, 'g_A', 'New words');
    await undoAddGroup(b.id, r);
    const g = (await now()).groups![0]!;
    expect(g.sample).toMatchObject({ personId: ANA });
    expect(g.sample!.approvedAt).toBeUndefined();
    expect(await defaultSendPick(b.id)).toEqual([]);
  });

  it('never picks one that may have gone, or whose address failed', async () => {
    const d = await addDraft(b, DI, { status: 'failed', error: 'gmail_unconfirmed' });
    expect(mayHaveGone(d)).toBe(true);
    expect(await defaultSendPick(b.id)).toEqual([]);
    await addDraft(b, CY);
    expect(await defaultSendPick(b.id)).toEqual([CY]);
    await db.people.update(CY, { emailConfidence: 'invalid' });
    expect(await defaultSendPick(b.id)).toEqual([]);
  });

  it('sends nothing to someone who accepted and then asked not to be contacted', async () => {
    const li = await makeBatch('linkedin', [{ name: 'L', people: people.slice(0, 2) }]);
    for (const p of li.personIds) await addDraft(li, p);
    await sendOutreach(li.id, { personIds: [ANA, BO] });
    expect(live.sends).toEqual([ANA, BO]);
    for (const id of [ANA, BO]) await db.people.update(id, { linkedinConnectedOn: '2026-01-06' });
    await db.people.update(ANA, { doNotContact: true });
    const r = await sendOutreach(li.id, { personIds: [ANA, BO] });
    expect(r.failed).toEqual([{ personId: ANA, error: 'Ana asked not to be contacted' }]);
    expect(live.sends.filter((id) => id === ANA)).toHaveLength(1);
  });
});

describe('with an account', () => {
  afterEach(leaveFakeApi);

  it('says why an email was held, and never passes a template off as written for them', async () => {
    await wipeDatabase();
    const { api, user } = await signInToFakeApi();
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    await refreshSyncStatus();
    const { startOutreach } = await import('./outreachBatch');
    api.state.sourced = ['Ana One', 'Bo Two'].map(
      (name, i) =>
        ({
          id: `rec_${i}`,
          name,
          email: `p${i}@acme.com`,
          emailConfidence: 'page',
        }) as (typeof api.state.sourced)[number],
    );
    const r = await startOutreach(
      user,
      { channel: 'email', purpose: 'investors', title: 'T', query: 'q' },
      ['Ana One', 'Bo Two'].map((name, i) => ({
        id: `rec_${i}`,
        name,
        state: 'has_address' as const,
        picked: true,
        recommendationId: `rec_${i}`,
      })),
    );
    if (!r.ok) throw new Error(r.error);
    await r.lookups;
    b = r.batch;
    const g = b.groups![0]!.id;
    await setGroupSay(b.id, g, 'Raising a seed round');

    api.state.composeBy = 'template';
    expect(await writeSample(b.id, g)).toMatchObject({ ok: false, limit: true });
    expect((await now()).draftIds).toEqual([]);
    api.state.composeBy = undefined;
    const s = await writeSample(b.id, g);
    if (!s.ok) throw new Error(s.error);
    api.state.composeBy = 'template';
    expect(await rewriteOne(b.id, s.personId, 'A line')).toMatchObject({ ok: false, limit: true });
    // the old one is back, with the line it was written with
    expect((await drafts()).get(s.personId)!.id).toBe(s.draft.id);
    expect((await now()).notes?.[s.personId]).toBeUndefined();
    await approveSample(b.id, g);

    api.state.emailHeld = 'email_invalid';
    const sent = await sendOutreach(b.id, { personIds: [s.personId] });
    expect(sent).toMatchObject({
      sent: [],
      failed: [{ personId: s.personId, error: emailHeldError('email_invalid') }],
    });
    // Gmail's own day is full: it stays a draft with whoever is left, and says so
    api.state.emailHeld = 'gmail_daily_cap';
    expect(await sendOutreach(b.id, { personIds: [s.personId] })).toMatchObject({
      sent: [],
      failed: [],
      left: [s.personId],
      limitText: OVER_LIMIT,
    });
  });
});
