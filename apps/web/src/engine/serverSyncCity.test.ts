/**
 * Living in the same city is no tie (core RETIRED_TIE_KINDS): a pulled same_city row is never kept, one kept before
 * goes when its row comes again or when sync starts, and the person page's "Who they know" never lists it.
 */
import type { Edge } from '@orbit/core';
import { withoutRetiredTies } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { dropRetiredTies, writeFromServer } from './serverSync';

const U = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';
const C = '44444444-4444-4444-8444-444444444444';

const edge = (id: string, type: string, b = B): Edge =>
  ({
    id,
    userId: U,
    personAId: A,
    personBId: b,
    type,
    weight: 0.3,
    confidence: 0.5,
    evidence: { text: type === 'same_city' ? 'Live in the same city' : 'Both currently at Ramp' },
  }) as Edge;

beforeEach(async () => {
  await wipeDatabase();
});
afterEach(async () => {
  await wipeDatabase();
});

describe('same-city ties in this browser', () => {
  it('a pulled same_city row is not kept, and one already here goes', async () => {
    await db.edges.put(edge('city-old', 'same_city', C));
    await writeFromServer(
      'ties',
      [
        { ...edge('city-old', 'same_city', C), kind: 'same_city' },
        { ...edge('city-new', 'same_city'), kind: 'same_city' },
        { ...edge('co', 'same_current_company'), kind: 'same_current_company' },
      ] as unknown as Record<string, unknown>[],
      U,
    );
    expect((await db.edges.toArray()).map((e) => e.id)).toEqual(['co']);
  });

  it('drops the same_city rows a browser kept from before, and nothing else', async () => {
    await db.edges.bulkPut([
      edge('c1', 'same_city'),
      edge('c2', 'same_city', C),
      edge('m', 'linkedin_mutual'),
    ]);
    expect(await dropRetiredTies()).toBe(2);
    expect((await db.edges.toArray()).map((e) => e.id)).toEqual(['m']);
  });

  it('a reader that meets one anyway leaves it out', () => {
    expect(
      withoutRetiredTies([edge('c', 'same_city'), edge('m', 'linkedin_mutual')]).map((e) => e.id),
    ).toEqual(['m']);
  });
});
