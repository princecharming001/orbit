/**
 * Where Prep is in the address (audit F-13). The deck is `?prep=<person>` on whatever page the student is on, or
 * `?prep=1` on that person's own page, and the card it is showing is `&step=<card>` ("questions", "openers"), so a
 * reload, Back and a copied link land on the same card instead of on the page with the deck gone.
 */
import type { PrepCardKind } from '../../engine/prepDeck';

/** The cards a deck can be on, as the address spells them. */
export const PREP_STEPS: readonly PrepCardKind[] = [
  'call',
  'who',
  'lately',
  'shared',
  'left_off',
  'intro',
  'openers',
  'questions',
  'careful',
  'after',
];

/** The card an address names, when it names one the deck has. */
export function stepFromAddress(value: string | null | undefined): PrepCardKind | undefined {
  return PREP_STEPS.find((k) => k === value);
}

/** This search with the deck open for `personId` (`1` is "this page's person"), on `step` when there is one. */
export function withPrep(search: string, personId: string, step?: PrepCardKind): string {
  const p = new URLSearchParams(search);
  p.set('prep', personId);
  if (step) p.set('step', step);
  else p.delete('step');
  const q = p.toString();
  return q ? `?${q}` : '';
}

/** The same search with the deck closed. */
export function withoutPrep(search: string): string {
  const p = new URLSearchParams(search);
  p.delete('prep');
  p.delete('step');
  const q = p.toString();
  return q ? `?${q}` : '';
}

/** The person a page's address opens the deck for over the page, or none (`?prep=1` is the person page's own). */
export function prepPersonFromAddress(search: string): string | undefined {
  const id = new URLSearchParams(search).get('prep');
  return id && id !== '1' ? id : undefined;
}
