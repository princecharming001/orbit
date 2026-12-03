/**
 * What is not a person never becomes one on the server path. The owner's report: a debate tournament's notification
 * address ("National Parliamentary Debate Invitational" at npdical_1731807630@www.tabroom.com) was kept as two
 * people, and Orbit then asked whether the two were the same person.
 *
 *   - new mail: the Gmail ingest creates no person and no "same person?" question from such a sender, nor from the
 *     strangers on its To line, and stores nothing of it; a club the student wrote to is a person;
 *   - what is already stored: the sweep (ingest/notPeople.ts, run by the nightly score.user) hides them with the
 *     reason kept, closes the open question, deletes nothing, leaves everyone the student dealt with alone, and
 *     never sets aside again what the student brought back.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setAsideNonPeople } from '../../functions/_shared/ingest/notPeople.ts';
import { notAPerson, resolvePeople } from '../../functions/_shared/ingest/people.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import { addPerson, signedInUser } from '../helpers/agents.ts';
import { FakeGoogle, type MailSpec, virtualTime } from '../helpers/fakeApis.ts';
import { clearQueues, connectedUser, drain, fakeTokens } from '../helpers/ingest.ts';
import { ago, MAYA, NOW } from '../helpers/mailFixtures.ts';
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

const NPDI = 'National Parliamentary Debate Invitational';
const TAB_A = 'npdical_1731807630@www.tabroom.com';
const TAB_B = 'npdical_1731784118@www.tabroom.com';

function setup() {
  const time = virtualTime(NOW);
  const google = new FakeGoogle(time, 'maya@example.com');
  const handlers = defaultHandlers({
    google: fakeTokens(),
    fetch: google.fetch,
    clock: time.clock,
    sleep: time.sleep,
    random: () => 0,
  });
  return { time, google, handlers };
}

async function backfill(userId: string, mail: MailSpec[]) {
  const env = setup();
  env.google.add(...mail);
  await t.db.sql`select orbit.enqueue('orbit_sync', ${{
    kind: 'sync.gmail.backfill',
    userId,
    payload: { phase: 'recent' },
    dedupeKey: `gmail-backfill:${userId}:recent`,
  }}::jsonb, 0)`;
  await drain(t, env.handlers, env.time.now);
}

const people = async (u: string) =>
  (
    await t.db.sql<{ primary_email: string | null }>`
      select primary_email from orbit.people
       where user_id = ${u}::uuid and not is_self and merged_into is null and deleted_at is null
       order by primary_email`
  ).map((p) => p.primary_email);
const openQuestions = async (u: string) =>
  (
    await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.merge_suggestions where user_id = ${u}::uuid and status = 'open'`
  )[0]!.n;

describe('new mail', () => {
  let u: string;
  beforeAll(async () => {
    u = await connectedUser(t.db, { email: 'maya@example.com' });
    await backfill(u, [
      // the tournament's notices: two addresses, one name, strangers on the To line, no bulk headers
      {
        id: 'tab-1',
        threadId: 'tab-1',
        from: `${NPDI} <${TAB_A}>`,
        to: [MAYA, 'Jordan Reyes <jordan.reyes@lakesidehigh.org>'],
        subject: 'Pairings for round 3 are posted',
        body: 'Round 3 pairings are posted. Check Tabroom for your room and judge.',
        at: ago(5),
        labels: ['INBOX'],
      },
      {
        id: 'tab-2',
        threadId: 'tab-2',
        from: `${NPDI} <${TAB_B}>`,
        to: [MAYA],
        subject: 'Results are posted',
        body: 'Results for the invitational are posted on Tabroom.',
        at: ago(4),
        labels: ['INBOX'],
      },
      // a club the student wrote to, which answered: a person by the student's own action
      {
        id: 'club-1',
        threadId: 'club',
        from: MAYA,
        to: ['Lakeside Debate Society <lakesidedebate@gmail.com>'],
        subject: 'Joining this fall',
        body: 'Hi, I would like to join the team this fall. When are tryouts?',
        at: ago(3),
        labels: ['SENT'],
      },
      {
        id: 'club-2',
        threadId: 'club',
        from: 'Lakeside Debate Society <lakesidedebate@gmail.com>',
        to: [MAYA],
        subject: 'Re: Joining this fall',
        body: 'Tryouts are the first week of September. See you there.',
        at: ago(2),
        labels: ['INBOX'],
      },
      // a person
      {
        id: 'priya-1',
        threadId: 'priya',
        from: 'Priya Patel <priya.patel@figma.com>',
        to: [MAYA],
        subject: 'Coffee next week',
        body: 'Happy to chat next week. Does Tuesday work?',
        at: ago(1),
        labels: ['INBOX'],
      },
      // a recruiter writing from the shared inbox under their own name
      {
        id: 'rec-1',
        threadId: 'rec',
        from: 'Jane Doe <careers@stripe.com>',
        to: [MAYA],
        subject: 'Your application',
        body: 'Thanks for applying. I would like to set up a call this week.',
        at: ago(1, 2),
        labels: ['INBOX'],
      },
      // the same inbox under the team's name
      {
        id: 'rec-2',
        threadId: 'rec-team',
        from: 'Figma Careers <careers@figma.com>',
        to: [MAYA],
        subject: 'Open roles',
        body: 'New roles are open this month.',
        at: ago(1, 3),
        labels: ['INBOX'],
      },
    ]);
  });

  it('the tournament becomes no person, and neither do the strangers on its mail', async () => {
    const ps = await people(u);
    expect(ps).not.toContain(TAB_A);
    expect(ps).not.toContain(TAB_B);
    expect(ps).not.toContain('jordan.reyes@lakesidehigh.org');
    expect(ps).toEqual(['careers@stripe.com', 'lakesidedebate@gmail.com', 'priya.patel@figma.com']);
  });

  it('nothing asks whether the two are the same person, and none of its mail is kept', async () => {
    expect(await openQuestions(u)).toBe(0);
    const kept = await t.db.sql<{ external_id: string; is_automated: boolean }>`
      select external_id, is_automated from orbit.messages where user_id = ${u}::uuid order by external_id`;
    expect(kept.map((m) => m.external_id)).toEqual(['club-1', 'club-2', 'priya-1', 'rec-1']);
    // the club's answer is a person's mail: the student wrote to them
    expect(kept.every((m) => !m.is_automated)).toBe(true);
  });

  it('a second pass over the same senders still creates nothing', async () => {
    const r = await resolvePeople(
      t.db,
      u,
      [
        { key: 'a', email: TAB_A, name: NPDI, source: 'gmail' },
        { key: 'b', email: TAB_B, name: NPDI, source: 'gmail' },
        { key: 'c', email: TAB_A, source: 'calendar' },
      ],
      { now: new Date(NOW) },
    );
    expect(r.byKey.size).toBe(0);
    expect(await openQuestions(u)).toBe(0);
  });

  it('judges an address the way the browser does: the student’s own action wins, a shared inbox stays one', () => {
    expect(notAPerson(TAB_A, NPDI)).toBe(true);
    expect(notAPerson(TAB_A)).toBe(true);
    expect(notAPerson(TAB_A, NPDI, true)).toBe(false);
    expect(notAPerson('lakesidedebate@gmail.com', 'Lakeside Debate Society')).toBe(true);
    expect(notAPerson('lakesidedebate@gmail.com', 'Lakeside Debate Society', true)).toBe(false);
    expect(notAPerson('careers@figma.com', 'Figma Careers', true)).toBe(true);
    expect(notAPerson('careers@stripe.com', 'Jane Doe')).toBe(false);
    expect(notAPerson('priya.patel@figma.com', 'Priya Patel')).toBe(false);
    expect(notAPerson(undefined, NPDI)).toBe(false);
  });
});

describe('what is already stored', () => {
  const at = new Date(NOW);
  let n = 0;
  /** Someone an older version let in from mail. */
  async function fromMail(userId: string, name: string, email: string) {
    const id = await addPerson(t, userId, { name, email });
    await t.db.sql`update orbit.people set sources = ${['gmail']}::text[] where id = ${id}::uuid`;
    return id;
  }
  async function message(userId: string, personId: string, out = false) {
    n++;
    const [th] = await t.db.sql<{ id: string }>`
      insert into orbit.threads (user_id, provider, external_id, participant_person_ids, participant_count,
                                 first_at, last_at, message_count, last_direction)
      values (${userId}::uuid, 'gmail', ${`np-th-${n}`}, ${[personId]}::uuid[], 1, ${at}::timestamptz,
              ${at}::timestamptz, 1, ${out ? 'out' : 'in'})
      returning id`;
    await t.db.sql`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id, to_person_ids,
                                  sent_at, body_text)
      values (${userId}::uuid, ${th!.id}::uuid, 'gmail', ${`np-m-${n}`}, ${out ? 'out' : 'in'},
              ${out ? null : personId}::uuid, ${out ? [personId] : []}::uuid[], ${at}::timestamptz, 'x')`;
  }
  const hidden = async (userId: string) =>
    (
      await t.db.sql<{ display_name: string; hidden_reason: string | null }>`
        select display_name, hidden_reason from orbit.people
         where user_id = ${userId}::uuid and hidden_at is not null order by display_name, primary_email`
    ).map((r) => `${r.display_name}:${r.hidden_reason}`);

  it('sets the tournament aside, closes the question about it, deletes nothing and leaves people alone', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Ana' });
    const a = await fromMail(userId, NPDI, TAB_A);
    const b = await fromMail(userId, NPDI, TAB_B);
    await message(userId, a);
    await message(userId, b);
    await t.db.sql`insert into orbit.merge_suggestions (user_id, person_a, person_b, score, features)
                   values (${userId}::uuid, ${a}::uuid, ${b}::uuid, 0.8, '{}'::jsonb)`;
    // people, and a question about two of them that stays open
    const priya = await fromMail(userId, 'Priya Patel', 'priya.patel@figma.com');
    const priya2 = await fromMail(userId, 'Priya Patel', 'priya@gmail.com');
    await t.db.sql`insert into orbit.merge_suggestions (user_id, person_a, person_b, score, features)
                   values (${userId}::uuid, ${priya}::uuid, ${priya2}::uuid, 0.8, '{}'::jsonb)`;
    await fromMail(userId, 'erodriguez', 'erodriguez@goldmansachs.com');
    await fromMail(userId, 'Maria del Carmen García López', 'mcgarcia@bbva.com');
    await fromMail(userId, '20481234', '20481234@students.lakesidedistrict.org');
    await fromMail(userId, 'Jane Doe', 'careers@stripe.com');
    // an organisation the student wrote to, one on their pipeline, one with a LinkedIn profile, one from Contacts
    const club = await fromMail(userId, 'Lakeside Debate Society', 'lakesidedebate@gmail.com');
    await message(userId, club, true);
    const tagged = await fromMail(userId, 'Stanford Daily', 'eic@stanforddaily.com');
    await t.db.sql`update orbit.people set tags = ${['press']}::text[] where id = ${tagged}::uuid`;
    await addPerson(t, userId, {
      name: 'Acme Ventures',
      email: 'hello@acmeventures.io',
      linkedinUrl: 'https://www.linkedin.com/in/acme-ventures',
    });
    const saved = await fromMail(userId, 'Campus Bookstore', 'books@campusbookstore.com');
    await t.db
      .sql`update orbit.people set sources = ${['gmail', 'contacts']}::text[] where id = ${saved}::uuid`;
    // more that is not a person
    await fromMail(userId, 'Morning Brew', 'crew@morningbrew.com');
    await fromMail(userId, 'Office of the Registrar', 'reg@lakeside.edu');
    await fromMail(userId, 'x_1731807630', 'x_1731807630@acme.io');
    const before = (await t.db.sql`select 1 from orbit.people where user_id = ${userId}::uuid`).length;

    const r = await setAsideNonPeople(t.db, userId, at);
    expect(r).toMatchObject({ setAside: 5, questionsClosed: 1, broughtBack: 0 });
    expect(await hidden(userId)).toEqual([
      'Morning Brew:not_person',
      `${NPDI}:not_person`,
      `${NPDI}:not_person`,
      'Office of the Registrar:not_person',
      'x_1731807630:not_person',
    ]);
    // nothing is deleted: the rows, their mail and the question are all still there
    expect((await t.db.sql`select 1 from orbit.people where user_id = ${userId}::uuid`).length).toBe(before);
    const qs = await t.db.sql<{ status: string; person_a: string }>`
      select status, person_a from orbit.merge_suggestions where user_id = ${userId}::uuid order by status`;
    expect(qs.map((q) => `${q.person_a === a ? 'tournament' : 'priya'}:${q.status}`)).toEqual([
      'priya:open',
      'tournament:rejected',
    ]);
    // a second run changes nothing
    expect(await setAsideNonPeople(t.db, userId, at)).toMatchObject({ setAside: 0, questionsClosed: 0 });
  });

  it('what the student brings back stays, and what they write to comes back', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Bo' });
    const a = await fromMail(userId, NPDI, TAB_A);
    const b = await fromMail(userId, NPDI, TAB_B);
    expect((await setAsideNonPeople(t.db, userId, at)).setAside).toBe(2);
    // unhidden by the student (the app clears hidden_at): kept for good
    await t.db.sql`update orbit.people set hidden_at = null where id = ${a}::uuid`;
    // written to since
    await message(userId, b, true);
    const r = await setAsideNonPeople(t.db, userId, at);
    expect(r).toMatchObject({ setAside: 0, broughtBack: 1 });
    const rows = await t.db.sql<{ id: string; hidden_at: Date | null; hidden_reason: string | null }>`
      select id, hidden_at, hidden_reason from orbit.people where id = any(${[a, b]}::uuid[])`;
    expect(rows.find((x) => x.id === a)).toMatchObject({ hidden_at: null, hidden_reason: 'kept' });
    expect(rows.find((x) => x.id === b)).toMatchObject({ hidden_at: null, hidden_reason: null });
    expect((await setAsideNonPeople(t.db, userId, at)).setAside).toBe(0);
  });

  it('a new arrival is never matched against something set aside', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Cy' });
    await fromMail(userId, 'Lakeside Debate Society', 'events@lakesidedebate.org');
    expect((await setAsideNonPeople(t.db, userId, at)).setAside).toBe(1);
    // the same name on an address the student wrote to: created, and no question about the one set aside
    const r = await resolvePeople(
      t.db,
      userId,
      [
        {
          key: 'k',
          email: 'lakesidedebate@gmail.com',
          name: 'Lakeside Debate Society',
          source: 'gmail',
          acted: true,
        },
      ],
      { now: at },
    );
    expect(r.created.size).toBe(1);
    expect(await openQuestions(userId)).toBe(0);
  });
});
