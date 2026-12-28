/**
 * One LinkedIn, one Unipile slot: a second Orbit account of the same person shares the first one's Unipile account,
 * the new account is unlinked, webhooks reach both, and deleting one Orbit account leaves the other's LinkedIn linked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { providerCleanup } from '../../functions/orbit-api/account.ts';
import { makeWebhookHandler } from '../../functions/orbit-webhooks/webhooks.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import { FakeUnipile, virtualTime } from '../helpers/fakeApis.ts';
import { clearQueues, connectedUser, drain } from '../helpers/ingest.ts';
import { ago, NOW } from '../helpers/mailFixtures.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await clearQueues(t);
});

const UNIPILE = { apiKey: 'unipile-key-placeholder', baseUrl: 'https://api.unipile.test' };
const sync = (userId: string) =>
  t.db
    .sql`select orbit.enqueue('orbit_sync', ${{ kind: 'sync.linkedin', userId, payload: { mode: 'backfill' } }}::jsonb, 0)`;
const accountOf = async (u: string) =>
  (
    await t.db.sql<{ external_account_id: string | null }>`
      select external_account_id from orbit.integration_accounts where user_id = ${u}::uuid and provider = 'linkedin'`
  )[0]?.external_account_id;

describe('the same LinkedIn on two Orbit accounts', () => {
  it('shares the first Unipile account and unlinks the new one', async () => {
    const unipile = new FakeUnipile();
    const time = virtualTime(NOW);
    const handlers = defaultHandlers({
      fetch: unipile.fetch,
      unipile: UNIPILE,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
    });
    const a = await connectedUser(t.db, { linkedinAccount: 'acc-first' });
    await sync(a);
    await drain(t, handlers, () => new Date(NOW));
    const b = await connectedUser(t.db, { linkedinAccount: 'acc-second' });
    await sync(b);
    await drain(t, handlers, () => new Date(NOW));
    expect(await accountOf(a)).toBe('acc-first');
    expect(await accountOf(b)).toBe('acc-first');
    expect(
      unipile.calls.some((c) => c.startsWith('DELETE') && c.includes('/api/v1/accounts/acc-second')),
    ).toBe(true);
    expect(unipile.calls.some((c) => c.startsWith('DELETE') && c.includes('acc-first'))).toBe(false);

    // a message on the shared account reaches both students, once each
    const SECRET = 'unipile-secret-placeholder';
    const post = (body: unknown) =>
      makeWebhookHandler({ db: t.db, pubsubToken: 'x', unipileSecret: SECRET })(
        new Request('https://ref.supabase.co/functions/v1/orbit-webhooks/unipile', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-orbit-webhook': SECRET },
          body: JSON.stringify(body),
        }),
      );
    const msg = {
      event: 'message_received',
      account_id: 'acc-first',
      account_type: 'LINKEDIN',
      account_info: { type: 'LINKEDIN', user_id: 'ACoMaya' },
      chat_id: 'chat-shared',
      message_id: 'shared-1',
      message: 'Hi Maya, free Thursday?',
      timestamp: ago(0, 1),
      sender: { attendee_id: 'att-r', attendee_name: 'Rosa Diaz', attendee_provider_id: 'ACoRosa' },
      attendees: [
        { attendee_id: 'att-me', attendee_name: 'Maya Chen', attendee_provider_id: 'ACoMaya' },
        { attendee_id: 'att-r', attendee_name: 'Rosa Diaz', attendee_provider_id: 'ACoRosa' },
      ],
    };
    await post(msg);
    await post(msg);
    for (const u of [a, b]) {
      const rows = await t.db.sql`
        select 1 from orbit.messages where user_id = ${u}::uuid and body_text = 'Hi Maya, free Thursday?'`;
      expect(rows).toHaveLength(1);
    }

    // deleting the second Orbit account leaves the first one's LinkedIn linked at Unipile
    const before = unipile.calls.length;
    const out = await providerCleanup(
      { db: t.db, fetch: unipile.fetch, unipileKey: UNIPILE.apiKey, unipileBase: UNIPILE.baseUrl } as never,
      b,
    );
    expect(out.unipile).toBe('done');
    expect(unipile.calls.slice(before).some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('never moves a row that already read its LinkedIn (a reconnect may be someone else)', async () => {
    const unipile = new FakeUnipile();
    const time = virtualTime(NOW);
    const handlers = defaultHandlers({
      fetch: unipile.fetch,
      unipile: UNIPILE,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
    });
    const a = await connectedUser(t.db, { linkedinAccount: 'acc-x1' });
    await sync(a);
    await drain(t, handlers, () => new Date(NOW));
    const b = await connectedUser(t.db, { linkedinAccount: 'acc-x2' });
    await t.db.sql`
      update orbit.integration_accounts set sync_state = '{"linkedin":{"selfMemberId":"ACoOther"}}'::jsonb
       where user_id = ${b}::uuid and provider = 'linkedin'`;
    await sync(b);
    await drain(t, handlers, () => new Date(NOW));
    expect(await accountOf(b)).toBe('acc-x2');
  });
});
