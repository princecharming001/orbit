import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CHECK_MAX_MS,
  checkPhone,
  LATE_HOURS,
  makeNotifyHandler,
  readyEmail,
  readySms,
} from '../../functions/orbit-notify/notify.ts';
import { fakeNet, jsonRes, SECRET, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
}, 120_000);
afterAll(async () => {
  await t?.pg.close();
});

// the real time (to the second): a session made by the test helper is checked against the handler's clock
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
const CRON = 'cron-secret-placeholder-0123456789';
const ORIGIN = 'https://tryorbit.today';

function world(keys: Record<string, string> = {}) {
  const net = fakeNet(
    (c) => (c.url.startsWith('https://api.resend.com/') ? jsonRes(200, { id: 'em_1' }) : undefined),
    (c) => (c.url.startsWith('https://api.twilio.com/') ? jsonRes(201, { sid: 'SM1' }) : undefined),
  );
  let now = NOW;
  const handler = makeNotifyHandler({
    db: t.db,
    origins: (o) => o === ORIGIN,
    sessionSecret: SECRET,
    cronSecret: CRON,
    secret: async (name) => keys[name],
    appUrl: 'https://tryorbit.today',
    fetch: net.fetch,
    now: () => now,
  });
  const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await handler(
      new Request(`https://ref.supabase.co/functions/v1/orbit-notify${path}`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  return { net, call, setNow: (d: Date) => (now = d), handler };
}

/** Google's import at a phase, LinkedIn's first pass at a stage, and jobs still queued. */
async function importAt(
  userId: string,
  o: {
    gmail?: string | null;
    linkedin?: 'relations' | 'chats' | 'done' | null;
    jobs?: number;
    midSetup?: boolean;
  },
) {
  // the note waits for a finished setup: these students have finished it unless a test says otherwise
  await t.db
    .sql`update orbit.users set onboarding = ${o.midSetup ? {} : { completed_at: NOW.toISOString() }}::jsonb
                  where id = ${userId}::uuid`;
  if (o.gmail !== undefined)
    await t.db.sql`update orbit.integration_accounts
                     set sync_state = jsonb_set(coalesce(sync_state, '{}'::jsonb), '{gmail}',
                         jsonb_build_object('backfill', jsonb_build_object('phase', ${o.gmail}::text, 'done', 40, 'total', 100)))
                   where user_id = ${userId}::uuid and provider = 'google'`;
  if (o.linkedin !== undefined) {
    const state =
      o.linkedin === null
        ? null
        : { stage: o.linkedin, ...(o.linkedin === 'done' ? { syncedAt: NOW.toISOString() } : {}) };
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status, external_account_id, sync_state)
      values (${userId}::uuid, 'linkedin', 'active', ${`li-${userId}`}, ${{ linkedin: state }}::jsonb)
      on conflict (user_id, provider) where provider <> 'google' do update set sync_state = excluded.sync_state, status = 'active'`;
  }
  await t.db.sql`delete from pgmq.q_orbit_score where message->>'userId' = ${userId}`;
  for (let i = 0; i < (o.jobs ?? 0); i++)
    await t.db.sql`select pgmq.send('orbit_score', ${{ kind: 'score.user', userId }}::jsonb)`;
}

describe('orbit-notify: where the first import stands', () => {
  it('answers a signed-in student with the steps, the contact row and what is set up; never without a session', async () => {
    const w = world({ RESEND_API_KEY: 're_placeholder' });
    const u = await signedInUser(t, { firstName: 'Maya' });
    await importAt(u.userId, { gmail: 'recent', linkedin: 'relations', jobs: 3 });
    const r = await w.call('/notify/status', {}, { authorization: `Bearer ${u.token}` });
    expect(r.status).toBe(200);
    expect(r.body.readiness.state).toBe('syncing');
    expect(r.body.readiness.steps.map((s: { key: string; state: string }) => `${s.key}:${s.state}`)).toEqual([
      'linkedin_people:working',
      'linkedin_messages:waiting',
      'email_recent:working',
      'email_older:waiting',
      // jobs are queued, but nothing has come in for them to map yet
      'network:waiting',
    ]);
    expect(r.body.contact).toEqual({
      email: u.email,
      phone: null,
      country: null,
      emailOn: true,
      smsOn: false,
    });
    expect(r.body).toMatchObject({ emailAvailable: true, smsAvailable: false, notifiedAt: null });
    expect((await w.call('/notify/status', {})).status).toBe(401);
    expect((await w.call('/notify/status', {}, { authorization: 'Bearer nope' })).status).toBe(401);
    // another site cannot ask
    const other = await w.handler(
      new Request('https://x/functions/v1/orbit-notify/notify/status', {
        method: 'POST',
        headers: { origin: 'https://evil.test', authorization: `Bearer ${u.token}` },
      }),
    );
    expect(other.status).toBe(403);
  });

  it('keeps a phone number as E.164, turns texting on with it, and refuses a number without its country code', async () => {
    const w = world();
    const u = await signedInUser(t);
    const auth = { authorization: `Bearer ${u.token}` };
    const saved = await w.call('/notify/contact', { phone: '+1 (415) 555-0123', country: 'US' }, auth);
    expect(saved.status).toBe(200);
    expect(saved.body.contact).toMatchObject({
      phone: '+14155550123',
      country: 'US',
      smsOn: true,
      emailOn: true,
    });
    const off = await w.call('/notify/contact', { smsOn: false, emailOn: false }, auth);
    expect(off.body.contact).toMatchObject({ phone: '+14155550123', smsOn: false, emailOn: false });
    const bad = await w.call('/notify/contact', { phone: '4155550123' }, auth);
    expect(bad.status).toBe(400);
    const gone = await w.call('/notify/contact', { phone: null }, auth);
    expect(gone.body.contact).toMatchObject({ phone: null, smsOn: false });
    expect(checkPhone('+44 20 7946 0958', 'GB')).toEqual({ ok: true, e164: '+442079460958', country: 'GB' });
    expect(checkPhone('+0123', 'US').ok).toBe(false);
  });
});

describe('orbit-notify: "Orbit is ready", once', () => {
  it('the sweep is the cron only', async () => {
    const w = world();
    expect((await w.call('/notify/sweep', {})).status).toBe(401);
    expect((await w.call('/notify/sweep', {}, { 'x-orbit-cron': 'wrong' })).status).toBe(401);
    expect((await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON })).status).toBe(200);
  });

  it('waits while anything is still coming in, then emails and texts once, and never again', async () => {
    const w = world({
      RESEND_API_KEY: 're_placeholder',
      TWILIO_ACCOUNT_SID: 'AC_placeholder',
      TWILIO_AUTH_TOKEN: 'token_placeholder',
      TWILIO_FROM: '+15005550006',
      // who the note is from: a person, with replies going to their inbox
      RESEND_FROM: 'Sam Rivera <sam@tryorbit.today>',
      RESEND_REPLY_TO: 'sam@founder.example',
      NOTIFY_SIGN_NAME: 'Sam',
    });
    const u = await signedInUser(t, { firstName: 'Lena' });
    await w.call(
      '/notify/contact',
      { phone: '+14155550199', country: 'US' },
      { authorization: `Bearer ${u.token}` },
    );
    const mine = () =>
      w.net.calls.filter(
        (c) => JSON.stringify(c.body).includes(u.email) || JSON.stringify(c.body).includes('4155550199'),
      );
    // everything read but setup not finished (still on the LinkedIn or Phone step): nothing goes out
    await importAt(u.userId, { gmail: 'done', linkedin: 'done', jobs: 0, midSetup: true });
    await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    expect(mine()).toHaveLength(0);
    // still reading: nothing goes out
    await importAt(u.userId, { gmail: 'deep', linkedin: 'done', jobs: 0 });
    await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    expect(mine()).toHaveLength(0);
    // everything in, but the first scores are still queued: the note waits for them
    await importAt(u.userId, { gmail: 'complete', jobs: 2 });
    await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    expect(mine()).toHaveLength(0);
    // done: one email and one text
    await importAt(u.userId, { jobs: 0 });
    const r = await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    expect(r.body.told).toBeGreaterThanOrEqual(1);
    const sent = mine();
    expect(sent.map((c) => new URL(c.url).hostname).sort()).toEqual(['api.resend.com', 'api.twilio.com']);
    const email = sent.find((c) => c.url.includes('resend'))!.body as Record<string, any>;
    // a note from a person: their name on it, replies to their inbox, the typed note as the plain part and the same
    // words in Orbit's layout as the HTML part
    expect(email).toMatchObject({
      to: [u.email],
      subject: 'Lena, your Orbit is ready',
      from: 'Sam Rivera <sam@tryorbit.today>',
      reply_to: 'sam@founder.example',
    });
    expect(email.html).toMatch(/^<!doctype html>/);
    expect(email.html).toContain('Lena, your Orbit is ready');
    expect(email.html).toContain('Sam here. I&#39;m building Orbit');
    expect(email.html).toContain('href="https://tryorbit.today"');
    expect(email.text).toMatch(/^Hey Lena,\n\nSam here\. I'm building Orbit/);
    expect(email.text).toContain('just reply to this email. It comes straight to me.');
    expect(email.text).toMatch(/\n\nSam\n\nP\.S\./);
    expect(email.text).not.toMatch(/[—–!]/);
    const sms = sent.find((c) => c.url.includes('twilio'))!;
    expect(String(sms.body)).toContain('To=%2B14155550199');
    // the status says so, and later sweeps send nothing more
    const s = await w.call('/notify/status', {}, { authorization: `Bearer ${u.token}` });
    expect(s.body.readiness.state).toBe('ready');
    expect(s.body.notifiedAt).toBe(NOW.toISOString());
    await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    expect(mine()).toHaveLength(2);
  });

  it('with nothing set up to send with, notes it as told without sending; a provider failure is tried again', async () => {
    const quiet = world();
    const u = await signedInUser(t);
    await importAt(u.userId, { gmail: 'complete', linkedin: null, jobs: 0 });
    await t.db
      .sql`delete from orbit.integration_accounts where user_id = ${u.userId}::uuid and provider = 'linkedin'`;
    await quiet.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    const [row] = await t.db.sql<{ notified_at: Date | null; notified_via: string[] }>`
      select notified_at, notified_via from orbit.user_notify where user_id = ${u.userId}::uuid`;
    expect(row?.notified_at).not.toBeNull();
    expect(row?.notified_via).toEqual([]);

    // Resend refusing: not marked told, so the next sweep tries again
    const v = await signedInUser(t);
    await importAt(v.userId, { gmail: 'complete', jobs: 0 });
    const failing = world({ RESEND_API_KEY: 're_placeholder' });
    failing.net.use((c) => (c.url.startsWith('https://api.resend.com/') ? jsonRes(500, {}) : undefined));
    await failing.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    const [after] = await t.db.sql<{ notified_at: Date | null; last_error: string | null }>`
      select notified_at, last_error from orbit.user_notify where user_id = ${v.userId}::uuid`;
    expect(after?.notified_at).toBeNull();
    expect(after?.last_error).toBe('resend 500');
  });

  it('readiness reached long ago is not news: no late email', async () => {
    const w = world({ RESEND_API_KEY: 're_placeholder' });
    const u = await signedInUser(t);
    await importAt(u.userId, { gmail: 'complete', jobs: 0 });
    await t.db.sql`insert into orbit.user_notify (user_id, ready_at)
                   values (${u.userId}::uuid, ${new Date(NOW.getTime() - (LATE_HOURS + 1) * 3_600_000)})`;
    await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
    expect(w.net.calls.filter((c) => JSON.stringify(c.body).includes(u.email))).toHaveLength(0);
  });

  it('the words: a short note someone typed, what was read, the link, no em dashes or exclamation marks', () => {
    const ana = { firstName: 'Ana', people: 1240, messages: 18_400, appUrl: 'https://tryorbit.today' };
    // from a person whose inbox a reply reaches
    const m = readyEmail(ana, { name: 'Sam', replies: true });
    expect(m.subject).toBe('Ana, your Orbit is ready');
    expect(m.text).toBe(
      [
        'Hey Ana,',
        "Sam here. I'm building Orbit, and yours just finished setting up: 1,240 people and 18,400 messages are in and your network is mapped. Your first suggestions of who to reach out to are waiting.",
        'https://tryorbit.today',
        'If anything looks off or confusing, just reply to this email. It comes straight to me.',
        'Sam',
        'P.S. This is the one note you get about setup.',
      ].join('\n\n'),
    );
    // the HTML part says the same in Orbit's layout: the counts as numbers, one button to the app, the sign-off
    expect(m.html).toContain('>1,240</p>');
    expect(m.html).toContain('>18,400</p>');
    expect(m.html).toContain('>Open Orbit</span>');
    expect(m.html).toContain('just reply to this email. It comes straight to me.');
    expect(m.html).toContain('>Sam</p>');
    expect(m.html).toContain('This is the one note you get about setup.');
    // a name with markup in it stays text in both parts
    const odd = readyEmail({ ...ana, firstName: '<b>Ana</b>' }, { name: 'Sam & "Co"' });
    expect(odd.html).not.toContain('<b>Ana</b>');
    expect(odd.html).toContain('&lt;b&gt;Ana&lt;/b&gt;, your Orbit is ready');
    expect(odd.html).toContain('Sam &amp; &quot;Co&quot; here.');
    expect(odd.text).toContain('Hey <b>Ana</b>,');
    // nobody's name set and no inbox for replies: signed Orbit, and it never invites a reply that would bounce
    const plain = readyEmail({ firstName: null, people: 0, messages: 0, appUrl: 'https://x' });
    expect(plain.subject).toBe('Your Orbit is ready');
    expect(plain.text).toMatch(/^Hey,\n\nYour Orbit just finished setting up: your accounts are read/);
    expect(plain.text).not.toContain('reply');
    expect(plain.text).toContain('\n\nOrbit\n\n');
    // a name with no inbox behind it still never says "it comes straight to me"
    expect(readyEmail(ana, { name: 'Sam' }).text).not.toContain('reply');
    expect(readyEmail(ana, { name: 'Sam' }).html).not.toContain('reply');
    expect(plain.html).not.toContain('reply');
    // nothing was counted: no empty numbers, the sentence says what was read instead
    expect(plain.html).toContain('your accounts are read and your network is mapped');
    expect(plain.html).not.toContain('>people</p>');
    const sms = readySms({ firstName: 'Ana', appUrl: 'https://tryorbit.today' }, { name: 'Sam' });
    expect(sms).toBe(
      "Hey Ana, it's Sam from Orbit. Your network is in and your first suggestions are waiting: https://tryorbit.today",
    );
    expect(readySms({ firstName: null, appUrl: 'https://x' })).toBe(
      'Your network is in and your first suggestions are waiting: https://x',
    );
    expect(sms.length).toBeLessThanOrEqual(160);
    expect(`${m.text}${plain.text}${sms}`).not.toMatch(/[—–!]/);
  });
});

describe('orbit-notify: the sweep backs off an import that is not moving (audit S4)', () => {
  const MIN = 60_000;
  const at = (m: number) => new Date(NOW.getTime() + m * MIN);
  const mark = async (userId: string) =>
    (
      await t.db.sql<{ check_since: Date | null; next_check_at: Date | null }>`
        select check_since, next_check_at from orbit.user_notify where user_id = ${userId}::uuid`
    )[0];

  it('looks at a stalled student 2, 4, 8 ... minutes apart, at most hourly, and every sweep again once it moves', async () => {
    const w = world();
    const u = await signedInUser(t);
    // the 2026-12-08 case: the older mail stopped part way, nothing queued
    await importAt(u.userId, { gmail: 'deep', linkedin: 'done', jobs: 0 });
    const sweep = async (m: number) => {
      w.setNow(at(m));
      await w.call('/notify/sweep', {}, { 'x-orbit-cron': CRON });
      return mark(u.userId);
    };
    // first look: noted, due again on the next sweep
    expect(await sweep(0)).toMatchObject({ check_since: NOW, next_check_at: null });
    // the same 2 minutes later: backed off
    expect((await sweep(2))?.next_check_at).toEqual(at(4));
    // not due yet: not looked at (the mark is unchanged)
    expect((await sweep(3))?.next_check_at).toEqual(at(4));
    expect((await sweep(4))?.next_check_at).toEqual(at(8));
    expect((await sweep(8))?.next_check_at).toEqual(at(16));
    // hours later it is looked at once an hour
    expect((await sweep(300))?.next_check_at).toEqual(at(300 + CHECK_MAX_MS / MIN));
    // the import moves (a job queued for it): due on every sweep again
    await importAt(u.userId, { jobs: 1 });
    expect(await sweep(360)).toMatchObject({ check_since: at(360), next_check_at: null });
    // the cron's own check reads the same marks and runs (it calls out only with the functions URL saved)
    await t.db.sql`select orbit.cron_call_notify()`;
  });
});

describe('orbit-notify: what counts as the import still working', () => {
  it('a send scheduled for later, or one due in an hour, never keeps Orbit from being ready', async () => {
    const w = world();
    const u = await signedInUser(t);
    await importAt(u.userId, { gmail: 'complete', jobs: 0 });
    await t.db.sql`select pgmq.send('orbit_send', ${{ kind: 'send.draft', userId: u.userId }}::jsonb, 0)`;
    await t.db
      .sql`select pgmq.send('orbit_cadence', ${{ kind: 'cadence.user', userId: u.userId }}::jsonb, 0)`;
    await t.db
      .sql`select pgmq.send('orbit_sync', ${{ kind: 'sync.gmail.incremental', userId: u.userId }}::jsonb, 3600)`;
    const s = await w.call('/notify/status', {}, { authorization: `Bearer ${u.token}` });
    expect(s.body.readiness.state).toBe('ready');
    // a read due now, once every source is in, is upkeep (new mail): Orbit stays ready, never "still finishing" again
    await t.db
      .sql`select pgmq.send('orbit_classify', ${{ kind: 'classify.message', userId: u.userId }}::jsonb, 0)`;
    const busy = await w.call('/notify/status', {}, { authorization: `Bearer ${u.token}` });
    expect(busy.body.readiness.state).toBe('ready');
    expect(busy.body.readiness.steps.at(-1)).toMatchObject({ key: 'network', state: 'done' });
  });
});
