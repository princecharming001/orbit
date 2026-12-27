/**
 * Why a message Orbit was asked to send did not go, in the student's words. The app and the Send box in other
 * assistants (apps/mcp) say the same sentence for the same reason.
 */
import { LINKEDIN_NOTE_MAX } from '../drafts/note';

export const LINKEDIN_NOT_CONNECTED_TEXT = 'LinkedIn is not connected. Reconnect it to send from Orbit.';

/** The server's code for a send that found no LinkedIn linked. */
export const NOT_CONNECTED_CODE = 'linkedin_not_connected';

/**
 * A connection note LinkedIn refused for a limit. A free account can add a note to only a few requests a month, and
 * LinkedIn answers the same way for that and for its weekly limit on requests, so the words say what is most likely
 * and the card offers the request with no note (which also tells the two apart: if that one is refused too, it was
 * the weekly limit).
 */
export const NOTE_LIMIT_CODE = 'linkedin_note_limit';
export const NOTE_LIMIT_TEXT =
  'LinkedIn did not take the note. Free accounts can add a note to only a few requests a month.';
/** A request from the student to them is already waiting: no second one goes. */
export const ALREADY_INVITED_CODE = 'linkedin_already_invited';
export const ALREADY_INVITED_TEXT = 'You already have a request out to them. LinkedIn takes no second one.';

/** Why the server's LinkedIn send did not go, for the student. */
export function linkedinSendError(code: string | null | undefined, length?: number): string {
  if (code === 'linkedin_note_too_long')
    return `You are not connected yet, so this goes as a connection request, and LinkedIn caps its note at ${LINKEDIN_NOTE_MAX} characters${length ? ` (this one is ${length})` : ''}. Trim it and send again.`;
  if (code === NOT_CONNECTED_CODE) return LINKEDIN_NOT_CONNECTED_TEXT;
  if (code === 'no_linkedin_member')
    return 'Orbit could not find them on LinkedIn. Open their profile from here and send it there.';
  if (code === 'linkedin_unconfirmed')
    return 'LinkedIn did not confirm the send. Check your chat with them on LinkedIn before sending again.';
  if (code === 'linkedin_needs_fresh_approval' || code === 'linkedin_never_auto')
    return 'LinkedIn messages go only on your tap. Press Send again.';
  // a send at a time Orbit chose (pacing, switched off: docs/pacing.md), back as a draft at that time
  if (code === NOT_SENT_LATER) return NOT_SENT_LATER_TEXT;
  if (code === 'linkedin_daily_cap')
    return 'You have sent as many LinkedIn messages as Orbit allows in a day. It resets at midnight.';
  if (code === 'linkedin_invite_daily_cap')
    return 'You have sent as many connection requests as Orbit allows in a day. Try again tomorrow.';
  if (code === 'linkedin_invite_weekly_cap')
    return 'You have sent as many connection requests as Orbit allows in a week. Try again in a few days.';
  if (code === 'do_not_contact') return 'They asked not to be contacted, so Orbit does not send this.';
  // a message Send to many's one click paced, stopped right before it went
  if (code === 'cold_pitch') return 'They only pitched you something, so Orbit did not send this.';
  if (code === 'hidden') return 'You hid them since, so Orbit did not send this.';
  if (code === 'minor') return 'Their profile reads as someone under 18, so Orbit does not send this.';
  if (code === 'unanswered_limit')
    return 'You have written to them three times without an answer, so Orbit does not send another.';
  if (code === 'sensitive_category')
    return 'The message says something sensitive about them. Take that out and send again.';
  if (code === 'replied')
    return 'They wrote back since this was written. Read their message, then write again.';
  if (code === 'needs_input') return 'A line in the message is still blank. Fill it in and send again.';
  // the owner's stop button for sends (the server's switches.ts): the message is kept as a draft
  if (code === 'sends_paused_tap')
    return 'Sending is paused by Orbit for a moment. Your message is kept. Send it again in a little while.';
  if (code === 'sends_paused' || code === 'auto_sends_paused')
    return 'Sending is paused by Orbit for a moment. Your message is kept and will go out.';
  if (code === 'unipile_unconfigured') return 'Orbit cannot send LinkedIn messages right now.';
  if (code === NOTE_LIMIT_CODE) return NOTE_LIMIT_TEXT;
  if (code === 'receiver_changed') return RECEIVER_CHANGED_TEXT;
  if (code === ALREADY_INVITED_CODE) return ALREADY_INVITED_TEXT;
  if (code === 'linkedin_invite_limit')
    return 'LinkedIn says you have sent too many connection requests for now. Try again in a few days.';
  if (code?.startsWith('unipile_4'))
    return 'LinkedIn would not take this message. They may have a pending request from you, or limit who can message them.';
  return 'LinkedIn did not take it just now. Try again in a moment.';
}

