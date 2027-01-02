import type { CoffeeChat } from '@orbit/core';
import { STAGE_ORDER } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { boardColumns, columnOf } from './boardColumns';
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

describe('the folded columns', () => {
  it('shows scheduling in Replied and check-ins in Thanked', () => {
    expect(columnOf('scheduling')).toBe('replied');
    expect(columnOf('nurturing')).toBe('followed_up');
    expect(columnOf('scheduled')).toBe('scheduled');
    expect(boardColumns(STAGE_ORDER)).not.toContain('scheduling');
    expect(boardColumns(STAGE_ORDER)).not.toContain('nurturing');
    expect(boardColumns(STAGE_ORDER)).toHaveLength(STAGE_ORDER.length - 2);
  });

  it('reads a folded card where the board draws it, newest first among the column it sits in', () => {
    const got = boardOrder([
      card('replied-old', 'replied', '2026-12-01T00:00:00Z'),
      card('scheduling-new', 'scheduling', '2026-12-20T00:00:00Z'),
      card('booked', 'scheduled', '2026-12-25T00:00:00Z'),
      card('scheduling-old', 'scheduling', '2026-11-01T00:00:00Z'),
    ]).map((c) => c.id);
    expect(got).toEqual(['scheduling-new', 'replied-old', 'scheduling-old', 'booked']);
  });
});
