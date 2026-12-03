import type { PersonFact } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { isOwnFact, ownFacts } from './ownFacts';

const fact = (id: string, over: Partial<PersonFact> = {}) =>
  ({ id, sourceTable: 'notes', sourceId: 'n', ...over }) as PersonFact;

describe('what counts as a fact (F-7)', () => {
  it('what the student learned counts; research and a deleted fact do not', () => {
    expect(isOwnFact(fact('a'))).toBe(true);
    expect(isOwnFact(fact('b', { sourceTable: 'messages' }))).toBe(true);
    expect(isOwnFact(fact('c', { sourceTable: 'dossiers' }))).toBe(false);
    expect(isOwnFact(fact('d', { deletedAt: '2026-10-20T00:00:00Z' }))).toBe(false);
  });
  it('ownFacts keeps the order and the rest of each fact', () => {
    const all = [fact('a'), fact('b', { sourceTable: 'dossiers' }), fact('c')];
    expect(ownFacts(all).map((f) => f.id)).toEqual(['a', 'c']);
  });
});
