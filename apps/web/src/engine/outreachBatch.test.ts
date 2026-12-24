import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type BatchRow, db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { addDraft, addPeople, addPerson, makeBatch, student } from '../test/outreachWorld';
import { saveBatchEdit } from './batch';
import {
  approveSample,
  changePicked,
  lookAgain,
  lookUpAddresses,
  rewriteOne,
  startOutreach,
  writeGroup,
  writeSample,
} from './outreachBatch';
import type { OutreachPerson } from './outreachFind';
import { sourceOutreach } from './outreachFind';
import { setGroupMode, setGroupSay, setGroupTemplate, setPersonNote } from './outreachGroups';
import { splitBy } from './outreachSplit';
import { followSample } from './outreachWords';

const rowOf = (over: Partial<OutreachPerson>): OutreachPerson => ({
  id: 'k',
  name: 'New Person',
  state: 'has_address',
  picked: true,
  ...over,
});
const get = async (id: string) => (await db.batches.get(id))!;
const text = async (personId: string, b: BatchRow) => {
  const rows = (await db.outbound.bulkGet((await get(b.id)).draftIds)).filter(
    (o) => o?.personId === personId,
  );
  return rows[0] && (rows[0].bodyFinal ?? rows[0].bodyDraft);
};

describe('writing without an account', () => {
  let b: BatchRow;
  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
    await db.users.put(student);
    const a = await addPeople(['Ana One', 'Bo Two', 'Cy Three']);
    const z = await addPeople(['Di Four', 'Ed Five'], { currentOrganizationRaw: 'Beta' });
    b = await makeBatch('email', [
      { name: 'A', people: a, over: { say: 'I would like to hear how your team hires' } },
      { name: 'B', people: z },
    ]);
  });
  afterEach(() => setConnectorsMockForTests(undefined));

  it('writes no sample until every group was told something', async () => {
    expect(await writeSample(b.id, 'g_A')).toMatchObject({
      ok: false,
      needs: [{ groupId: 'g_B', needs: 'say' }],
    });
    expect(await db.outbound.count()).toBe(0);
  });

  it('writes one sample first, then the rest like it as the student left it', async () => {
    await setGroupSay(b.id, 'g_B', 'Ask about their product');
    const s = await writeSample(b.id, 'g_A');
    expect(s).toMatchObject({ ok: true, personId: 'p_ana-one' });
    expect(await db.outbound.count()).toBe(1);
    if (!s.ok) return;
    expect(s.draft.bodyDraft).toContain('I would like to hear how your team hires.');
    // the same one when asked again
    expect(await writeSample(b.id, 'g_A')).toMatchObject({ draft: { id: s.draft.id } });
    expect(await writeGroup(b.id, 'g_A')).toEqual({ ok: false, error: 'Approve the sample first.' });
    await saveBatchEdit(b.id, s.draft.id, { body: 'Hi Ana,\n\nHow does Acme hire?\n\nSam' });
    expect(await approveSample(b.id, 'g_A')).toBe(true);
    const seen: number[] = [];
    expect(await writeGroup(b.id, 'g_A', { onProgress: (n) => seen.push(n) })).toMatchObject({
      ok: true,
      written: 2,
      left: 0,
      skipped: [],
    });
    expect(seen).toEqual([1, 2]);
    expect(await text('p_bo-two', b)).toBe('Hi Bo,\n\nHow does Acme hire?\n\nSam');
    // the other group is untouched
    expect(await text('p_di-four', b)).toBeUndefined();
  });

  it('turns an approved sample into one message for all', async () => {
    await setGroupSay(b.id, 'g_B', 'x');
    await setGroupMode(b.id, 'g_A', 'same');
    const s = await writeSample(b.id, 'g_A');
    if (!s.ok) throw new Error(s.error);
    await saveBatchEdit(b.id, s.draft.id, { body: 'Hi Ana, how is Acme?', subject: 'Acme' });
    await approveSample(b.id, 'g_A');
    expect((await get(b.id)).groups![0]!.template).toEqual({
      subject: '{company}',
      body: 'Hi {first}, how is {company}?',
    });
    await db.people.update('p_cy-three', { currentOrganizationRaw: 'Gamma' });
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 2 });
    expect(await text('p_cy-three', b)).toBe('Hi Cy, how is Gamma?');
  });

  it('fills the student’s own message for each, with no sample', async () => {
    await setGroupMode(b.id, 'g_B', 'mine');
    expect(await writeSample(b.id, 'g_B')).toMatchObject({ ok: false });
    expect(await writeGroup(b.id, 'g_B')).toMatchObject({ ok: false });
    await setGroupTemplate(b.id, 'g_B', { subject: 'Hello', body: 'Hi {first} at {company}' });
    expect(await writeGroup(b.id, 'g_B')).toMatchObject({ written: 2 });
    expect(await text('p_ed-five', b)).toBe('Hi Ed at Beta');
  });

  it('stops part way and carries on from there', async () => {
    await setGroupMode(b.id, 'g_A', 'mine');
    await setGroupTemplate(b.id, 'g_A', { subject: 'Hello', body: 'Hi {first}' });
    const stop = new AbortController();
    expect(
      await writeGroup(b.id, 'g_A', { signal: stop.signal, onProgress: () => stop.abort() }),
    ).toMatchObject({ written: 1, left: 2, stopped: true });
    expect(await writeGroup(b.id, 'g_A')).toMatchObject({ written: 2, left: 0 });
  });

  it('rewrites one person with a line about them, never one that was edited or went', async () => {
    await setGroupSay(b.id, 'g_B', 'x');
    const d = await addDraft(b, 'p_ana-one');
    const r = await rewriteOne(b.id, 'p_ana-one', 'We met at the Haas mixer');
    if (!r.ok) throw new Error(r.error);
    expect(r.draft.bodyDraft).toContain('We met at the Haas mixer.');
    expect((await db.outbound.get(d.id))!.status).toBe('cancelled');
    await saveBatchEdit(b.id, r.draft.id, { body: 'Mine' });
    expect(await rewriteOne(b.id, 'p_ana-one')).toMatchObject({ ok: false });
    await addDraft(b, 'p_bo-two', { status: 'sent' });
    expect(await rewriteOne(b.id, 'p_bo-two')).toMatchObject({ ok: false });
    expect(await text('p_ana-one', b)).toBe('Mine');
  });

  it('writes a full LinkedIn message for someone who is not a connection', async () => {
    const [p] = await addPeople(['Flo Six'], { primaryEmail: undefined, emails: [] });
    const li = await makeBatch('linkedin', [
      { name: 'L', people: [p!], over: { say: 'I am curious how you moved from banking into product work' } },
    ]);
    const s = await writeSample(li.id, 'g_L');
    if (!s.ok) throw new Error(s.error);
    expect(s.draft.channel).toBe('linkedin');
    // greeting, who they are, what they said, the ask, the sign-off: a message, not a note
    expect(s.draft.bodyDraft.split('\n\n')).toHaveLength(5);
    expect(s.draft.bodyDraft).toContain('moved from banking into product work');
  });

  it('never carries the sample’s person over', async () => {
    const [ana, bo] = await addPeople(['Will One', 'Bo Two']);
    await db.people.update(bo!.id, { currentOrganizationRaw: undefined });
    const to = (await db.people.get(bo!.id))!;
    expect(followSample('Hi Will, will you talk? Will One at Acme.', ana!, to)).toBe(
      'Hi Bo, will you talk? Bo Two at {company}.',
    );
    expect(followSample('Will you talk?', ana!, to)).toBe('Will you talk?');
    const prof = await addPerson('Pia Prof', { currentOrganizationRaw: 'State University' });
    expect(followSample('I am a student at State University. Your lab at State University', prof, ana!)).toBe(
      'I am a student at State University. Your lab at Acme',
    );
  });

  it('saves pasted people on the press, and keeps one card each', async () => {
    const found = await sourceOutreach(student, {
      channel: 'email',
      purpose: 'coffee',
      query: '',
      pasted: [
        { email: 'gia@new.com', name: 'Gia Seven', company: 'New' },
        { email: 'ana-one@acme.com', name: 'Ana' },
      ],
    });
    if (!found.ok) throw new Error(found.error);
    expect(found.people.map((p) => [p.name, p.personId, p.state, p.picked])).toEqual([
      ['Gia Seven', undefined, 'has_address', true],
      ['Ana One', 'p_ana-one', 'has_address', true],
    ]);
    const before = await db.people.count();
    const r = await startOutreach(
      student,
      { channel: 'email', purpose: 'coffee', title: 'T', query: '' },
      found.people,
      [{ name: 'All', personIds: found.people.map((p) => p.id) }],
    );
    if (!r.ok) throw new Error(r.error);
    expect(await db.people.count()).toBe(before + 1);
    expect(r.batch).toMatchObject({ outreach: { channel: 'email' }, groups: [{ name: 'All', say: '' }] });
    expect(Object.keys(r.batch.groupOf!)).toEqual(r.batch.personIds);
    expect(await db.outbound.count()).toBe(0);
  });
});

