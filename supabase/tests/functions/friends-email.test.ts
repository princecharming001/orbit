import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bringFriendsEmail, hourIn, stopToken } from '../../functions/orbit-notify/friendsEmail.ts';
import { makeNotifyHandler } from '../../functions/orbit-notify/notify.ts';
import { addPerson, addThread, fakeNet, jsonRes, SECRET, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
}, 120_000);
afterAll(async () => {
  await t?.pg.close();
});

const CRON = 'cron-secret-placeholder-0123456789';
const APP = 'https://tryorbit.today';
const SELF = 'https://ref.supabase.co/functions/v1/orbit-notify';
const HOUR = 3_600_000;
// 3pm in New York, four days after everyone here joined
const NOW = new Date('2027-01-14T20:00:00Z');
const ago = (h: number) => new Date(NOW.getTime() - h * HOUR);

function world(o: { keys?: Record<string, string>; mail?: number } = {}) {
  let status = o.mail ?? 200;
  const net = fakeNet((c) =>
    c.url.startsWith('https://api.resend.com/') ? jsonRes(status, { id: 'em_1' }) : undefined,
  );
  const keys: Record<string, string> = o.keys ?? { RESEND_API_KEY: 'k', FRIENDS_EMAIL: 'on' };
  const handler = makeNotifyHandler({
    db: t.db,
    origins: (x) => x === APP,
    sessionSecret: SECRET,
    cronSecret: CRON,
    secret: async (name) => keys[name],
    appUrl: APP,
    selfUrl: SELF,
    fetch: net.fetch,
    now: () => clock,
  });
  let clock = NOW;
  const post = async (path: string, headers: Record<string, string> = {}) => {
    const r = await handler(new Request(`${SELF}${path}`, { method: 'POST', headers }));
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const mails = () => net.calls.filter((c) => c.url.startsWith('https://api.resend.com/'));
  return {
    keys,
    post,
    mails,
    run: () => post('/notify/friends', { 'x-orbit-cron': CRON }),
    at: (d: Date) => (clock = d),
    mailAnswers: (s: number) => (status = s),
  };
}

/** Someone who joined four days ago, last had Orbit open six hours ago, and nobody else in the first week. */
async function student(
  o: { joined?: Date; seen?: Date; timezone?: string; settings?: Record<string, unknown> } = {},
) {
  await t.db.sql`update orbit.users set created_at = '2026-01-01'`;
  const u = await signedInUser(t, { timezone: o.timezone, settings: o.settings });
  await t.db
    .sql`update orbit.users set created_at = ${o.joined ?? ago(96)}::timestamptz where id = ${u.userId}::uuid`;
  await t.db
    .sql`update orbit.sessions set last_used_at = ${o.seen ?? ago(6)}::timestamptz, created_at = ${ago(96)}::timestamptz
                  where user_id = ${u.userId}::uuid`;
  await t.db
    .sql`insert into orbit.memberships (user_id, status) values (${u.userId}::uuid, 'paid') on conflict do nothing`;
  await t.db.sql`insert into orbit.user_notify (user_id, ready_at, notified_at, notified_via)
                 values (${u.userId}::uuid, ${ago(95)}::timestamptz, ${ago(95)}::timestamptz, ${['email']}::text[])`;
  return u;
}
async function wrote(
  userId: string,
  personId: string,
  at: Date,
  reply?: { at: Date; cls: string; thread?: string },
) {
  await t.db.sql`
    insert into orbit.drafts (user_id, person_id, channel, kind, body, status, sent_at, replied_at, reply_class, thread_external_id)
    values (${userId}::uuid, ${personId}::uuid, 'gmail', 'cold_outreach', 'hi', 'sent', ${at}::timestamptz,
            ${reply?.at ?? null}::timestamptz, ${reply?.cls ?? null}, ${reply?.thread ?? null})`;
}
async function booked(userId: string, personId: string, seenAt: Date, startAt: Date, attendees = 2) {
  await t.db.sql`
    insert into orbit.calendar_events (user_id, external_id, start_at, end_at, status, attendee_person_ids, attendee_count, created_at)
    values (${userId}::uuid, ${`e-${Math.random()}`}, ${startAt}::timestamptz, ${startAt}::timestamptz, 'confirmed',
            ${[personId]}::uuid[], ${attendees}::int, ${seenAt}::timestamptz)`;
}
/** A student with a chat booked five hours ago with someone they wrote to: the plain case. */
async function winner(o: Parameters<typeof student>[0] = {}) {
  const u = await student(o);
  const priya = await addPerson(t, u.userId, { name: 'Priya Shah', email: `p${Math.random()}@figma.com` });
  await wrote(u.userId, priya, ago(48));
  await booked(u.userId, priya, ago(5), ago(-72));
  return { ...u, priya };
}

describe('Bring your friends: who gets it', () => {
  it('goes once ever after a chat is booked, names who said yes, and carries both ways to stop it', async () => {
    const u = await winner();
    const w = world({
      keys: { RESEND_API_KEY: 'k', FRIENDS_EMAIL: 'on', RESEND_REPLY_TO: 'sam@founder.example' },
    });
    expect((await w.run()).body).toMatchObject({ on: true, looked: 1, sent: 1 });
    const m = w.mails()[0]!.body as Record<string, any>;
    expect(m.to).toEqual([u.email]);
    expect(m.reply_to).toBe('sam@founder.example');
    expect(m.subject).toBe('Priya said yes. Bring your friends');
    expect(m.html).toContain(`${APP}/email/bring-friends.gif`);
    expect(m.html).toContain(`href="${APP}/friends"`);
    const token = await stopToken(SECRET, u.userId);
    expect(m.html).toContain(`${APP}/email/stop?t=${token}`);
    expect(m.headers['List-Unsubscribe']).toBe(`<${SELF}/notify/stop?t=${token}>`);
    expect((await w.run()).body).toMatchObject({ looked: 0, sent: 0 });
    expect(w.mails()).toHaveLength(1);
  });

  it('two runs at once send one', async () => {
    await winner();
    const w = world();
    await Promise.all([w.run(), w.run()]);
    expect(w.mails()).toHaveLength(1);
  });

  it('is off until FRIENDS_EMAIL says on, and is the cron only', async () => {
    await winner();
    const w = world({ keys: { RESEND_API_KEY: 'k' } });
    expect((await w.run()).body).toMatchObject({ on: false, sent: 0 });
    expect((await w.post('/notify/friends')).status).toBe(401);
    expect(w.mails()).toHaveLength(0);
  });

  it('a send that fails is tried again, not counted as sent', async () => {
    await winner();
    const w = world({ mail: 500 });
    expect((await w.run()).body).toMatchObject({ sent: 0 });
    w.mailAnswers(200);
    expect((await w.run()).body).toMatchObject({ sent: 1 });
  });

  it('a good reply counts once the student has answered it, never while that person waits', async () => {
    const u = await student();
    const dan = await addPerson(t, u.userId, { name: 'Dan Okafor', email: 'dan@ramp.com' });
    const th = await addThread(t, u.userId, dan, [
      { direction: 'out', at: ago(40).toISOString(), body: 'hi' },
      { direction: 'in', at: ago(20).toISOString(), body: 'happy to talk', replyClass: 'interested' },
    ]);
    await wrote(u.userId, dan, ago(40), { at: ago(20), cls: 'interested', thread: th.externalId });
    const w = world();
    expect((await w.run()).body).toMatchObject({ sent: 0 });
    await t.db.sql`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at)
      values (${u.userId}::uuid, ${th.threadId}::uuid, 'gmail', ${`${th.externalId}-mine`}, 'out', ${ago(5)}::timestamptz)`;
    expect((await w.run()).body).toMatchObject({ sent: 1 });
    expect((w.mails()[0]!.body as any).subject).toBe('Dan wrote back. Bring your friends');
  });

  it('an intro the student asked for counts, a chat is named before it', async () => {
    const u = await student();
    const mei = await addPerson(t, u.userId, { name: 'Mei Lin', email: 'mei@notion.so' });
    await t.db.sql`
      insert into orbit.intro_requests (user_id, target_person_id, path, path_score, rank, status, asked_at, outcome_at)
      values (${u.userId}::uuid, ${mei}::uuid, '[]'::jsonb, 1, 1, 'intro_made', ${ago(50)}::timestamptz, ${ago(4)}::timestamptz)`;
    const w = world();
    await w.run();
    expect((w.mails()[0]!.body as any).subject).toBe('You got an intro to Mei. Bring your friends');

    const v = await winner();
    await t.db.sql`
      insert into orbit.intro_requests (user_id, target_person_id, path, path_score, rank, status, asked_at, outcome_at)
      values (${v.userId}::uuid, ${await addPerson(t, v.userId, { name: 'Lee Park', email: 'lee@x.com' })}::uuid,
              '[]'::jsonb, 1, 1, 'intro_made', ${ago(50)}::timestamptz, ${ago(3)}::timestamptz)`;
    const w2 = world();
    await w2.run();
    expect((w2.mails()[0]!.body as any).subject).toBe('Priya said yes. Bring your friends');
  });

  const quietly: [string, () => Promise<{ userId: string }>][] = [
    ['nothing good has happened', () => student()],
    ['the first week is over', () => winner({ joined: ago(24 * 7 + 1) })],
    ['Orbit was open two hours ago', () => winner({ seen: ago(2) })],
    ['it is night where they are', () => winner({ timezone: 'Asia/Tokyo' })],
    ['they turned it off', () => winner({ settings: { friends_emails: false } })],
    ['they paused Orbit', () => winner({ settings: { quiet_until: ago(-24).toISOString() } })],
    [
      'they are not a member',
      async () => {
        const u = await winner();
        await t.db.sql`delete from orbit.memberships where user_id = ${u.userId}::uuid`;
        return u;
      },
    ],
    [
      'they invited someone already',
      async () => {
        const u = await winner();
        await t.db.sql`insert into orbit.friend_invites (from_user_id, to_email, code, expires_at)
                       values (${u.userId}::uuid, 'a@b.edu', ${`c${Math.random()}`}, ${ago(-200)}::timestamptz)`;
        return u;
      },
    ],
    [
      'Orbit emailed them this morning',
      async () => {
        const u = await winner();
        await t.db.sql`insert into orbit.audit_log (user_id, actor, action, created_at)
                       values (${u.userId}::uuid, 'system', 'needs_you.mailed', ${ago(6)}::timestamptz)`;
        return u;
      },
    ],
    [
      'a reply needs them',
      async () => {
        const u = await winner();
        await t.db
          .sql`insert into orbit.suggestions (user_id, kind, reason_text, status, dedupe_key, priority_score, expires_at)
                       values (${u.userId}::uuid, 'needs_you', 'x', 'pending', 'needs_you:1', 0.7, ${ago(-200)}::timestamptz)`;
        return u;
      },
    ],
    [
      'the chat is with someone they never wrote to',
      async () => {
        const u = await student();
        const p = await addPerson(t, u.userId, { name: 'Old Friend', email: 'old@x.com' });
        await booked(u.userId, p, ago(5), ago(-24));
        return u;
      },
    ],
    [
      'the chat came in with the first import',
      async () => {
        const u = await student();
        const p = await addPerson(t, u.userId, { name: 'Ana Ruiz', email: 'ana@x.com' });
        await t.db
          .sql`update orbit.user_notify set ready_at = ${ago(4)}::timestamptz where user_id = ${u.userId}::uuid`;
        await wrote(u.userId, p, ago(8));
        await booked(u.userId, p, ago(5), ago(-24));
        return u;
      },
    ],
    [
      'it is a big meeting, not a chat',
      async () => {
        const u = await student();
        const p = await addPerson(t, u.userId, { name: 'Ana Ruiz', email: 'ana2@x.com' });
        await wrote(u.userId, p, ago(48));
        await booked(u.userId, p, ago(5), ago(-24), 30);
        return u;
      },
    ],
    [
      'the reply was a no',
      async () => {
        const u = await student();
        const p = await addPerson(t, u.userId, { name: 'Ana Ruiz', email: 'ana3@x.com' });
        await wrote(u.userId, p, ago(48), { at: ago(20), cls: 'decline' });
        await wrote(u.userId, p, ago(5));
        return u;
      },
    ],
    [
      'the win is three days old',
      async () => {
        const u = await student();
        const p = await addPerson(t, u.userId, { name: 'Ana Ruiz', email: 'ana4@x.com' });
        await wrote(u.userId, p, ago(80));
        await booked(u.userId, p, ago(72), ago(-24));
        return u;
      },
    ],
    [
      'the win is an hour old',
      async () => {
        const u = await student();
        const p = await addPerson(t, u.userId, { name: 'Ana Ruiz', email: 'ana5@x.com' });
        await wrote(u.userId, p, ago(80));
        await booked(u.userId, p, ago(1), ago(-24));
        return u;
      },
    ],
  ];
  it.each(quietly)('says nothing when %s', async (_why, make) => {
    await make();
    const w = world();
    expect((await w.run()).body).toMatchObject({ on: true, sent: 0 });
    expect(w.mails()).toHaveLength(0);
  });

  it('a link made by opening Friends is not an invite', async () => {
    const u = await winner();
    await t.db.sql`insert into orbit.friend_invites (from_user_id, code, expires_at)
                   values (${u.userId}::uuid, ${`c${Math.random()}`}, ${ago(-200)}::timestamptz)`;
    expect((await world().run()).body).toMatchObject({ sent: 1 });
  });
});

describe('Bring your friends: stopping it', () => {
  it('the link turns it off without a sign-in, keeps every other setting, and only its own', async () => {
    const u = await winner({ settings: { hide_marketers: false } });
    const w = world();
    const token = await stopToken(SECRET, u.userId);
    expect((await w.post(`/notify/stop?t=${token}`)).status).toBe(200);
    const [row] = await t.db.sql<{
      settings: unknown;
    }>`select settings from orbit.users where id = ${u.userId}::uuid`;
    expect(row!.settings).toEqual({ hide_marketers: false, friends_emails: false });
    expect((await w.run()).body).toMatchObject({ looked: 0 });
  });

  it('a changed or missing code does nothing', async () => {
    const [a, b] = [await winner(), await winner()];
    const w = world();
    const mixed = `${(await stopToken(SECRET, a.userId)).split('.')[0]}.${(await stopToken(SECRET, b.userId)).split('.')[1]}`;
    for (const x of [`?t=${mixed}`, '?t=junk', '?t=%%%', ''])
      expect((await w.post(`/notify/stop${x}`)).status).toBeGreaterThanOrEqual(400);
    const rows = await t.db.sql<{ s: unknown }>`
      select settings->'friends_emails' as s from orbit.users where id in (${a.userId}::uuid, ${b.userId}::uuid)`;
    expect(rows.map((r) => r.s)).toEqual([null, null]);
  });
});

describe('Bring your friends: the words', () => {
  it('escapes a name, says it plainly, and shows the postal address only when there is one', () => {
    const o = { appUrl: APP, stopUrl: `${APP}/email/stop?t=x` };
    const m = bringFriendsEmail({ ...o, win: { kind: 'reply', firstName: '<b>Al</b>' } });
    expect(m.html).not.toContain('<b>Al</b>');
    for (const kind of ['chat', 'intro', 'reply'] as const) {
      const x = bringFriendsEmail({ ...o, win: { kind, firstName: 'Priya' }, postal: '1 Main St' });
      expect(x.text).not.toMatch(/[—!]/);
      expect(x.html).toContain('1 Main St');
      expect(x.text).toContain('Unsubscribe: ');
    }
    expect(m.html).not.toContain('1 Main St');
  });

  it('knows the hour where they are, and falls back to Eastern', () => {
    expect(hourIn('America/Los_Angeles', NOW)).toBe(12);
    expect(hourIn('Not/AZone', NOW)).toBe(15);
    expect(hourIn(null, new Date('2027-01-14T05:10:00Z'))).toBe(0);
  });
});
