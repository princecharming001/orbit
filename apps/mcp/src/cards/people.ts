import type { Person } from '@orbit/core';
import { nameOf, roleOf } from '../network/find.ts';
import type { World } from '../network/world.ts';
import { line } from '../text.ts';

/** One person as the people card draws them: a face, a name and at most two short lines. */
export interface PersonCard {
  id: string;
  name: string;
  role?: string;
  /** why they are on the list, or how things stand with them */
  note?: string;
  photo?: string;
  linkedin?: string;
  place?: string;
}

/** Pictures come from these two only (the card may load nothing else). */
export const PHOTO_HOSTS = ['https://media.licdn.com', 'https://www.gravatar.com'];
export const photoOk = (u: string | null | undefined): u is string => {
  if (!u) return false;
  try {
    const url = new URL(u);
    // LinkedIn's picture links carry the time they stop working
    const until = Number(url.searchParams.get('e'));
    return PHOTO_HOSTS.includes(url.origin) && !(until && until * 1000 < Date.now());
  } catch {
    return false;
  }
};
export const linkedinOk = (u: string | null | undefined): u is string =>
  !!u && /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^\s"'<>]+$/i.test(u);

export function personCard(p: Person, w: World, note?: string): PersonCard {
  const role = roleOf(p, w);
  return {
    id: p.id,
    name: nameOf(p),
    ...(role ? { role } : {}),
    ...(note ? { note: line(note, 140) } : {}),
    ...(photoOk(p.photoUrl) ? { photo: p.photoUrl } : {}),
    ...(linkedinOk(p.linkedinUrl) ? { linkedin: p.linkedinUrl } : {}),
    ...(p.location ? { place: line(p.location, 60) } : {}),
  };
}
