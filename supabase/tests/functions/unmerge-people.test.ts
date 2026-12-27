/**
 * A merge Orbit made on its own can be taken back. The merge keeps what it changed in its audit row; the undo puts
 * both people and their rows back, leaves what came in since with the person kept, and writes the pair to
 * do_not_merge so no ingest and no settle job joins them again. POST /people/merged lists them for People, and
 * POST /people/unmerge takes one back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergePeople, resolvePeople, settleSamePeople } from '../../functions/_shared/ingest/people.ts';
import { mergedForYou, unmergePeople } from '../../functions/_shared/ingest/unmerge.ts';
import { addPerson, addThread, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const now = new Date();
const linkedIn = (name: string, memberId: string) => ({
  name,
  memberId,
  linkedinUrl: `https://www.linkedin.com/in/${name.toLowerCase().replace(/\s+/g, '-')}`,
});
async function ask(userId: string, a: string, b: string) {
  const [x, y] = a < b ? [a, b] : [b, a];
  await t.db.sql`
    insert into orbit.merge_suggestions (user_id, person_a, person_b, score, features)
    values (${userId}::uuid, ${x}::uuid, ${y}::uuid, 0.85, '{}'::jsonb)`;
}
const live = async (userId: string) =>
  (
    await t.db.sql<{ id: string }>`
      select id from orbit.people
       where user_id = ${userId}::uuid and not is_self and merged_into is null and deleted_at is null`
  )
    .map((r) => r.id)
    .sort();

/** Every table a merge writes, as rows without the columns that move on their own. */
const TABLES = [
  'people',
  'person_identities',
  'messages',
  'threads',
  'calendar_events',
  'notes',
  'affiliations',
  'chats',
  'drafts',
  'draft_edits',
  'facts',
  'recommendations',
  'memories',
  'action_dismissals',
  'action_items',
  'suggestions',
  'send_batches',
  'dossiers',
  'intro_requests',
  'tie_labels',
  'tie_scores',
];
async function everything(userId: string): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    const rows = await t.db.query<{ row: Record<string, unknown> }>(
      `select to_jsonb(x) - 'updated_at' - 'embedding' as row from orbit.${table} x where x.user_id = $1::uuid`,
      [userId],
    );
    out[table] = rows
      .map((r) => r.row)
      .map((r) =>
        // a list of people is a set: the order of its entries carries no meaning
        Object.fromEntries(
          Object.entries(r).map(([k, v]) => [k, /_ids$/.test(k) && Array.isArray(v) ? [...v].sort() : v]),
        ),
      )
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}

