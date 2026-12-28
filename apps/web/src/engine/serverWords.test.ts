import type { OutboundMessage, Suggestion, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { addPerson } from '../test/outreachWorld';
import { ensureDrafts, redraftOnceKnown, refreshPendingDrafts } from './brief';
import { settledDraft } from './draftLater';
import { composeDraft, requestIntro, saveDraftEdits } from './drafts';
import {
  DRAFTING_SINCE,
  forgetOldDraftsForTests,
  holdsOldWords,
  wordsFailed,
  wordsWhenOpened,
  writeOnServer,
  wroteSince,
} from './serverWords';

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
  forgetOldDraftsForTests();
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

describe('words from before the new drafting are written again when the draft is opened', () => {
  const BEFORE = new Date(Date.parse(DRAFTING_SINCE) - 3 * 86_400_000).toISOString();
  const OLD = 'Hi Ana, I am a student at [your school] and would love to hear about your work.';

  /** A draft as an older build left it: real words, written before the new drafting, nothing done to it since. */
  async function oldDraft(kind: 'nurture' | 'bump' = 'nurture'): Promise<OutboundMessage> {
    const o = await composeDraft(user, ANA, kind);
    if (o.kind !== 'draft') throw new Error(o.kind);
    await settledDraft(o.draft);
    await db.outbound.update(o.draft.id, {
      bodyDraft: OLD,
      generatedBy: 'llm',
      placeholder: undefined,
      briefVersion: undefined,
      plan: undefined,
      draftedAt: undefined,
      createdAt: BEFORE,
    });
    api.calls.length = 0;
    return row(o.draft.id);
  }

  it('an old draft nobody touched is rewritten once, as the same kind on the same channel', async () => {
    const d = await oldDraft();
    expect(holdsOldWords(d)).toBe(true);
    expect(await wordsWhenOpened(user, d)).toBe(true);
    const got = await settledDraft(d);
    expect(got.bodyDraft).toBe('Written from your conversation.');
    expect(got).toMatchObject({ kind: d.kind, channel: d.channel, status: 'draft', briefVersion: 'b1' });
    expect(lastAsk()).toMatchObject({ personId: ANA, kind: d.kind, channel: d.channel });
    // a draft the student asked for is never told to wait, old or not
    expect(lastAsk().orbitStarted).toBeUndefined();
    // opened again, in this page load or after a reload: the new words stay, and nothing more is asked
    expect(await wordsWhenOpened(user, got)).toBe(false);
    forgetOldDraftsForTests();
    expect(holdsOldWords(got)).toBe(false);
    expect(await wordsWhenOpened(user, got)).toBe(false);
    expect(asks()).toHaveLength(1);
  });

  it('an old draft the student edited, approved, timed or starred keeps its words', async () => {
    const d = await oldDraft();
    await saveDraftEdits(d, 'my own words', d.subject ?? '');
    const edited = await row(d.id);
    expect(await wordsWhenOpened(user, edited)).toBe(false);
    for (const touched of [
      { approvedAt: BEFORE },
      { sendAt: '2027-01-05T15:00:00.000Z', pickedTime: true },
      { starredAt: BEFORE },
    ]) {
      const t = { ...d, ...touched } as OutboundMessage;
      expect(holdsOldWords(t)).toBe(false);
      expect(await wordsWhenOpened(user, t)).toBe(false);
    }
    expect(await wordsWhenOpened(user, { ...d, status: 'sent' } as OutboundMessage)).toBe(false);
    expect(asks()).toHaveLength(0);
    expect((await row(d.id)).bodyFinal).toBe('my own words');
  });

  it('a draft written since is left as it is', async () => {
    const o = await composeDraft(user, ANA, 'nurture');
    if (o.kind !== 'draft') throw new Error(o.kind);
    const fresh = await settledDraft(o.draft);
    api.calls.length = 0;
    expect(holdsOldWords(fresh)).toBe(false);
    expect(holdsOldWords({ ...fresh, draftedAt: DRAFTING_SINCE })).toBe(false);
    expect(await wordsWhenOpened(user, fresh)).toBe(false);
    expect(asks()).toHaveLength(0);
    expect((await row(fresh.id)).bodyDraft).toBe(fresh.bodyDraft);
  });

  it('when it cannot be rewritten the old words stay, usable, and it is not asked for again', async () => {
    api.state.words = { code: 'rate_limited', message: 'no', status: 429 };
    const d = await oldDraft();
    expect(await wordsWhenOpened(user, d)).toBe(true);
    const kept = await settledDraft(d);
    expect(kept).toMatchObject({ bodyDraft: OLD, status: 'draft' });
    // real words, so nothing calls them a template
    expect(wordsFailed.get().has(d.id)).toBe(false);
    expect(await wordsWhenOpened(user, kept)).toBe(false);
    expect(asks()).toHaveLength(1);
  });

  it('what the student types while it is being rewritten stays', async () => {
    const d = await oldDraft();
    expect(await wordsWhenOpened(user, d)).toBe(true);
    await saveDraftEdits(d, 'typed while it was writing', d.subject ?? '');
    await settledDraft(d);
    expect(await row(d.id)).toMatchObject({ bodyFinal: 'typed while it was writing', bodyDraft: OLD });
  });

  it("an old follow-up to someone whose group has its own words is the group's, and is left alone", async () => {
    const { saveFunnel } = await import('./funnels');
    await db.people.update(ANA, { primaryEmail: 'ana@example.com' });
    const d = await oldDraft('bump');
    await db.outbound.update(d.id, { channel: 'gmail' });
    expect(holdsOldWords(await row(d.id))).toBe(true);
    await saveFunnel(user.id, {
      id: 'g1',
      name: 'Founders',
      personIds: [ANA],
      interested: 'own',
      followUp: 'Hi {first}, floating this back up.',
      createdAt: BEFORE,
    } as never);
    api.calls.length = 0;
    expect(await wordsWhenOpened(user, await row(d.id))).toBe(false);
    expect(asks()).toHaveLength(0);
  });
});
