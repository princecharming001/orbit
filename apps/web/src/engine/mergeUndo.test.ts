/**
 * A merge can be taken back. Orbit now merges the clear duplicates itself, so every merge keeps a record of exactly
 * what it changed, and undo puts both people back as they were, leaves what came in afterwards with the record that
 * was kept, and marks the two "different people" so they are never joined again.
 */
import type { CoffeeChat, OutboundMessage, Person, Suggestion, Touchpoint } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { recomputePersonStrength } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { listMerged, type MergeJournalRow, takeBack, undoMerge } from './mergeUndo';
import {
  mergePeople,
  openDuplicateQuestions,
  settleSamePeople,
  suggestDuplicateMerges,
  upsertPerson,
} from './people';

const U = 'u1';
const T0 = '2026-11-20T10:00:00.000Z';
const NOW = new Date('2026-12-06T15:00:00Z');

const person = (id: string, name: string, over: Partial<Person> = {}): Person => {
  const [firstName = '', ...rest] = name.split(' ');
  return {
    id,
    userId: U,
    displayName: name,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
};
const avniMail = (over: Partial<Person> = {}) =>
  person('p_mail', 'Avni Gupta', {
    primaryEmail: 'guptavni245@gmail.com',
    emails: ['guptavni245@gmail.com'],
    tags: ['club'],
    notes: 'Met at the fair.',
    createdAt: '2026-11-10T00:00:00.000Z',
    ...over,
  });
const avniLinkedIn = (over: Partial<Person> = {}) =>
  person('p_li', 'Avni Gupta', {
    linkedinUrl: 'https://www.linkedin.com/in/avni-gupta-9a1b2c',
    linkedinSlug: 'avni-gupta-9a1b2c',
    headline: 'Junior at Washington High School',
    location: 'Fremont, California',
    sources: ['linkedin_csv'],
    createdAt: '2026-11-12T00:00:00.000Z',
    ...over,
  });
const touch = (id: string, personId: string, refId: string, over: Partial<Touchpoint> = {}): Touchpoint =>
  ({
    id,
    userId: U,
    personId,
    kind: 'email_in',
    occurredAt: T0,
    refTable: 'messages',
    refId,
    createdAt: T0,
    ...over,
  }) as Touchpoint;
const chat = (id: string, personId: string, over: Partial<CoffeeChat> = {}): CoffeeChat =>
  ({
    id,
    userId: U,
    personId,
    stage: 'outreach_sent',
    stageEnteredAt: T0,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  }) as CoffeeChat;
const card = (id: string, personId: string, chatId: string, outboundMessageId: string): Suggestion =>
  ({
    id,
    userId: U,
    kind: 'follow_up_bump',
    personId,
    chatId,
    outboundMessageId,
    priorityScore: 50,
    reasonText: 'No reply yet',
    signals: {},
    payload: { personIds: [personId] },
    status: 'pending',
    dedupeKey: `bump:${chatId}`,
    createdAt: T0,
  }) as unknown as Suggestion;
const draft = (id: string, personId: string, chatId: string, suggestionId?: string): OutboundMessage =>
  ({
    id,
    userId: U,
    personId,
    chatId,
    suggestionId,
    channel: 'gmail',
    kind: 'bump',
    bodyDraft: 'Hi Avni, following up on my note.',
    status: 'draft',
    generatedBy: 'template',
    createdAt: T0,
  }) as OutboundMessage;

/** Everything a merge can touch, as plain rows in a fixed order (a person's `updatedAt` and score move on their own). */
const TABLES = [
  'people',
  'touchpoints',
  'facts',
  'chats',
  'affiliations',
  'edges',
  'threads',
  'events',
  'messages',
  'outbound',
  'suggestions',
  'notes',
  'actionItems',
  'recommendations',
  'dossiers',
  'personIdentities',
  'introRequests',
  'tieLabels',
  'tieScores',
  'textThreads',
  'textDays',
  'memories',
  'stageEvents',
];
async function everything(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const name of TABLES) {
    const rows = (await db.table(name).toArray()) as Record<string, unknown>[];
    out[name] = rows
      .map((r) => {
        if (name !== 'people') return r;
        const { updatedAt: _u, ...rest } = r;
        return rest;
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}

/** Two records of Avni with a life of their own each: mail, a chat, a card and a draft, jobs, ties, notes, texts. */
async function seedAvni() {
  await db.people.bulkAdd([avniMail(), avniLinkedIn(), person('p_dan', 'Daniel Okafor')]);
  await db.touchpoints.bulkAdd([
    touch('t_mail_1', 'p_mail', 'm1'),
    touch('t_mail_2', 'p_mail', 'm2', { kind: 'email_out' }),
    // one message both records were on: kept once by the merge, twice again after the undo
    touch('t_mail_shared', 'p_mail', 'm3'),
    touch('t_li_shared', 'p_li', 'm3'),
    touch('t_li_1', 'p_li', 'li1', { kind: 'linkedin_in', refTable: 'linkedin' }),
  ]);
  await db.affiliations.bulkAdd([
    { id: 'af_mail', userId: U, personId: 'p_mail', kind: 'education', nameRaw: 'Washington High School' },
    { id: 'af_li', userId: U, personId: 'p_li', kind: 'education', nameRaw: 'Washington High School' },
    {
      id: 'af_mail_job',
      userId: U,
      personId: 'p_mail',
      kind: 'employment',
      nameRaw: 'Northwind',
      title: 'Intern',
    },
  ] as never[]);
  await db.chats.bulkAdd([
    chat('c_mail', 'p_mail', { bumpCount: 1, lastOutboundAt: '2026-11-22T10:00:00.000Z', threadId: 'th_1' }),
    chat('c_li', 'p_li', { stage: 'identified' }),
  ]);
  await db.suggestions.bulkAdd([
    card('s_mail', 'p_mail', 'c_mail', 'o_mail'),
    card('s_li', 'p_li', 'c_li', 'o_li'),
  ]);
  await db.outbound.bulkAdd([
    draft('o_mail', 'p_mail', 'c_mail', 's_mail'),
    draft('o_li', 'p_li', 'c_li', 's_li'),
  ]);
  await db.edges.bulkAdd([
    { id: 'e_between', userId: U, personAId: 'p_mail', personBId: 'p_li', type: 'same_school', weight: 0.4 },
    { id: 'e_mail_dan', userId: U, personAId: 'p_mail', personBId: 'p_dan', type: 'coworker', weight: 0.7 },
    { id: 'e_li_dan', userId: U, personAId: 'p_dan', personBId: 'p_li', type: 'coworker', weight: 0.3 },
  ] as never[]);
  await db.threads.add({
    id: 'th_1',
    userId: U,
    participantPersonIds: ['p_mail', 'p_dan'],
    chatId: 'c_mail',
    lastMessageAt: T0,
  } as never);
  await db.messages.add({
    id: 'm1',
    userId: U,
    threadId: 'th_1',
    fromPersonId: 'p_mail',
    sentAt: T0,
  } as never);
  await db.notes.add({
    id: 'n_1',
    userId: U,
    personIds: ['p_mail'],
    occurredAt: T0,
    chatId: 'c_mail',
  } as never);
  await db.facts.add({
    id: 'f_1',
    userId: U,
    personId: 'p_mail',
    type: 'interest',
    value: 'robotics',
  } as never);
  await db.tieLabels.add({ personId: 'p_mail', userId: U, closeness: 4, updatedAt: T0 } as never);
  await db.textThreads.add({
    id: 'p_mail',
    userId: U,
    personId: 'p_mail',
    handles: ['+15105550100'],
    inCount: 3,
    outCount: 2,
    firstAt: T0,
    lastAt: T0,
    recent: [],
  } as never);
  await db.personIdentities.add({
    id: 'pi_1',
    userId: U,
    personId: 'p_mail',
    kind: 'email',
    value: 'x',
  } as never);
  // an open question about the two, and an answer the student gave about the mail record and someone else
  await db.merges.bulkAdd([
    {
      id: 'mrg_pair',
      userId: U,
      personAId: 'p_mail',
      personBId: 'p_li',
      score: 0.8,
      features: {},
      status: 'pending',
      createdAt: T0,
    },
    {
      id: 'mrg_other',
      userId: U,
      personAId: 'p_mail',
      personBId: 'p_dan',
      score: 0.6,
      features: {},
      status: 'rejected',
      createdAt: T0,
    },
  ]);
}

beforeEach(async () => {
  await wipeDatabase();
});

describe('undoing a merge', () => {
  it('puts both people and every row back exactly as they were', async () => {
    await seedAvni();
    // each one's closeness is worked out first, as it is in the app, so the comparison is of settled records
    for (const id of ['p_mail', 'p_li', 'p_dan']) await recomputePersonStrength(id, NOW);
    const before = await everything();

    await mergePeople(U, 'p_li', 'p_mail', { by: 'system', now: NOW });
    // merged: one record, with the mail record's rows on it
    expect(await db.people.get('p_mail')).toBeUndefined();
    expect((await db.people.get('p_li'))?.primaryEmail).toBe('guptavni245@gmail.com');
    expect(await db.touchpoints.where('personId').equals('p_li').count()).toBe(4);
    expect(await db.chats.where('personId').equals('p_li').count()).toBe(1);
    const merged = await everything();
    expect(merged).not.toEqual(before);

    const [entry] = await listMerged(U, NOW);
    expect(entry).toMatchObject({ personId: 'p_li', name: 'Avni Gupta', by: 'orbit' });
    expect(await undoMerge(U, entry!.id, NOW)).toBe('undone');

    expect(await everything()).toEqual(before);
    // the record is closed and off the list; a second undo does nothing
    expect(await listMerged(U, NOW)).toEqual([]);
    expect(await undoMerge(U, entry!.id, NOW)).toBe('missing');
    // the question about the two is answered "different people"; the older answer is the mail record's again
    expect((await db.merges.get('mrg_pair'))?.status).toBe('rejected');
    expect(await db.merges.get('mrg_other')).toMatchObject({
      personAId: 'p_mail',
      personBId: 'p_dan',
      status: 'rejected',
    });
    // both steps are in the log: Orbit's merge, and the student taking it back
    const log = (await db.audit.where('userId').equals(U).toArray()).sort((a, b) =>
      a.action.localeCompare(b.action),
    );
    expect(log.map((a) => [a.actor, a.action])).toEqual([
      ['system', 'people.merge'],
      ['user', 'people.unmerge'],
    ]);
    expect(log[1]!.metadata).toMatchObject({ restored: 'p_mail', merge: entry!.id });
  });

  it('leaves what came in after the merge with the record that was kept', async () => {
    await seedAvni();
    await mergePeople(U, 'p_li', 'p_mail', { by: 'system', now: NOW });
    // afterwards: new mail, a new draft, a tag and another address on the merged person, and the chat moves on
    await db.touchpoints.add(touch('t_after', 'p_li', 'm9'));
    await db.outbound.add(draft('o_after', 'p_li', 'c_mail'));
    const kept = (await db.people.get('p_li'))!;
    await db.people.update('p_li', {
      tags: [...kept.tags, 'mentor'],
      emails: [...kept.emails, 'avni@school.edu'],
      doNotContact: true,
    });
    await db.chats.update('c_mail', { stage: 'replied' });

    const [entry] = await listMerged(U, NOW);
    expect(await undoMerge(U, entry!.id, NOW)).toBe('undone');

    const li = (await db.people.get('p_li'))!;
    const mail = (await db.people.get('p_mail'))!;
    // the mail record has its own address, tag and note again
    expect(mail).toMatchObject({
      primaryEmail: 'guptavni245@gmail.com',
      tags: ['club'],
      notes: 'Met at the fair.',
    });
    expect(mail.emails).toEqual(['guptavni245@gmail.com']);
    // the record kept gives back the address and tag the merge added, and keeps what was added since
    expect(li.primaryEmail).toBeUndefined();
    expect(li.emails).toEqual(['avni@school.edu']);
    expect(li.tags).toEqual(['mentor']);
    expect(li.notes).toBeUndefined();
    // "do not contact" set since the merge is never switched off by an undo
    expect(li.doNotContact).toBe(true);
    // new rows stay where they are
    expect((await db.touchpoints.get('t_after'))?.personId).toBe('p_li');
    expect((await db.outbound.get('o_after'))?.personId).toBe('p_li');
    // the mail record's own rows are its own again
    expect((await db.touchpoints.get('t_mail_1'))?.personId).toBe('p_mail');
    expect((await db.touchpoints.get('t_mail_shared'))?.personId).toBe('p_mail');
    expect((await db.outbound.get('o_mail'))?.personId).toBe('p_mail');
    // a chat that moved on since keeps its new stage, and goes back to whose it was
    expect(await db.chats.get('c_mail')).toMatchObject({ personId: 'p_mail', stage: 'replied' });
    expect(await db.chats.get('c_li')).toMatchObject({ personId: 'p_li', stage: 'identified' });
  });

  it('says the merge is gone when the record kept has been deleted since', async () => {
    await db.people.bulkAdd([avniMail(), avniLinkedIn()]);
    await mergePeople(U, 'p_li', 'p_mail', { by: 'system', now: NOW });
    const [entry] = await listMerged(U, NOW);
    await db.people.delete('p_li');
    expect(await listMerged(U, NOW)).toEqual([]);
    expect(await undoMerge(U, entry!.id, NOW)).toBe('gone');
    expect(await db.people.count()).toBe(0);
  });

  it("another student's merge is never undone", async () => {
    await db.people.bulkAdd([avniMail(), avniLinkedIn()]);
    await mergePeople(U, 'p_li', 'p_mail', { now: NOW });
    const [entry] = await listMerged(U, NOW);
    expect(await undoMerge('someone-else', entry!.id, NOW)).toBe('missing');
    expect(await listMerged('someone-else', NOW)).toEqual([]);
    expect(await db.people.get('p_mail')).toBeUndefined();
  });
});

describe('a pair taken apart is never joined again', () => {
  it('not by the duplicate check, not by the pass at startup, not by her next email', async () => {
    await db.people.bulkAdd([avniMail(), avniLinkedIn()]);
    // found after an import: merged at once, as Orbit's own
    expect(await suggestDuplicateMerges(U, NOW)).toBe(0);
    expect((await db.people.toArray()).map((p) => p.id)).toEqual(['p_li']);
    const [entry] = await listMerged(U, NOW);
    expect(entry).toMatchObject({ by: 'orbit', personId: 'p_li' });

    expect(await undoMerge(U, entry!.id, NOW)).toBe('undone');
    const two = async () => (await db.people.toArray()).map((p) => p.id).sort();
    expect(await two()).toEqual(['p_li', 'p_mail']);

    // every way Orbit merges on its own now leaves them alone, and none asks about them again
    expect(await suggestDuplicateMerges(U, NOW)).toBe(0);
    expect(await settleSamePeople(U, NOW)).toBe(0);
    expect(await openDuplicateQuestions(U)).toEqual([]);
    const r = await upsertPerson({
      userId: U,
      email: 'guptavni245@gmail.com',
      displayName: 'Avni Gupta',
      source: 'gmail',
    });
    expect(r.person.id).toBe('p_mail');
    expect(await two()).toEqual(['p_li', 'p_mail']);
    expect((await db.merges.toArray()).filter((m) => m.status === 'pending')).toEqual([]);
    expect(await listMerged(U, NOW)).toEqual([]);
  });
});

describe('the "Merged for you" list', () => {
  it('shows the last 30 days, newest first, at most 20, and says who merged', async () => {
    const people: Person[] = [];
    for (let i = 0; i < 24; i++) {
      people.push(person(`a${i}`, `Person ${i}`, { emails: [`a${i}@x.com`], primaryEmail: `a${i}@x.com` }));
      people.push(person(`b${i}`, `Person ${i}`, { linkedinSlug: `person-${i}` }));
    }
    await db.people.bulkAdd(people);
    const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
    // one long ago, one by the student, the rest Orbit's over the last three weeks
    await mergePeople(U, 'b0', 'a0', { by: 'system', now: day(31) });
    await mergePeople(U, 'b1', 'a1', { by: 'user', now: day(2) });
    for (let i = 2; i < 24; i++) await mergePeople(U, `b${i}`, `a${i}`, { by: 'system', now: day(i) });

    const list = await listMerged(U, NOW);
    expect(list).toHaveLength(20);
    expect(list.map((e) => e.at)).toEqual([...list.map((e) => e.at)].sort().reverse());
    expect(list.some((e) => e.personId === 'b0')).toBe(false);
    expect(list.find((e) => e.personId === 'b1')?.by).toBe('student');
    expect(list.filter((e) => e.by === 'orbit')).toHaveLength(19);
  });
});

describe('what a field holds once a merge is taken back', () => {
  it('untouched since: the old value', () => {
    expect(takeBack('p_li', 'p_mail', 'p_li')).toBe('p_mail');
    expect(takeBack(['a', 'b'], ['a'], ['a', 'b'])).toEqual(['a']);
    expect(takeBack({ x: 1 }, undefined, { x: 1 })).toBeUndefined();
  });
  it('changed since: only what the merge added is taken out', () => {
    // a list of people: the merge swapped one id, a third was added later
    expect(takeBack(['p_li', 'p_dan', 'p_new'], ['p_mail', 'p_dan'], ['p_li', 'p_dan'])).toEqual([
      'p_dan',
      'p_new',
      'p_mail',
    ]);
    // a count: the merge added 3, one more came in later
    expect(takeBack(9, 5, 8)).toBe(6);
    // a moved id that moved again stays where it is
    expect(takeBack('p_other', 'p_mail', 'p_li')).toBe('p_other');
    // inside an object, key by key
    expect(takeBack({ a: 'p_li', b: 'later' }, { a: 'p_mail', b: 'x' }, { a: 'p_li', b: 'x' })).toEqual({
      a: 'p_mail',
      b: 'later',
    });
  });
  it('the journal names only the rows a merge changed', async () => {
    await db.people.bulkAdd([avniMail(), avniLinkedIn(), person('p_dan', 'Daniel Okafor')]);
    await db.touchpoints.bulkAdd([touch('t1', 'p_mail', 'm1'), touch('t2', 'p_dan', 'm2')]);
    await mergePeople(U, 'p_li', 'p_mail', { now: NOW });
    const [entry] = await listMerged(U, NOW);
    const journal = (await db.kv.get(`merge.undo:${entry!.id}`))?.value as MergeJournalRow[];
    const keys = journal.map((j) => `${j.t}:${j.k}`).sort();
    expect(keys).toEqual(['people:p_li', 'people:p_mail', 'touchpoints:t1']);
    expect(journal.find((j) => j.k === 'p_mail')?.gone).toMatchObject({ id: 'p_mail' });
    expect(journal.find((j) => j.k === 't1')?.f).toEqual({ personId: { b: 'p_mail', a: 'p_li' } });
  });
});
