/**
 * What is waiting on the student: one count for the Drafts badge, the To send tab, the morning brief and the home line
 * (audit PP-05, CH-25). A batch of drafts written for Send to many is one item in it until the student approves (PL-7).
 */
import type { OutboundMessage, Person, Suggestion } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { type MorningOutcome, morningHeadline, morningSummary } from './morning';
import {
  newestCardsBrief,
  readWaiting,
  waitingCount,
  waitingFrom,
  waitingLine,
  waitingStatement,
} from './waiting';

const U = 'u1';
const NOW = new Date('2026-10-06T10:00:00.000Z');
const AT = NOW.toISOString();

const person = (id: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: U,
    displayName: `Person ${id}`,
    firstName: id,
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
    ...over,
  }) as Person;

const card = (id: string, personId: string, over: Partial<Suggestion> = {}): Suggestion =>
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
    ...over,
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

describe('what is waiting on you (PP-05, CH-25)', () => {
  it('counts the cards worth sending today, the drafts the student started, and the hand-offs', () => {
    const w = waitingFrom({
      suggestions: [card('s1', 'a'), card('s2', 'b')],
      outbound: [
        draft('o1', 'c'),
        draft('o2', 'd', { status: 'handed_off' }),
        draft('o3', 'a', { status: 'sent' }),
      ],
      now: NOW,
    });
    expect(w.cards.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(w.started.map((o) => o.id)).toEqual(['o1']);
    expect(w.handedOff.map((o) => o.id)).toEqual(['o2']);
    expect(w.count).toBe(4);
    expect(w.people).toBe(4);
  });

  // PL-7 (changed by the coordinator): the batch used to be left out of the count altogether, which left the badge at
  // 0 beside a banner saying 66 messages were not approved. It is ONE item now, so the badge and the tab show it.
  it('ninety drafts written for a batch are not a row in Drafts and not counted (the owner took batch rows out)', () => {
    const ids = Array.from({ length: 90 }, (_, i) => `b${i}`);
    const w = waitingFrom({
      suggestions: [card('s1', 'a')],
      outbound: [draft('o1', 'c'), ...ids.map((id) => draft(id, `p-${id}`))],
      batches: [{ id: 'batch1', name: '90 people, Oct 6', draftIds: ids, createdAt: AT }],
      now: NOW,
    });
    // a card and a draft the student started: 2, never 92
    expect(w.count).toBe(2);
    expect(w.people).toBe(2);
    expect(w.batches).toEqual([]);
    expect(w.batchUnsent).toBe(0);
  });

  it('six cards and a batch are 6 on the badge and the tab', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `b${i}`);
    const w = waitingFrom({
      suggestions: Array.from({ length: 6 }, (_, i) => card(`s${i}`, `p${i}`)),
      outbound: ids.map((id) => draft(id, `q-${id}`)),
      batches: [{ id: 'batch1', name: '40 people, Oct 6', draftIds: ids, createdAt: AT }],
      now: NOW,
    });
    expect(w.count).toBe(6);
  });

  it('a draft that was there before the batch is counted as what it was, once, and is not a message of the batch', () => {
    // o-card belongs to a card; o-mine is one the student started; b0 and b1 were written by the batch
    const w = waitingFrom({
      suggestions: [card('s1', 'a', { outboundMessageId: 'o-card' })],
      outbound: [
        draft('o-card', 'a', { suggestionId: 's1' }),
        draft('o-mine', 'm'),
        draft('b0', 'x'),
        draft('b1', 'y'),
      ],
      batches: [
        {
          id: 'batch1',
          name: '4 people, Oct 6',
          draftIds: ['o-card', 'o-mine', 'b0', 'b1'],
          keptDraftIds: ['o-card', 'o-mine'],
          createdAt: AT,
        },
      ],
      now: NOW,
    });
    expect(w.cards.map((s) => s.id)).toEqual(['s1']);
    expect(w.started.map((o) => o.id)).toEqual(['o-mine']);
    // the borrowed two are still a card and a started draft; the batch itself is not a row
    expect(w.batches).toEqual([]);
    expect(w.count).toBe(2);
  });

  it('a batch whose only drafts left are ones it borrowed is not waiting', () => {
    const w = waitingFrom({
      suggestions: [],
      outbound: [draft('o-mine', 'm'), draft('b0', 'x', { status: 'sent' })],
      batches: [
        { id: 'batch1', name: 'x', draftIds: ['o-mine', 'b0'], keptDraftIds: ['o-mine'], createdAt: AT },
      ],
      now: NOW,
    });
    expect(w.batches).toEqual([]);
    expect(w.count).toBe(1);
  });

  it('a batch with nothing left to approve, or an old one, is not listed', () => {
    const w = waitingFrom({
      suggestions: [],
      outbound: [draft('b1', 'x', { status: 'sent' }), draft('b2', 'y')],
      batches: [
        { id: 'done', name: 'done', draftIds: ['b1'], createdAt: AT },
        { id: 'old', name: 'old', draftIds: ['b2'], createdAt: '2026-08-01T10:00:00.000Z' },
      ],
      now: NOW,
    });
    expect(w.batches).toEqual([]);
    // an old batch is let go, and a draft that belonged to it is not counted as the student's own
    expect(w.count).toBe(0);
  });

  it('leaves out someone who is hidden, and counts a person once for the home line', () => {
    const people = new Map([['h', person('h', { hiddenAt: AT })]]);
    const w = waitingFrom({
      suggestions: [card('s1', 'a')],
      outbound: [draft('o1', 'a'), draft('o2', 'h'), draft('o3', 'h', { status: 'handed_off' })],
      people,
      now: NOW,
    });
    expect(w.count).toBe(2);
    expect(w.people).toBe(1);
  });

  it('cards that can wait are not counted', () => {
    const w = waitingFrom({
      suggestions: [card('s1', 'a'), card('s2', 'b', { deferred: true })],
      outbound: [],
      latest: { suggestionIds: ['s1'] },
      now: NOW,
    });
    expect(w.count).toBe(1);
  });

  it('unapproved batches are not items in Drafts, and their messages are not counted', () => {
    const a = Array.from({ length: 3 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 2 }, (_, i) => `b${i}`);
    const w = waitingFrom({
      suggestions: [card('s1', 'x')],
      outbound: [...a, ...b].map((id) => draft(id, `p-${id}`)),
      batches: [
        { id: 'one', name: '3 people, Oct 6', draftIds: a, createdAt: AT },
        { id: 'two', name: '2 people, Oct 6', draftIds: b, createdAt: AT },
      ],
      now: NOW,
    });
    // the card alone
    expect(w.count).toBe(1);
    expect(w.batchUnsent).toBe(0);
    expect(w.batches).toEqual([]);
  });

  it('PL-5: a recap brief does not change which cards count as worth sending today', () => {
    const daily = { kind: 'daily' as const, generatedAt: '2026-10-06T07:00:00.000Z', suggestionIds: ['s1'] };
    const recap = { kind: 'recap' as const, generatedAt: '2026-10-06T09:00:00.000Z', suggestionIds: [] };
    expect(newestCardsBrief([daily, recap])).toBe(daily);
    const rows = {
      suggestions: [card('s1', 'a'), card('s2', 'b', { deferred: true })],
      outbound: [],
      now: NOW,
    };
    expect(waitingFrom({ ...rows, latest: newestCardsBrief([daily, recap]) }).count).toBe(1);
  });

  it('waitingCount reads the same number from the database', async () => {
    await wipeDatabase();
    await db.people.bulkAdd([person('a'), person('c')]);
    await db.suggestions.add(card('s1', 'a'));
    await db.outbound.bulkAdd([draft('o1', 'c'), draft('o2', 'c', { id: 'o2' })]);
    await db.batches.add({
      id: 'batch1',
      userId: U,
      name: '1 person, Oct 6',
      createdAt: AT,
      personIds: ['c'],
      draftIds: ['o2'],
      pace: 'steady',
    });
    // the card and o1 the student started; the batch with o2 is not counted
    expect(await waitingCount(U, NOW)).toBe(2);
    expect((await readWaiting(U, NOW)).batches).toHaveLength(0);
  });
});

