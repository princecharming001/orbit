import type { OutreachSplitRequest, Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type BatchRow, db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { addDraft, addPerson, makeBatch, student } from '../test/outreachWorld';
import { saveBatchEdit } from './batch';
import type { OutreachPerson } from './outreachFind';
import { askKey, movePeople, peopleIn, setGroupSay, setPersonNote } from './outreachGroups';
import {
  type AddedGroup,
  addGroup,
  emptyGroup,
  groupsFromMessage,
  splitBy,
  splitByWords,
  undoAddGroup,
  undoSplit,
} from './outreachSplit';

let b: BatchRow;
const now = async () => (await db.batches.get(b.id))!;
/** The groups as they are, by name. */
const shape = async () => {
  const x = await now();
  return Object.fromEntries(x.groups!.map((g) => [g.name, peopleIn(x, g.id)]));
};
const status = async (id: string) => (await db.outbound.get(id))!.status;
const people = async (over: Partial<Person> = {}) => [
  await addPerson('Ana One', { currentTitle: 'Partner', currentOrganizationRaw: 'Seed Fund', ...over }),
  await addPerson('Bo Two', { currentTitle: 'Partner', currentOrganizationRaw: 'Big Fund', ...over }),
  await addPerson('Cy Three', {
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Stripe',
    ...over,
  }),
  await addPerson('Di Four', { currentTitle: 'Software Engineer', currentOrganizationRaw: 'Acme', ...over }),
  await addPerson('Ed Five', { currentTitle: 'Chief of Staff', currentOrganizationRaw: 'Stripe', ...over }),
];
const [ANA, BO, CY, DI, ED] = ['p_ana-one', 'p_bo-two', 'p_cy-three', 'p_di-four', 'p_ed-five'] as const;
const giveSample = (draftId: string) =>
  db.batches
    .where('id')
    .equals(b.id)
    .modify((x) => {
      const g = x.groups![1]!;
      g.sample = { personId: CY, draftId, approvedAt: 1, asked: askKey(g) };
    });

describe('changing the split, with no account', () => {
  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(student);
    const [ana, bo, ...rest] = await people();
    b = await makeBatch('email', [
      { name: 'Partner', people: [ana!, bo!], over: { say: 'Raising a round', changes: ['Shorter'] } },
      { name: 'Others', people: rest, over: { say: 'Ask about hiring' } },
    ]);
  });

  it('splits by the student’s words: the first group named wins, everyone else is last', async () => {
    const r = await splitByWords(b.id, 'people at Stripe, engineers, partner');
    expect(r).toMatchObject({ ok: true, loses: { groups: ['Others'], messages: 0 } });
    // Cy is an engineer at Stripe: in the first of the two
    expect(await shape()).toEqual({ 'People at Stripe': [CY, ED], Engineers: [DI], Partner: [ANA, BO] });
    expect((await now()).outreach).toMatchObject({
      by: 'own',
      byWords: 'people at Stripe, engineers, partner',
    });
    // the name stayed, and so did all it was told
    expect((await now()).groups![2]).toMatchObject({
      id: 'g_Partner',
      say: 'Raising a round',
      changes: ['Shorter'],
    });
    await splitByWords(b.id, 'the rest, engineers');
    expect(await shape()).toEqual({ Engineers: [CY, DI], 'Everyone else': [ANA, BO, ED] });
    expect(Object.keys(await shape())).toEqual(['Engineers', 'Everyone else']);
  });

  it('changes nothing when the words fit nobody', async () => {
    expect(await splitByWords(b.id, 'astronauts and whales')).toMatchObject({ ok: false });
    expect(await splitByWords(b.id, '  ')).toMatchObject({ ok: false });
    expect((await now()).groups).toEqual(b.groups);
  });

  it('splits Orbit’s own ways, and says which', async () => {
    expect(await splitBy(b.id, 'company')).toMatchObject({ ok: true });
    expect((await now()).outreach).toMatchObject({ by: 'company' });
    expect(
      Object.values(await shape())
        .flat()
        .sort(),
    ).toEqual([ANA, BO, CY, DI, ED]);
    expect(await splitByWords(b.id, 'by role')).toMatchObject({ ok: true });
    await splitBy(b.id, 'none');
    expect(await shape()).toEqual({ Everyone: [ANA, BO, CY, DI, ED] });
    expect((await now()).outreach).not.toHaveProperty('byWords');
  });

  it('never touches an edited or sent message, keeps notes, and undo brings the rest back', async () => {
    const plain = await addDraft(b, CY);
    const edited = await addDraft(b, DI);
    const sent = await addDraft(b, ED, { status: 'sent', sentAt: new Date().toISOString() });
    await saveBatchEdit(b.id, edited.id, { body: 'Mine' });
    await setPersonNote(b.id, CY, 'we met');
    await giveSample(plain.id);
    const before = await now();
    const r = await splitByWords(b.id, 'engineers');
    if (!r.ok) throw new Error(r.error);
    expect(r.loses).toEqual({ groups: ['Partner', 'Others'], messages: 1 });
    expect(await status(plain.id)).toBe('cancelled');
    expect(await db.outbound.get(edited.id)).toMatchObject({ status: 'draft', bodyFinal: 'Mine' });
    expect(await db.outbound.get(sent.id)).toMatchObject(sent);
    expect((await now()).notes).toEqual({ [CY]: 'we met' });

    expect(await undoSplit(b.id, r.undo)).toBe(true);
    const after = await now();
    expect({ ...after, draftIds: [...after.draftIds].sort() }).toEqual({
      ...before,
      draftIds: [...before.draftIds].sort(),
    });
    expect(await status(plain.id)).toBe('draft');
  });

  it('keeps what was said since in a group that is in both, and refuses undo once something went', async () => {
    const r = await splitByWords(b.id, 'partner, engineers');
    if (!r.ok) throw new Error(r.error);
    await setGroupSay(b.id, 'g_Partner', 'New words');
    expect(await undoSplit(b.id, r.undo)).toBe(true);
    expect((await now()).groups!.map((g) => g.say)).toEqual(['New words', 'Ask about hiring']);

    const again = await splitByWords(b.id, 'engineers');
    if (!again.ok) throw new Error(again.error);
    await addDraft(b, ANA, { status: 'sent' });
    expect(await undoSplit(b.id, again.undo)).toBe(false);
    expect(Object.keys(await shape())).toEqual(['Engineers', 'Everyone else']);
  });

  it('adds a group that takes who fits out of the others, and gives them back', async () => {
    const sample = await addDraft(b, CY);
    await giveSample(sample.id);
    const before = await now();
    const r = (await addGroup(b.id, 'Engineers')) as AddedGroup;
    expect(r).toMatchObject({
      ok: true,
      moved: [
        { personId: CY, from: 'g_Others' },
        { personId: DI, from: 'g_Others' },
      ],
    });
    expect(await shape()).toEqual({ Partner: [ANA, BO], Others: [ED], Engineers: [CY, DI] });
    expect((await now()).groups![1]!.sample).toBeUndefined();
    await undoAddGroup(b.id, r);
    expect(await now()).toEqual(before);
    expect(await status(sample.id)).toBe('draft');
  });

  it('undoes an added group around what the student did since', async () => {
    const r = (await addGroup(b.id, 'Engineers')) as AddedGroup;
    // moved on by hand: stays there. Moved in by hand: nobody's any more
    await movePeople(b.id, [CY], 'g_Partner');
    await movePeople(b.id, [ANA], r.groupId);
    await undoAddGroup(b.id, r);
    expect(await shape()).toEqual({ Partner: [BO, CY], Others: [DI, ED], 'Everyone else': [ANA] });
  });

  it('makes an empty group when nobody fits, and one to move people to', async () => {
    const r = await addGroup(b.id, 'People at very big funds');
    expect(r).toMatchObject({ ok: true, moved: [] });
    expect((await shape())['People at very big funds']).toEqual([]);
    const id = await emptyGroup(b.id, undefined, [ANA, CY]);
    expect(peopleIn(await now(), id!)).toEqual([ANA, CY]);
    await emptyGroup(b.id);
    expect(Object.keys(await shape()).slice(-2)).toEqual(['New group', 'New group 2']);
    expect(await addGroup(b.id, ' ')).toMatchObject({ ok: false });
  });
});

