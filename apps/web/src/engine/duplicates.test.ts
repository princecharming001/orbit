/**
 * "Are Avni Gupta and Avni Gupta the same person?" was a morning card: her Gmail on one record, her LinkedIn on the
 * other, nobody else by the name. Orbit now merges that pair itself (recorded in the audit log as its own merge), and
 * the few questions it still cannot decide are never a card in the morning brief, Today or Drafts: they wait on People.
 */
import type { MergeSuggestion, Person, Suggestion, User } from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { generateBrief } from './brief';
import { morningDeck } from './morning';
import { openDuplicateQuestions, settleSamePeople, suggestDuplicateMerges } from './people';
import { todayCards } from './today';
import { readWaiting } from './waiting';

const NOW = new Date('2026-12-07T15:00:00Z');
let user: User;

function person(id: string, name: string, over: Partial<Person> = {}): Person {
  const [firstName = '', ...rest] = name.split(' ');
  return {
    id,
    userId: user.id,
    displayName: name,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.1,
    interactionCount: 1,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-11-17T00:00:00.000Z',
    updatedAt: '2026-11-17T00:00:00.000Z',
    ...over,
  };
}
const avniMail = () =>
  person('p_mail', 'Avni Gupta', {
    primaryEmail: 'guptavni245@gmail.com',
    emails: ['guptavni245@gmail.com'],
    createdAt: '2026-11-10T00:00:00.000Z',
  });
const avniLinkedIn = () =>
  person('p_li', 'Avni Gupta', {
    linkedinUrl: 'https://www.linkedin.com/in/avni-gupta-9a1b2c',
    linkedinSlug: 'avni-gupta-9a1b2c',
    headline: 'Junior at Washington High School',
    location: 'Fremont, California',
    sources: ['linkedin_csv'],
    createdAt: '2026-11-12T00:00:00.000Z',
  });
function merge(id: string, a: string, b: string): MergeSuggestion {
  return {
    id,
    userId: user.id,
    personAId: a,
    personBId: b,
    score: 0.82,
    features: {},
    status: 'pending',
    createdAt: '2026-11-17T00:00:00.000Z',
  };
}
function card(id: string, mergeId: string, a: string, b: string): Suggestion {
  return {
    id,
    userId: user.id,
    kind: 'confirm_merge',
    personId: a,
    status: 'pending',
    dedupeKey: `merge:${mergeId}`,
    reasonText: 'Are Avni Gupta and Avni Gupta the same person?',
    signals: {},
    payload: { mergeId, otherPersonId: b },
    urgency: 0.4,
    goalRelevance: 0.3,
    confidence: 0.82,
    priorityScore: 0.25,
    createdAt: '2026-11-17T00:00:00.000Z',
  } as unknown as Suggestion;
}

beforeEach(async () => {
  await wipeDatabase();
  const ds = buildDemoDataset({ now: NOW });
  user = { ...ds.user, id: 'u-dups', email: 'ria@ucla.edu', fullName: 'Ria Shah', firstName: 'Ria' };
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await db.goals.put({ ...ds.goals, userId: user.id });
});

