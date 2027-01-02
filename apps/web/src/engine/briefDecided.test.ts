import 'fake-indexeddb/auto';
import type { Suggestion, User } from '@orbit/core';
import { liveQuery } from 'dexie';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { revalidateSuggestions, upsertSuggestions } from './brief';
import { loadDemo } from './demo';
import { dismissSuggestion } from './send';

let user: User;
beforeAll(async () => {
  user = await loadDemo({ reset: true });
}, 60_000);

describe('a card dismissed while the day is being worked out', () => {
  it('stays dismissed: the refresh that had already read it does not bring it back', async () => {
    const card = (await db.suggestions.toArray()).find(
      (s) => s.status === 'pending' && s.outboundMessageId && s.kind === 'thank_you',
    ) as Suggestion;
    expect(card).toBeDefined();
    // the student's press lands between the refresh reading the card and writing it
    const get = db.outbound.get.bind(db.outbound);
    const spy = vi.spyOn(db.outbound, 'get').mockImplementationOnce((async (id: string) => {
      const draft = await get(id);
      await dismissSuggestion(user.id, card, 'removed');
      return draft;
    }) as never);
    const raised = await upsertSuggestions(user.id, [card as never], new Date());
    spy.mockRestore();
    expect((await db.suggestions.get(card.id))!.status).toBe('dismissed');
    expect(raised).toEqual([]);
  });
});

describe('a first message that had waited for a warm-up (retired in January 2027)', () => {
  it('stays in Drafts as one the student started, though no rule makes its card any more', async () => {
    const chat = (await db.chats.toArray()).find((c) => c.stage === 'identified')!;
    const now = new Date();
    const at = now.toISOString();
    const card = (id: string, dedupeKey: string) => ({
      id,
      userId: user.id,
      kind: 'new_outreach',
      personId: chat.personId,
      chatId: chat.id,
      dedupeKey,
      status: 'pending',
      reasonText: 'Your first message is ready.',
      signals: {},
      payload: { channel: 'linkedin' },
      outboundMessageId: `out-${id}`,
      carriedOver: 0,
      priorityScore: 1,
      createdAt: at,
      expiresAt: at,
    });
    const draft = (id: string) => ({
      id: `out-${id}`,
      userId: user.id,
      personId: chat.personId,
      chatId: chat.id,
      suggestionId: id,
      kind: 'outreach',
      channel: 'linkedin',
      status: 'draft',
      bodyOriginal: 'Hi',
      bodyFinal: 'Hi, my own words',
      createdAt: at,
    });
    await db.suggestions.bulkAdd([
      card('was-warm', `new:${chat.personId}:${chat.id}`),
      // a week's own first-message card still goes with its draft, as before
      card('weekly', `new:${chat.personId}:2026-12-28`),
    ] as never);
    await db.outbound.bulkAdd([
      draft('was-warm'),
      draft('weekly'),
      // one Orbit wrote for a card that was gone by the time it was done, never changed; and one the student changed
      { ...draft('spare'), bodyFinal: undefined, bodyDraft: 'Hi', placeholder: true },
      { ...draft('spare-edited'), placeholder: true },
    ] as never);
    await db.suggestions.bulkAdd([
      { ...card('spare', 'new:gone'), status: 'expired' },
      { ...card('spare-edited', 'new:gone2'), status: 'expired' },
    ] as never);
    // the Drafts page writes a message for a pending card with none: the card must never stand like that
    let bare = 0;
    const watch = liveQuery(() => db.suggestions.get('was-warm')).subscribe((s) => {
      if (s?.status === 'pending' && !s.outboundMessageId) bare++;
    });
    const update = vi.spyOn(db.suggestions, 'update');
    await revalidateSuggestions(user.id, [], now);
    const first = update.mock.calls.find(([id]) => id === 'was-warm')!;
    update.mockRestore();
    watch.unsubscribe();
    expect(first[1]).toMatchObject({ status: 'expired' });
    expect(bare).toBe(0);
    expect((await db.outbound.get('out-spare'))!.status).toBe('cancelled');
    expect((await db.outbound.get('out-spare-edited'))!.status).toBe('draft');
    expect((await db.suggestions.get('was-warm'))!.status).toBe('expired');
    const kept = (await db.outbound.get('out-was-warm'))!;
    expect(kept).toMatchObject({ status: 'draft', bodyFinal: 'Hi, my own words' });
    expect(kept.suggestionId).toBeUndefined();
    expect((await db.outbound.get('out-weekly'))!.status).toBe('cancelled');
  });
});