/** The reasons that stop a message whatever it is sent with: the same sentences for an email as for LinkedIn. */
const SHARED_STOPS = new Set([
  'do_not_contact',
  'minor',
  'unanswered_limit',
  'sensitive_category',
  'replied',
  'needs_input',
]);

/** The server's code for a send Orbit had timed itself, put back as a draft at its time (pacing is off). */
export const NOT_SENT_LATER = 'not_sent_later';
export const NOT_SENT_LATER_TEXT = 'Orbit no longer sends at a time it picked. Send it when you are ready.';

/** Why an email the student wrote did not go from Orbit, in words. */
export function emailSendError(code: string | null | undefined): string {
  if (code && SHARED_STOPS.has(code)) return linkedinSendError(code);
  if (code === NOT_SENT_LATER) return NOT_SENT_LATER_TEXT;
  if (code === 'no_email' || code === 'no_recipient')
    return 'Orbit has no email address for them yet. Add one on their page, then send.';
  if (code === 'bounced' || code === 'hard_bounce')
    return 'That address did not take the email. Check it on their page, then send again.';
  if (code === 'daily_cap' || code === 'email_daily_cap')
    return 'You have sent as many emails as Orbit allows in a day. It resets at midnight.';
  if (code === 'google_reconnect' || code === 'no_send_scope' || code === 'invalid_grant')
    return 'Gmail needs to be connected again before Orbit can send. Reconnect it in Settings, then send again.';
  return 'Gmail did not take it just now. Try again in a moment.';
}

/** Approved for one address (or profile), and theirs is another now. */
const RECEIVER_CHANGED_TEXT =
  'Where this goes changed after you approved it. Check their page, then send again.';

/** Why an email the student sent did not go, from the server's reason. */
export function emailHeldError(code: string | null | undefined): string {
  if (code === 'email_invalid')
    return 'The address Orbit had for them did not work. Add another on their page.';
  if (code === 'no_email')
    return 'Orbit has no email address for them yet. Add one on their page, then send.';
  if (code === 'gmail_daily_cap') return emailSendError('email_daily_cap');
  if (code === 'receiver_changed') return RECEIVER_CHANGED_TEXT;
  if (code === 'past_safe_expired') return 'This waited too long to go. Press Send again.';
  if (code === 'gmail_unconfirmed')
    return 'Gmail did not confirm the send. Check your Sent mail before sending again.';
  if (code === 'attachment_missing') return 'A file attached to it is gone. Add it again, then send.';
  if (code && EMAIL_SAYS_THE_SAME.has(code)) return linkedinSendError(code);
  return 'Gmail did not take it just now. Try again in a moment.';
}
const EMAIL_SAYS_THE_SAME = new Set([
  'do_not_contact',
  'cold_pitch',
  'hidden',
  'minor',
  'unanswered_limit',
  'sensitive_category',
  'replied',
  'needs_input',
  'sends_paused_tap',
]);

/** The safe daily amounts a student may choose to go past, on that press. */
const SAFE_AMOUNTS = new Set([
  'gmail_daily_cap',
  'linkedin_daily_cap',
  'linkedin_invite_daily_cap',
  'linkedin_invite_weekly_cap',
]);
export const isSafeAmount = (code: string | null | undefined): boolean => !!code && SAFE_AMOUNTS.has(code);
