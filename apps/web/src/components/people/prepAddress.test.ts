import { describe, expect, it } from 'vitest';
import {
  PREP_STEPS,
  prepLeft,
  prepPersonFromAddress,
  stepFromAddress,
  withoutPrep,
  withPrep,
} from './prepAddress';

describe('Prep in the address (audit F-13)', () => {
  it('puts the deck and the card in the search, keeping the rest of it', () => {
    expect(withPrep('', 'p_ethan', 'questions')).toBe('?prep=p_ethan&step=questions');
    expect(withPrep('?view=list&q=ma', 'p_ethan')).toBe('?view=list&q=ma&prep=p_ethan');
    // turning to another card changes the step and nothing else
    expect(withPrep('?view=list&prep=p_ethan&step=who', 'p_ethan', 'intro')).toBe(
      '?view=list&prep=p_ethan&step=intro',
    );
  });

  it('takes the deck out again and leaves the page as it was', () => {
    expect(withoutPrep('?prep=p_ethan&step=openers')).toBe('');
    expect(withoutPrep('?view=list&prep=p_ethan&step=openers')).toBe('?view=list');
    expect(withoutPrep('?tab=facts&prep=1&step=who')).toBe('?tab=facts');
  });

  it('reads who the deck is for, and never takes the profile page own flag for a person', () => {
    expect(prepPersonFromAddress('?prep=p_ethan&step=who')).toBe('p_ethan');
    expect(prepPersonFromAddress('?tab=facts&prep=1')).toBeUndefined();
    expect(prepPersonFromAddress('')).toBeUndefined();
  });

  it('reads only a card the deck can have, so a made-up step is ignored', () => {
    for (const k of PREP_STEPS) expect(stepFromAddress(k)).toBe(k);
    expect(stepFromAddress('questions')).toBe('questions');
    expect(stepFromAddress('nonsense')).toBeUndefined();
    // a card an older deck had lands on the card that holds it now
    expect(stepFromAddress('openers')).toBe('questions');
    expect(stepFromAddress('lately')).toBe('who');
    expect(stepFromAddress(null)).toBeUndefined();
  });

  it('knows when Back was pressed while the deck was opening, on the first page of the visit too', () => {
    const was = `${window.location.pathname}${window.location.search}`;
    // the first entry of a visit has a place and no key
    window.history.replaceState({ idx: 0 }, '', '/chats');
    expect(prepLeft()).toBe(true);
    window.history.replaceState({ idx: 1, key: 'a' }, '', '/chats?prep=p_ethan');
    expect(prepLeft()).toBe(false);
    window.history.replaceState({ idx: 1, key: 'a' }, '', '/people/p_ethan?tab=facts&prep=1');
    expect(prepLeft()).toBe(false);
    // no mark: not the browser's own address
    window.history.replaceState(null, '', '/chats');
    expect(prepLeft()).toBe(false);
    window.history.replaceState(null, '', was);
  });
});
