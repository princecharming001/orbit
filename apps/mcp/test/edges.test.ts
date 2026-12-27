/** What an assistant can send that a person never would: broken characters, blanks, repeats, impossible days. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addPerson, fakeNet, jsonRes } from '../../../supabase/tests/helpers/agents.ts';
import { freshDb, type TestDb } from '../../../supabase/tests/helpers/pglite.ts';
import { type Network, network } from '../evals/network.ts';
import { forgetWorld, joinTouches, loadWorld } from '../src/network/world.ts';
import { cut, line, storable } from '../src/text.ts';
import { readTime } from '../src/when.ts';
import { assistant, connect, type Running, register, start } from './helpers.ts';

const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
let t: TestDb;
let r: Running;
let n: Network;
let a: Awaited<ReturnType<typeof assistant>>;
let token: string;
const net = fakeNet((c) => {
  if (c.url === GMAIL_SEND)
    return new Promise((ok) =>
      setTimeout(() => ok(jsonRes(200, { id: crypto.randomUUID(), threadId: crypto.randomUUID() })), 50),
    );
  return c.url.includes('gmail.googleapis') ? jsonRes(200, { messages: [] }) : undefined;
});

beforeAll(async () => {
  t = await freshDb();
  r = await start(t, net);
});
afterAll(async () => {
  await r.stop();
  await t.pg.close();
});
beforeEach(async () => {
  n = await network(t);
  token = (await connect(r, n.userId)).access_token;
  a = await assistant(r, token);
  net.calls.length = 0;
});

const one = async (sql: string, params: unknown[]) =>
  (await t.db.query<Record<string, unknown>>(sql, params))[0]!;
const boxOf = (o: { card?: unknown }) =>
  (o.card as { send: { code: string; drafts: unknown[]; results: { status: string }[] } }).send;

describe('text', () => {
  it('never keeps or makes half an emoji', () => {
    expect(line('ab\ud83dcd')).toBe('abcd');
    expect(cut('abc😀def', 5)).toBe('abc…');
    expect(line('😀'.repeat(50), 20)).not.toMatch(/\p{Surrogate}/u);
    expect(storable({ a: ['x\u0000\ud83d', 1, null], b: { c: '😀' } })).toEqual({
      a: ['x', 1, null],
      b: { c: '😀' },
    });
  });

  it('is cleaned in every argument, so nothing breaks a save or the answer', async () => {
    const bad = 'Ramp\u0000 \ud83d';
    for (const [name, args] of [
      ['find_intro', { company: bad }],
      ['edit_draft', { draft_id: n.draft, body: 'A new body', subject: bad }],
      [
        'save_research',
        {
          person: n.lena,
          summary: `Works on ${bad}`,
          role: bad,
          company: bad,
          findings: [{ text: bad, url: 'https://ramp.test/x' }],
        },
      ],
      ['update_goals', { target_companies: [{ company: `${'😀'.repeat(60)}${bad}` }] }],
      ['set_reminder', { text: bad }],
    ] as const) {
      const out = await a.call(name, args as never);
      expect([name, out.isError, out.text]).toEqual([name, false, expect.not.stringContaining('just now')]);
      expect(out.text).not.toMatch(/\p{Surrogate}/u);
    }
    expect(r.logs.filter((l) => l.step === 'tool_error')).toEqual([]);
  });
});

describe('days', () => {
  it('that do not exist are refused, not moved', async () => {
    for (const d of ['2027-02-30', '2027-13-01', '2027-04-31 10:00', '2027-99-99'])
      expect(() => readTime(d, 'America/New_York')).toThrow('Give a real day');
    expect(readTime('2028-02-29 10:00', 'UTC').toISOString()).toBe('2028-02-29T10:00:00.000Z');
    const goal = await a.call('update_goals', { goal: { title: 'Get a job', due: '2027-99-99' } });
    expect(goal).toMatchObject({ isError: true, text: expect.stringContaining('real day') });
  });
});

describe('people', () => {
  it('are not added twice when only an address is new', async () => {
    const id = await addPerson(t, n.userId, { name: 'Omar Bare' } as never);
    await t.db.sql`update orbit.people set primary_email = null, org_raw = null where id = ${id}::uuid`;
    const add = await a.call('save_people', { people: [{ name: 'Omar Bare', email: 'omar@bare.test' }] });
    expect(add.text).toContain(`may be id ${id}`);
    const fix = await a.call('update_person', { person: id, email: 'Omar@Bare.test' });
    expect(fix.text).toContain('email saved');
    expect(await one('select primary_email from orbit.people where id = $1::uuid', [id])).toEqual({
      primary_email: 'omar@bare.test',
    });
    const other = await a.call('update_person', { person: id, email: 'new@bare.test' });
    expect(other.text).toContain('Orbit keeps the address it has, omar@bare.test');
    const taken = await a.call('update_person', { person: n.priya, email: 'omar@bare.test' });
    expect(taken).toMatchObject({ isError: true, text: expect.stringContaining('address of Omar Bare') });
  });

  it('need a name', async () => {
    const out = await a.call('save_people', { people: [{ name: ' \u200b ' }] });
    expect(out).toMatchObject({ isError: true, text: 'Give the name of each person.' });
  });

  it('are updated whole or not at all, and a repeat changes nothing', async () => {
    const notes = async (id: string) =>
      String((await one('select notes from orbit.people where id = $1::uuid', [id])).notes ?? '');
    await a.call('update_person', { person: n.priya, add_note: 'Met at a fair, call me maybe' });
    await a.call('update_person', { person: n.priya, add_note: 'call me' });
    const again = await a.call('update_person', { person: n.priya, add_note: 'call me' });
    expect(again.text).toContain('there already');
    expect((await notes(n.priya)).split('\n').filter((x) => x === 'call me')).toHaveLength(1);

    const bad = await a.call('update_person', {
      person: n.ana,
      add_note: 'half saved?',
      meeting_notes: { text: 'hi', date: 'soon' },
    });
    expect(bad.isError).toBe(true);
    expect(await notes(n.ana)).not.toContain('half saved?');

    for (let i = 0; i < 2; i++)
      await a.call('update_person', { person: n.ana, meeting_notes: { text: 'We talked about rent.' } });
    expect(
      await one(
        `select count(*)::int as n from orbit.notes where user_id = $1::uuid and raw_text = 'We talked about rent.'`,
        [n.userId],
      ),
    ).toEqual({ n: 1 });
    const blank = await a.call('update_person', { person: n.ana, meeting_notes: { text: '\u200b \n' } });
    expect(blank).toMatchObject({ isError: true, text: 'The call notes are empty.' });
  });
});

describe('goals and reminders', () => {
  it('refuse a blank company and a reminder that is not there', async () => {
    const goals = await a.call('update_goals', {
      goal: { title: 'Not saved either' },
      target_companies: [{ company: '\u200b' }],
    });
    expect(goals).toMatchObject({ isError: true, text: 'Give the name of each company.' });
    expect(
      await one(
        `select count(*)::int as n from orbit.goals where user_id = $1::uuid and title = 'Not saved either'`,
        [n.userId],
      ),
    ).toEqual({ n: 0 });
    const done = await a.call('set_reminder', { text: 'never existed', done: true });
    expect(done).toMatchObject({ isError: true, text: expect.stringContaining('no open reminder') });
  });
});

describe('sending', () => {
  it('an empty message is not saved', async () => {
    const out = await a.call('edit_draft', { draft_id: n.draft, body: ' \u200b ' });
    expect(out).toMatchObject({ isError: true, text: 'The message is empty.' });
  });

  it('says who cannot be written to before the student presses Send', async () => {
    const draft = async (person: string, channel = 'gmail') =>
      String(
        (
          await one(
            `insert into orbit.drafts (user_id, person_id, channel, kind, subject, body, status)
             values ($1::uuid, $2::uuid, $3, 'first_touch', 'Hello', 'Could we talk?', 'draft') returning id`,
            [n.userId, person, channel],
          )
        ).id,
      );
    const no = await draft(n.no);
    const alone = await a.call('review_and_send', { draft_ids: [no] });
    expect(alone).toMatchObject({
      isError: true,
      text: expect.stringContaining('asked not to be contacted'),
    });
    const some = await a.call('review_and_send', {
      draft_ids: [n.draft, no, await draft(n.kai, 'linkedin')],
    });
    expect(some.text).toContain('One message is ready');
    expect(some.text).toContain('LinkedIn is not connected');
    expect(boxOf(some).drafts).toHaveLength(1);
    const far = await a.call('review_and_send', { draft_ids: [n.draft], send_at: '9999-12-31 23:59' });
    expect(far).toMatchObject({ isError: true, text: 'Pick a time within a year.' });
  });

  it('one message in two boxes pressed at once goes once, and both say it went', async () => {
    r.deps.agent.sleep = () => new Promise((ok) => setTimeout(ok, 40));
    const codes = [];
    for (let i = 0; i < 2; i++)
      codes.push(boxOf(await a.call('review_and_send', { draft_ids: [n.draft] })).code);
    await Promise.all([...codes, ...codes].map((code) => a.call('approve_send', { code })));
    await r.settle();
    expect(net.calls.filter((c) => c.url === GMAIL_SEND)).toHaveLength(1);
    for (const code of codes)
      expect(boxOf(await a.call('approve_send', { code, look: true })).results).toMatchObject([
        { status: 'sent' },
      ]);
  });
});

describe('the network in memory', () => {
  it('is built once until something changes, and a change shows on the next call', async () => {
    forgetWorld();
    const now = new Date();
    const first = await loadWorld(t.db, n.userId, now);
    // rows of the last seconds come once more, so the copy settles on a later read
    await loadWorld(t.db, n.userId, new Date(now.getTime() + 60_000));
    const [x, y] = await Promise.all(
      [61_000, 62_000].map((ms) => loadWorld(t.db, n.userId, new Date(now.getTime() + ms))),
    );
    expect(x!.docs).toBe(y!.docs);
    expect(y!.ctx.now).toBeGreaterThan(first.ctx.now);
    await a.call('update_person', { person: n.priya, tags: ['climbing'] });
    const found = await a.call('search_people', { tags: ['climbing'] });
    expect(found.text).toContain('Priya Shah');
  });

  it('keeps what one search joined away from the next', async () => {
    const w = await loadWorld(t.db, n.userId, new Date());
    const ctx = await joinTouches(t.db, n.userId, w);
    const wrote = [...w.people.keys()].filter((id) => Object.keys(ctx.rel(id)?.touches ?? {}).length);
    expect(wrote.length).toBeGreaterThan(0);
    for (const id of wrote) expect(w.ctx.rel(id)?.touches).toEqual({});
  });
});

describe('the web server', () => {
  const post = (body: BodyInit, extra: object = {}) =>
    fetch(`${r.deps.url}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body,
      ...extra,
    });

  it('answers odd requests plainly', async () => {
    expect((await fetch(`${r.deps.url}//`)).status).toBe(400);
    const head = await fetch(`${r.deps.url}/mcp`, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${token}` },
    });
    expect([head.status, head.headers.get('allow')]).toEqual([405, 'POST']);
  });

  it('says a body is too large, sent whole or in parts, and goes on answering', async () => {
    expect((await post('x'.repeat(2_000_000))).status).toBe(413);
    const parts = new ReadableStream({
      start(c) {
        for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode('x'.repeat(100_000)));
        c.close();
      },
    });
    expect((await post(parts, { duplex: 'half' })).status).toBe(413);
    expect(await register(r)).toBeTruthy();
  });

  it('takes an app that does not say how it signs in, and no unsafe way back', async () => {
    const add = async (redirect: string) =>
      (
        await fetch(`${r.deps.url}/reg`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ client_name: 'App', redirect_uris: [redirect] }),
        })
      ).status;
    expect(await add('https://app.test/callback')).toBe(201);
    for (const bad of ['javascript:alert(1)', 'https://app.test/#x', 'data:text/html,x'])
      expect([bad, await add(bad)]).toEqual([bad, 400]);
  });

  it('gives its own address in the sign-in description, whatever name it was called by', async () => {
    for (const path of ['', '/mcp']) {
      const res = await fetch(`${r.deps.url}/.well-known/oauth-authorization-server${path}`, {
        headers: { 'x-forwarded-host': 'evil.test' },
      });
      const said = (await res.json()) as Record<string, string>;
      expect(said.issuer).toBe(r.deps.url);
      for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint'])
        expect(said[k]!.startsWith(`${r.deps.url}/`)).toBe(true);
    }
  });
});
