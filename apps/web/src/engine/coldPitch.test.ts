/**
 * Cold pitches in the app: the demo's lead-generation rep is flagged from his LinkedIn messages (a pitch, a quick no
 * from the student, a bump), and from then on he is absent from follow-ups, Drafts, the morning brief, Discover and
 * Send to many, while still found by name, last. The student's "Not a cold pitch" brings him back for good.
 */
import type { Person, Suggestion, User } from '@orbit/core';
import { newId } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { recipientState } from './batch';
import { ensureDrafts } from './brief';
import { markColdPitch, settleColdPitches, sweepColdPitches } from './coldPitch';
import { loadDemo } from './demo';
import { discoverView } from './discoverFeed';
import { morningDeck } from './morning';
import { filterPeople, rankPeople } from './search';
import { draftLists } from './today';

const NOW = new Date('2026-10-06T10:00:00');
const PITCHER = 'p904';

let user: User;
beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
}, 120_000);

const pitcher = async () => (await db.people.get(PITCHER))!;

/** A pending card for the pitcher with a draft, as one raised before Orbit knew would be. */
async function staleCard(kind: Suggestion['kind'] = 'follow_up_bump'): Promise<Suggestion> {
  const at = NOW.toISOString();
  const draftId = newId('o');
  await db.outbound.add({
    id: draftId,
    userId: user.id,
    personId: PITCHER,
    channel: 'linkedin',
    kind: 'bump',
    bodyDraft: 'Hi Brandon, just following up.',
    status: 'draft',
    createdAt: at,
    updatedAt: at,
  } as never);
  const s: Suggestion = {
    id: newId('s'),
    userId: user.id,
    kind,
    personId: PITCHER,
    dedupeKey: `${kind}:${PITCHER}:${draftId}`,
    reasonText: 'Follow up with Brandon',
    signals: {},
    payload: {},
    priorityScore: 0.99,
    status: 'pending',
    outboundMessageId: draftId,
    carriedOver: 0,
    createdAt: at,
    expiresAt: new Date(NOW.getTime() + 2 * 86_400_000).toISOString(),
  } as Suggestion;
  await db.suggestions.add(s);
  return s;
}

describe('the demo cold pitch', () => {
  it('is flagged by Orbit, with the reasons, though the student answered him', async () => {
    const p = await pitcher();
    expect(p.coldPitch).toMatchObject({ verdict: 'pitch', by: 'orbit' });
    expect(p.coldPitch?.reasons?.length).toBeGreaterThan(0);
    // nobody else in the demo is: the showcase people all wrote with the student
    const others = (await db.people.where('userId').equals(user.id).toArray()).filter(
      (x) => x.id !== PITCHER && x.coldPitch?.verdict === 'pitch',
    );
    expect(others.map((x) => x.displayName)).toEqual([]);
  });

  it('a card raised for him before is put away quietly, its draft with it, and no new draft is written', async () => {
    const s = await staleCard();
    expect(await settleColdPitches(user.id, NOW)).toBeGreaterThan(0);
    const after = (await db.suggestions.get(s.id))!;
    expect(after.status).toBe('expired');
    expect(after.expiredReason).toBe('cold_pitch');
    expect((await db.outbound.get(s.outboundMessageId!))?.status).toBe('cancelled');
    // a card the server raised later still gets no draft
    const late = await staleCard('nurture_checkin');
    await db.suggestions.update(late.id, { outboundMessageId: undefined });
    await ensureDrafts(user, [late.id], NOW);
    expect((await db.suggestions.get(late.id))?.outboundMessageId).toBeUndefined();
    await db.suggestions.delete(late.id);
  });

  it('is absent from Drafts, the morning brief, Discover and Send to many', async () => {
    const card = await staleCard();
    const [suggestions, outbound, briefs, people] = await Promise.all([
      db.suggestions.where('userId').equals(user.id).toArray(),
      db.outbound.where('userId').equals(user.id).toArray(),
      db.briefs.where('userId').equals(user.id).toArray(),
      db.people.where('userId').equals(user.id).toArray(),
    ]);
    const byId = new Map(people.map((p) => [p.id, p]));
    const latest = briefs.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))[0];
    const lists = draftLists(suggestions, outbound, latest, NOW, byId);
    expect([...lists.forToday, ...lists.later].some((s) => s.personId === PITCHER)).toBe(false);
    // without the people, the card is there: the filter is what keeps it out
    const unfiltered = draftLists(suggestions, outbound, latest, NOW);
    expect([...unfiltered.forToday, ...unfiltered.later].some((s) => s.id === card.id)).toBe(true);

    const deck = await morningDeck(user, NOW);
    expect(deck.decisions.some((s) => s.personId === PITCHER)).toBe(false);
    expect(deck.moves.some((m) => m.personId === PITCHER)).toBe(false);

    // a Discover pick ranked before Orbit knew
    await db.recommendations.put({
      id: 'rec_pitch',
      userId: user.id,
      personId: PITCHER,
      score: 0.99,
      fitScore: 0.99,
      reachScore: 0.5,
      responsePrior: 0.5,
      reasons: [{ code: 'fit', text: 'Works in sales' }],
      status: 'new',
      batchDate: NOW.toISOString(),
    });
    const view = await discoverView(user, NOW);
    expect(view.network.some((c) => c.person.id === PITCHER)).toBe(false);
    expect(view.feed.some((c) => c.kind === 'network' && c.person.id === PITCHER)).toBe(false);

    expect(await recipientState(user, await pitcher(), NOW)).toEqual({ state: 'cold_pitch' });
    await db.suggestions.delete(card.id);
  });

  it('is still found by name, after everyone else', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    expect(rankPeople(people, 'Brandon').map((p) => p.id)).toContain(PITCHER);
    expect(rankPeople(people, '', 50).map((p) => p.id)).not.toContain(PITCHER);
    const named = rankPeople(
      [...people, { ...(await pitcher()), id: 'twin', coldPitch: undefined } as Person],
      'Brandon Kessler',
    );
    expect(named.map((p) => p.id)).toEqual(['twin', PITCHER]);
    const list = filterPeople(people, { activeChat: new Set(), targetNames: new Set(), sort: 'name' });
    expect(list.at(-1)?.id).toBe(PITCHER);
  });

  it('"Not a cold pitch" holds for good, and "This is a cold pitch" works on anyone', async () => {
    await markColdPitch(PITCHER, false, NOW);
    expect((await pitcher()).coldPitch).toMatchObject({ verdict: 'not', by: 'student' });
    await sweepColdPitches(user.id, NOW);
    expect((await pitcher()).coldPitch).toMatchObject({ verdict: 'not', by: 'student' });
    expect((await recipientState(user, await pitcher(), NOW)).state).not.toBe('cold_pitch');

    const friend = (await db.people.where('userId').equals(user.id).toArray()).find(
      (p) => p.id !== PITCHER && !p.coldPitch,
    )!;
    await markColdPitch(friend.id, true, NOW);
    expect((await db.people.get(friend.id))?.coldPitch).toMatchObject({ verdict: 'pitch', by: 'student' });
    await sweepColdPitches(user.id, NOW);
    expect((await db.people.get(friend.id))?.coldPitch?.verdict).toBe('pitch');
  });
});
