import type { OutboundMessage, Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setOrbitApiFetchForTests } from '../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { CUT_WAITS_MS, createBatch, draftForBatch, keepDraft } from './batch';

/**
 * Send to many, for an account: the server writes each message, its words show as they come, and a connection that
 * drops half way never has a second one written.
 */
const sync = vi.hoisted(() => ({ onPull: undefined as undefined | (() => Promise<unknown>), pulls: 0 }));
vi.mock('./serverSync', async (importOriginal) => {
  const real = await importOriginal<typeof import('./serverSync')>();
  const google = { status: 'active', scopes: ['https://www.googleapis.com/auth/gmail.send'] };
  return {
    ...real,
    syncStatusNow: () => ({ google: [google] }),
    primaryGoogleStatus: () => google,
    pullNow: async () => {
      sync.pulls++;
      await sync.onPull?.();
      return { ok: true };
    },
  };
});

const PID = '7b0c9f1e-0d5a-4a53-9a0e-000000000001';
const DID = '7b0c9f1e-0d5a-4a53-9a0e-0000000000d1';
let api: FakeOrbitApi;
let user: User;
let composed: number;

const serverDraft = {
  id: DID,
  person_id: PID,
  personId: PID,
  channel: 'gmail',
  kind: 'outreach',
  status: 'draft',
  subject: 'A question',
  body: 'Hi Ivy, one question about payments.',
};
const ev = (e: unknown) => `data: ${JSON.stringify(e)}\n\n`;

/** /drafts/compose answers with this stream; everything else is the fake server's own. */
function compose(text: string) {
  setOrbitApiFetchForTests((async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!String(input).endsWith('/drafts/compose')) return api.fetch(input, init);
    composed++;
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch);
}

beforeEach(async () => {
  composed = 0;
  sync.pulls = 0;
  sync.onPull = undefined;
  ({ api, user } = await signInToFakeApi());
  await db.people.put({
    id: PID,
    userId: user.id,
    displayName: 'Ivy Chen',
    firstName: 'Ivy',
    lastName: 'Chen',
    primaryEmail: 'ivy@example.com',
    emails: ['ivy@example.com'],
    relationshipType: 'unknown',
    strength: 0.2,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
  } as unknown as Person);
});
afterEach(async () => {
  leaveFakeApi();
  await wipeDatabase();
});

describe('a message in a batch, written on the server', () => {
  it('shows its words as they come and holds the checked draft', async () => {
    compose(
      [
        ev({ type: 'delta', field: 'body', text: 'Hi Ivy, one' }),
        ev({ type: 'delta', field: 'body', text: ' question' }),
        ev({ type: 'done', draft: serverDraft }),
      ].join(''),
    );
    const seen: string[] = [];
    const r = await draftForBatch(user, PID, new Date(), 'gmail', undefined, (t) => seen.push(t));
    expect(seen).toEqual(['Hi Ivy, one', 'Hi Ivy, one question']);
    expect(r).toMatchObject({ reused: false, draft: { id: DID, bodyDraft: serverDraft.body } });
  });

  it('a connection that drops waits for the server’s own copy instead of asking again', async () => {
    CUT_WAITS_MS.splice(0, CUT_WAITS_MS.length, 1, 1, 1);
    compose(ev({ type: 'delta', field: 'body', text: 'Hi Ivy' }));
    sync.onPull = async () => {
      if (sync.pulls < 2) return;
      await db.outbound.put({
        id: DID,
        userId: user.id,
        personId: PID,
        channel: 'gmail',
        kind: 'outreach',
        bodyDraft: serverDraft.body,
        status: 'draft',
        generatedBy: 'llm',
        createdAt: '2026-11-01T00:00:00Z',
      } as OutboundMessage);
    };
    const r = await draftForBatch(user, PID);
    expect(r.draft?.id).toBe(DID);
    expect(sync.pulls).toBe(2);
    expect(composed).toBe(1);
  });

  it('every draft that was there before is remembered when several finish in the same moment', async () => {
    const b = await createBatch(user, []);
    await Promise.all(['d1', 'd2', 'd3', 'd4'].map((d) => keepDraft(b.id, d)));
    expect([...(await db.batches.get(b.id))!.keptDraftIds!].sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
  });
});
