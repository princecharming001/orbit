/**
 * CH-25, PL-5: the line under the greeting ("Six messages are waiting for you in Drafts") counts what the Drafts badge
 * counts (engine/waiting.ts), so the two never tell the student different things.
 */
import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { waitingCount } from '../../engine/waiting';
import { homeStatusLine, readHomeStatus, resetHomeStatusCache } from './homeStatus';

const U = 'u-home';
const NOW = new Date('2026-10-06T10:00:00.000Z');
const AT = NOW.toISOString();

const person = (id: string): Person =>
  ({
    id,
    userId: U,
    displayName: `Person ${id}`,
    firstName: id,
    lastName: '',
    nameNormalized: id,
    emails: [],
    relationshipType: 'unknown',
    strength: 0.2,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  }) as Person;

const card = (id: string, personId: string): Suggestion =>
  ({
    id,
    userId: U,
    kind: 'follow_up_bump',
    personId,
    priorityScore: 50,
    reasonText: 'No reply yet',
    signals: {},
    payload: {},
    status: 'pending',
    dedupeKey: id,
    createdAt: AT,
  }) as Suggestion;

const draft = (id: string, personId: string, over: Partial<OutboundMessage> = {}): OutboundMessage =>
  ({
    id,
    userId: U,
    personId,
    channel: 'gmail',
    kind: 'outreach',
    bodyDraft: 'Hi',
    status: 'draft',
    generatedBy: 'template',
    createdAt: AT,
    ...over,
  }) as OutboundMessage;

describe('the home line and the Drafts badge agree (CH-25)', () => {
  beforeEach(async () => {
    resetHomeStatusCache();
    await wipeDatabase();
  });

  it('counts the people behind a draft the student started and a message waiting for "I sent it"', async () => {
    await db.people.bulkAdd([person('a'), person('b'), person('c')]);
    await db.suggestions.add(card('s1', 'a'));
    await db.outbound.bulkAdd([draft('o1', 'b'), draft('o2', 'c', { status: 'handed_off' })]);
    const status = await readHomeStatus(U, NOW);
    // a card for A, a draft for B, a hand-off for C: three people, and the badge counts three messages
    expect(await waitingCount(U, NOW)).toBe(3);
    expect(status.waiting).toBe(3);
    expect(homeStatusLine(status)).toBe('Three messages are waiting for you in Drafts.');
  });

  it('leaves out the drafts of a batch nobody approved yet, as the badge does', async () => {
    await db.people.bulkAdd([person('a'), person('b'), person('c')]);
    await db.suggestions.add(card('s1', 'a'));
    await db.outbound.bulkAdd([draft('o1', 'b'), draft('o2', 'c')]);
    await db.batches.add({
      id: 'batch1',
      userId: U,
      name: '2 people, Oct 6',
      createdAt: AT,
      personIds: ['b', 'c'],
      draftIds: ['o1', 'o2'],
      pace: 'steady',
    });
    const status = await readHomeStatus(U, NOW);
    expect(await waitingCount(U, NOW)).toBe(1);
    expect(status.waiting).toBe(1);
    expect(homeStatusLine(status)).toBe('One message is waiting for you in Drafts.');
  });

  it('PL-5: two messages for one person are two messages on the home line, as on the badge and the tab', async () => {
    await db.people.bulkAdd([person('a'), person('b')]);
    // a card for A, and a draft the student started for A too, and a draft for B
    await db.suggestions.add(card('s1', 'a'));
    await db.outbound.bulkAdd([draft('o1', 'a'), draft('o2', 'b')]);
    const status = await readHomeStatus(U, NOW);
    expect(await waitingCount(U, NOW)).toBe(3);
    expect(status.waiting).toBe(3);
    expect(homeStatusLine(status)).toBe('Three messages are waiting for you in Drafts.');
  });
});