const rows: OutreachPerson[] = [
  { id: 'r1', name: 'Ana', title: 'Partner', company: 'Seed Fund', state: 'has_address', picked: true },
  { id: 'r2', name: 'Bo', title: 'Founder', company: 'Stripe', state: 'has_address', picked: true },
  { id: 'r3', name: 'Cy', title: 'Nurse', company: 'Mercy', state: 'has_address', picked: true },
];

describe('groups named in the message, with no account', () => {
  it('fills who and what each gets, and nothing when none are named', async () => {
    expect(
      await groupsFromMessage(
        student,
        'investors, ask partners for a call and everyone else for advice',
        rows,
      ),
    ).toEqual([
      { name: 'Partners', say: 'ask them for a call', personIds: ['r1'] },
      { name: 'Everyone else', say: 'ask them for advice', personIds: ['r2', 'r3'] },
    ]);
    expect(await groupsFromMessage(student, 'seed investors in fintech', rows)).toBeUndefined();
  });
});

describe('with an account', () => {
  let api: FakeOrbitApi;
  let user: User;
  const asks = () =>
    api.calls
      .filter((c) => c.route === '/outreach/split')
      .map((c) => c.body as unknown as OutreachSplitRequest);
  beforeEach(async () => {
    await wipeDatabase();
    ({ api, user } = await signInToFakeApi());
    const all = await people({ userId: user.id });
    b = await makeBatch('email', [
      { name: 'A', people: all.slice(0, 2), over: { say: 'Hello' } },
      { name: 'B', people: all.slice(2) },
    ]);
    await db.batches.update(b.id, { userId: user.id });
  });
  afterEach(leaveFakeApi);

  it('asks the server, and loses or doubles nobody whatever it answers', async () => {
    api.state.split = () => ({
      groups: [
        { name: 'everyone else', personIds: [ED] },
        { name: 'Investors', say: 'Raising', personIds: [ANA, BO, 'nobody'] },
        { name: 'Engineers', personIds: [BO, CY] },
      ],
      unsure: [DI],
    });
    expect(await splitByWords(b.id, 'investors, engineers')).toMatchObject({ ok: true });
    expect(asks()[0]).toMatchObject({ use: 'split', words: 'investors, engineers' });
    expect(asks()[0]!.people[0]).toMatchObject({
      id: ANA,
      name: 'Ana One',
      title: 'Partner',
      connected: false,
    });
    expect(await shape()).toEqual({ Investors: [ANA, BO], Engineers: [CY], 'Everyone else': [DI, ED] });
    expect((await now()).groups![0]!.say).toBe('Raising');
  });

  it('keeps the old groups and says why when the server cannot', async () => {
    expect(await splitByWords(b.id, 'by seniority')).toMatchObject({ ok: false, why: 'failed' });
    api.state.split = 'budget_exceeded';
    expect(await splitByWords(b.id, 'by seniority')).toMatchObject({ ok: false, why: 'limit' });
    api.state.split = 'unconfigured';
    expect(await splitByWords(b.id, 'by seniority')).toMatchObject({ ok: false, why: 'unavailable' });
    expect((await now()).groups!.map((g) => g.name)).toEqual(['A', 'B']);
    // a group of their own is there all the same, to fill by hand
    expect(await addGroup(b.id, 'Partners')).toMatchObject({ ok: true, moved: [], why: 'unavailable' });
    expect((await shape()).Partners).toEqual([]);
  });

  it('leaves whoever does not fit an added group, or might, where they were', async () => {
    api.state.split = () => ({ groups: [{ name: 'Partners', personIds: [BO] }], unsure: [CY] });
    expect(await addGroup(b.id, 'Partners at big funds')).toMatchObject({
      moved: [{ personId: BO, from: 'g_A' }],
    });
    expect(asks()[0]!.use).toBe('group');
    expect(await shape()).toEqual({ A: [ANA], B: [CY, DI, ED], 'Partners at big funds': [BO] });
  });

  it('spends nothing on a message that names no groups, and puts the unplaced in everyone else', async () => {
    expect(await groupsFromMessage(user, 'seed investors in fintech', rows)).toBeUndefined();
    expect(asks()).toEqual([]);
    api.state.split = () => ({
      groups: [{ name: 'Partners', say: 'a call', personIds: ['r1'] }],
      unsure: ['r2'],
    });
    const text = 'investors, ask partners for a call and the rest for advice';
    expect(await groupsFromMessage(user, text, rows)).toEqual([
      { name: 'Partners', say: 'a call', personIds: ['r1'] },
      { name: 'Everyone else', personIds: ['r2', 'r3'] },
    ]);
    api.state.split = () => ({ groups: [], unsure: [] });
    expect(await groupsFromMessage(user, text, rows)).toBeUndefined();
    api.state.split = 'budget_exceeded';
    expect(await groupsFromMessage(user, text, rows)).toBeUndefined();
  });
});
