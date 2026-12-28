/**
 * What an intro ask starts as: a short message to the friend, the way a student would text one. It is only a start.
 * The student changes it or writes their own, and what is in the box is the whole message the friend gets, word for
 * word: Orbit adds nothing around it.
 *
 * It says only what is true of anyone who asks: who they would like to meet, and that they would like to hear about
 * the place. Nothing about the student is claimed for them. Three ways of saying it, one per person, so two asks to
 * the same friend do not read as copies.
 *
 * Pure: the app (askText) and the Chrome extension each say which places are schools, and share the words.
 */
import type { FriendAskNotSent, FriendShare } from '@orbit/core';

export type AskAbout = Pick<FriendShare, 'personId' | 'displayName' | 'company'>;

/** A place worth asking about: a company with a short name, never a school or a headline. */
function placeOf(
  company: string | null | undefined,
  isSchool: (name: string) => boolean,
): string | undefined {
  const c = company?.trim();
  return c && c.length <= 32 && !/[|/•·;:]/.test(c) && !isSchool(c) ? c : undefined;
}

const pickOf = (id: string, n: number) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n;

export function askWords(friendFirst: string, them: AskAbout, isSchool: (name: string) => boolean): string {
  const name = them.displayName.trim();
  const at = placeOf(them.company, isSchool);
  const ways = at
    ? [
        `Hey ${friendFirst}, I saw you know ${name} at ${at}. I'd love to hear what it's like there. Any chance you could intro us?`,
        `Hey ${friendFirst}, could you introduce me to ${name}? I'm curious what working at ${at} is like. No worries if not.`,
        `Hey ${friendFirst}, how well do you know ${name}? I'd love to talk to someone at ${at} and was hoping you could connect us.`,
      ]
    : [
        `Hey ${friendFirst}, I saw you know ${name}. I'd love to meet them. Any chance you could intro us?`,
        `Hey ${friendFirst}, could you introduce me to ${name}? I'd love to talk to them for a few minutes. No worries if not.`,
        `Hey ${friendFirst}, how well do you know ${name}? I'd love to talk to them and was hoping you could connect us.`,
      ];
  return ways[pickOf(them.personId, ways.length)]!;
}

/** Why an ask stayed in Orbit, as the end of a sentence: "in Orbit only: you and Ana are not connected on LinkedIn". */
export function askNotSentWhy(why: FriendAskNotSent, friendFirst: string): string {
  switch (why) {
    case 'linkedin_not_connected':
      return 'your LinkedIn is not connected to Orbit';
    case 'not_a_connection':
      return `you and ${friendFirst} are not connected on LinkedIn`;
    case 'do_not_contact':
      return `${friendFirst} is marked do not contact`;
    case 'linkedin_failed':
      return 'LinkedIn did not take it';
    case 'linkedin_unconfirmed':
      return `LinkedIn did not confirm it, so check your chat with ${friendFirst} before you send it again`;
  }
}

/** The one line under a shared person's name: their title and company, or their school when that is all there is. */
export function shareTagline(s: Pick<FriendShare, 'title' | 'company' | 'school'>): string {
  const title = s.title?.trim();
  const company = s.company?.trim();
  if (title && company)
    return title.toLowerCase().includes(company.toLowerCase()) ? title : `${title} at ${company}`;
  return title || company || s.school?.trim() || '';
}
