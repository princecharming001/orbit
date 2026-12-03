/**
 * One person row with null lists must not break the pages that read everyone (audit SH-37: "n.emails is not
 * iterable" took down People, Drafts, the person page and Add note).
 */
import 'fake-indexeddb/auto';
import type { Person } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { rankPeople } from '../engine/search';
import { db, wipeDatabase } from './schema';

const U = 'u1';
const AT = '2026-10-06T10:00:00.000Z';
const row = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    userId: U,
    displayName: `Person ${id}`,
    firstName: 'Person',
    lastName: id,
    nameNormalized: `person ${id}`,
    emails: [],
    tags: [],
    relationshipType: 'unknown',
    sources: ['manual'],
    isHuman: true,
    strength: 0.2,
    interactionCount: 0,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  }) as unknown as Person;

beforeEach(async () => {
  await wipeDatabase();
});

describe('a person row with null lists (SH-37)', () => {
  it('reads as empty lists, by id and in a list of everyone', async () => {
    await db.people.bulkAdd([
      row('good', { emails: ['a@b.co'] }),
      row('bad', { emails: null, tags: null, sources: undefined }),
    ]);
    const one = (await db.people.get('bad'))!;
    expect(one.emails).toEqual([]);
    expect(one.tags).toEqual([]);
    expect(one.sources).toEqual([]);
    const all = await db.people.where('userId').equals(U).toArray();
    // the code that spreads or loops over a person's addresses no longer throws
    for (const p of all) expect(() => [...p.emails, ...p.tags, ...p.sources]).not.toThrow();
    expect(all.find((p) => p.id === 'good')!.emails).toEqual(['a@b.co']);
  });

  it('reading adds no key: a field the row does not have stays absent, so sync pushes what is stored', async () => {
    const bare = row('bare');
    delete (bare as unknown as Record<string, unknown>).tags;
    await db.people.add(bare);
    const read = (await db.people.get('bare'))! as unknown as Record<string, unknown>;
    expect('tags' in read).toBe(false);
    expect(Object.keys(read).sort()).toEqual(Object.keys(bare).sort());
  });

  it('a person with no name reads as an empty name, and a search over everyone still works', async () => {
    await db.people.bulkAdd([row('good'), row('bad', { displayName: null, emails: null })]);
    const all = await db.people.where('userId').equals(U).toArray();
    expect(() => rankPeople(all, 'person', 8)).not.toThrow();
    expect(rankPeople(all, 'person', 8).map((p) => p.id)).toContain('good');
  });
});