describe('the morning brief says the same number (PP-05)', () => {
  const msg = (id: string) => card(id, `p-${id}`);
  const question = (id: string) => card(id, `p-${id}`, { kind: 'confirm_merge' });

  it('the last slide names the messages apart from the other cards', () => {
    const decisions = [msg('a'), msg('b'), question('c')];
    const outcomes: Record<string, MorningOutcome | undefined> = { a: 'sent' };
    const sum = morningSummary({ decisions, moreInDrafts: 5, moreMessages: 4 }, outcomes);
    // b and c were not reached; four of the five that did not fit are messages
    expect(sum.waitingInDrafts).toBe(7);
    expect(sum.rest).toBe('5 messages and 2 other things more wait in Drafts whenever you are ready.');
  });

  it('only messages left reads as messages, and nothing left says so', () => {
    const decisions = [msg('a')];
    expect(morningSummary({ decisions, moreInDrafts: 0, moreMessages: 0 }, {}).rest).toBe(
      '1 message waits in Drafts whenever you are ready.',
    );
    expect(morningSummary({ decisions, moreInDrafts: 0 }, { a: 'sent' }).rest).toBe(
      'Nothing else is waiting on you.',
    );
  });
});

describe('the brief headline: one short line about the biggest thing today', () => {
  const base = { messages: 0, others: 0, chatsToday: 0, replies: 0, peopleCount: 20 };

  it('names one thing, in this order: a chat, a reply, the messages, the questions', () => {
    expect(morningHeadline({ ...base, messages: 6, others: 2, replies: 1, chatsToday: 1 })).toBe(
      "You've got a chat today.",
    );
    expect(morningHeadline({ ...base, chatsToday: 3 })).toBe('3 chats today. Big day.');
    expect(morningHeadline({ ...base, messages: 6, replies: 1 })).toBe('Someone wrote back.');
    expect(morningHeadline({ ...base, replies: 2 })).toBe('2 people wrote back.');
    expect(morningHeadline({ ...base, messages: 3, others: 1 })).toBe('3 to send, 1 to decide.');
    expect(morningHeadline({ ...base, messages: 1 })).toBe('One message, ready to go.');
    expect(morningHeadline({ ...base, others: 2 })).toBe('2 quick decisions.');
  });

  it('a quiet day still has a line, and it is never long', () => {
    expect(morningHeadline(base)).toBe('All clear. Meet someone new.');
    expect(morningHeadline({ ...base, peopleCount: 0 })).toBe("Let's find your people.");
    for (const messages of [0, 1, 12])
      for (const others of [0, 1, 12])
        for (const replies of [0, 1, 12])
          for (const chatsToday of [0, 1, 12])
            expect(
              morningHeadline({ ...base, messages, others, replies, chatsToday }).split(' ').length,
            ).toBeLessThanOrEqual(6);
  });
});

