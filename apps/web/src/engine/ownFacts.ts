/**
 * What "facts" means to the student, in one place: what they learned themselves (a note, an email, their own words)
 * and have not deleted. What research wrote (its brief has its own section) is not counted. The About tab on a
 * person's page, the Chats row ("Notes in · 3 facts") and the chat's one line about a person all count with this, so
 * a number never changes between them (audit F-7: the row said 1 fact where the page went from 5 to 6).
 */
import type { PersonFact } from '@orbit/core';

export function isOwnFact(f: Pick<PersonFact, 'deletedAt' | 'sourceTable'>): boolean {
  return !f.deletedAt && f.sourceTable !== 'dossiers';
}

export function ownFacts<T extends Pick<PersonFact, 'deletedAt' | 'sourceTable'>>(facts: T[]): T[] {
  return facts.filter(isOwnFact);
}