describe('with an account', () => {
  let api: FakeOrbitApi;
  let user: Awaited<ReturnType<typeof signInToFakeApi>>['user'];
  const composes = () => api.calls.filter((c) => c.route === '/drafts/compose').map((c) => c.body);
  const names = ['Ana One', 'Bo Two', 'Cy Three', 'Di Four'];

  beforeEach(async () => {
    await wipeDatabase();
    ({ api, user } = await signInToFakeApi());
  });
  afterEach(leaveFakeApi);

  async function start(channel: 'email' | 'linkedin' = 'email', withEmail = true) {
    api.state.sourced = names.map(
      (name, i) =>
        ({
          id: `rec_${i}`,
          name,
          title: 'Partner',
          org: 'Acme',
          ...(withEmail ? { email: `p${i}@acme.com`, emailConfidence: 'page' } : {}),
          linkedinUrl: `https://www.linkedin.com/in/p${i}`,
        }) as (typeof api.state.sourced)[number],
    );
    const r = await startOutreach(
      user,
      { channel, purpose: 'investors', title: 'T', query: 'q' },
      names.map((name, i) => rowOf({ id: `rec_${i}`, name, recommendationId: `rec_${i}` })),
    );
    if (!r.ok) throw new Error(r.error);
    await r.lookups;
    const b = await get(r.batch.id);
    await setGroupSay(b.id, b.groups![0]!.id, 'Raising a seed round');
    return { b, g: b.groups![0]!.id };
  }

  it('spends one message on the sample, then sends its words with the rest', async () => {
    const { b, g } = await start();
    await setPersonNote(b.id, b.personIds[1]!, 'We met at the mixer');
    const s = await writeSample(b.id, g);
    if (!s.ok) throw new Error(s.error);
    expect(composes()).toHaveLength(1);
    expect(composes()[0]).toMatchObject({
      outreach: true,
      register: 'fundraising',
      brief: 'Raising a seed round',
    });
    expect(composes()[0]).not.toHaveProperty('goalId');
    await saveBatchEdit(b.id, s.draft.id, { body: 'My approved words' });
    await approveSample(b.id, g);
    expect(composes()).toHaveLength(1);
    expect(await writeGroup(b.id, g)).toMatchObject({ written: 3, left: 0 });
    expect(composes()).toHaveLength(4);
    for (const c of composes().slice(1)) expect(c).toMatchObject({ example: { body: 'My approved words' } });
    expect(composes().map((c) => c.note)).toEqual([undefined, 'We met at the mixer', undefined, undefined]);
  });

  it('asks for a full message on LinkedIn, with no Gmail needed', async () => {
    const { b, g } = await start('linkedin');
    expect(await writeSample(b.id, g)).toMatchObject({ ok: true, draft: { channel: 'linkedin' } });
    expect(composes()[0]).toMatchObject({ asMessage: true, channel: 'linkedin' });
  });

  it('stops at the writing limit and says how many are left', async () => {
    const { b, g } = await start();
    await writeSample(b.id, g);
    await approveSample(b.id, g);
    api.state.composeLeft = 1;
    expect(await writeGroup(b.id, g)).toMatchObject({ written: 1, left: 2, limit: true });
    api.state.composeLeft = undefined;
    // the model's budget ran out: a template is not passed off as following the sample
    api.state.composeBy = 'template';
    expect(await writeGroup(b.id, g)).toMatchObject({ written: 0, left: 2, limit: true });
    expect((await get(b.id)).draftIds).toHaveLength(2);
    api.state.composeBy = undefined;
    expect(await writeGroup(b.id, g)).toMatchObject({ written: 2, left: 0 });
  });

  it('puts the old message back when a rewrite does not work', async () => {
    const { b, g } = await start();
    const s = await writeSample(b.id, g);
    if (!s.ok) throw new Error(s.error);
    api.state.composeLeft = 0;
    expect(await rewriteOne(b.id, s.personId)).toMatchObject({ ok: false, limit: true });
    expect((await db.outbound.get(s.draft.id))!.status).toBe('draft');
    expect((await get(b.id)).draftIds).toEqual([s.draft.id]);
  });

  it('picks again: new ones join the group they fit, dropped ones go unless something went', async () => {
    const { b } = await start();
    const [ana, bo, cy, di] = b.personIds as [string, string, string, string];
    for (const id of [ana, bo]) await db.people.update(id, { currentTitle: 'Nurse' });
    for (const id of [cy, di]) await db.people.update(id, { currentTitle: 'Angel Investor' });
    await splitBy(b.id, 'role');
    const roles = await get(b.id);
    const investors = roles.groups!.find((x) => x.name === 'Investors')!.id;
    const draft = await addDraft(b, cy);
    await db.batches.update(b.id, { notes: { [cy]: 'we met' } });
    await addDraft(b, bo, { status: 'sent' });
    const adds = () => api.calls.filter((c) => c.route === '/source/add').length;
    const before = adds();
    api.state.sourced.push(
      ...(['Angel Investor', 'Chef'] as const).map(
        (title, i) =>
          ({
            id: `new_${i}`,
            name: `New ${title}`,
            title,
            org: 'Zed',
            email: `n${i}@zed.com`,
            emailConfidence: 'page',
          }) as (typeof api.state.sourced)[number],
      ),
    );
    const row = (id: string) => rowOf({ id, name: id, recommendationId: id });
    expect(await changePicked(user, b.id, ['new_0', 'rec_2', 'rec_3', 'new_1'].map(row))).toEqual({
      ok: true,
      lost: [],
    });
    // only the two new ones were saved
    expect(adds()).toBe(before + 1);
    const after = await get(b.id);
    const names = (await db.people.bulkGet(after.personIds)).map((p) => p!.displayName);
    expect(names).toEqual(['New Angel Investor', 'Cy Three', 'Di Four', 'New Chef', 'Bo Two']);
    expect(after.personIds.filter((p) => after.groupOf![p] === investors)).toEqual([
      after.personIds[0],
      cy,
      di,
    ]);
    expect(after.groups!.find((x) => x.id === after.groupOf![after.personIds[3]!])!.name).toBe(
      'Everyone else',
    );
    expect(after.personIds).not.toContain(ana);
    expect(after.draftIds).toContain(draft.id);
    expect(after.notes).toEqual({ [cy]: 'we met' });
    expect(await changePicked(user, b.id, [])).toMatchObject({ ok: false });
  });

  it('looks each missing address up once, and again only when asked', async () => {
    const { b, g } = await start('email', false);
    const asks = () => api.calls.filter((c) => c.route === '/source/email').length;
    expect(asks()).toBe(4);
    expect([...b.outreach!.noAddress!].sort()).toEqual([...b.personIds].sort());
    await lookUpAddresses(user, b.id);
    expect(asks()).toBe(4);
    expect(await lookAgain(user, b.id, b.personIds[0]!)).toBe(false);
    expect(asks()).toBe(5);
    expect(await writeSample(b.id, g)).toMatchObject({ ok: false, error: 'No address found' });
    expect(composes()).toHaveLength(0);
  });
});