/** Avni twice (her mail on one record, her LinkedIn on the other), each with rows of their own, and a third person. */
async function seed(firstName: string) {
  const { userId, token } = await signedInUser(t, { firstName });
  const li = await addPerson(t, userId, linkedIn('Avni Gupta', `ACo-${firstName}`));
  await t.db
    .sql`update orbit.people set headline = 'Junior at Washington High School' where id = ${li}::uuid`;
  const mail = await addPerson(t, userId, { name: 'Avni Gupta', email: 'guptavni245@gmail.com', score: 55 });
  await t.db.sql`
    update orbit.people set location = 'Fremont, California', sources = ${['gmail']}::text[],
           first_seen_at = now() - interval '40 days', last_interaction_at = now() - interval '3 days'
     where id = ${mail}::uuid`;
  const dan = await addPerson(t, userId, { name: 'Daniel Okafor', email: 'dan@northwind.com' });
  await ask(userId, li, mail);
  // an open question about the mail record and someone else
  await ask(userId, mail, dan);
  // mail: a thread she wrote on, and one where both records are listed
  const th = await addThread(t, userId, mail, [
    {
      direction: 'in',
      at: new Date(now.getTime() - 5 * 86_400_000).toISOString(),
      body: 'Hi, happy to chat.',
    },
    { direction: 'out', at: new Date(now.getTime() - 4 * 86_400_000).toISOString(), body: 'Thank you.' },
  ]);
  await t.db.sql`
    update orbit.messages set cc_person_ids = ${[mail, li]}::uuid[] where id = ${th.messageIds[1]!}::uuid`;
  await t.db.sql`
    insert into orbit.draft_edits (user_id, person_id, kind, before, after, distance)
    values (${userId}::uuid, ${mail}::uuid, 'bump', 'a b', 'a', 1)`;
  await t.db.sql`
    insert into orbit.calendar_events (user_id, external_id, title, start_at, attendee_person_ids, attendee_count)
    values (${userId}::uuid, ${`ev-${firstName}`}, 'Coffee', now() - interval '2 days', ${[mail, dan]}::uuid[], 2)`;
  await t.db.sql`
    insert into orbit.notes (user_id, person_ids, source, occurred_at, raw_text)
    values (${userId}::uuid, ${[mail]}::uuid[], 'manual', now() - interval '2 days', 'She likes robotics.')`;
  await t.db.sql`
    insert into orbit.affiliations (user_id, person_id, org_raw, kind, source)
    values (${userId}::uuid, ${mail}::uuid, 'Northwind', 'employment', 'gmail')`;
  const [chat] = await t.db.sql<{ id: string }>`
    insert into orbit.chats (user_id, person_id, stage) values (${userId}::uuid, ${mail}::uuid, 'outreach_sent')
    returning id`;
  const [draft] = await t.db.sql<{ id: string }>`
    insert into orbit.drafts (user_id, person_id, chat_id, channel, kind, body)
    values (${userId}::uuid, ${mail}::uuid, ${chat!.id}::uuid, 'gmail', 'bump', 'Hi Avni, following up.')
    returning id`;
  await t.db.sql`
    insert into orbit.facts (user_id, person_id, type, text) values (${userId}::uuid, ${mail}::uuid, 'interest', 'robotics')`;
  // both have a research brief (the merge keeps the survivor's and deletes the other), and she has a rating
  for (const id of [li, mail])
    await t.db.sql`
      insert into orbit.dossiers (user_id, person_id, status, content)
      values (${userId}::uuid, ${id}::uuid, 'ready', ${{ about: id }}::jsonb)`;
  await t.db.sql`
    insert into orbit.tie_labels (user_id, person_id, closeness) values (${userId}::uuid, ${mail}::uuid, 4::smallint)`;
  // a reminder, a card and a batch that name her mail record
  await t.db.sql`
    insert into orbit.action_items (user_id, person_id, text) values (${userId}::uuid, ${mail}::uuid, 'Call Avni')`;
  await t.db.sql`
    insert into orbit.suggestions (user_id, kind, person_id, reason_text, dedupe_key, expires_at)
    values (${userId}::uuid, 'outreach', ${mail}::uuid, 'why', ${`k-${mail}`}, now() + interval '2 days')`;
  await t.db.sql`
    insert into orbit.send_batches (user_id, name, person_ids)
    values (${userId}::uuid, 'Fair', ${[mail, dan]}::uuid[])`;
  return { userId, token, li, mail, dan, chatId: chat!.id, draftId: draft!.id, thread: th };
}

describe('the student says two people are one', () => {
  it('folds them, keeps the next invite with the person kept, and can be taken back and said again', async () => {
    const c = await seed('Noor');
    const before = await everything(c.userId);
    const body = { keep: c.li, merge: c.mail };
    const call = api(t, fakeNet());
    const r = await call<{ mergeId: string }>('/people/merge', c.token, body);
    expect(r.status).toBe(200);
    const { mergeId } = r.body;
    expect(await live(c.userId)).toEqual([c.li, c.dan].sort());
    const [ev] = await t.db.sql<{ ids: string[] }>`
      select attendee_person_ids as ids from orbit.calendar_events where user_id = ${c.userId}::uuid`;
    expect([...ev!.ids].sort()).toEqual([c.li, c.dan].sort());
    // so do the reminder, the card and the batch
    const [own] = await t.db.sql<{ item: string; card: string; batch: string[] }>`
      select (select person_id from orbit.action_items where user_id = ${c.userId}::uuid) as item,
             (select person_id from orbit.suggestions where user_id = ${c.userId}::uuid) as card,
             (select person_ids from orbit.send_batches where user_id = ${c.userId}::uuid) as batch`;
    expect(own).toMatchObject({ item: c.li, card: c.li });
    expect([...own!.batch].sort()).toEqual([c.li, c.dan].sort());
    expect(await mergedForYou(t.db, c.userId, new Date())).toEqual([
      expect.objectContaining({ id: mergeId, personId: c.li, mergedId: c.mail, by: 'student' }),
    ]);

    expect((await call('/people/unmerge', c.token, { mergeId })).status).toBe(200);
    expect(await everything(c.userId)).toEqual(before);
    // an undo marks them different people, and the student may still change their mind
    expect((await call('/people/merge', c.token, body)).status).toBe(200);
    expect(await live(c.userId)).toEqual([c.li, c.dan].sort());
    // the calendar read again: that address is the person kept, not somebody new
    const again = await resolvePeople(
      t.db,
      c.userId,
      [{ key: 'm', email: 'guptavni245@gmail.com', source: 'calendar' }],
      { now: new Date() },
    );
    expect(again.byKey.get('m')).toBe(c.li);
    expect(again.created.size).toBe(0);
  });

  it('only for two people of their own', async () => {
    const [c, other] = [await seed('Ines'), await seed('Omar')];
    const call = api(t, fakeNet());
    const say = (keep: string, merge: string) => call('/people/merge', c.token, { keep, merge });
    expect((await say(c.li, other.mail)).status).toBe(404);
    expect((await say(other.li, c.mail)).status).toBe(404);
    expect((await say(c.li, c.li)).status).toBe(400);
    expect((await say(c.li, 'x')).status).toBe(400);
    expect(await live(other.userId)).toEqual([other.li, other.mail, other.dan].sort());
    expect((await say(c.li, c.mail)).status).toBe(200);
    // folded already
    expect((await say(c.li, c.mail)).status).toBe(404);
  });
});

