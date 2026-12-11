/**
 * Saving someone, adding them to People and adding them to the pipeline are one thing: every explicit save puts the
 * person in People with exactly one card at To contact. Someone with a card already keeps it where it is, and Undo
 * takes back only what the save made. A look-up (a name searched on the Map) is not a save and adds no one.
 */
import 'fake-indexeddb/auto';
import type { CoffeeChat, Recommendation, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from './account';
import { addLinkedInFound, rememberFound } from './linkedinSearch';
import { addPersonByHand } from './people';
import { saveRecommendedPerson, undoSaveRecommendedPerson } from './recommend';

let user: User;
const at = '2026-12-01T12:00:00.000Z';

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
});

const cardsOf = (personId: string) => db.chats.where('personId').equals(personId).toArray();

describe('a LinkedIn find saved', () => {
  const melanie = {
    memberId: 'ACoMel',
    name: 'Melanie Ortiz',
    headline: 'Analyst at Evercore',
    profileUrl: 'https://www.linkedin.com/in/melanie-ortiz',
  };

  it('is in People with one card at To contact, and saving again adds no second card', async () => {
    const id = rememberFound(melanie);
    const r = await addLinkedInFound(user, [id]);
    if (!r.ok) throw new Error(r.message);
    const p = r.people[0]!;
    expect(p).toMatchObject({ created: true, chatAdded: true, marked: true });
    expect((await cardsOf(p.id)).map((c) => [c.id, c.stage])).toEqual([[p.chatId, 'identified']]);
    expect((await db.people.get(p.id))?.sources).toContain('manual');
    const again = await addLinkedInFound(user, [id]);
    if (!again.ok) throw new Error(again.message);
    expect(again.people[0]).toMatchObject({ id: p.id, chatId: p.chatId, chatAdded: false });
    expect(await cardsOf(p.id)).toHaveLength(1);
  });

  it('keeps a card further along where it is', async () => {
    const id = rememberFound(melanie);
    const r = await addLinkedInFound(user, [id]);
    if (!r.ok) throw new Error(r.message);
    await db.chats.update(r.people[0]!.chatId!, { stage: 'replied' });
    await addLinkedInFound(user, [id]);
    expect((await cardsOf(r.people[0]!.id)).map((c) => c.stage)).toEqual(['replied']);
    expect(await db.chats.count()).toBe(1);
  });

  it('a look-up is not a save: no card, and not listed in People', async () => {
    const r = await addLinkedInFound(user, [rememberFound(melanie)], new Date(), { lookUp: true });
    if (!r.ok) throw new Error(r.message);
    expect(r.people[0]).toMatchObject({ chatAdded: false, marked: false });
    expect(await db.chats.count()).toBe(0);
    expect((await db.people.get(r.people[0]!.id))?.sources).not.toContain('manual');
  });
});

describe('a Discover suggestion saved', () => {
  async function suggestion(personId: string): Promise<Recommendation> {
    const rec = {
      id: 'r_dana',
      userId: user.id,
      personId,
      score: 0.8,
      fitScore: 0.8,
      reachScore: 0.6,
      responsePrior: 0.5,
      reasons: [],
      status: 'new',
      batchDate: at,
    } as Recommendation;
    await db.recommendations.put(rec);
    return rec;
  }

  it('goes to To contact; Undo takes the card back and unsaves it', async () => {
    const dana = (await addPersonByHand(user.id, { name: 'Dana Lee', email: 'dana@stripe.com' }))!.person;
    const rec = await suggestion(dana.id);
    const got = await saveRecommendedPerson(user, rec.id);
    expect(got.saved).toBe(true);
    const cards = await cardsOf(dana.id);
    expect(cards.map((c) => [c.id, c.stage])).toEqual([[got.chatId, 'identified']]);
    expect((await db.recommendations.get(rec.id))?.status).toBe('saved');
    await undoSaveRecommendedPerson(rec.id, got.chatId);
    expect(await cardsOf(dana.id)).toHaveLength(0);
    expect((await db.recommendations.get(rec.id))?.status).toBe('new');
  });

  it('someone with a card already keeps it, gets no second, and Undo leaves it', async () => {
    const dana = (await addPersonByHand(user.id, { name: 'Dana Lee', email: 'dana@stripe.com' }))!.person;
    await db.chats.put({
      id: 'c_dana',
      userId: user.id,
      personId: dana.id,
      stage: 'outreach_sent',
      stageEnteredAt: at,
      source: 'manual',
      goalTags: [],
      outreachChannel: 'gmail',
      bumpCount: 0,
      priority: 2,
      createdAt: at,
      updatedAt: at,
    } as CoffeeChat);
    const rec = await suggestion(dana.id);
    const got = await saveRecommendedPerson(user, rec.id);
    expect(got).toEqual({ saved: true, chatId: undefined });
    await undoSaveRecommendedPerson(rec.id, got.chatId);
    expect((await cardsOf(dana.id)).map((c) => [c.id, c.stage])).toEqual([['c_dana', 'outreach_sent']]);
  });

  it("someone else's suggestion saves nothing", async () => {
    const dana = (await addPersonByHand(user.id, { name: 'Dana Lee', email: 'dana@stripe.com' }))!.person;
    const rec = await suggestion(dana.id);
    expect(await saveRecommendedPerson({ id: 'someone-else' }, rec.id)).toEqual({ saved: false });
    expect(await db.chats.count()).toBe(0);
  });
});
