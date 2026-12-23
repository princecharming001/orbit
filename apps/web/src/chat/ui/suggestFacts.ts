/**
 * What a turn knows that decides its suggestions, read from the thread: whether the answer failed, is waiting on an
 * approval or on "which one", whether it ends in a question, whose draft it shows, and which pills the answers just
 * before already showed. The rules that use it are planSuggestions (cards/Suggestions.tsx) and docs/SUGGESTIONS.md.
 */

import { plain, type TurnFacts } from './cards/Suggestions';
import { readChoices, readDraft } from './cards/shapes';
import { cardSteps } from './cards/steps';
import type { AssistantTurn, Block, Turn } from './threadStore';

type Tool = Extract<Block, { type: 'tool' }>;
const tools = (t: AssistantTurn) => t.blocks.filter((b): b is Tool => b.type === 'tool' && !!b.envelope);

/**
 * Whether the reply ends by asking the student something: a question in its last paragraph ("Want me to track this as
 * a goal? Recruiting: Ramp."), so the pills under it are the answers.
 */
function endsAsking(t: AssistantTurn): boolean {
  const texts = t.blocks.flatMap((b) => (b.type === 'text' && b.text.trim() ? [b.text] : []));
  const last =
    (texts.at(-1) ?? '')
      .trim()
      .split(/\n\s*\n/)
      .at(-1) ?? '';
  return /\?(?=[\s*_"”’')\]]|$)/u.test(last);
}

/** The pills a turn offered, by their plain words: the model's own options and each card's steps. */
export function offeredIn(t: AssistantTurn): Set<string> {
  const out = new Set<string>();
  for (const b of tools(t)) {
    if (b.envelope!.kind === 'choices')
      for (const c of readChoices(b.envelope!.data)) out.add(plain(c.label));
    else for (const s of cardSteps(b.toolName, b.envelope!)) out.add(plain(s.label));
  }
  out.delete('');
  return out;
}

/** How many answers in a row, just before this one, showed each pill. Two back is as far as it matters. */
export function passedOver(turns: Turn[], i: number): Map<string, number> {
  const before = turns
    .slice(0, i)
    .filter((t): t is AssistantTurn => t.role === 'assistant')
    .slice(-2)
    .reverse()
    .map(offeredIn);
  const out = new Map<string, number>();
  for (const label of before[0] ?? []) out.set(label, before[1]?.has(label) ? 2 : 1);
  return out;
}

/** The facts for the answer at `i`. */
export function turnFacts(turns: Turn[], i: number): TurnFacts {
  const t = turns[i];
  if (!t || t.role !== 'assistant') return {};
  const blocks = tools(t);
  return {
    failed: t.status === 'error' || !!t.interrupted,
    awaiting: blocks.some((b) => b.envelope!.kind === 'needs_confirmation' && b.status === 'pending'),
    clarifying: blocks.some((b) => b.envelope!.kind === 'clarify'),
    asked: endsAsking(t),
    drafting: blocks.flatMap((b) => {
      if (b.envelope!.kind !== 'draft') return [];
      const r = readDraft(b.envelope!.data);
      return r
        ? [{ id: r.draft?.personId ?? r.person?.id, name: r.person?.displayName ?? r.personName }]
        : [];
    }),
    passed: passedOver(turns, i),
  };
}
