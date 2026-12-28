/** What the sidebar says where the app has no words of its own for it. */
import { type FriendAskNotSent, looksLikeSchool } from '@orbit/core';
import type {
  ExtensionPerson,
  ExtensionProfile,
  ExtensionReaderSettings,
  ExtensionRoute,
} from '@orbit/core/extension';
import { askNotSentWhy, askWords, shareTagline } from '../../../web/src/engine/askWords';
import type { Failure, ImportState } from '../shared/bridge';

export const count = (n: number) => n.toLocaleString('en-US');
export const connections = (n: number) => `${count(n)} ${n === 1 ? 'connection' : 'connections'}`;
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** The line under the person's name: their title and company, or their LinkedIn headline until Orbit has those. */
export function roleOf(profile: ExtensionProfile, target?: ExtensionPerson): string {
  const known = shareTagline({
    title: target?.title ?? null,
    company: target?.company ?? null,
    school: null,
  });
  return (target?.title && known) || profile.headline?.trim() || known || profile.company?.trim() || '';
}

/** What the message to the first person on a route starts as. */
export function firstWords(
  route: ExtensionRoute,
  target: ExtensionPerson,
  person: (id: string) => ExtensionPerson | undefined,
): string {
  const to = person(route.hops[0]!.toId)?.firstName ?? 'there';
  const next = person(route.hops[1]?.toId ?? '');
  // two people stand between them: the first one knows the second, not the person on screen
  if (route.hops.length > 2 && next)
    return `Hey ${to}, could you introduce me to ${next.displayName}? I'm hoping to meet ${target.displayName} through them. No worries if not.`;
  return askWords(
    to,
    {
      personId: route.ask.kind === 'friend' ? route.ask.targetPersonId : target.id,
      displayName: target.displayName,
      company: target.company ?? null,
    },
    looksLikeSchool,
  );
}

const NOT_SENT: readonly FriendAskNotSent[] = [
  'linkedin_not_connected',
  'not_a_connection',
  'do_not_contact',
  'linkedin_failed',
  'linkedin_unconfirmed',
];
/** Why an ask stays in Orbit alone, or nothing for a reason this version does not know. */
export function whyNotSent(why: string | undefined, first: string): string | undefined {
  const known = NOT_SENT.find((w) => w === why);
  return known && askNotSentWhy(known, first);
}

/** The server's words as a sentence of their own. */
const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`;

/** Why a message did not go. The words stay in the box, so none of these say so. */
export function askProblem(error: Failure, first: string, message?: string): string {
  const said = message?.trim() && sentence(message.trim());
  switch (error) {
    case 'offline':
      return 'You are offline, so it did not go.';
    case 'no_answer':
      return 'Orbit did not answer. Try again.';
    case 'rate_limited':
      return said || 'That is a lot of asks at once. Try again in a few minutes.';
    case 'day_limit':
      return said || 'That is all the asks for today. Try again tomorrow.';
    case 'already_asked':
      return `${first} already has your ask.`;
    case 'signed_out':
      return 'You are signed out of Orbit, so it did not go.';
    default:
      return said || 'It did not go. Try again.';
  }
}

type Why = Extract<ImportState, { phase: 'paused' }>['why'];
/** Why reading the connections stopped, and what to do about it. */
const PAUSED: Record<Why, string> = {
  stopped: 'Stopped.',
  no_linkedin_tab: 'Open LinkedIn in a tab to continue.',
  linkedin_signed_out: 'Sign in to LinkedIn to continue.',
  linkedin_said_no: 'LinkedIn is refusing for now. Wait a day, then continue.',
  offline: 'You are offline.',
  orbit_down: 'Orbit did not answer. Continue to try again.',
  changed: 'LinkedIn changed something Orbit cannot read yet.',
  off: 'Orbit has paused this for everyone. Try again later.',
  orbit_limit: 'Orbit has taken all it can today. Continue tomorrow.',
  other_linkedin: 'This is another LinkedIn account. Sign in to the one you added before.',
};

/** The same, with how far it got when the student stopped it. */
export const pausedWords = (at: Extract<ImportState, { phase: 'paused' }>): string =>
  at.why === 'stopped' && at.read ? `Stopped at ${count(at.read)}.` : PAUSED[at.why];

/** How long 1,000 connections take at the pace the server asks for, in whole minutes. */
export function minutesPerThousand(r: ExtensionReaderSettings): number {
  const pages = 1000 / Math.max(1, Math.min(40, r.batch));
  return Math.max(1, Math.round((pages * (r.gapMs[0] + r.gapMs[1])) / 2 / 60_000));
}
