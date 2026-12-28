/**
 * The server realOrbit.ts hands to a test. It is bundled, not imported: it reaches into supabase/, which has compiler
 * settings and packages of its own, so this package's typecheck leaves it out.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { memoryTake } from '../../../supabase/functions/_shared/ratelimit.ts';
import {
  addPerson,
  agentConfig,
  fakeNet,
  jsonRes,
  signedInUser,
  UNIPILE,
} from '../../../supabase/tests/helpers/agents.ts';
import { befriend, drain, extensionApi } from '../../../supabase/tests/helpers/extension.ts';
import { freshDb } from '../../../supabase/tests/helpers/pglite.ts';
import type { RealOrbit } from './realOrbit.ts';
import { APP, EXTENSION_ID, member as memberId } from './standins.ts';

/** The web app's connect page and its Settings, as far as the extension can tell: real calls with a real session. */
const connectPage = (session: string) => `<!doctype html><title>Orbit</title>
<button id="connect">Connect</button><button id="import">Import</button><button id="remove">Remove</button><pre id="out"></pre><script>
const say = (m) => chrome.runtime.sendMessage('${EXTENSION_ID}', m, (r) => { document.getElementById('out').textContent = JSON.stringify(r ?? chrome.runtime.lastError); });
document.getElementById('connect').onclick = async () => {
  const r = await fetch('/api/extension/pair', { method: 'POST', headers: { authorization: 'Bearer ${session}', 'content-type': 'application/json' }, body: '{}' });
  say({ type: 'orbit:connect', code: (await r.json()).code });
};
document.getElementById('import').onclick = () => say({ type: 'orbit:import' });
document.getElementById('remove').onclick = async () => {
  const r = await fetch('/api/extension/remove', { method: 'POST', headers: { authorization: 'Bearer ${session}', 'content-type': 'application/json' }, body: '{}' });
  if (r.ok) say({ type: 'orbit:signout' });
};
</script>`;

/** LinkedIn as Orbit's paid service shows it to a member: Dana Lee and the student both know Mia Chen. */
const DANA = memberId(777_001);
const shared = {
  object: 'LinkedinSearch',
  items: [
    {
      type: 'PEOPLE',
      id: memberId(777_002),
      name: 'Mia Chen',
      public_identifier: 'mia-chen',
      profile_url: 'https://www.linkedin.com/in/mia-chen',
      network_distance: 'DISTANCE_1',
      headline: 'Product at Figma',
    },
  ],
  // the server takes a list only when LinkedIn says whose connections it is of
  config: { params: { api: 'classic', category: 'people', network_distance: [1], connections_of: [DANA] } },
  paging: { start: 0, page_count: 1, total_count: 1 },
  cursor: null,
};

export async function createRealOrbit({ member = false } = {}): Promise<RealOrbit> {
  const t = await freshDb(undefined, { members: false });
  // the fastest pace the server ever gives: its usual 3 to 9 seconds a request would make this a minute longer
  const extensionReader = JSON.stringify({ gapMs: [2000, 2000] });
  // the server's clock, which a test can move on
  let ahead = 0;
  const clock = () => Date.now() + ahead;
  const net = fakeNet((c) => {
    if (!member) throw new Error(`outside call: ${c.url}`);
    if (c.url.startsWith(`${UNIPILE}/api/v1/linkedin/search`)) return jsonRes(200, shared);
    if (/\/api\/v1\/users\/[^/]+\?/.test(c.url))
      return jsonRes(200, { provider_id: DANA, public_identifier: 'dana-lee', shared_connections_count: 1 });
    return undefined;
  });
  const { handler, call } = extensionApi(t, {
    api: { appUrl: APP, freeTier: true, extensionReader },
    fetch: net.fetch,
    agent: agentConfig(net),
    now: () => new Date(clock()),
    take: memoryTake(clock),
  });
  const student = await signedInUser(t, { firstName: 'Kim' });
  const priya = await signedInUser(t, { firstName: 'Priya' });
  const bo = await addPerson(t, priya.userId, {
    name: 'Bo Ek',
    title: 'Software Engineer',
    org: 'Harbor',
    linkedinUrl: 'https://www.linkedin.com/in/bo-ek',
    score: 85,
  });
  await t.db.query(
    'insert into orbit.tie_labels (user_id, person_id, closeness) values ($1::uuid, $2::uuid, 5)',
    [priya.userId, bo],
  );
  await befriend(t, call, student, priya);
  if (member) {
    await t.db.query(`insert into orbit.memberships (user_id, status) values ($1::uuid, 'paid')`, [
      student.userId,
    ]);
    await t.db.query(
      `insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
       values ($1::uuid, 'linkedin', 'acc-kim', 'active')`,
      [student.userId],
    );
    await addPerson(t, student.userId, {
      name: 'Mia Chen',
      score: 55,
      linkedinUrl: 'https://www.linkedin.com/in/mia-chen',
    });
  }

  const calls: RealOrbit['calls'] = [];
  const outside: string[] = [];
  const parsed = (raw: string) => (raw ? JSON.parse(raw) : undefined);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, APP);
    if (!url.pathname.startsWith('/api/')) {
      res.setHeader('content-type', 'text/html');
      return res.end(url.pathname === '/extension' ? connectPage(student.token) : '<title>Orbit</title>');
    }
    const path = url.pathname.slice('/api'.length);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const got = await handler(
      new Request(`https://ref.supabase.co/functions/v1/orbit-api${path}${url.search}`, {
        method: req.method,
        headers: Object.entries(req.headers).flatMap(([k, v]) =>
          typeof v === 'string' ? [[k, v] as [string, string]] : [],
        ),
        ...(raw ? { body: raw } : {}),
      }),
    );
    const answer = await got.text();
    const headers = Object.fromEntries(got.headers);
    const wait = Number(headers['retry-after']);
    if (got.status === 429 && wait) {
      ahead += wait * 1000;
      headers['retry-after'] = '1';
    }
    calls.push({
      path,
      origin: req.headers.origin,
      status: got.status,
      ...(headers['x-orbit-limit'] ? { limit: headers['x-orbit-limit'] } : {}),
      body: parsed(raw),
      answer: parsed(answer),
    });
    res.writeHead(got.status, headers);
    res.end(answer);
  });

  return {
    student,
    friend: { userId: priya.userId, bo },
    calls,
    get outside() {
      return [...outside, ...net.calls.map((c) => c.url)];
    },
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return (server.address() as AddressInfo).port;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await t.pg.close();
    },
    async work() {
      // the worker is given no keys; should it still try to reach someone, it is written down and refused
      const real = globalThis.fetch;
      globalThis.fetch = async (input) => {
        outside.push(input instanceof Request ? input.url : String(input));
        throw new Error('no network here');
      };
      try {
        await drain(t, 60);
      } finally {
        globalThis.fetch = real;
      }
    },
    async spend(token, posts) {
      ahead += 62_000 - (clock() % 60_000);
      // refused for what is in them, and counted all the same
      for (let i = 0; i < posts; i++) await call('/extension/connections', token, {});
    },
    opens: async (token) => (await call('/extension/state', token)).status,
    sql: (text, params = []) => t.db.query(text, params) as never,
  };
}
