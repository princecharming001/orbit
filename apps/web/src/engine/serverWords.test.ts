import type { OutboundMessage, Suggestion, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { addPerson } from '../test/outreachWorld';
import { ensureDrafts, redraftOnceKnown, refreshPendingDrafts } from './brief';
import { settledDraft } from './draftLater';
import { composeDraft, requestIntro, saveDraftEdits } from './drafts';
import { wordsFailed, wordsWhenOpened, writeOnServer, wroteSince } from './serverWords';

const ANA = '11111111-1111-4111-8111-111111111111';
const BO = '22222222-2222-4222-8222-222222222222';
let api: FakeOrbitApi;
let user: User;

const asks = () => api.calls.filter((c) => c.route === '/drafts/words');
const lastAsk = () => asks().at(-1)!.body as Record<string, unknown>;
const row = async (id: string) => (await db.outbound.get(id))!;

/** A LinkedIn chat with someone, the newest line last. */
async function wrote(personId: string, lines: { out?: boolean; text: string; at: string }[]) {
  const id = `li_${personId}`;
  await db.threads.put({
    id,
    userId: user.id,
    channel: 'linkedin',
    participantPersonIds: [personId],
    messageCount: lines.length,
    lastMessageAt: lines.at(-1)!.at,
  } as never);
  await db.messages.bulkPut(
    lines.map((l, i) => ({
      id: `m_${personId}_${i}`,
      userId: user.id,
      threadId: id,
      fromPersonId: l.out ? undefined : personId,
      toEmails: [],
      ccEmails: [],
      direction: l.out ? 'outbound' : 'inbound',
      sentAt: l.at,
      snippet: l.text,
      bodyText: l.text,
    })) as never,
  );
}

async function card(over: Partial<Suggestion> = {}): Promise<OutboundMessage> {
  const s = {
    id: 's1',
    userId: user.id,
    kind: 'nurture_checkin',
    personId: ANA,
    priorityScore: 0.5,
    reasonText: 'You have not talked since October',
    signals: {},
    payload: { channel: 'gmail' },
    status: 'pending',
    dedupeKey: 'n:1',
    carriedOver: 0,
    createdAt: new Date().toISOString(),
    ...over,
  } as unknown as Suggestion;
  await db.suggestions.add(s);
  await ensureDrafts(user, [s.id]);
  return row((await db.suggestions.get(s.id))!.outboundMessageId!);
}

beforeEach(async () => {
  await wipeDatabase();
  wordsFailed.set(new Set());
  ({ api, user } = await signInToFakeApi());
  await addPerson('Ana One', { id: ANA, userId: user.id });
  await addPerson('Bo Two', { id: BO, userId: user.id });
});
afterEach(leaveFakeApi);

describe("an account's drafts are written on the server", () => {
  it('a card keeps its template, unasked, until it is opened; then the words come once', async () => {
    api.state.words = { body: 'hey ana, how did the move go?', reason: 'Picks up where you left off' };
    const d = await card();
    expect(d.placeholder).toBe(true);
    expect(asks()).toHaveLength(0);
    expect(await wordsWhenOpened(user, d)).toBe(true);
    const got = await settledDraft(d);
    expect(got).toMatchObject({
      bodyDraft: 'hey ana, how did the move go?',
      generatedBy: 'llm',
      briefVersion: 'b1',
      placeholder: false,
      plan: { reason: 'Picks up where you left off' },
    });
    expect(lastAsk()).toMatchObject({ personId: ANA, kind: 'nurture', channel: 'gmail', orbitStarted: true });
    expect(lastAsk().facts).toContain('You have not talked since October');
    expect(await wordsWhenOpened(user, got)).toBe(false);
    expect(asks()).toHaveLength(1);
  });

  it('a message the student asks for is written at once, and is never told to wait', async () => {
    const o = await composeDraft(user, ANA, 'nurture');
    if (o.kind !== 'draft') throw new Error(o.kind);
    expect((await settledDraft(o.draft)).bodyDraft).toBe('Written from your conversation.');
    expect(lastAsk().orbitStarted).toBeUndefined();
  });

  it('what the student types while it is being written stays', async () => {
    const o = await composeDraft(user, ANA, 'nurture');
    if (o.kind !== 'draft') throw new Error(o.kind);
    await saveDraftEdits(o.draft, 'my own words', o.draft.subject ?? '');
    await settledDraft(o.draft);
    expect((await row(o.draft.id)).bodyFinal).toBe('my own words');
  });

  it('a card that should wait says why, and is written when the student wants it anyway', async () => {
    api.state.words = { code: 'draft_hold', message: 'Ana asked to talk in March' };
    const d = await card();
    await wordsWhenOpened(user, d);
    const held = await settledDraft(d);
    expect(held.plan).toEqual({ held: 'hold', reason: 'Ana asked to talk in March' });
    expect(held.bodyDraft).toBe(d.bodyDraft);
    api.state.words = undefined;
    writeOnServer(user, held, { again: true });
    const got = await settledDraft(held);
    expect(got.bodyDraft).toBe('Written from your conversation.');
    expect(got.plan).toBeUndefined();
  });

  it('keeps the template and says so when the server cannot write', async () => {
    api.state.words = { code: 'rate_limited', message: 'no', status: 429 };
    const d = await card();
    await wordsWhenOpened(user, d);
    expect((await settledDraft(d)).bodyDraft).toBe(d.bodyDraft);
    expect(wordsFailed.get().has(d.id)).toBe(true);
  });

  it("they wrote since: Orbit's untouched card is written again, the student's own ask is only flagged", async () => {
    const d = await card();
    await wordsWhenOpened(user, d);
    const got = await settledDraft(d);
    const later = new Date(Date.parse(got.draftedAt!) + 60_000).toISOString();
    await wrote(ANA, [{ text: 'can you send me your deck?', at: later }]);
    expect(await wroteSince(got)).toBe(later);
    expect(await wordsWhenOpened(user, got)).toBe(true);
    await settledDraft(got);
    expect(asks()).toHaveLength(2);

    const o = await composeDraft(user, BO, 'nurture');
    if (o.kind !== 'draft') throw new Error(o.kind);
    const mine = await settledDraft(o.draft);
    await wrote(BO, [{ text: 'hi', at: new Date(Date.parse(mine.draftedAt!) + 60_000).toISOString() }]);
    expect(await wordsWhenOpened(user, mine)).toBe(false);
    expect(await wroteSince(mine)).toBeTruthy();
  });

  it('a refresh never puts the template back over written words: they are written again when opened', async () => {
    const d = await card();
    await wordsWhenOpened(user, d);
    const got = await settledDraft(d);
    await refreshPendingDrafts(user);
    const after = await row(d.id);
    expect(after.bodyDraft).toBe(got.bodyDraft);
    expect(after.placeholder).toBe(true);
  });

  it('someone whose profile is still being read costs one call, after the read', async () => {
    const o = await composeDraft(user, ANA, 'outreach');
    if (o.kind !== 'draft') throw new Error(o.kind);
    let read!: () => void;
    redraftOnceKnown(user, o.draft, new Promise<void>((r) => (read = r)) as never);
    read();
    await settledDraft(o.draft);
    expect(asks()).toHaveLength(1);
  });

  it('an intro ask names the target, carries the note, and goes where the two of them talk', async () => {
    await wrote(ANA, [
      { out: true, text: 'how is the new team?', at: '2026-01-02T10:00:00Z' },
      { text: 'so good, come visit', at: '2026-01-02T11:00:00Z' },
    ]);
    const r = await requestIntro(user, ANA, BO);
    await settledDraft(r!.draft!);
    expect(lastAsk()).toMatchObject({
      kind: 'intro_request',
      channel: 'linkedin',
      targetPersonId: BO,
    });
    expect(String(lastAsk().facts)).toContain('the introduction is to: Bo Two');
  });

  it('a change goes to the writer with the words as they stand', async () => {
    const o = await composeDraft(user, ANA, 'nurture');
    if (o.kind !== 'draft') throw new Error(o.kind);
    const first = await settledDraft(o.draft);
    await saveDraftEdits(first, 'a long message of mine', first.subject ?? '');
    api.state.words = { body: 'short' };
    const cur = await row(o.draft.id);
    writeOnServer(user, cur, { again: true, changes: ['shorter'] });
    const got = await settledDraft(cur);
    expect(lastAsk()).toMatchObject({ changes: ['shorter'], current: 'a long message of mine' });
    expect(got.bodyDraft).toBe('short');
    expect(got.bodyFinal).toBeUndefined();
  });
});
