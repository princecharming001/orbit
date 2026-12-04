/**
 * A LinkedIn message kept for after a connection request is accepted.
 *
 * A free LinkedIn account can put a note on only a few connection requests a month. When the note is refused (or the
 * student chooses it), Orbit sends the request with no note and keeps the note as the first message to send once the
 * person accepts. The draft stays a draft the whole time, marked by its `error` code, so no new column or status is
 * needed and both the server (orbit.drafts.error) and the browser (OutboundMessage.error) read the same mark:
 *
 *   DRAFT_AFTER_ACCEPT  the request went (or one was already out); the words wait, nothing sends
 *   DRAFT_ACCEPTED      they accepted; the words are a ready message for the student to send (no note limit now)
 *
 * Nothing sends on its own at any point: the student sends the message.
 */
import type { OutboundMessage, Person } from '../types';

export const DRAFT_AFTER_ACCEPT = 'linkedin_after_accept';
export const DRAFT_ACCEPTED = 'linkedin_accepted';

/**
 * Where a kept message stands: `waiting` until they accept, `accepted` once they have (the server said so, or the
 * browser already sees them as a connection), undefined for any other draft.
 */
export function afterAcceptState(
  draft: Pick<OutboundMessage, 'channel' | 'status' | 'error'>,
  person?: Pick<Person, 'linkedinConnectedOn'>,
): 'waiting' | 'accepted' | undefined {
  if (draft.channel !== 'linkedin' || draft.status !== 'draft') return undefined;
  if (draft.error === DRAFT_ACCEPTED) return 'accepted';
  if (draft.error !== DRAFT_AFTER_ACCEPT) return undefined;
  return person?.linkedinConnectedOn ? 'accepted' : 'waiting';
}

/** The reason line on a message that became ready: "Jane accepted your request". */
export function acceptedLine(firstName: string | undefined): string {
  return `${firstName?.trim() || 'They'} accepted your request`;
}
