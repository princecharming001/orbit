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

  // PL-7 (changed by the coordinator): the batch is one item on the badge now, so the line says it as a batch too; it
  // used to be left out, and the line said one message while the Drafts banner said two were not approved
  it('leaves a batch nobody approved yet out of the count, as Drafts leaves it out of the list', async () => {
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
    // only the card: Drafts no longer lists batch rows, so the badge and the line count the card alone
    expect(await waitingCount(U, NOW)).toBe(1);
    expect(status.waiting).toBe(1);
    expect(status.batches).toBe(0);
    expect(homeStatusLine(status)).toBe('One message is waiting for you in Drafts.');
  });

  it('only batches waiting reads as batches', () => {
    const s = { ready: true, empty: false, linkedin: true, gmail: true, demo: false };
    expect(homeStatusLine({ ...s, waiting: 1, batches: 1 })).toBe('One batch is waiting for you in Drafts.');
    expect(homeStatusLine({ ...s, waiting: 3, batches: 2 })).toBe(
      'One message and two batches are waiting for you in Drafts.',
    );
    expect(homeStatusLine({ ...s, waiting: 2, batches: 2 })).toBe(
      'Two batches are waiting for you in Drafts.',
    );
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

  it('F-1: when the one thing waiting is the first message, the line names who it is to', async () => {
    await db.people.bulkAdd([
      {
        ...person('chloe'),
        displayName: 'Chloe Muller',
        currentTitle: 'University Recruiter',
        currentOrganizationRaw: 'Google',
      },
    ]);
    await db.suggestions.add({
      ...card('s1', 'chloe'),
      kind: 'new_outreach',
      signals: { firstStep: true, paced: true },
    });
    const status = await readHomeStatus(U, NOW);
    expect(status.waiting).toBe(1);
    expect(homeStatusLine(status)).toBe('Start with Chloe Muller, University Recruiter at Google.');
    // a second thing waiting: the count says it
    await db.outbound.add(draft('o9', 'chloe', { status: 'handed_off' }));
    await db.people.add(person('b'));
    await db.outbound.add(draft('o8', 'b'));
    expect(homeStatusLine(await readHomeStatus(U, NOW))).toMatch(/messages are waiting for you in Drafts\.$/);
  });
});
