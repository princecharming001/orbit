/**
 * Someone who goes on without paying, once the server offers a free tier (`freeTier` on /membership; off until it is
 * switched on). They have their friends, their network and the Map; anything a member has shows the pay step when it is
 * pressed. The server's last answer is kept in this browser, so a page knows before it asks.
 */
import { accountUser } from '../integrations/orbitApi';

const KEY = 'orbit.freeTier';
/** the same for this visit, for a browser that keeps nothing */
let freeId: string | undefined;

/** Keep what /membership said about the signed-in student. */
export function rememberTier(m: { member: boolean; freeTier?: boolean }): void {
  const id = accountUser()?.id;
  if (!id) return;
  const free = m.freeTier === true && !m.member;
  freeId = free ? id : undefined;
  try {
    if (free) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    // storage is off: known for this visit only
  }
}

/** The signed-in student has no membership and may go on without one. */
export function isFreeStudent(): boolean {
  const id = accountUser()?.id;
  if (!id) return false;
  if (freeId === id) return true;
  try {
    return localStorage.getItem(KEY) === id;
  } catch {
    return false;
  }
}

/** The server's paid routes that only ever answer a press; any other paid route a page may ask by itself. */
const PRESSED =
  /^\/(drafts\/(compose|words|approve)|replies\/(draft|answer)|intros\/ask|source\/(search|add|connect|email)|warmups\/(go|now|words|start|comment)|(google|linkedin|zoom|meet)\/connect\/start|google\/accounts\/add\/start|linkedin\/sync|research\/person|calendar\/(book|invite)|discover\/refresh|outreach\/split|voice\/relearn|connect\/sends\/approve|friends\/asks\/send|friends\/bounties\/chat\/send|friends\/groups\/(join|leave|bounty(\/[a-z]+)?|forum\/(post|vote|edit|delete|report))|comments\/act|roles\/act|people\/merge|memory\/add)$/;

/** The pages a free student has whole: there a refusal of something else is never the page's own. */
const FREE_PAGES = /^\/(friends|map|people|companies)(\/|$)/;

/** How long after a press a refusal is still its answer. */
const PRESS_MS = 10_000;

/**
 * A refusal answers something the student pressed: a route only a press asks, or, for Orbit's other functions (which
 * name no route), a press on a page that is not free.
 */
export function answersAPress(o: {
  route?: string;
  path: string;
  pressedAt?: number;
  now?: number;
}): boolean {
  if (o.pressedAt === undefined || (o.now ?? Date.now()) - o.pressedAt > PRESS_MS) return false;
  return o.route ? PRESSED.test(o.route) : !FREE_PAGES.test(o.path);
}