describe('one line for what is waiting, on every screen (audit V-3)', () => {
  const question = (id: string, personId: string, over: Partial<Suggestion> = {}) =>
    card(id, personId, { kind: 'confirm_stage', ...over });

  it('names the decisions apart from the messages, and a batch as one of the messages', () => {
    expect(waitingLine({ messages: 6, decisions: 4 })).toBe('6 messages to send, 4 things to decide');
    expect(waitingLine({ messages: 7, batches: 1, decisions: 1 })).toBe(
      '6 messages and 1 batch to send, 1 thing to decide',
    );
    expect(waitingLine({ messages: 1 })).toBe('1 message to send');
    expect(waitingLine({ messages: 0, decisions: 2 })).toBe('2 things to decide');
    expect(waitingLine({ messages: 0 })).toBe('');
  });

  it('says the same number as a sentence for the greeting', () => {
    expect(waitingStatement({ messages: 6 })).toBe('6 messages are waiting for you.');
    expect(waitingStatement({ messages: 1 })).toBe('1 message is waiting for you.');
    expect(waitingStatement({ messages: 3, batches: 1 })).toBe('2 messages and 1 batch are waiting for you.');
  });

  it('counts the cards that are not messages as decisions, never in the messages', () => {
    const w = waitingFrom({
      suggestions: [
        card('s1', 'a'),
        question('q1', 'b'),
        question('q2', 'c', { kind: 'confirm_intro' }),
        card('later', 'd', { deferred: true }),
        question('gone', 'e', { status: 'dismissed' }),
      ],
      outbound: [],
      now: NOW,
    });
    expect(w.count).toBe(1);
    expect(w.decisions.map((s) => s.id).sort()).toEqual(['q1', 'q2']);
    expect(waitingLine({ messages: w.count, batches: w.batches.length, decisions: w.decisions.length })).toBe(
      '1 message to send, 2 things to decide',
    );
  });

  it('leaves out a decision about someone kept out of suggestions, and a snoozed one that is not due', () => {
    const people = new Map([['h', person('h', { hiddenAt: AT })]]);
    const w = waitingFrom({
      suggestions: [
        question('q1', 'h'),
        question('q2', 'b', { status: 'snoozed', snoozedUntil: '2026-10-09T10:00:00.000Z' }),
        question('q3', 'c', { status: 'snoozed', snoozedUntil: '2026-10-06T08:00:00.000Z' }),
      ],
      outbound: [],
      people,
      now: NOW,
    });
    expect(w.decisions.map((s) => s.id)).toEqual(['q3']);
  });

  it('a "same person?" question about two different LinkedIn profiles is not a decision', () => {
    const a = person('a', { linkedinSlug: 'ann-1' });
    const b = person('b', { linkedinSlug: 'ann-2' });
    const w = waitingFrom({
      suggestions: [card('m1', 'a', { kind: 'confirm_merge', payload: { otherPersonId: 'b' } })],
      outbound: [],
      people: new Map([
        ['a', a],
        ['b', b],
      ]),
      now: NOW,
    });
    expect(w.decisions).toEqual([]);
  });

  it('readWaiting counts the decisions from the database, never a possible duplicate (that waits on People)', async () => {
    await wipeDatabase();
    await db.people.bulkAdd([person('a'), person('b'), person('c')]);
    await db.suggestions.bulkAdd([
      card('s1', 'a'),
      question('q1', 'b'),
      card('m1', 'a', { kind: 'confirm_merge', payload: { otherPersonId: 'c' } }),
    ]);
    const w = await readWaiting(U, NOW);
    expect(w.count).toBe(1);
    expect(w.decisions.map((s) => s.id).sort()).toEqual(['q1']);
  });
});
