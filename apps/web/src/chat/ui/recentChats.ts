import type { ChatConversation } from '../types';

/**
 * What the sidebar's Recent list shows (audit NU-35): one row for chats that carry the same title, no row for a chat
 * that never got past a greeting or has no title yet, and every title in sentence case. A pinned chat and the chat that
 * is open always stay, whatever their title.
 */

/** a title that says nothing was asked: a greeting, a thanks, a lone character, or the empty placeholder */
const NOTHING_ASKED =
  /^(?:new chat|untitled|hi+|hey+|hello+|hiya|yo+|sup|wsp|thanks?|thank you|ok(?:ay)?|test|testing|hmm+|.?)$/i;

/** "who do I know at Juniper" shows as "Who do I know at Juniper": only the first letter changes */
export function sentenceCase(title: string): string {
  const t = title.trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

const sameTitle = (title: string) =>
  title
    .trim()
    .toLowerCase()
    .replace(/[\s.!?]+$/g, '')
    .replace(/\s+/g, ' ');

export function tidyRecent(items: ChatConversation[], openId?: string): ChatConversation[] {
  const seen = new Set<string>();
  const out: ChatConversation[] = [];
  // newest first (the list arrives that way), so the row kept for a repeated title is the latest of them
  for (const c of items) {
    const keep = c.pinnedAt || c.id === openId;
    const title = sameTitle(c.title);
    if (!keep && NOTHING_ASKED.test(title)) continue;
    if (!keep && seen.has(title)) continue;
    seen.add(title);
    out.push(c);
  }
  return out;
}
