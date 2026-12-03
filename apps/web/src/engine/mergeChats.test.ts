/**
 * Merging two records of one person leaves one chat and one follow-up card (audit PP-09), and the question names
 * which record is which when both have the same name.
 */
import type { CoffeeChat, OutboundMessage, Person, Suggestion } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { mergeNames, mergePeople } from './people';

const U = 'u1';
const NOW = '2026-10-06T10:00:00.000Z';

const person = (id: string, over: Partial<Person> = {}): Person => ({
  id,
  userId: U,
  displayName: 'Daniel Okafor',
  firstName: 'Daniel',
  lastName: 'Okafor',
  nameNormalized: 'daniel okafor',
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['gmail'],
  isHuman: true,
  tags: [],
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const chat = (id: string, personId: string, over: Partial<CoffeeChat> = {}): CoffeeChat =>
  ({
    id,
    userId: U,
    personId,
    stage: 'outreach_sent',
    stageEnteredAt: '2026-09-28T10:00:00.000Z',
    source: 'detected',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: '2026-09-28T10:00:00.000Z',
    updatedAt: '2026-09-28T10:00:00.000Z',
    ...over,
  }) as CoffeeChat;

const card = (id: string, personId: string, chatId: string, outboundMessageId: string): Suggestion =>
  ({
    id,
    userId: U,
    kind: 'follow_up_bump',
    personId,
    chatId,
    outboundMessageId,
    priorityScore: 50,
    reasonText: 'No reply yet',
    signals: {},
    payload: {},
    status: 'pending',
    dedupeKey: `bump:${chatId}`,
    createdAt: NOW,
  }) as Suggestion;

const draft = (id: string, personId: string, chatId: string, suggestionId: string): OutboundMessage =>
  ({
    id,
    userId: U,
    personId,
    chatId,
    suggestionId,
    channel: 'gmail',
    kind: 'bump',
    bodyDraft: 'Hi Daniel, following up on my note.',
    status: 'draft',
    generatedBy: 'template',
    createdAt: NOW,
  }) as OutboundMessage;

beforeEach(async () => {
  await wipeDatabase();
  await db.people.bulkAdd([
    person('p_new', { primaryEmail: 'daniel@stripe.com', emails: ['daniel@stripe.com'] }),
    person('p_old', { primaryEmail: 'dokafor@gmail.com', emails: ['dokafor@gmail.com'] }),
  ]);
});

describe('merging two records of one person (PP-09)', () => {
  it('folds two chats in motion into one and retires the second follow-up card', async () => {
    await db.chats.bulkAdd([
      chat('c_new', 'p_new', { bumpCount: 1, lastOutboundAt: '2026-09-30T10:00:00.000Z' }),
      chat('c_old', 'p_old', {
        bumpCount: 0,
        firstOutreachAt: '2026-09-20T10:00:00.000Z',
        lastOutboundAt: '2026-09-29T10:00:00.000Z',
        threadId: 'th_old',
      }),
    ]);
    await db.suggestions.bulkAdd([
      card('s_new', 'p_new', 'c_new', 'o_new'),
      card('s_old', 'p_old', 'c_old', 'o_old'),
    ]);
    await db.outbound.bulkAdd([
      draft('o_new', 'p_new', 'c_new', 's_new'),
      draft('o_old', 'p_old', 'c_old', 's_old'),
    ]);
    await db.stageEvents.add({
      id: 'se_old',
      userId: U,
      chatId: 'c_old',
      toStage: 'outreach_sent',
      status: 'applied',
      actor: 'system',
      reason: 'sent',
      createdAt: NOW,
    });

    await mergePeople(U, 'p_new', 'p_old');

    const chats = await db.chats.where('userId').equals(U).toArray();
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({
      personId: 'p_new',
      bumpCount: 1,
      firstOutreachAt: '2026-09-20T10:00:00.000Z',
      lastOutboundAt: '2026-09-30T10:00:00.000Z',
      threadId: 'th_old',
    });
    const pending = (await db.suggestions.where('userId').equals(U).toArray()).filter(
      (s) => s.status === 'pending' && s.kind === 'follow_up_bump',
    );
    expect(pending.map((s) => s.id)).toEqual(['s_new']);
    expect((await db.suggestions.get('s_old'))?.status).toBe('expired');
    expect((await db.outbound.get('o_old'))?.status).toBe('cancelled');
    expect((await db.outbound.get('o_new'))?.status).toBe('draft');
    // what pointed at the folded chat points at the one that is left
    expect((await db.stageEvents.get('se_old'))?.chatId).toBe('c_new');
  });

  it('a card the other chat alone had moves to the one chat', async () => {
    await db.chats.bulkAdd([chat('c_new', 'p_new'), chat('c_old', 'p_old')]);
    await db.suggestions.add({ ...card('s_old', 'p_old', 'c_old', 'o_old'), kind: 'thank_you' });
    await db.outbound.add(draft('o_old', 'p_old', 'c_old', 's_old'));
    await mergePeople(U, 'p_new', 'p_old');
    const s = (await db.suggestions.get('s_old'))!;
    expect(s.status).toBe('pending');
    expect(s.chatId).toBe('c_new');
    expect(s.personId).toBe('p_new');
  });

  it('a chat that already happened is history and stays beside the new one', async () => {
    await db.chats.bulkAdd([
      chat('c_new', 'p_new'),
      chat('c_met', 'p_old', { stage: 'followed_up', completedAt: '2026-08-01T10:00:00.000Z' }),
    ]);
    await mergePeople(U, 'p_new', 'p_old');
    const chats = await db.chats.where('personId').equals('p_new').toArray();
    expect(chats.map((c) => c.id).sort()).toEqual(['c_met', 'c_new']);
  });
});

describe('telling two records of one name apart (PP-09)', () => {
  it('different names are left alone', () => {
    const a = person('a', { displayName: 'Ana Ruiz' });
    const b = person('b', { displayName: 'Ben Ruiz' });
    expect(mergeNames(a, b)).toEqual({ a: 'Ana Ruiz', b: 'Ben Ruiz' });
  });

  it('the same name shows each record by its email', () => {
    const a = person('a', { primaryEmail: 'daniel@stripe.com' });
    const b = person('b', { primaryEmail: 'dokafor@gmail.com' });
    expect(mergeNames(a, b)).toEqual({
      a: 'Daniel Okafor (daniel@stripe.com)',
      b: 'Daniel Okafor (dokafor@gmail.com)',
    });
  });

  it('with no email on either, it uses the job, then says which record is which', () => {
    const a = person('a', { currentTitle: 'Engineer', currentOrganizationRaw: 'Stripe' });
    const b = person('b', { currentTitle: 'Analyst', currentOrganizationRaw: 'Evercore' });
    expect(mergeNames(a, b).a).toBe('Daniel Okafor (Engineer at Stripe)');
    expect(mergeNames(a, b).b).toBe('Daniel Okafor (Analyst at Evercore)');
    expect(mergeNames(person('a'), person('b'))).toEqual({
      a: 'Daniel Okafor (this record)',
      b: 'Daniel Okafor (the other record)',
    });
  });
});
