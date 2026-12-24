import { CHIPS, STARTER_MESSAGE_CHIPS } from '../agent/chipList';
import { SETUP_CHIPS } from '../agent/setupChips';
import type { ChatConversation } from '../types';

/**
 * What the sidebar's Recent list shows (audit NU-35, PL-39): one row for chats that carry the same title, no row for a
 * chat that never got past a greeting or has no title yet, no row for a chat that was only a command (a chip tapped,
 * "Undo that", "Connect gmail", "Delete my data") and went nowhere after it, and every title in sentence case. A pinned
 * chat and the chat that is open always stay, whatever their title. History keeps every chat.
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

/** the words of every chip, as typed or as tapped: "Show my pipeline", "Who should I message today?", "Add someone I met" */
const CHIP_TITLES = new Set(
  [...CHIPS, ...STARTER_MESSAGE_CHIPS, ...SETUP_CHIPS].flatMap((c) =>
    [c.label, c.asUser, c.message].filter((w): w is string => !!w).map(sameTitle),
  ),
);

/** the commands that need no thread after them, and the first-run chips whose words depend on the student */
const COMMAND_ONLY = new RegExp(
  `^(?:${[
    'undo(?: that| it| the last one)?',
    'connect (?:my |your )?(?:gmail|google|linkedin|calendar|apps?)',
    '(?:delete|erase|wipe) (?:all )?(?:of )?my data',
    'export (?:all )?(?:of )?my data',
    'fix (?:my )?(?:claude )?key',
    'find people at .{1,60}',
    'add your first (?:person|contact|connection)',
    'import your linkedin connections',
    'bring in my linkedin',
  ].join('|')})$`,
  'i',
);

/** a chat that ran on this long after it began was a conversation, whatever its first words were */
const WENT_ON_MS = 3 * 60_000;

function wentOn(c: ChatConversation): boolean {
  return Date.parse(c.updatedAt) - Date.parse(c.createdAt) > WENT_ON_MS;
}

export function tidyRecent(items: ChatConversation[], openId?: string): ChatConversation[] {
  const seen = new Set<string>();
  const out: ChatConversation[] = [];
  // newest first (the list arrives that way), so the row kept for a repeated title is the latest of them
  for (const c of items) {
    const keep = c.pinnedAt || c.id === openId;
    const title = sameTitle(c.title);
    if (!keep && NOTHING_ASKED.test(title)) continue;
    if (!keep && !wentOn(c) && (CHIP_TITLES.has(title) || COMMAND_ONLY.test(title))) continue;
    if (!keep && seen.has(title)) continue;
    seen.add(title);
    out.push(c);
  }
  return out;
}