describe('taking back a merge Orbit made', () => {
  it('puts both people and every row back as they were, and never joins the two again', async () => {
    const c = await seed('Ria');
    const before = await everything(c.userId);

    expect(await settleSamePeople(t.db, c.userId)).toMatchObject({ assumed: 1, survivors: [c.li] });
    expect(await live(c.userId)).toEqual([c.li, c.dan].sort());
    expect(await everything(c.userId)).not.toEqual(before);

    const list = await mergedForYou(t.db, c.userId, new Date());
    expect(list).toEqual([expect.objectContaining({ personId: c.li, name: 'Avni Gupta', by: 'orbit' })]);
    expect(await unmergePeople(t.db, c.userId, list[0]!.id)).toEqual({
      status: 'undone',
      kept: c.li,
      restored: c.mail,
    });

    expect(await everything(c.userId)).toEqual(before);
    expect(await live(c.userId)).toEqual([c.li, c.mail, c.dan].sort());
    // off the list; a second undo is refused
    expect(await mergedForYou(t.db, c.userId, new Date())).toEqual([]);
    expect(await unmergePeople(t.db, c.userId, list[0]!.id)).toEqual({ status: 'already_undone' });
    // the question about the two is answered "different people", and the other open question is hers again
    const qs = await t.db.sql<{ person_a: string; person_b: string; status: string }>`
      select person_a, person_b, status from orbit.merge_suggestions where user_id = ${c.userId}::uuid`;
    const pair = (x: string, y: string) =>
      qs.find((q) => [q.person_a, q.person_b].sort().join() === [x, y].sort().join());
    expect(pair(c.li, c.mail)?.status).toBe('rejected');
    expect(pair(c.mail, c.dan)?.status).toBe('open');
    expect(pair(c.li, c.dan)).toBeUndefined();
    const dnm = await t.db.sql`select 1 from orbit.do_not_merge where user_id = ${c.userId}::uuid`;
    expect(dnm).toHaveLength(1);
    // both steps are in the log
    const log = await t.db.sql<{ actor: string; action: string }>`
      select actor, action from orbit.audit_log
       where user_id = ${c.userId}::uuid and action like 'people.%' order by id`;
    expect(log).toEqual([
      { actor: 'system', action: 'people.merge' },
      { actor: 'user', action: 'people.unmerge' },
    ]);

    // never again: not by the settle job, not when her next email comes in
    expect(await settleSamePeople(t.db, c.userId)).toMatchObject({ sameProfile: 0, assumed: 0 });
    const r = await resolvePeople(
      t.db,
      c.userId,
      [{ key: 'm', email: 'guptavni245@gmail.com', name: 'Avni Gupta', source: 'gmail' }],
      { now: new Date() },
    );
    expect(r.byKey.get('m')).toBe(c.mail);
    expect(r.merged.size).toBe(0);
    expect(await mergePeople(t.db, c.userId, c.li, c.mail)).toBe(false);
    expect(await live(c.userId)).toEqual([c.li, c.mail, c.dan].sort());
  });

  it('leaves what came in after the merge with the person kept', async () => {
    const c = await seed('Kai');
    await settleSamePeople(t.db, c.userId);
    // afterwards: a new message and a new draft for the merged person, her chat moves on, and the student
    // corrects the location the merge brought over
    const later = await addThread(t, c.userId, c.li, [
      { direction: 'in', at: new Date().toISOString(), body: 'Are you free Friday?' },
    ]);
    const [draft] = await t.db.sql<{ id: string }>`
      insert into orbit.drafts (user_id, person_id, channel, kind, body)
      values (${c.userId}::uuid, ${c.li}::uuid, 'gmail', 'reply', 'Friday works.') returning id`;
    await t.db.sql`update orbit.chats set stage = 'replied' where id = ${c.chatId}::uuid`;
    await t.db.sql`update orbit.people set location = 'Berkeley, California', do_not_contact = true
                    where id = ${c.li}::uuid`;

    const [m] = await mergedForYou(t.db, c.userId, new Date());
    expect((await unmergePeople(t.db, c.userId, m!.id)).status).toBe('undone');

    const person = async (id: string) =>
      (
        await t.db.sql<Record<string, unknown>>`
          select primary_email, location, headline, sources, do_not_contact, merged_into
            from orbit.people where id = ${id}::uuid`
      )[0]!;
    // the mail record has its address and its own location again
    expect(await person(c.mail)).toMatchObject({
      primary_email: 'guptavni245@gmail.com',
      location: 'Fremont, California',
      merged_into: null,
    });
    // the person kept gives back the address, keeps the student's later edit, and is still "do not contact"
    expect(await person(c.li)).toMatchObject({
      primary_email: null,
      location: 'Berkeley, California',
      headline: 'Junior at Washington High School',
      sources: ['test'],
      do_not_contact: true,
    });
    // what came in since stays with the person kept
    const [msg] = await t.db.sql<{ from_person_id: string }>`
      select from_person_id from orbit.messages where id = ${later.messageIds[0]!}::uuid`;
    expect(msg!.from_person_id).toBe(c.li);
    const [d] = await t.db.sql<{
      person_id: string;
    }>`select person_id from orbit.drafts where id = ${draft!.id}::uuid`;
    expect(d!.person_id).toBe(c.li);
    // her own rows are hers again; the chat keeps the stage it moved to
    const [old] = await t.db.sql<{
      person_id: string;
    }>`select person_id from orbit.drafts where id = ${c.draftId}::uuid`;
    expect(old!.person_id).toBe(c.mail);
    const [chat] = await t.db.sql<{ person_id: string; stage: string }>`
      select person_id, stage from orbit.chats where id = ${c.chatId}::uuid`;
    expect(chat).toEqual({ person_id: c.mail, stage: 'replied' });
    const [first] = await t.db.sql<{ from_person_id: string }>`
      select from_person_id from orbit.messages where id = ${c.thread.messageIds[0]!}::uuid`;
    expect(first!.from_person_id).toBe(c.mail);
  });

  it('a merge made as mail came in is listed and undone the same way', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Sol' });
    // Liz writes from her mailbox; her LinkedIn record comes in under her full name (a question, not a merge)
    const mail = await resolvePeople(
      t.db,
      userId,
      [{ key: 'm', email: 'lizchen@gmail.com', name: 'Liz Chen', source: 'gmail' }],
      { now },
    );
    const li = await resolvePeople(
      t.db,
      userId,
      [
        {
          key: 'li',
          linkedinMemberId: 'ACoLiz',
          linkedinSlug: 'elizabeth-chen-12',
          firstName: 'Elizabeth',
          lastName: 'Chen',
          companyRaw: 'Stripe',
          source: 'linkedin',
          identitySource: 'linkedin_relation',
        },
      ],
      { now },
    );
    const two = [mail.byKey.get('m')!, li.byKey.get('li')!].sort();
    expect(await live(userId)).toEqual(two);
    // an invite shows her mailbox under the LinkedIn name: Orbit joins the two as it arrives
    const invite = () =>
      resolvePeople(
        t.db,
        userId,
        [{ key: 'c', email: 'lizchen@gmail.com', name: 'Elizabeth Chen', source: 'calendar' }],
        { now },
      );
    expect((await invite()).merged.size).toBe(1);
    expect(await live(userId)).toHaveLength(1);

    const [m] = await mergedForYou(t.db, userId, new Date());
    expect(m).toMatchObject({ by: 'orbit' });
    expect((await unmergePeople(t.db, userId, m!.id)).status).toBe('undone');
    expect(await live(userId)).toEqual(two);
    // each has its own identities again
    const ids = await t.db.sql<{ person_id: string; kind: string }>`
      select person_id, kind from orbit.person_identities
       where user_id = ${userId}::uuid and person_id = any(${two}::uuid[]) order by kind`;
    expect(ids).toEqual([
      { person_id: mail.byKey.get('m'), kind: 'email' },
      { person_id: li.byKey.get('li'), kind: 'linkedin_member' },
      { person_id: li.byKey.get('li'), kind: 'linkedin_slug' },
    ]);
    // the same invite again changes nothing: the two stay two
    expect((await invite()).merged.size).toBe(0);
    expect(await live(userId)).toEqual(two);
  });

  it('refuses what is not there to undo: another user’s merge, the student’s own pick, a person since deleted', async () => {
    const c = await seed('Uma');
    const other = await signedInUser(t, { firstName: 'Val' });
    await settleSamePeople(t.db, c.userId);
    const [m] = await mergedForYou(t.db, c.userId, new Date());
    expect(await unmergePeople(t.db, other.userId, m!.id)).toEqual({ status: 'not_found' });
    expect(await unmergePeople(t.db, c.userId, 'abc')).toEqual({ status: 'not_found' });
    expect(await mergedForYou(t.db, other.userId, new Date())).toEqual([]);
    // the student's pick after attaching an account keeps nothing to undo it by, and is not listed
    const a = await addPerson(t, c.userId, { name: 'Bo Tran', email: 'bo@x.com' });
    const b = await addPerson(t, c.userId, { name: 'Bo Tran' });
    expect(await mergePeople(t.db, c.userId, a, b, { pickedByStudent: true })).toBe(true);
    const [picked] = await t.db.sql<{ id: string }>`
      select id::text as id from orbit.audit_log
       where user_id = ${c.userId}::uuid and action = 'people.merge' and target_id = ${a}`;
    expect(await unmergePeople(t.db, c.userId, picked!.id)).toEqual({ status: 'not_undoable' });
    expect((await mergedForYou(t.db, c.userId, new Date())).map((x) => x.personId)).toEqual([c.li]);
    // the person kept is deleted: off the list, and the undo says it is gone
    await t.db.sql`update orbit.people set deleted_at = now() where id = ${c.li}::uuid`;
    expect(await mergedForYou(t.db, c.userId, new Date())).toEqual([]);
    expect(await unmergePeople(t.db, c.userId, m!.id)).toEqual({ status: 'gone' });
  });

  it('lists only the last 30 days', async () => {
    const c = await seed('Wren');
    await settleSamePeople(t.db, c.userId);
    expect(await mergedForYou(t.db, c.userId, new Date())).toHaveLength(1);
    expect(await mergedForYou(t.db, c.userId, new Date(Date.now() + 31 * 86_400_000))).toEqual([]);
  });
});