describe('Orbit merges the only one by that name itself', () => {
  it('a question already waiting (the Avni Gupta card) is merged, recorded and closed the next time the pass runs', async () => {
    await db.people.bulkPut([avniMail(), avniLinkedIn(), person('p_x', 'Daniel Okafor')]);
    await db.merges.put(merge('mrg_avni', 'p_mail', 'p_li'));
    await db.suggestions.put(card('sg_avni', 'mrg_avni', 'p_mail', 'p_li'));
    expect(await settleSamePeople(user.id, NOW)).toBe(1);
    // the LinkedIn record stays, now with her address; the mail record is folded into it
    expect(await db.people.get('p_mail')).toBeUndefined();
    expect(await db.people.get('p_li')).toMatchObject({ primaryEmail: 'guptavni245@gmail.com' });
    expect((await db.merges.get('mrg_avni'))?.status).toBe('accepted');
    // its card is closed (the merge puts away the folded record's open cards)
    expect(['done', 'expired']).toContain((await db.suggestions.get('sg_avni'))?.status);
    // recorded as Orbit's own merge, with what it folded away
    const audit = await db.audit.where('userId').equals(user.id).toArray();
    expect(audit).toEqual([
      expect.objectContaining({
        actor: 'system',
        action: 'people.merge',
        objectTable: 'people',
        objectId: 'p_li',
        metadata: { merged: 'p_mail', mergeId: 'mrg_avni', rule: 'only_one_by_that_name' },
      }),
    ]);
    // nothing left to ask
    expect(await openDuplicateQuestions(user.id)).toEqual([]);
    expect(await settleSamePeople(user.id, NOW)).toBe(0);
  });

  it('a pair found after an import is merged at once, never asked', async () => {
    await db.people.bulkPut([avniMail(), avniLinkedIn()]);
    expect(await suggestDuplicateMerges(user.id, NOW)).toBe(0);
    expect((await db.people.toArray()).map((p) => p.id)).toEqual(['p_li']);
    expect((await db.merges.toArray()).map((m) => m.status)).toEqual(['accepted']);
  });

  it('a third Avni Gupta keeps it a question, on People and nowhere else', async () => {
    await db.people.bulkPut([
      avniMail(),
      avniLinkedIn(),
      person('p_third', 'Avni Gupta', {
        primaryEmail: 'avni@northwind.com',
        emails: ['avni@northwind.com'],
        currentOrganizationRaw: 'Northwind',
      }),
    ]);
    await db.merges.put(merge('mrg_avni', 'p_mail', 'p_li'));
    await db.suggestions.put(card('sg_avni', 'mrg_avni', 'p_mail', 'p_li'));
    expect(await settleSamePeople(user.id, NOW)).toBe(0);
    expect(await db.people.count()).toBe(3);
    const open = await openDuplicateQuestions(user.id);
    expect(open.map((q) => [q.mergeId, q.a.id, q.b.id])).toEqual([['mrg_avni', 'p_mail', 'p_li']]);
  });
});

describe('a possible duplicate is never in the morning brief or Today', () => {
  async function stillAQuestion() {
    // two LinkedIn-free records by a very common name: Orbit cannot decide this one
    await db.people.bulkPut([
      person('p_a', 'Michael Chen', {
        primaryEmail: 'michaelchen@gmail.com',
        emails: ['michaelchen@gmail.com'],
      }),
      person('p_b', 'Michael Chen', {
        linkedinUrl: 'https://www.linkedin.com/in/michael-chen-42',
        linkedinSlug: 'michael-chen-42',
      }),
    ]);
    await db.merges.put(merge('mrg_mc', 'p_a', 'p_b'));
    // the card an older version made
    await db.suggestions.put(card('sg_mc', 'mrg_mc', 'p_a', 'p_b'));
  }

  it('the brief closes the old card and makes no new one; the question waits on People', async () => {
    await stillAQuestion();
    await generateBrief(user, 'daily', NOW);
    const asks = (await db.suggestions.toArray()).filter(
      (s) => s.kind === 'confirm_merge' && (s.status === 'pending' || s.status === 'snoozed'),
    );
    expect(asks).toEqual([]);
    expect((await db.merges.get('mrg_mc'))?.status).toBe('pending');
    expect((await openDuplicateQuestions(user.id)).map((q) => q.mergeId)).toEqual(['mrg_mc']);
  });

  it('even a card still open is left out of the morning deck, Today, Drafts and the counts', async () => {
    await stillAQuestion();
    const deck = await morningDeck(user, NOW);
    expect(deck.decisions.map((s) => s.kind)).not.toContain('confirm_merge');
    expect(deck.headline).not.toMatch(/to decide|duplicate/);
    const live = await db.suggestions.toArray();
    const { cards, more } = todayCards(live, undefined, NOW);
    expect([...cards, ...more].map((s) => s.kind)).not.toContain('confirm_merge');
    const waiting = await readWaiting(user.id, NOW);
    expect(waiting.decisions.map((s) => s.kind)).not.toContain('confirm_merge');
  });
});
