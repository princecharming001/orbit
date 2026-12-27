import { beforeEach, describe, expect, it } from 'vitest';
import { type BatchRow, db, wipeDatabase } from '../db/schema';
import { lateRow } from '../pages/sendManyLate';
import { addDraft, addPeople, makeBatch, student } from '../test/outreachWorld';
import { cleanStaleBatches, discardBatch, removeFromBatch, saveBatchEdit } from './batch';
import {
  defaultGroupBy,
  type GroupablePerson,
  groupsNeeding,
  labelsOf,
  mergeGroups,
  movePeople,
  newGroups,
  peopleIn,
  removeGroup,
  renameGroup,
  setGroupMode,
  setGroupSay,
  setGroupTemplate,
  setPersonNote,
  suggestGroups,
} from './outreachGroups';
import { emptyGroup } from './outreachSplit';

const who = (n: number, over: Partial<GroupablePerson>, at = 0): GroupablePerson[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${at}_${i}`, ...over }));

describe('suggested groups', () => {
  it('splits LinkedIn by connection and email by role', () => {
    expect(defaultGroupBy('linkedin')).toBe('connection');
    expect(defaultGroupBy('email')).toBe('role');
  });

  it('keeps Connected and Not connected apart whatever their size', () => {
    const g = suggestGroups([...who(1, { connected: true }), ...who(9, {}, 1)], 'connection');
    expect(g.map((x) => [x.name, x.personIds.length])).toEqual([
      ['Connected', 1],
      ['Not connected', 9],
    ]);
    expect(suggestGroups(who(3, {}), 'connection').map((x) => x.name)).toEqual(['Not connected']);
  });

  it('never makes more than five groups or leaves someone alone, and loses nobody', () => {
    const people = ['Acme', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta'].flatMap((company, i) =>
      who(i === 6 ? 1 : 2 + (i % 3), { company }, i),
    );
    const g = suggestGroups(people, 'company');
    expect(g.length).toBeLessThanOrEqual(5);
    expect(Math.min(...g.map((x) => x.personIds.length))).toBeGreaterThanOrEqual(2);
    expect(g.at(-1)!.name).toBe('Everyone else');
    expect(g.flatMap((x) => x.personIds).sort()).toEqual(people.map((p) => p.id).sort());
  });

  it('is one group when a split would leave a side with one person', () => {
    const g = suggestGroups([...who(3, { company: 'Acme' }), ...who(1, { company: 'Beta' }, 1)], 'company');
    expect(g).toEqual([{ name: 'Everyone', personIds: ['0_0', '0_1', '0_2', '1_0'] }]);
    expect(suggestGroups(who(1, { title: 'Founder' }), 'role')).toHaveLength(1);
    expect(suggestGroups([], 'role')).toEqual([]);
  });

  it('sorts by level only when most do the same job, and never guesses one from a title that says none', () => {
    const mixed = ['VC', 'Data Scientist', 'Lawyer', 'Nurse', 'Recruiter', 'Designer'];
    const people = (titles: string[]) => titles.map((title, i) => ({ id: `t${i}`, title }));
    expect(suggestGroups(people(mixed), 'role').map((g) => g.name)).toEqual(['Everyone']);
    expect(labelsOf({ id: 'a', title: 'Deep Tech VC' }, 'role')).toEqual(['Investors']);
    const engineers = [
      'Senior Engineer',
      'Senior Engineer',
      'Junior Engineer',
      'Junior Engineer',
      'Junior Engineer',
    ];
    expect(suggestGroups(people(engineers), 'role').map((g) => g.name)).toEqual([
      'Earlier in their career',
      'Senior people',
    ]);
  });

  it('names roles in plain words', () => {
    const g = suggestGroups(
      [...who(2, { title: 'Partner', company: 'Seed Ventures' }), ...who(3, { title: 'Founder and CEO' }, 1)],
      'role',
    );
    expect(g.map((x) => x.name).sort()).toEqual(['Founders', 'Investors']);
  });

  it('starts every group with nothing said', () => {
    expect(newGroups([{ name: 'A', personIds: ['1'] }]).groups[0]).toMatchObject({ mode: 'each', say: '' });
  });
});

describe('a saved batch', () => {
  let b: BatchRow;
  const now = async () => (await db.batches.get(b.id))!;
  const status = async (id: string) => (await db.outbound.get(id))!.status;

  beforeEach(async () => {
    await wipeDatabase();
    await db.users.put(student);
    const [ana, bo, cy, di] = await addPeople(['Ana One', 'Bo Two', 'Cy Three', 'Di Four']);
    b = await makeBatch('email', [
      { name: 'A', people: [ana!, bo!], over: { say: 'Ask about fintech' } },
      { name: 'B', people: [cy!, di!], over: { say: 'Ask about hiring' } },
    ]);
  });

  it('says which groups still need something', async () => {
    expect(groupsNeeding(await now())).toEqual([]);
    await setGroupSay(b.id, 'g_A', '  ');
    await setGroupMode(b.id, 'g_B', 'mine');
    await emptyGroup(b.id, 'Empty');
    expect(groupsNeeding(await now())).toEqual([
      { groupId: 'g_A', needs: 'say' },
      { groupId: 'g_B', needs: 'template' },
    ]);
    await setGroupMode(b.id, 'g_A', 'same');
    await setGroupTemplate(b.id, 'g_B', { subject: 'Hi', body: 'Hi {first}' });
    expect(groupsNeeding(await now())).toEqual([{ groupId: 'g_A', needs: 'say' }]);
  });

  it('renames, adds, moves, merges and removes', async () => {
    await renameGroup(b.id, 'g_A', '  Bankers ');
    const g = (await emptyGroup(b.id, 'New', ['p_ana-one']))!;
    expect(peopleIn(await now(), g)).toEqual(['p_ana-one']);
    await mergeGroups(b.id, g, 'g_B');
    expect(peopleIn(await now(), 'g_B')).toEqual(['p_ana-one', 'p_cy-three', 'p_di-four']);
    expect(await removeGroup(b.id, 'g_B')).toBe(true);
    // its people are nobody else's
    const after = await now();
    expect(after.groups!.map((x) => x.name)).toEqual(['Bankers', 'Everyone else']);
    expect(after.groups!.map((x) => peopleIn(after, x.id).length)).toEqual([1, 3]);
    expect(await removeGroup(b.id, after.groups![1]!.id)).toBe(true);
    expect(await removeGroup(b.id, 'g_A')).toBe(false);
    expect(peopleIn(await now(), 'g_A')).toHaveLength(4);
  });

  it('never touches an edited, sent or requested message when a group changes', async () => {
    const plain = await addDraft(b, 'p_ana-one');
    const edited = await addDraft(b, 'p_bo-two');
    const sent = await addDraft(b, 'p_cy-three', { status: 'sent', sentAt: new Date().toISOString() });
    const asked = await addDraft(b, 'p_di-four', { channel: 'linkedin', error: 'linkedin_after_accept' });
    await saveBatchEdit(b.id, edited.id, { body: 'My own words' });
    await movePeople(b.id, ['p_ana-one', 'p_bo-two'], 'g_B');
    // written for what the old group was told: set aside
    expect(await status(plain.id)).toBe('cancelled');
    await setGroupMode(b.id, 'g_B', 'mine');
    await setGroupTemplate(b.id, 'g_B', { subject: 'New', body: 'New words' });
    expect((await db.outbound.get(edited.id))!.bodyFinal).toBe('My own words');
    expect(await status(edited.id)).toBe('draft');
    for (const d of [sent, asked]) expect(await db.outbound.get(d.id)).toMatchObject(d);
    expect((await now()).draftIds).toEqual([edited.id, sent.id, asked.id]);
  });

  it('writes the message for everyone into each, and says what it could not fill', async () => {
    const d = await addDraft(b, 'p_ana-one');
    await addDraft(b, 'p_bo-two');
    await db.people.update('p_bo-two', { currentOrganizationRaw: undefined });
    await setGroupMode(b.id, 'g_A', 'mine');
    const again = await addDraft(b, 'p_ana-one');
    const gap = await addDraft(b, 'p_bo-two');
    const missing = await setGroupTemplate(b.id, 'g_A', { subject: 'S', body: 'Hi {first} at {company}' });
    expect(await status(d.id)).toBe('cancelled');
    expect((await db.outbound.get(again.id))!.bodyFinal).toBe('Hi Ana at Acme');
    expect(missing).toEqual({ 'p_bo-two': ['company'] });
    expect((await db.outbound.get(gap.id))!.bodyFinal).toBe('Hi Bo at your company');
  });

  it('keeps a removal, and refuses one that already went', async () => {
    const d = await addDraft(b, 'p_ana-one');
    await addDraft(b, 'p_bo-two', { status: 'sent' });
    await setPersonNote(b.id, 'p_ana-one', 'we met at the mixer');
    expect(await removeFromBatch(b.id, 'p_ana-one')).toBe(true);
    expect(await removeFromBatch(b.id, 'p_bo-two')).toBe(false);
    const after = await now();
    expect(after.personIds).toEqual(['p_bo-two', 'p_cy-three', 'p_di-four']);
    expect(after.draftIds).not.toContain(d.id);
    expect(after.notes).toEqual({});
    expect(await status(d.id)).toBe('cancelled');
  });

  it('never moves someone to the other channel, when they join late too', async () => {
    const [noMail] = await addPeople(['No Mail'], { primaryEmail: undefined, emails: [] });
    const [noProfile] = await addPeople(['No Profile'], { linkedinSlug: undefined, linkedinUrl: undefined });
    expect((await lateRow(student, noMail!, 'linkedin', 'email')).state).toEqual({
      state: 'no_email',
      only: 'email',
    });
    expect((await lateRow(student, noProfile!, 'email', 'linkedin')).state).toEqual({
      state: 'no_email',
      only: 'linkedin',
    });
  });

  it('keeps an outreach batch 30 days, and never cancels a message whose request is out', async () => {
    const day = 86_400_000;
    const asked = await addDraft(b, 'p_ana-one', { channel: 'linkedin', error: 'linkedin_after_accept' });
    const plain = await addDraft(b, 'p_bo-two');
    const made = Date.parse(b.createdAt);
    expect(await cleanStaleBatches(student.id, new Date(made + 29 * day))).toBe(0);
    expect(await cleanStaleBatches(student.id, new Date(made + 31 * day))).toBe(0);
    await discardBatch(b.id);
    expect(await status(asked.id)).toBe('draft');
    expect(await status(plain.id)).toBe('cancelled');
    expect((await now()).draftIds).toEqual([asked.id]);
  });
});