describe('the routes', () => {
  it('POST /people/merged lists them, POST /people/unmerge takes one back, and the pull brings the person back', async () => {
    const c = await seed('Zed');
    const call = api(t, fakeNet(), { pullLagMs: -5000 });
    await settleSamePeople(t.db, c.userId);
    const listed = await call<{
      merged: { id: string; personId: string; mergedId: string; name: string; at: string; by: string }[];
    }>('/people/merged', c.token);
    expect(listed.status).toBe(200);
    expect(listed.body.merged).toEqual([
      {
        id: expect.any(String),
        personId: c.li,
        mergedId: c.mail,
        name: 'Avni Gupta',
        at: expect.stringMatching(/Z$/),
        by: 'orbit',
      },
    ]);
    const id = listed.body.merged[0]!.id;

    // another student cannot undo it
    const other = await signedInUser(t, { firstName: 'Yan' });
    expect((await call('/people/unmerge', other.token, { mergeId: id })).status).toBe(404);
    expect((await call('/people/unmerge', c.token, {})).status).toBe(400);

    const undone = await call('/people/unmerge', c.token, { mergeId: id });
    expect(undone).toEqual({ status: 200, body: { undone: true, personId: c.li, restoredId: c.mail } });
    expect((await call<{ merged: unknown[] }>('/people/merged', c.token)).body.merged).toEqual([]);
    const again = await call<{ error: string }>('/people/unmerge', c.token, { mergeId: id });
    expect(again.status).toBe(409);

    // the browser's copy follows: the pull sends the restored person as a person again, not as deleted
    const pulled = await call<{
      changes: Record<string, { id: string }[]>;
      deleted: Record<string, string[]>;
    }>('/sync/pull', c.token, {});
    expect(pulled.status).toBe(200);
    expect(pulled.body.changes.people?.map((p) => p.id)).toEqual(expect.arrayContaining([c.li, c.mail]));
    expect(pulled.body.deleted.people ?? []).not.toContain(c.mail);
    const rejected = (
      pulled.body.changes.merge_suggestions as unknown as {
        status: string;
        personAId: string;
        personBId: string;
      }[]
    ).find((m) => [m.personAId, m.personBId].sort().join() === [c.li, c.mail].sort().join());
    expect(rejected?.status).toBe('rejected');
  });
});
