/**
 * A draft streamed as it is written (`stream: true`, _shared/compose/stream.ts): the words come as they are written,
 * the checks run on the whole text, and the last event is the saved draft. A refusal stays a plain JSON error.
 */
import type { DraftStreamEvent } from '@orbit/core/server/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partialStrings } from '../../functions/_shared/compose/stream.ts';
import {
  type AnthropicRequest,
  addPerson,
  addThread,
  anthropicMessage,
  apiHandler,
  BASE,
  fakeNet,
  jsonRes,
  signedInUser,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

/** Claude's stream of one answer, a few characters at a time. */
function sse(output: unknown, size = 7): Response {
  const m = anthropicMessage(output);
  const text = m.content[0]!.text;
  const events: Record<string, unknown>[] = [
    { type: 'message_start', message: { ...m, content: [], stop_reason: null } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ];
  for (let i = 0; i < text.length; i += size)
    events.push({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: text.slice(i, i + size) },
    });
  events.push(
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: m.usage },
    { type: 'message_stop' },
  );
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

const GOOD = {
  subject: 'Payments at Stripe',
  body: "Hi Priya,\n\nI'm Sam, a sophomore at Berkeley, and I saw you lead payments at Stripe. How did you decide to move there from banking? If you have 15 minutes in the next week or two, I would love to hear it on a short call. No worries if not.\n\nThanks,\nSam",
  ask: { kind: 'call', text: 'a 15 minute call' },
  hooks: [],
};

async function setup(answers: unknown[]) {
  const asked: (AnthropicRequest & { stream?: boolean })[] = [];
  const net = fakeNet((c) => {
    if (!c.url.startsWith('https://api.anthropic.com/')) return undefined;
    const req = c.body as AnthropicRequest & { stream?: boolean };
    asked.push(req);
    const out = answers[Math.min(asked.length, answers.length) - 1];
    return req.stream ? sse(out) : jsonRes(200, anthropicMessage(out));
  });
  const u = await signedInUser(t, { firstName: 'Sam' });
  const personId = await addPerson(t, u.userId, {
    name: 'Priya Rao',
    email: `priya-${Math.random()}@example.com`,
    title: 'Head of Payments',
    org: 'Stripe',
  });
  const run = apiHandler(t, net);
  const post = (path: string, body: unknown) =>
    run(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  return { ...u, personId, asked, post };
}

async function eventsOf(r: Response): Promise<DraftStreamEvent[]> {
  return (await r.text())
    .split('\n\n')
    .filter((x) => x.startsWith('data: '))
    .map((x) => JSON.parse(x.slice(6)) as DraftStreamEvent);
}
/** The two texts as a tab puts them together from the events. */
function shown(events: DraftStreamEvent[]) {
  let at = { subject: '', body: '' };
  for (const e of events) {
    if (e.type === 'reset') at = { subject: '', body: '' };
    if (e.type === 'delta') at[e.field] += e.text;
  }
  return at;
}

describe('POST /drafts/compose with stream', () => {
  it('sends the words as they are written, then the saved draft', async () => {
    const s = await setup([GOOD]);
    const r = await s.post('/drafts/compose', {
      personId: s.personId,
      kind: 'first_touch',
      channel: 'gmail',
      stream: true,
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    const events = await eventsOf(r);
    const last = events.at(-1)!;
    if (last.type !== 'done') throw new Error(`ended with ${last.type}`);
    expect(last.draft.status).toBe('draft');
    expect(events.filter((e) => e.type === 'delta').length).toBeGreaterThan(10);
    const [row] = await t.db.sql<{ body: string }>`
      select body from orbit.drafts where id = ${last.draft.id}::uuid`;
    expect(row!.body).toBe(last.draft.body);
    // what the tab saw is the model's last answer, whatever the checks then made of it
    expect(shown(events)).toEqual({ subject: GOOD.subject, body: GOOD.body });
    expect(s.asked.every((a) => a.stream)).toBe(true);
    const audit = await t.db.sql`
      select 1 from orbit.audit_log where target_id = ${last.draft.id} and action = 'draft.compose'`;
    expect(audit).toHaveLength(1);
  });

  it('starts over when the first try does not pass the checks', async () => {
    const bad = { ...GOOD, body: 'I hope this finds you well! Your amazing, incredible work inspires me!' };
    const s = await setup([bad, GOOD]);
    const events = await eventsOf(
      await s.post('/drafts/compose', {
        personId: s.personId,
        kind: 'first_touch',
        channel: 'gmail',
        stream: true,
      }),
    );
    expect(s.asked).toHaveLength(2);
    expect(events.filter((e) => e.type === 'reset')).toHaveLength(1);
    expect(shown(events).body).toBe(GOOD.body);
    expect(events.at(-1)!.type).toBe('done');
  });

  it('a refusal is the usual JSON error, and nothing is asked of the model', async () => {
    const s = await setup([GOOD]);
    await t.db.sql`update orbit.people set do_not_contact = true where id = ${s.personId}::uuid`;
    const r = await s.post('/drafts/compose', {
      personId: s.personId,
      kind: 'first_touch',
      channel: 'gmail',
      stream: true,
    });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('do_not_contact');
    expect(s.asked).toHaveLength(0);
  });

  it('a tab that goes away still gets its draft saved', async () => {
    const s = await setup([GOOD]);
    const r = await s.post('/drafts/compose', {
      personId: s.personId,
      kind: 'first_touch',
      channel: 'gmail',
      stream: true,
    });
    const reader = r.body!.getReader();
    await reader.read();
    await reader.cancel();
    const saved = () =>
      t.db.sql`select id from orbit.drafts where person_id = ${s.personId}::uuid and status = 'draft'`;
    await expect.poll(async () => (await saved()).length).toBe(1);
  });

  it('without stream the answer is the one JSON object it always was', async () => {
    const s = await setup([GOOD]);
    const r = await s.post('/drafts/compose', {
      personId: s.personId,
      kind: 'first_touch',
      channel: 'gmail',
    });
    expect(r.headers.get('content-type')).toContain('application/json');
    expect(((await r.json()) as { draft: { status: string } }).draft.status).toBe('draft');
    expect(s.asked[0]!.stream).toBeUndefined();
  });
});

describe('POST /replies/draft with stream', () => {
  it('streams the reply the same way', async () => {
    const s = await setup([{ ...GOOD, subject: null, ask: { kind: 'none', text: '' } }]);
    const th = await addThread(t, s.userId, s.personId, [
      { direction: 'out', at: new Date(Date.now() - 86_400_000).toISOString(), body: 'Could we talk?' },
      { direction: 'in', at: new Date(Date.now() - 3_600_000).toISOString(), body: 'What is it about?' },
    ]);
    const events = await eventsOf(
      await s.post('/replies/draft', { messageId: th.messageIds[1], stream: true }),
    );
    expect(shown(events).body).toBe(GOOD.body);
    expect(events.at(-1)).toMatchObject({ type: 'done', draft: { kind: 'reply' } });
  });
});

describe('partialStrings', () => {
  it('reads every beginning of an answer, and never shows half an escape', () => {
    const full = { subject: 'A "quoted" one', body: 'Line\none \\ 😀 é end', ask: { body: 'not this' } };
    const json = JSON.stringify(full).replace('é', '\\u00e9').replace('😀', '\\ud83d\\ude00');
    let before = '';
    for (let i = 0; i <= json.length; i++) {
      const got = partialStrings(json.slice(0, i), ['subject', 'body']);
      expect(full.subject.startsWith(got.subject ?? '')).toBe(true);
      expect(full.body.startsWith(got.body ?? '')).toBe(true);
      expect((got.body ?? '').startsWith(before)).toBe(true);
      before = got.body ?? '';
    }
    expect(before).toBe(full.body);
    expect(partialStrings('{"subject":null,"body":"Hi', ['subject', 'body'])).toEqual({ body: 'Hi' });
  });
});
