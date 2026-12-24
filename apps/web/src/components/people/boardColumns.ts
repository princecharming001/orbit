import type { ChatStage } from '@orbit/core';

/**
 * Stages the board shows inside a neighbouring column instead of their own: a warm-up is someone you still plan to
 * write (To contact), finding a time is part of a reply (Replied), and a check-in now and then follows the thank-you
 * (Thanked). The stages stay underneath (warm-ups, scheduling replies and check-ins still run on them); only the board
 * has fewer columns.
 */
const FOLDED: Partial<Record<ChatStage, ChatStage>> = {
  warming: 'identified',
  scheduling: 'replied',
  nurturing: 'followed_up',
};

/** The board column a chat's card sits in. */
export function columnOf(stage: ChatStage): ChatStage {
  return FOLDED[stage] ?? stage;
}

/** The stages that get a column of their own, in the order given. */
export function boardColumns(stages: readonly ChatStage[]): ChatStage[] {
  return stages.filter((st) => !FOLDED[st]);
}
