import 'fake-indexeddb/auto';
import type { Suggestion, User } from '@orbit/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { upsertSuggestions } from './brief';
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
