import type { Affiliation, OutreachSplitRequest, PersonFact } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { addPeople, makeBatch, student } from '../test/outreachWorld';
import { MORE_MAX, moreFactsOf } from './outreachFacts';
import { addGroup, type SortablePerson, sortHere } from './outreachSplit';

const job = (personId: string, title: string, nameRaw: string, over: Partial<Affiliation> = {}) =>
  db.affiliations.add({
    id: `a_${title}_${nameRaw}`,
    userId: student.id,
    personId,
    kind: 'employment',
    title,
    nameRaw,
    isCurrent: false,
    source: 'linkedin',
    ...over,
  } as Affiliation);
const fact = (personId: string, text: string, over: Partial<PersonFact> = {}) =>
  db.facts.add({
    id: `f_${text}`,
    userId: student.id,
    personId,
    type: 'background',
    text,
    sourceTable: 'dossiers',
    sourceId: 'd',
    confidence: 0.9,
    createdAt: '2026-01-01',
    ...over,
  });

beforeEach(wipeDatabase);

describe('what else is known about someone', () => {
  it('says past jobs are past, then the industry, then what they do', async () => {
    const [ana] = await addPeople(['Ana One'], { currentOrganizationId: 'o1' });
    await db.organizations.add({
      id: 'o1',
      name: 'Acme',
      nameNormalized: 'acme',
      domains: [],
      industry: 'Fintech',
    });
    await job(ana!.id, 'Analyst', 'Big Bank', { startDate: '2008-06', endDate: '2010-01' });
    await job(ana!.id, 'Founder', 'Loopt', { startDate: '2010', endDate: '2014-05' });
    await job(ana!.id, 'Partner', 'Acme', { isCurrent: true });
    await fact(ana!.id, 'Invests in seed rounds');
    expect((await moreFactsOf([ana!])).get(ana!.id)!.more).toBe(
      'Past: Founder at Loopt (2010 to 2014); Past: Analyst at Big Bank (2008 to 2010); Industry: Fintech; Invests in seed rounds',
    );
  });

  it('leaves out private things, contact details and the student’s own notes', async () => {
    const [ana] = await addPeople(['Ana One']);
    await fact(ana!.id, 'Is married with two kids');
    await fact(ana!.id, 'Goes to church on Sundays');
    await fact(ana!.id, 'Reach her at ana@acme.com');
    await fact(ana!.id, 'Call 415 555 0100 after six');
    await fact(ana!.id, 'Seemed tired', { sourceTable: 'notes' });
    await fact(ana!.id, 'I should ask about her fund', { sourceTable: 'manual' });
    await fact(ana!.id, 'Likes hiking', { type: 'personal' });
    await fact(ana!.id, 'Gone', { deletedAt: '2026-01-02' });
    expect((await moreFactsOf([ana!])).get(ana!.id)).toEqual({ past: [], now: [] });
  });

  it('cuts on a whole item', async () => {
    const [ana] = await addPeople(['Ana One']);
    for (let i = 0; i < 20; i++) await job(ana!.id, `Engineer ${i}`, 'A company with a long name');
    const more = (await moreFactsOf([ana!])).get(ana!.id)!.more!;
    expect(more.length).toBeLessThanOrEqual(MORE_MAX);
    expect(more.split('; ').every((x) => /^Past: Engineer \d+ at A company with a long name$/.test(x))).toBe(
      true,
    );
  });
});

describe('sorting by it', () => {
  const person = (id: string, over: Partial<SortablePerson>): SortablePerson => ({ id, name: id, ...over });
  const all = [
    person('now', { title: 'Founder', company: 'Zed' }),
    person('was', { title: 'Partner', company: 'Seed Fund', past: [{ title: 'Founder', company: 'Loopt' }] }),
    person('both', {
      title: 'Engineer',
      company: 'Stripe',
      past: [
        { title: 'Founder', company: 'Small Co' },
        { title: 'Analyst', company: 'Google' },
      ],
      now: ['Industry: Payments'],
    }),
  ];
  const who = (words: string) => sortHere(all, 'group', words)[0]?.personIds ?? [];

  it('reads "used to be" from past jobs only, and what they are from now only', () => {
    for (const w of [
      'Used to be founders',
      'former founders',
      'ex-founders',
      'people who used to be founders',
    ])
      expect(who(w), w).toEqual(['was', 'both']);
    expect(who('founders')).toEqual(['now']);
    expect(who('ex-Google')).toEqual(['both']);
    expect(who('worked at Google')).toEqual(['both']);
    expect(who('worked at Stripe')).toEqual(['both']);
    // one job, not two of them
    expect(who('former founders at Google')).toEqual([]);
    expect(who('payments')).toEqual(['both']);
  });

  it('is sent with each person', async () => {
    const { api, user } = await signInToFakeApi();
    try {
      const [ana, bo] = await addPeople(['Ana One', 'Bo Two'], { userId: user.id });
      await job(ana!.id, 'Founder', 'Loopt', { userId: user.id, endDate: '2014' });
      const b = await makeBatch('email', [{ name: 'A', people: [ana!, bo!] }]);
      await db.batches.update(b.id, { userId: user.id });
      api.state.split = () => ({ groups: [{ name: 'x', personIds: [ana!.id] }], unsure: [] });
      expect(await addGroup(b.id, 'Used to be founders')).toMatchObject({ moved: [{ personId: ana!.id }] });
      const ask = api.calls.find((c) => c.route === '/outreach/split')!
        .body as unknown as OutreachSplitRequest;
      expect(ask.people.map((p) => p.more)).toEqual(['Past: Founder at Loopt (2014)', undefined]);
    } finally {
      await leaveFakeApi();
    }
  });
});
