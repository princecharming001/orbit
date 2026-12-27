/** When the student was last in touch with someone: one rule for the app and the connector. */
import { contactViewOf, interactionCount, type Person } from '../index';

/**
 * When the student last actually dealt with them: a message, a meeting, a note. Becoming LinkedIn connections (the
 * date in the LinkedIn file) or sharing a CC line is not a touch.
 */
export function lastTouch(p: Person): string | undefined {
  // worked out from the whole mailbox (plan 48): the last direct contact either way, or none at all
  // (a connection request is not a message: the first one is still to be written)
  if (p.contact) {
    const v = contactViewOf(p);
    return v.via === 'request' ? undefined : v.lastAt;
  }
  const b = p.strengthBreakdown;
  if (!b) {
    // before closeness is worked out, the connect date can sit in "last interaction": it is the one thing on that day
    // (a single interaction, on the day they connected), so it is not a touch (audit NU-13)
    const day = p.linkedinConnectedOn?.slice(0, 10);
    if (day && p.lastInteractionAt?.slice(0, 10) === day && (p.interactionCount ?? 0) <= 1) return undefined;
    return p.lastInteractionAt;
  }
  return b.lastConversationAt ?? (interactionCount(b.counts) > 0 ? p.lastInteractionAt : undefined);
}

/**
 * When the student was last in touch, for the choice between a first message and a follow-up. Someone they said they
 * have talked to counts, dated by the day they said so: a first message to them would read as if they never had.
 */
export function inTouchAt(p: Person, lastTouch: string | undefined): string | undefined {
  return lastTouch ?? (p.contactMark?.verdict === 'talked' ? p.contactMark.at : undefined);
}
