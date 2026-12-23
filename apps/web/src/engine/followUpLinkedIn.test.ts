/**
 * A follow-up written for email and sent on LinkedIn from the Messages tab is still that follow-up (audit PP-08):
 * the same draft moves to LinkedIn, its card leaves To send once it is handed off, and "I sent it" counts it as a
 * follow-up (the max-bumps rule and the No response timer read that count).
 */
import type { CoffeeChat, Person, Suggestion, User } from '@orbit/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { draftForSuggestion } from './brief';
import { loadDemo } from './demo';
import { approveAndSend, confirmHandoff, switchDraftChannel } from './send';
import { draftLists } from './today';

let user: User;
let person: Person;
let chat: CoffeeChat;
let card: Suggestion;

beforeAll(async () => {
  // a fixed school-term day: in the winter freeze (late December) no follow-up is due, so the demo would have none
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-10-06T10:00:00'));
  user = await loadDemo({ reset: true });
  const bumps = await db.suggestions
    .where('userId')
    .equals(user.id)
    .filter((s) => s.kind === 'follow_up_bump' && s.status === 'pending' && !!s.chatId)
    .toArray();
  card = bumps[0]!;
  person = (await db.people.get(card.personId!))!;
  chat = (await db.chats.get(card.chatId!))!;
  // the student reaches them both ways
  await db.people.update(person.id, {
    primaryEmail: 'daniel.test@example.com',
    emails: ['daniel.test@example.com'],
    linkedinUrl: 'https://www.linkedin.com/in/daniel-test',
  });
  await draftForSuggestion(user, (await db.suggestions.get(card.id))!);
  card = (await db.suggestions.get(card.id))!;
}, 90_000);

afterAll(() => {
  vi.useRealTimers();
});

describe('a follow-up sent on LinkedIn instead of email (PP-08)', () => {
  it('keeps its kind, leaves To send once handed off, and counts as a follow-up', async () => {
    const draft = (await db.outbound.get(card.outboundMessageId!))!;
    expect(draft.kind).toBe('bump');
    expect(draft.channel).toBe('gmail');
    const before = (await db.chats.get(chat.id))!.bumpCount;
    const outboundBefore = await db.outbound.where('personId').equals(person.id).count();

    const way = await switchDraftChannel(draft.id, 'linkedin');
    expect(way).toBeTruthy();
    const moved = (await db.outbound.get(draft.id))!;
    expect(moved.channel).toBe('linkedin');
    expect(moved.subject).toBeUndefined();
    expect(moved.toLinkedinUrl).toBe('https://www.linkedin.com/in/daniel-test');

    const body = moved.bodyDraft;
    const r = await approveAndSend(user, draft.id, body, undefined, new Date(), { via: 'handoff' });
    expect(r.ok).toBe(true);
    const handed = (await db.outbound.get(draft.id))!;
    // no second draft was made for the same person
    expect(await db.outbound.where('personId').equals(person.id).count()).toBe(outboundBefore);
    expect(handed.status).toBe('handed_off');
    expect(handed.kind).toBe('bump');

    // the card is no longer under To send: the handed-off message waits for "I sent it" instead
    const suggestions = await db.suggestions.where('userId').equals(user.id).toArray();
    const outbound = await db.outbound.where('userId').equals(user.id).toArray();
    const { forToday, later } = draftLists(suggestions, outbound, undefined, new Date());
    expect([...forToday, ...later].some((s) => s.id === card.id)).toBe(false);

    expect((await confirmHandoff(user, draft.id)).ok).toBe(true);
    expect((await db.chats.get(chat.id))!.bumpCount).toBe(before + 1);
    expect((await db.outbound.get(draft.id))!.status).toBe('sent');
  });

  it('a send that failed puts the draft back on the way it was written for', async () => {
    const other = (await db.suggestions
      .where('userId')
      .equals(user.id)
      .filter((s) => s.kind === 'thank_you' && s.status === 'pending' && !!s.outboundMessageId)
      .first())!;
    const draft = (await db.outbound.get(other.outboundMessageId!))!;
    const p = (await db.people.get(draft.personId))!;
    await db.people.update(p.id, {
      primaryEmail: 'someone@example.com',
      emails: ['someone@example.com'],
      linkedinUrl: 'https://www.linkedin.com/in/someone-test',
    });
    const there = await switchDraftChannel(draft.id, 'linkedin');
    expect((await db.outbound.get(draft.id))!.channel).toBe('linkedin');
    await there!.undo();
    const back = (await db.outbound.get(draft.id))!;
    expect(back.channel).toBe(draft.channel);
    expect(back.subject).toBe(draft.subject);
    const again = await switchDraftChannel(draft.id, 'gmail');
    expect(again).toBeUndefined();
  });
});
