import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addPerson,
  fakeNet,
  jsonRes,
  type NetCall,
  signedInUser,
} from '../../../supabase/tests/helpers/agents.ts';
import { freshDb, type TestDb } from '../../../supabase/tests/helpers/pglite.ts';
// @ts-expect-error a plain build script
import { cardsSource } from '../scripts/cards.mjs';
import { check } from '../src/watch.ts';
import { assistant, connect, type Running, start } from './helpers.ts';

const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
let t: TestDb;
let r: Running;
let net: ReturnType<typeof fakeNet>;
let me: string;
let a: Awaited<ReturnType<typeof assistant>>;

beforeAll(async () => {
  t = await freshDb();
  net = fakeNet((c: NetCall) => {
    if (c.url === GMAIL_SEND) return jsonRes(200, { id: `m${Math.random()}`, threadId: `t${Math.random()}` });
    if (c.url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?'))
      return jsonRes(200, { messages: [] });
    return undefined;
  });
  r = await start(t, net);
});
afterAll(async () => {
  await r.stop();
  await t.pg.close();
});
beforeEach(async () => {
  me = (await signedInUser(t)).userId;
  a = await assistant(r, (await connect(r, me)).access_token);
  net.calls.length = 0;
});

const sent = () => net.calls.filter((c) => c.url === GMAIL_SEND).length;
type Box = { id: string; code?: string; link: string; state: string; results: { status: string }[] };
const boxOf = (x: { card?: unknown }) => (x.card as { send: Box }).send;

async function draft(name: string, user = me) {
  const personId = await addPerson(t, user, {
    name,
    email: `${name.replace(/\W/g, '').toLowerCase()}@example.com`,
  });
  const [d] = await t.db.sql<{ id: string }>`
    insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status)
    values (${user}::uuid, ${personId}::uuid, 'gmail', 'first_touch', 'Quick question',
            ${`Hi ${name}, could we talk?`}, 'draft') returning id`;
  return d!.id;
}

describe('sending', () => {
  it('opens a box, sends nothing, and never shows the assistant the code', async () => {
    const id = await draft('Ana Ruiz');
    const out = await a.call('review_and_send', { draft_ids: [id] });
    const box = boxOf(out);
    expect(sent()).toBe(0);
    expect(out.text).toContain('Nothing is sent yet');
    expect(out.text).toContain(`https://tryorbit.today/connect/send/${box.id}`);
    expect(box.code).toBeTruthy();
    expect(out.text).not.toContain(box.code);
    // the box's id, which the assistant can read, presses nothing
    expect((await a.call('approve_send', { code: box.id })).isError).toBe(true);
    expect(sent()).toBe(0);
  });

  it('sends once on the press, and tells what happened to a box looked at later', async () => {
    const id = await draft('Ana Ruiz');
    const { code } = boxOf(await a.call('review_and_send', { draft_ids: [id] }));
    expect(boxOf(await a.call('approve_send', { code, look: true })).state).toBe('open');
    await Promise.all([a.call('approve_send', { code }), a.call('approve_send', { code })]);
    const later = boxOf(await a.call('approve_send', { code, look: true }));
    expect(later).toMatchObject({ state: 'done', results: [{ status: 'sent' }] });
    expect(later.code).toBeUndefined();
    expect(sent()).toBe(1);
  });

  it('sends what the student changed in the box, and nothing once closed', async () => {
    const [one, two] = [await draft('Ana Ruiz'), await draft('Bo Chen')];
    const { code } = boxOf(await a.call('review_and_send', { draft_ids: [one] }));
    await a.call('edit_draft', { draft_id: one, body: 'Changed words', code });
    await a.call('approve_send', { code });
    const [d] = await t.db.sql<{ body: string; status: string }>`
      select body, status from orbit.drafts where id = ${one}::uuid`;
    expect(d).toEqual({ body: 'Changed words', status: 'sent' });
    const closed = boxOf(await a.call('review_and_send', { draft_ids: [two] })).code;
    await a.call('cancel_send', { code: closed });
    expect(boxOf(await a.call('approve_send', { code: closed })).state).toBe('cancelled');
    expect(sent()).toBe(1);
  });

  it('gives an app Orbit does not know only the link, and no way to press Send', async () => {
    const id = await draft('Ana Ruiz');
    const other = await assistant(
      r,
      (await connect(r, me, { redirect: 'http://127.0.0.1:33418/callback' })).access_token,
    );
    const out = await other.call('review_and_send', { draft_ids: [id] });
    expect(boxOf(out).code).toBeUndefined();
    expect(out.text).toContain('Give them this link');
    const { code } = boxOf(await a.call('review_and_send', { draft_ids: [id] }));
    expect((await other.call('approve_send', { code })).text).toContain('Orbit site');
    expect(sent()).toBe(0);
  });

  it("never opens or presses for another student's messages", async () => {
    const id = await draft('Ana Ruiz');
    const { code } = boxOf(await a.call('review_and_send', { draft_ids: [id] }));
    const u = await signedInUser(t);
    const b = await assistant(r, (await connect(r, u.userId)).access_token);
    for (const [name, args] of [
      ['review_and_send', { draft_ids: [id] }],
      ['approve_send', { code }],
      ['edit_draft', { draft_id: id, body: 'x' }],
      ['edit_draft', { draft_id: id, body: 'x', code }],
      ['cancel_send', { code }],
    ] as const)
      expect((await b.call(name, args as Record<string, unknown>)).isError, name).toBe(true);
    expect(sent()).toBe(0);
  });

  it('marks the tools only a card may call, and shows the cards', async () => {
    const { tools } = await a.client.listTools();
    const onlyCards = tools
      .filter((x) => JSON.stringify((x._meta?.ui as { visibility?: string[] })?.visibility) === '["app"]')
      .map((x) => x.name);
    expect(onlyCards.sort()).toEqual(['approve_send', 'cancel_send', 'edit_draft']);
    expect(tools).toHaveLength(19);
    const page = await a.client.readResource({ uri: 'ui://orbit/send.html' });
    expect((page.contents[0] as { text: string }).text).toContain('<main id="card">');
  });
});

it('the built cards are current', async () => {
  const file = fileURLToPath(new URL('../src/cards/html.gen.ts', import.meta.url));
  expect(readFileSync(file, 'utf8')).toBe(await cardsSource());
});

it('says so in the log when more than a few calls fail', async () => {
  const lines: Record<string, unknown>[] = [];
  const deps = { db: t.db, now: () => new Date(), log: (l: Record<string, unknown>) => void lines.push(l) };
  await t.db.sql`delete from orbit_private.connect_calls`;
  const add = (n: number, error: string | null) => t.db.sql`
    insert into orbit_private.connect_calls (user_id, tool, ms, ok, error_code)
    select ${me}::uuid, 'get_today', 100, ${error === null}::boolean, ${error} from generate_series(1, ${n}::int)`;
  await add(60, null);
  await add(20, 'not_found');
  expect(await check(deps)).toBe(false);
  await add(3, 'TypeError');
  expect(await check(deps)).toBe(true);
  expect(lines).toMatchObject([{ alert: 'tool_errors', faults: 3, tool: 'get_today' }]);
});
