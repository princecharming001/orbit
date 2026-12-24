import type { DraftComposeRequest, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type BatchRow, db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { addPeople, makeBatch, student } from '../test/outreachWorld';
import { saveBatchEdit } from './batch';
import { approveSample, startOutreach, writeGroup, writeSample } from './outreachBatch';
import { addChange, removeChange } from './outreachChanges';
import { setGroupSay } from './outreachGroups';
import { changeHere } from './outreachWords';

let b: BatchRow;
let g: string;
const group = async () => (await db.batches.get(b.id))!.groups!.find((x) => x.id === g)!;
const words = async () => {
  const d = (await db.outbound.get((await group()).sample!.draftId))!;
  return d.bodyFinal ?? d.bodyDraft;
};

describe('changes made with no writer', () => {
  const base = {
    body: 'Hi Ana,\n\nI study at State. I row!\n\nHow do you hire? I am curious.\n\nCould we talk?\n\nSam',
  };
  const said = (c: string) => changeHere(base, [c]);

  it('makes the simple ones', () => {
    expect(said('say Hey instead of Hi').body).toMatch(/^Hey Ana,/);
    expect(said("don't mention row").body).not.toContain('row');
    expect(said('mention that I start in June').body).toContain('I start in June.\n\nCould we talk?');
    expect(said('make it shorter').body).toBe(
      'Hi Ana,\n\nI study at State.\n\nHow do you hire?\n\nCould we talk?\n\nSam',
    );
    expect(said('no exclamation marks').body).toContain('I row.');
  });

  it('says which it could not make, and leaves the words alone', () => {
    for (const c of ['mention their last deal', 'warmer', 'say Hey instead of Dear', "don't mention golf"])
      expect(said(c)).toEqual({ ...base, notApplied: [c] });
  });
});

describe('without an account', () => {
  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
    await db.users.put(student);
    const people = await addPeople(['Ana One', 'Bo Two']);
    b = await makeBatch('email', [{ name: 'A', people, over: { say: 'How does your team hire?' } }]);
    g = 'g_A';
    await writeSample(b.id, g);
  });
  afterEach(() => setConnectorsMockForTests(undefined));

  it('changes the sample from its first words each time, and gives them back', async () => {
    const first = await words();
    await approveSample(b.id, g);
    expect(await addChange(b.id, g, '  say  Hey instead of Hi ')).toMatchObject({ ok: true });
    expect((await group()).changes).toEqual(['say Hey instead of Hi']);
    expect((await group()).sample!.approvedAt).toBeUndefined();
    expect(await words()).toBe(first.replace('Hi ', 'Hey '));
    // one it cannot make is not kept
    expect(await addChange(b.id, g, 'mention their last deal')).toMatchObject({ ok: false });
    expect((await group()).changes).toHaveLength(1);
    await approveSample(b.id, g);
    await writeGroup(b.id, g);
    const bo = (await db.outbound.where('personId').equals('p_bo-two').toArray())[0]!;
    expect(bo.bodyDraft).toMatch(/^Hey Bo,/);
    expect(await removeChange(b.id, g, 'SAY hey instead of hi')).toMatchObject({ ok: true });
    expect(await words()).toBe(first);
    expect((await group()).changes).toBeUndefined();
  });

  it('starts from the student’s own edit after one', async () => {
    const id = (await group()).sample!.draftId;
    await saveBatchEdit(b.id, id, { body: 'Hi Ana,\n\nMine.\n\nSam' });
    await addChange(b.id, g, 'say Hey instead of Hi');
    expect(await words()).toBe('Hey Ana,\n\nMine.\n\nSam');
    await removeChange(b.id, g, 'say Hey instead of Hi');
    expect(await words()).toBe('Hi Ana,\n\nMine.\n\nSam');
  });

  it('ignores empty and repeated ones, and stops at six', async () => {
    await addChange(b.id, g, '   ');
    for (let i = 0; i < 6; i++) await addChange(b.id, g, `mention that I like ${i}`);
    await addChange(b.id, g, 'Mention that I like 3');
    expect((await group()).changes).toHaveLength(6);
    expect(await addChange(b.id, g, 'mention that I row')).toMatchObject({ ok: false });
    expect(await words()).toContain('I like 5.');
  });

  it('never touches a sample that went', async () => {
    const id = (await group()).sample!.draftId;
    await db.outbound.update(id, { status: 'sent' });
    const d = await db.outbound.get(id);
    expect(await addChange(b.id, g, 'say Hey instead of Hi')).toMatchObject({ ok: false });
    expect(await db.outbound.get(id)).toEqual(d);
    expect((await group()).changes).toBeUndefined();
  });
});

