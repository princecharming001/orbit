/**
 * What an intro ask starts as: a short message to the friend, the way a student would text one. It is only a start.
 * The student changes it or writes their own, and what is in the box is the whole message the friend gets, word for
 * word: Orbit adds nothing around it.
 *
 * It says only what is true of anyone who asks: who they would like to meet, and that they would like to hear about
 * the place. Nothing about the student is claimed for them. Three ways of saying it, one per person, so two asks to
 * the same friend do not read as copies.
 */
import type { FriendShare } from '@orbit/core';
import { isSchool } from '../data/companies';

export type AskAbout = Pick<FriendShare, 'personId' | 'displayName' | 'company'>;

/** A place worth asking about: a company with a short name, never a school or a headline. */
function placeOf(company: string | null | undefined): string | undefined {
  const c = company?.trim();
  return c && c.length <= 32 && !/[|/•·;:]/.test(c) && !isSchool(c) ? c : undefined;
}

const pickOf = (id: string, n: number) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n;

export function askText(friendFirst: string, them: AskAbout): string {
  const name = them.displayName.trim();
  const at = placeOf(them.company);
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
