/**
 * Plan 48 on the server: scoring a person also writes whether the student has talked to them, from what the score
 * already loaded; a run with nothing new writes nothing; and a match in an outside search carries the state.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { mergePeople } from '../../functions/_shared/ingest/people.ts';
import { changedPeople, fullRescoreDue, scorePeople } from '../../functions/_shared/ingest/score.ts';
import { mergedForYou, unmergePeople } from '../../functions/_shared/ingest/unmerge.ts';
import { type KnownRow, knownContact } from '../../functions/_shared/sourcing/known.ts';
import { connectedUser } from '../helpers/ingest.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const NOW = new Date('2026-11-10T07:30:00Z');
let t: TestDb;
let u: string;
beforeAll(async () => {
  t = await freshDb();
  u = await connectedUser(t.db);
}, 120_000);
afterAll(async () => {
  await t.pg.close();
});

let n = 0;
async function person(name: string, over: { type?: string } = {}): Promise<string> {
  const [p] = await t.db.sql<{ id: string }>`
    insert into orbit.people (user_id, display_name, first_name, name_norm, sources, relationship_type)
    values (${u}::uuid, ${name}, ${name.split(' ')[0]!}, ${name.toLowerCase()}, '{gmail}', ${over.type ?? null})
    returning id`;
  return p!.id;
}
async function mail(who: string[], dirs: ('in' | 'out')[], day: string, others = 0): Promise<void> {
  const key = `th-${++n}`;
  const [th] = await t.db.sql<{ id: string }>`
    insert into orbit.threads (user_id, provider, external_id, participant_person_ids, participant_count, is_networking)
    values (${u}::uuid, 'gmail', ${key}, ${who}::uuid[], ${who.length + others}, true) returning id`;
  for (const [i, d] of dirs.entries())
    await t.db.sql`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id, to_person_ids,
                                  from_addr, sent_at, body_text)
      values (${u}::uuid, ${th!.id}::uuid, 'gmail', ${`${key}-${i}`}, ${d}, ${d === 'in' ? who[0]! : null}::uuid,
              ${d === 'out' ? who : []}::uuid[], 'x@example.org', ${`${day}T1${i}:00:00Z`}::timestamptz, 'hi')`;
}
async function meeting(who: string[], day: string, selfDeclined = false): Promise<void> {
  const attendees = [
    { email: 'me@example.org', self: true, responseStatus: selfDeclined ? 'declined' : 'accepted' },
    ...who.map((_, i) => ({ email: `a${i}@example.org`, self: false, responseStatus: 'accepted' })),
  ];
  await t.db.sql`
    insert into orbit.calendar_events (user_id, external_id, title, start_at, end_at, status, attendees,
                                       attendee_person_ids, attendee_count)
    values (${u}::uuid, ${`ev-${++n}`}, 'Coffee', ${`${day}T15:00:00Z`}::timestamptz, ${`${day}T15:30:00Z`}::timestamptz,
            'confirmed', ${JSON.stringify(attendees)}::jsonb, ${who}::uuid[], ${attendees.length})`;
}
const state = async (id: string) =>
  (
    await t.db.sql<{ s: string | null; at: string | null; via: string | null }>`
      select contact_state as s, to_char(last_contact_at at time zone 'UTC', 'YYYY-MM-DD') as at, contact_via as via
        from orbit.tie_scores where person_id = ${id}::uuid`
  )[0];

describe('scoring writes the contact state', () => {
  it('one state per person, dated, from mail, meetings and requests', async () => {
    const [both, wrote, they, group, none, met, declined, mum, asked] = await Promise.all([
      person('Bo Both'),
      person('Wren Wrote'),
      person('Theo They'),
      person('Gus Group'),
      person('Nora None'),
      person('Mia Met'),
      person('Dee Clined'),
      person('Mum Mum', { type: 'family' }),
      person('Ada Asked'),
    ]);
    await mail([both], ['out', 'in'], '2026-06-01');
    await mail([wrote], ['out'], '2026-10-03');
    await mail([they], ['in'], '2026-10-04');
    await mail([group], ['in', 'out'], '2026-10-05', 5);
    await meeting([met], '2026-09-14');
    await meeting([declined], '2026-09-15', true);
    await t.db.sql`
      insert into orbit.linkedin_connects (user_id, target, person_id, status, created_at, sent_at)
      values (${u}::uuid, 'ada', ${asked}::uuid, 'sent', '2026-10-06T10:00:00Z', '2026-10-06T10:00:05Z')`;
    await scorePeople(t.db, u, { now: NOW });
    expect(await state(both)).toEqual({ s: 'talked', at: '2026-06-01', via: 'email' });
    expect(await state(wrote)).toEqual({ s: 'reached_out', at: '2026-10-03', via: 'email' });
    expect(await state(they)).toEqual({ s: 'they_wrote', at: '2026-10-04', via: 'email' });
    expect((await state(group))!.s).toBe('group');
    expect(await state(none)).toEqual({ s: 'none', at: null, via: null });
    expect(await state(met)).toEqual({ s: 'talked', at: '2026-09-14', via: 'meeting' });
    expect((await state(declined))!.s).toBe('none');
    expect((await state(mum))!.s).toBe('talked');
    expect(await state(asked)).toEqual({ s: 'reached_out', at: '2026-10-06', via: 'request' });
  });

  it('a second run with nothing new leaves every row alone, so nothing is sent to the browser again', async () => {
    const stamps = () =>
      t.db
        .sql`select person_id, updated_at::text as at from orbit.tie_scores where user_id = ${u}::uuid order by 1`;
    const before = await stamps();
    await scorePeople(t.db, u, { now: NOW });
    expect(await stamps()).toEqual(before);
    expect(await fullRescoreDue(t.db, u)).toBe(false);
    expect(await changedPeople(t.db, u)).toEqual([]);
  });

  it('the first night after the column came scores everyone once, and a request sent since is seen the same night', async () => {
    const [one] = await t.db.sql<{ person_id: string }>`
      select person_id from orbit.tie_scores where user_id = ${u}::uuid limit 1`;
    await t.db
      .sql`update orbit.tie_scores set contact_state = null where person_id = ${one!.person_id}::uuid`;
    expect(await fullRescoreDue(t.db, u)).toBe(true);
    await scorePeople(t.db, u, { now: NOW });
    expect(await fullRescoreDue(t.db, u)).toBe(false);
    const id = await person('Rae Request');
    await scorePeople(t.db, u, { now: NOW, personIds: [id] });
    expect((await state(id))!.s).toBe('none');
    await t.db.sql`
      insert into orbit.linkedin_connects (user_id, target, person_id, status, created_at)
      values (${u}::uuid, 'rae', ${id}::uuid, 'unconfirmed', now() + interval '1 second')`;
    expect(await changedPeople(t.db, u)).toEqual([id]);
  });
});

describe('the student’s mark', () => {
  it('goes to the record kept in a merge, and back in an unmerge', async () => {
    const keep = await person('Sam Same');
    const lose = await person('Sam Same');
    const mark = { verdict: 'talked', by: 'student', at: '2026-11-01T00:00:00.000Z' };
    await t.db.sql`update orbit.people set contact_mark = ${mark}::jsonb where id = ${lose}::uuid`;
    expect(await mergePeople(t.db, u, keep, lose)).toBe(true);
    const of = async (id: string) =>
      (await t.db.sql<{ m: unknown }>`select contact_mark as m from orbit.people where id = ${id}::uuid`)[0]!
        .m;
    expect(await of(keep)).toEqual(mark);
    const [m] = await mergedForYou(t.db, u, new Date());
    expect((await unmergePeople(t.db, u, m!.id)).status).toBe('undone');
    expect(await of(keep)).toBeNull();
    expect(await of(lose)).toEqual(mark);
  });

  it('is only ever talked or not, by the student', async () => {
    const id = await person('Bad Mark');
    await expect(
      t.db
        .sql`update orbit.people set contact_mark = '{"verdict":"maybe","by":"student"}'::jsonb where id = ${id}::uuid`,
    ).rejects.toThrow();
  });

  it('a known person in an outside search carries the state, and the mark over it', () => {
    const row = (over: Partial<KnownRow>) =>
      ({ id: 'p', display_name: 'P', emails: [], linkedin_ids: [], ...over }) as KnownRow;
    expect(knownContact(row({}))).toBeUndefined();
    expect(knownContact(row({ contact_state: 'none' }))).toBe('none');
    expect(
      knownContact(
        row({
          contact_state: 'none',
          contact_mark: { verdict: 'talked', by: 'student', at: '2026-11-01T00:00:00Z' },
        }),
      ),
    ).toBe('talked');
  });
});

describe('what friends can read', () => {
  it('never says who the student has talked to', async () => {
    const id = await person('Shared Sue');
    await t.db.sql`update orbit.people set linkedin_slug = 'shared-sue', sources = '{linkedin}',
        contact_mark = ${JSON.stringify({ verdict: 'talked', by: 'student', at: NOW.toISOString() })}::jsonb
      where id = ${id}::uuid`;
    await refreshFriendShares(t.db, u, NOW);
    const [row] = await t.db.sql<Record<string, unknown>>`
      select * from orbit.friend_shares where owner_user_id = ${u}::uuid and person_id = ${id}::uuid`;
    expect(row).toBeTruthy();
    expect(Object.keys(row!).filter((k) => /contact|mark|talk|wrote/i.test(k))).toEqual([]);
    expect(JSON.stringify(row)).not.toMatch(/talked|reached_out/);
  });
});
