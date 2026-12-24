/**
 * What a card is and how the day's counts are worded, apart from the code that makes the cards (engine/brief.ts): the
 * Drafts badge and the home's first line need only this, so they draw without loading the whole brief.
 */
import type { MessageKind, SuggestionKind } from '@orbit/core';

/** The kinds of card that carry a message, and the kind of message each one writes. */
export const DRAFT_KIND: Partial<Record<SuggestionKind, MessageKind>> = {
  new_outreach: 'outreach',
  follow_up_bump: 'bump',
  schedule_propose: 'schedule',
  schedule_confirm: 'reply',
  thank_you: 'thank_you',
  nurture_checkin: 'nurture',
  reconnect: 'nurture',
  congratulate: 'congratulate',
  ask_referral: 'referral_ask',
  intro_request: 'intro_request',
  report_back: 'report_back',
};

/** True for a card whose job is a message for the student to approve (it has, or will get, a draft). */
export function isMessageSuggestion(kind: SuggestionKind): boolean {
  return !!DRAFT_KIND[kind];
}

const BRIEF_LABELS: Record<SuggestionKind, (n: number) => string> = {
  follow_up_bump: (n) => `${n} follow-up${n > 1 ? 's' : ''}`,
  thank_you: (n) => `${n} thank-you${n > 1 ? 's' : ''}`,
  schedule_propose: (n) => `${n} chat${n > 1 ? 's' : ''} to propose times for`,
  schedule_confirm: (n) => `${n} time${n > 1 ? 's' : ''} to confirm`,
  prep_brief: (n) => `${n} chat${n > 1 ? 's' : ''} to prep`,
  warm_up_engage: (n) => `${n} LinkedIn warm-up${n > 1 ? 's' : ''}`,
  new_outreach: (n) => `${n} new ${n > 1 ? 'people' : 'person'} to message`,
  nurture_checkin: (n) => `${n} check-in${n > 1 ? 's' : ''}`,
  reconnect: (n) => `${n} to reconnect with`,
  congratulate: (n) => `${n} to congratulate`,
  ask_referral: (n) => `${n} referral ask${n > 1 ? 's' : ''}`,
  action_item_reminder: (n) => `${n} promise${n > 1 ? 's' : ''} to keep`,
  intro_request: (n) => `${n} intro ask${n > 1 ? 's' : ''}`,
  report_back: (n) => `${n} loop${n > 1 ? 's' : ''} to close`,
  confirm_stage: (n) => `${n} stage update${n > 1 ? 's' : ''} to check`,
  confirm_merge: (n) => `${n} possible duplicate${n > 1 ? 's' : ''}`,
  confirm_note_match: (n) => `${n} note${n > 1 ? 's' : ''} to match`,
  confirm_intro: (n) => `${n} intro${n > 1 ? 's' : ''} to confirm`,
  needs_you: (n) => `${n} repl${n > 1 ? 'ies' : 'y'} that need${n > 1 ? '' : 's'} you`,
  // retired with autopilot: never raised, never counted
  trust_offer: (n) => `${n} to review`,
  breaker: (n) => `${n} to review`,
  batch_ready: (n) => `${n} to review`,
  friend_ask_ready: (n) => `${n} to review`,
  confirm_social_match: (n) => `${n} to review`,
  book_call: (n) => `${n} call${n > 1 ? 's' : ''} to book`,
};

/** The one-line summary at the top of Today. It always names a real next step, never "all good" on an empty network. */
export function briefSummaryText(counts: Map<string, number>, upcoming: number, peopleCount: number): string {
  const parts = [...counts].map(([k, n]) => BRIEF_LABELS[k as SuggestionKind]?.(n) ?? `${n} to review`);
  const coming = upcoming ? `${upcoming} chat${upcoming > 1 ? 's' : ''} coming up this week` : '';
  if (parts.length) return `${parts.join(', ')}${coming ? `; ${coming}` : ''}.`;
  if (coming) return `Nothing to send today. ${coming[0]!.toUpperCase()}${coming.slice(1)}.`;
  if (peopleCount === 0)
    return 'Welcome. Your first step is to add a few people you want to talk to, then Orbit suggests what to do each day.';
  // Today names the next step below the line (a draft to finish, someone to write to, who to meet)
  return 'Nothing needs you today.';
}
