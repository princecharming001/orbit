/**
 * Where Prep is in the address (audit F-13). The deck is `?prep=<person>` on whatever page the student is on, or
 * `?prep=1` on that person's own page, and the card it is showing is `&step=<card>` ("questions", "openers"), so a
 * reload, Back and a copied link land on the same card instead of on the page with the deck gone.
 */
import { PREP_RENAMED, type PrepCardKind } from '../../engine/prepDeck';

/** The cards a deck can be on, as the address spells them. */
export const PREP_STEPS: readonly PrepCardKind[] = ['call', 'who', 'left_off', 'intro', 'questions', 'after'];

/** The card an address names, when it names one the deck has. */
export function stepFromAddress(value: string | null | undefined): PrepCardKind | undefined {
  // a card an older deck had ("openers") lands on the card that holds it now
  return PREP_STEPS.find((k) => k === value) ?? (value ? PREP_RENAMED[value] : undefined);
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

/**
 * Back was pressed while the deck was still opening: the browser is already on the page without it, a moment before
 * React hears so. The deck names its first card in the address just then, which would open it again. The router marks
 * each entry of the browser's history with its place (`idx`), the first one included; with no mark the address is not
 * the browser's (a test's own router) and says nothing.
 */
export function prepLeft(): boolean {
  const entry = window.history.state as { idx?: number } | null;
  return typeof entry?.idx === 'number' && !new URLSearchParams(window.location.search).has('prep');
}
