import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mailIfAway } from '../../functions/_shared/replies/cards.ts';
import type { Services } from '../../functions/_shared/services.ts';
import { stopToken } from '../../functions/orbit-notify/friendsEmail.ts';
import { makeNotifyHandler } from '../../functions/orbit-notify/notify.ts';
import { addPerson, addThread, fakeNet, jsonRes, SECRET, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/** The emails Orbit writes itself, end to end: a student's rows in, the hourly run, the email out. */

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
const DAY = 24 * HOUR;
// 5:08pm on a Thursday in New York
const NOW = new Date('2027-01-14T22:08:00Z');
const ago = (h: number, from = NOW) => new Date(from.getTime() - h * HOUR);

function world(o: { keys?: Record<string, string>; mail?: number; now?: Date; ownerId?: string } = {}) {
  let status = o.mail ?? 200;
  let clock = o.now ?? NOW;
  const net = fakeNet((c) =>
    c.url.startsWith('https://api.resend.com/')
      ? jsonRes(status, { id: 'em_1' })
      : // the run hands each student to a call of its own
        c.url.startsWith(SELF)
        ? handler(new Request(c.url, { method: 'POST', headers: { 'x-orbit-cron': CRON } }))
        : undefined,
  );
  const keys: Record<string, string> = o.keys ?? { RESEND_API_KEY: 'k', ORBIT_EMAILS: 'on' };
  const handler = makeNotifyHandler({
    db: t.db,
    origins: (x) => x === APP,
    sessionSecret: SECRET,
    cronSecret: CRON,
    ownerId: o.ownerId,
    secret: async (name) => keys[name],
    appUrl: APP,
    selfUrl: SELF,
    fetch: net.fetch,
    now: () => clock,
  });
  const post = async (path: string, headers: Record<string, string> = {}) => {
    const r = await handler(new Request(`${SELF}${path}`, { method: 'POST', headers }));
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const mails = () =>
    net.calls
      .filter((c) => c.url.startsWith('https://api.resend.com/'))
      .map((c) => c.body as Record<string, any>);
  return {
    post,
    mails,
    handed: () => net.calls.filter((c) => c.url.startsWith(SELF)).map((c) => c.url),
    run: () => post('/notify/emails', { 'x-orbit-cron': CRON }),
    dry: async () => (await post('/notify/emails?dry=1', { 'x-orbit-cron': CRON })).body.results,
    at: (d: Date) => (clock = d),
    mailAnswers: (s: number) => (status = s),
    subject: async () => {
      await post('/notify/emails', { 'x-orbit-cron': CRON });
      return mails().at(-1)?.subject;
    },
  };
}

// everyone from an earlier test is out of the way
beforeEach(async () => {
  await t.db.sql`update orbit.users set deleted_at = now() where deleted_at is null`;
});

/** Someone who joined a month ago and last had Orbit open two days ago. */
async function student(
  o: {
    joined?: Date;
    seen?: Date;
    settings?: Record<string, unknown>;
    firstName?: string;
    member?: boolean;
  } = {},
) {
  const u = await signedInUser(t, { settings: o.settings, firstName: o.firstName });
  await t.db.sql`update orbit.users set created_at = ${o.joined ?? ago(30 * 24)}::timestamptz,
                        onboarding = '{"completed_at":"2026-12-15T00:00:00Z"}'::jsonb where id = ${u.userId}::uuid`;
  await t.db.sql`update orbit.sessions set last_used_at = ${o.seen ?? ago(48)}::timestamptz,
                        created_at = ${ago(29 * 24)}::timestamptz where user_id = ${u.userId}::uuid`;
  return u;
}
const person = (u: { userId: string }, name: string, o: Record<string, unknown> = {}) =>
  addPerson(t, u.userId, { name, ...o });
async function draft(userId: string, personId: string, kind: string, at = ago(20)) {
  const [r] = await t.db.sql<{ id: string }>`
    insert into orbit.drafts (user_id, person_id, channel, kind, body, status, created_at)
    values (${userId}::uuid, ${personId}::uuid, 'gmail', ${kind}, 'hi', 'draft', ${at}::timestamptz) returning id`;
  return r!.id;
}
async function call(userId: string, personId: string, start: Date, minutes = 30) {
  await t.db.sql`
    insert into orbit.calendar_events (user_id, external_id, start_at, end_at, status, attendee_person_ids, attendee_count)
    values (${userId}::uuid, ${`e-${Math.random()}`}, ${start}::timestamptz,
            ${new Date(start.getTime() + minutes * 60_000)}::timestamptz, 'confirmed', ${[personId]}::uuid[], 2)`;
}
async function question(userId: string, personId: string, at: Date) {
  await t.db.sql`
    insert into orbit.suggestions (user_id, kind, person_id, priority_score, reason_text, status, dedupe_key, expires_at, created_at)
    values (${userId}::uuid, 'needs_you', ${personId}::uuid, 0.8, 'x', 'pending', ${`q-${Math.random()}`}, ${new Date(at.getTime() + 14 * DAY)}::timestamptz, ${at}::timestamptz)`;
}
async function friends(a: string, b: string, accepted: Date) {
  const [r] = await t.db.sql<{ id: string }>`
    insert into orbit.friendships (a, b, status, requested_by, accepted_at)
    values (least(${a}::uuid, ${b}::uuid), greatest(${a}::uuid, ${b}::uuid), 'active', ${a}::uuid, ${accepted}::timestamptz)
    returning id`;
  return r!.id;
}

describe('each email', () => {
  it('a first note: who, what they share, and both ways to stop', async () => {
    const u = await student();
    const theo = await person(u, 'Theo Park', { org: 'Figma' });
    await t.db.sql`update orbit.people set is_alumni = true where id = ${theo}::uuid`;
    await draft(u.userId, theo, 'outreach');
    const w = world();
    expect((await w.run()).body).toMatchObject({ on: 'on', looked: 1, sent: 1 });
    const [m] = w.mails();
    expect(m!.to).toEqual([u.email]);
    expect(m!.subject).toBe('Say hi to Theo');
    expect(m!.html).toContain('Theo went to your school too and works at Figma. Your note is written.');
    expect(m!.html).toContain(`href="${APP}/people/${theo}"`);
    expect(m!.html).toContain('/email/base/first.gif');
    const token = await stopToken(SECRET, u.userId, 'emails');
    expect(m!.html).toContain(`${APP}/email/stop?t=${token}`);
    expect(m!.headers['List-Unsubscribe']).toBe(`<${SELF}/notify/stop?t=${token}>`);
    // written in a call of its own, for this one student, and only for the cron
    expect(w.handed()).toEqual([`${SELF}/notify/emails?for=${u.userId}`]);
    expect((await w.post(`/notify/emails?for=${u.userId}`)).status).toBe(401);
    expect((await w.post('/notify/emails?for=x', { 'x-orbit-cron': CRON })).status).toBe(400);
    // the same hour again, and the next day: nothing more
    await w.run();
    w.at(new Date(NOW.getTime() + DAY));
    await w.run();
    expect(w.mails()).toHaveLength(1);
  });

  it('a note already sent, or a person hidden since, is not written about', async () => {
    const u = await student();
    const a = await person(u, 'Ana Ruiz');
    await draft(u.userId, a, 'outreach');
    await t.db.sql`insert into orbit.drafts (user_id, person_id, channel, kind, body, status, sent_at)
                   values (${u.userId}::uuid, ${a}::uuid, 'linkedin', 'outreach', 'hi', 'sent', ${ago(3)}::timestamptz)`;
    const b = await person(u, 'Bo Lin');
    await draft(u.userId, b, 'outreach');
    await t.db.sql`update orbit.people set hidden_at = now() where id = ${b}::uuid`;
    expect(await world().dry()).toMatchObject([{ why: 'nothing' }]);
  });

  it('follow-ups are one email, and none of them is brought up again', async () => {
    const u = await student();
    for (const n of ['Mia Chen', 'Leo Katz', 'Ada Obi']) await draft(u.userId, await person(u, n), 'bump');
    const w = world();
    expect(await w.subject()).toBe('Three people haven’t answered');
    const [row] = await t.db.sql<{ item_ids: string[] }>`
      select item_ids from orbit.emails_sent where user_id = ${u.userId}::uuid`;
    expect(row!.item_ids).toHaveLength(3);
  });

  it('someone they used to talk to', async () => {
    const u = await student();
    const jo = await person(u, 'Jonah Reed', { score: 70 });
    await addThread(t, u.userId, jo, [{ direction: 'in', at: ago(150 * 24).toISOString(), body: 'hey' }]);
    await t.db
      .sql`update orbit.tie_scores set last_contact_at = ${ago(150 * 24)}::timestamptz where person_id = ${jo}::uuid`;
    await draft(u.userId, jo, 'nurture');
    const w = world();
    expect(await w.subject()).toBe('You and Jonah used to talk');
    expect(w.mails()[0]!.text).toContain('It’s been five months. A quick hello is written.');
  });

  it('a call tomorrow, from six the evening before, in their own time', async () => {
    const u = await student();
    const priya = await person(u, 'Priya Shah');
    await call(u.userId, priya, new Date('2027-01-15T19:30:00Z'));
    const w = world();
    await w.run();
    expect(w.mails()).toHaveLength(0);
    w.at(new Date('2027-01-14T23:08:00Z'));
    expect(await w.subject()).toBe('You’re talking to Priya tomorrow');
    expect(w.mails()[0]!.text).toContain('2:30 PM, 30 minutes.');
    expect(w.mails()[0]!.html).toContain('/email/base/tomorrow-5.gif');
  });

  it('a thank-you after a call, unless they wrote or see each other every week', async () => {
    const u = await student();
    const ben = await person(u, 'Ben Ito');
    await call(u.userId, ben, ago(5));
    const w = world();
    expect(await w.subject()).toBe('Thank Ben while it’s fresh');
    expect(w.mails()[0]!.text).toContain('You talked today. Orbit can write the note.');

    const v = await student();
    const kai = await person(v, 'Kai Moss');
    for (const d of [0, 7, 14, 21]) await call(v.userId, kai, ago(5 + d * 24));
    const cy = await person(v, 'Cy Dunn');
    await call(v.userId, cy, ago(6));
    await addThread(t, v.userId, cy, [{ direction: 'out', at: ago(4).toISOString(), body: 'thanks' }]);
    await w.run();
    expect(w.mails()).toHaveLength(1);
  });

  it('questions and a friend’s request are one email that names people and no words', async () => {
    const u = await student({ firstName: 'Ira' });
    const f = await student({ firstName: 'Noor', settings: { emails: 'none' } });
    const priya = await person(u, 'Priya Shah');
    const sam = await person(u, 'Olu Bello');
    await question(u.userId, priya, ago(30));
    const fid = await friends(f.userId, u.userId, ago(500));
    await t.db.sql`
      insert into orbit.friend_intro_asks (friendship_id, asker_user_id, friend_user_id, target_person_id, note, status, created_at)
      values (${fid}::uuid, ${f.userId}::uuid, ${u.userId}::uuid, ${sam}::uuid, 'a private note', 'asked', ${ago(10)}::timestamptz)`;
    const w = world();
    expect(await w.subject()).toBe('Two people are waiting for you');
    expect(w.mails()[0]!.text).toContain('Priya wrote back. Noor wants to meet Olu.');
    expect(JSON.stringify(w.mails())).not.toContain('private');
  });

  it('a friend’s request alone, and Gmail that needs signing in', async () => {
    const u = await student();
    const f = await student({ firstName: 'Noor', settings: { emails: 'none' } });
    const sam = await person(u, 'Olu Bello');
    const fid = await friends(f.userId, u.userId, ago(500));
    await t.db.sql`
      insert into orbit.friend_intro_asks (friendship_id, asker_user_id, friend_user_id, target_person_id, note, status, created_at)
      values (${fid}::uuid, ${f.userId}::uuid, ${u.userId}::uuid, ${sam}::uuid, 'n', 'asked', ${ago(10)}::timestamptz)`;
    const w = world();
    // two requests from one friend are one friend waiting, said once
    const two = await person(u, 'Ivy Cole');
    await t.db.sql`
      insert into orbit.friend_intro_asks (friendship_id, asker_user_id, friend_user_id, target_person_id, note, status, created_at)
      values (${fid}::uuid, ${f.userId}::uuid, ${u.userId}::uuid, ${two}::uuid, 'n', 'asked', ${ago(9)}::timestamptz)`;
    expect(await w.subject()).toBe('Can you help Noor?');
    expect(w.mails()[0]!.text).toContain('Noor wants to meet Olu and Ivy. You know them.');
    w.at(new Date(NOW.getTime() + 2 * DAY));
    await w.run();
    expect(w.mails()).toHaveLength(1);
    w.at(NOW);

    await t.db.sql`update orbit.users set deleted_at = now() where id = ${u.userId}::uuid`;
    const v = await student();
    await t.db
      .sql`update orbit.integration_accounts set status = 'needs_reauth', last_synced_at = ${ago(20)}::timestamptz
                    where user_id = ${v.userId}::uuid and provider = 'google'`;
    expect(await w.subject()).toBe('Orbit can’t see your Gmail');
    w.at(new Date(NOW.getTime() + DAY));
    await w.run();
    expect(w.mails()).toHaveLength(2);
  });

  it('a friend who said yes: only what that friend shares', async () => {
    const u = await student();
    const f = await student({ firstName: 'Noor', settings: { emails: 'none' } });
    const fid = await friends(u.userId, f.userId, ago(20));
    const share = async (mode: string) => {
      await t.db.sql`delete from orbit.friend_share_settings where friendship_id = ${fid}::uuid`;
      await t.db.sql`insert into orbit.friend_share_settings (friendship_id, owner_user_id, mode)
                     values (${fid}::uuid, ${f.userId}::uuid, ${mode})`;
    };
    for (const [n, c] of [
      ['Ann Bo', 'Stripe'],
      ['Cal Dee', 'Stripe'],
      ['Eve Fox', 'Notion'],
    ] as const) {
      const id = await person(f, n, { org: c });
      await t.db
        .sql`insert into orbit.friend_shares (owner_user_id, person_id, display_name, company, linkedin_slug, closeness)
                     values (${f.userId}::uuid, ${id}::uuid, ${n}, ${c}, ${n.toLowerCase().replace(' ', '-')}, 2)
                     on conflict do nothing`;
    }
    await share('none');
    const w = world();
    expect(await w.dry()).toMatchObject([{ why: 'nothing' }]);
    await share('all');
    expect(await w.subject()).toBe('Noor is in');
    expect(w.mails()[0]!.text).toContain('Noor knows 2 people at Stripe. You can ask for an intro.');
    expect(w.mails()[0]!.html).toContain('/email/base/joined-2.gif');
  });

  it('gone quiet: three people at one real company, not a school', async () => {
    const u = await student({ seen: ago(6 * 24) });
    for (const [n, org] of [
      ['Ann Bo', 'Stripe'],
      ['Cal Dee', 'Stripe'],
      ['Eve Fox', 'Stripe'],
      ['Gus Hale', 'UC Berkeley'],
      ['Ida Jett', 'UC Berkeley'],
      ['Kit Lowe', 'UC Berkeley'],
      ['Moe Nash', 'UC Berkeley'],
    ] as const) {
      const id = await person(u, n, { org });
      await t.db
        .sql`update orbit.people set photo_url = 'https://media.licdn.com/x.jpg' where id = ${id}::uuid`;
    }
    for (const n of ['Stripe', 'UC Berkeley'])
      await t.db.sql`insert into orbit_private.linkedin_companies (key, name, logo_url, status)
                     values (${n.toLowerCase()}, ${n}, 'https://media.licdn.com/l.png', 'found') on conflict do nothing`;
    const w = world();
    expect(await w.subject()).toBe('You know three people at Stripe');
    expect(w.mails()[0]!.text).toContain('One hello is enough to start.');
  });
});

describe('their score', () => {
  /** A first message a day, each to someone new, for the days given (0 is today). */
  async function wrote(u: { userId: string }, days: number[], hour = 15) {
    for (const d of days) {
      const id = await person(u, `Pal${d} Doe`);
      const at = new Date(NOW.getTime() - d * DAY);
      at.setUTCHours(hour, 0, 0, 0);
      await addThread(t, u.userId, id, [
        { direction: 'out', at: at.toISOString(), body: 'hi' },
        {
          direction: 'in',
          at: new Date(at.getTime() + HOUR).toISOString(),
          body: 'hey',
          replyClass: 'interested',
        },
      ]);
    }
  }

  it('five days in a row, with who each day was and who is next', async () => {
    const u = await student({ seen: ago(20) });
    await wrote(u, [1, 2, 3, 4, 5, 6]);
    const next = await person(u, 'Theo Park');
    await draft(u.userId, next, 'outreach', ago(5 * 24));
    const w = world();
    const subject = await w.subject();
    expect(subject).toBe('6 days in a row');
    expect(w.mails()[0]!.text).toContain('Write to Theo today and it’s 7.');
    // Thursday
    expect(w.mails()[0]!.html).toContain('/email/base/streak-4.gif');
  });

  it('the week, on Sunday: the number with no comma and what moved it', async () => {
    const u = await student({ seen: ago(20, new Date('2027-01-17T22:08:00Z')) });
    await wrote(u, [0, 1, 2]);
    const w = world({ now: new Date('2027-01-17T22:08:00Z') });
    await w.run();
    const [m] = w.mails();
    expect(m!.subject).toMatch(/^Your ELO is up \d+ this week$/);
    expect(m!.html).toMatch(/<h1 class="o-num"[^>]*>\d{3,4}<\/h1>/);
    expect(m!.text).toContain('3 messages and 3 replies.');
    expect(m!.html).toContain('/email/base/recap-3.gif');
  });

  it('a late message counts for the student’s day, not the server’s', async () => {
    const u = await student({ seen: ago(20) });
    // 11pm in New York is the next day in UTC
    await wrote(u, [0, 1, 2, 3, 4, 5], 4);
    const next = await person(u, 'Theo Park');
    await draft(u.userId, next, 'outreach', ago(5 * 24));
    const w = world();
    // six evenings, the last one yesterday's
    expect(await w.subject()).toBe('6 days in a row');
  });
});

describe('when it holds back', () => {
  const ready = async (o: Parameters<typeof student>[0] = {}) => {
    const u = await student(o);
    await draft(u.userId, await person(u, 'Theo Park'), 'outreach');
    return u;
  };

  it('two runs at once send one, and one that fails is tried again', async () => {
    await ready();
    const w = world({ mail: 500 });
    expect((await w.run()).body).toMatchObject({ sent: 0 });
    w.mailAnswers(200);
    await Promise.all([w.run(), w.run()]);
    expect(w.mails()).toHaveLength(2);
  });

  it('is off until it is switched on, the owner alone when it says owner, and the cron only', async () => {
    await ready();
    const mine = await ready();
    const off = world({ keys: { RESEND_API_KEY: 'k' } });
    expect((await off.run()).body).toMatchObject({ on: 'off', sent: 0 });
    expect((await off.post('/notify/emails')).status).toBe(401);
    const w = world({ keys: { RESEND_API_KEY: 'k', ORBIT_EMAILS: 'owner' }, ownerId: mine.userId });
    await w.run();
    expect(w.mails().map((m) => m.to[0])).toEqual([mine.email]);
  });

  it.each([
    ['Orbit is open', { seen: ago(2) }],
    ['they chose never', { settings: { emails: 'none' } }],
    ['they chose only people', { settings: { emails: 'people' } }],
    ['Orbit is paused', { settings: { quiet_until: '2027-02-01T00:00:00Z' } }],
  ])('nothing when %s', async (_, o) => {
    await ready(o as Parameters<typeof student>[0]);
    const w = world();
    await w.run();
    expect(w.mails()).toHaveLength(0);
  });

  it('nothing on a day another email went, and Unsubscribe turns every one off', async () => {
    const u = await ready();
    await t.db.sql`insert into orbit.audit_log (user_id, actor, action, created_at)
                   values (${u.userId}::uuid, 'system', 'bounty.mailed', ${ago(5)}::timestamptz)`;
    const w = world();
    await w.run();
    expect(w.mails()).toHaveLength(0);
    const r = await w.post(`/notify/stop?t=${await stopToken(SECRET, u.userId, 'emails')}`);
    expect(r.body).toMatchObject({ ok: true, what: 'emails' });
    const [row] = await t.db.sql<{ e: string }>`
      select settings->>'emails' as e from orbit.users where id = ${u.userId}::uuid`;
    expect(row!.e).toBe('none');
    // the friends token still turns off only its own
    expect((await w.post(`/notify/stop?t=${await stopToken(SECRET, u.userId)}`)).body.what).toBe('friends');
  });

  it('a question on a day with an email waits for the next one, and never means never', async () => {
    const sent: unknown[] = [];
    const s = (db = t.db) =>
      ({
        db,
        env: {},
        fetch: fakeNet().fetch,
        mailer: {
          configured: true,
          send: async (m: unknown) => {
            sent.push(m);
            return { ok: true, id: 'x' };
          },
        },
      }) as unknown as Services;
    const u = await ready();
    const w = world();
    await w.run();
    const at = new Date(NOW.getTime() + 2 * HOUR);
    expect(await mailIfAway(s(), u.userId, { personFirstName: 'Priya', now: at })).toMatchObject({
      reason: 'mailed_already',
    });
    const never = await ready({ settings: { emails: 'none' } });
    expect(await mailIfAway(s(), never.userId, { personFirstName: 'Priya', now: NOW })).toMatchObject({
      reason: 'off',
    });
    const free = await ready();
    expect(await mailIfAway(s(), free.userId, { personFirstName: 'Priya', now: NOW })).toMatchObject({
      sent: true,
    });
    expect(sent).toHaveLength(1);
  });
});
