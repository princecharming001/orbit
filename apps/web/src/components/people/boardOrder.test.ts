import type { CoffeeChat } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { boardOrder } from './useChatMove';

const card = (id: string, stage: CoffeeChat['stage'], updatedAt: string) =>
  ({ id, stage, updatedAt }) as CoffeeChat;

describe('boardOrder', () => {
  it('reads the board: column by column, left to right, newest first in each', () => {
    const got = boardOrder([
      card('replied-old', 'replied', '2026-12-01T00:00:00Z'),
      card('sent-new', 'outreach_sent', '2026-12-20T00:00:00Z'),
      card('replied-new', 'replied', '2026-12-10T00:00:00Z'),
      card('sent-old', 'outreach_sent', '2026-12-02T00:00:00Z'),
    ]).map((c) => c.id);
    expect(got).toEqual(['sent-new', 'sent-old', 'replied-new', 'replied-old']);
  });
});
