/**
 * A request for drafts to people the student describes ("draft LinkedIn messages to the bankers I know") has one
 * answer: draft_to_matching, which searches, picks and writes in a single call. When the model reaches for another
 * tool first in such a turn (a search that would show a table, a single draft to someone it picked itself), that tool
 * answers with this instead of running: an error the thread never shows, which tells the model where to go. So a
 * draft request cannot come back as a list of people or as one draft, whatever the model tries.
 */
import { readDraftAsk } from '../agent/draftAsk';
import type { ResultEnvelope, ToolContext } from '../types';
import { err } from './_shared';

/** What a draft request gets from any other tool: the way to the one tool that answers it. */
export const DRAFT_ASK_REDIRECT =
  'The student asked for drafts, not a list of people. Call draft_to_matching once with these filters: it searches, picks the people and writes the drafts in one step. Show no search.';

/** The turns (a conversation and the student's message) draft_to_matching has answered: after it, anything may run. */
const answered = new Set<string>();
const KEPT = 50;

const turnOf = (ctx: Pick<ToolContext, 'conversationId' | 'said'>) =>
  `${ctx.conversationId}|${ctx.said ?? ''}`;

/** draft_to_matching ran for this turn: the tools it stands in for are free again (a draft for someone it skipped). */
export function draftAskAnswered(ctx: Pick<ToolContext, 'conversationId' | 'said'>): void {
  answered.add(turnOf(ctx));
  if (answered.size > KEPT) answered.delete(answered.values().next().value as string);
}

/** The redirect, when the model called another tool for a draft ask that draft_to_matching has not answered yet. */
export function draftAskRedirect(ctx: ToolContext): ResultEnvelope | undefined {
  if (ctx.caller !== 'llm' || !ctx.said || answered.has(turnOf(ctx))) return undefined;
  return readDraftAsk(ctx.said) ? err(DRAFT_ASK_REDIRECT) : undefined;
}

/** Test hook. */
export function resetDraftAskGuardForTests(): void {
  answered.clear();
}