describe('with an account', () => {
  let api: FakeOrbitApi;
  let user: User;
  const composes = () =>
    api.calls
      .filter((c) => c.route === '/drafts/compose')
      .map((c) => c.body as unknown as DraftComposeRequest);
  beforeEach(async () => {
    await wipeDatabase();
    ({ api, user } = await signInToFakeApi());
    const names = ['Ana One', 'Bo Two', 'Cy Three'];
    api.state.sourced = names.map(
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
      names.map((name, i) => ({
        id: `rec_${i}`,
        name,
        recommendationId: `rec_${i}`,
        state: 'has_address' as const,
        picked: true,
      })),
    );
    if (!r.ok) throw new Error(r.error);
    b = r.batch;
    g = b.groups![0]!.id;
    await setGroupSay(b.id, g, 'Raising a seed round');
    await writeSample(b.id, g);
  });
  afterEach(leaveFakeApi);

  it('writes it again from the first words with every change, and the rest with them too', async () => {
    const base = await words();
    await addChange(b.id, g, 'warmer');
    await addChange(b.id, g, 'mention their last deal');
    expect(composes().map((c) => c.changes)).toEqual([
      undefined,
      ['warmer'],
      ['warmer', 'mention their last deal'],
    ]);
    for (const c of composes().slice(1)) expect(c.example).toMatchObject({ body: base });
    await approveSample(b.id, g);
    await writeGroup(b.id, g);
    expect(composes()).toHaveLength(5);
    for (const c of composes().slice(3))
      expect(c).toMatchObject({
        example: { body: await words() },
        changes: ['warmer', 'mention their last deal'],
      });
    // the last one taken away costs nothing
    await removeChange(b.id, g, 'mention their last deal');
    await removeChange(b.id, g, 'warmer');
    expect(composes()).toHaveLength(6);
    expect(await words()).toBe(base);
  });

  it('writes once for two changes in a row, with both', async () => {
    const [x, y] = await Promise.all([addChange(b.id, g, 'warmer'), addChange(b.id, g, 'shorter')]);
    expect([x.ok, y.ok]).toEqual([true, true]);
    expect([...(composes().at(-1)!.changes ?? [])].sort()).toEqual(['shorter', 'warmer']);
    expect((await group()).changes).toHaveLength(2);
    expect((await db.batches.get(b.id))!.draftIds).toHaveLength(1);
  });

  it('keeps the old words and drops the tag when the writing ran out', async () => {
    const before = await words();
    const id = (await group()).sample!.draftId;
    api.state.composeLeft = 0;
    expect(await addChange(b.id, g, 'warmer')).toMatchObject({ ok: false, limit: true });
    api.state.composeLeft = undefined;
    // the server wrote a template instead: that has no change in it
    api.state.composeBy = 'template';
    expect(await addChange(b.id, g, 'warmer')).toMatchObject({ ok: false, limit: true });
    expect((await group()).changes).toBeUndefined();
    expect((await group()).sample).toMatchObject({ draftId: id });
    expect(await db.outbound.get(id)).toMatchObject({ status: 'draft' });
    expect(await words()).toBe(before);
  });

  it('keeps an edit made while it was being written', async () => {
    const id = (await group()).sample!.draftId;
    const going = addChange(b.id, g, 'warmer');
    await new Promise((r) => setTimeout(r, 0));
    await saveBatchEdit(b.id, id, { body: 'My own words' });
    expect(await going).toMatchObject({ ok: true });
    expect(composes().at(-1)).toMatchObject({ example: { body: 'My own words' }, changes: ['warmer'] });
    await removeChange(b.id, g, 'warmer');
    expect(await words()).toBe('My own words');
  });

  it('keeps the changes for someone else’s sample', async () => {
    await addChange(b.id, g, 'warmer');
    const r = await writeSample(b.id, g, b.personIds[1]);
    expect(r).toMatchObject({ ok: true, personId: b.personIds[1] });
    // plain first, so the change can be taken away again
    expect(
      composes()
        .slice(-2)
        .map((c) => c.changes),
    ).toEqual([undefined, ['warmer']]);
  });
});
