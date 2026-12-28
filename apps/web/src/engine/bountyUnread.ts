/** The unread count behind the badge on Friends. On every page, so it brings none of the Friends code with it. */
import type { BountyChat } from '@orbit/core';
import { db } from '../db/schema';

const LISTED_MS = 30 * 86_400_000;
/**
 * Whether a list still shows this chat. A bounty the student called off, an offer they took back once it ended, and
 * what ended a month ago are on none, so nothing unread there could ever be opened and cleared.
 */
export const reachable = (c: BountyChat) =>
  c.bountyState === 'open' ||
  (Date.now() - Date.parse(c.updatedAt) < LISTED_MS &&
    (c.role === 'asker' ? c.bountyState !== 'cancelled' : c.state !== 'withdrawn'));

/** How many chats have something the student has not read: a chat counts once, however much is in it. */
export async function unreadBountyChats(userId: string): Promise<number> {
  return db.bountyChats
    .where('userId')
    .equals(userId)
    .filter((c) => c.unread > 0 && reachable(c))
    .count();
}
