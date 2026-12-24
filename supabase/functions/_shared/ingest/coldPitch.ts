/**
 * Cold pitches on the server (core text/coldPitch.ts): people who wrote to the student to sell something are marked
 * on orbit.people.cold_pitch and kept out of everything Orbit raises: no Needs you card for their reply
 * (replies/replies.ts), no cadence bump or check-in (cadence/cadence.ts), no reply in the list, and whatever was
 * already waiting for them is put away quietly (cards expired, Orbit's own follow-up drafts cancelled). The mark comes
 * down to the app with the person.
 *
 * Unlike the marketer sweep (ingest/marketers.ts, which hides), this reads people the student answered too: a quick
 * "not interested" does not make a pitcher a contact. Core's guards still hold: never anyone the student wrote to
 * first, had a real exchange with, met, rated, tagged, noted or put on the pipeline by hand. The student's own word
 * (`by: 'student'`, pushed from the person page) is never changed.
 */
import {
  coldPitchVerdict,
  nextColdPitchMark,
  openingKey,
  type PitchMessage,
} from '@orbit/core/text/coldPitch';
import type { ColdPitchMark } from '@orbit/core/types';
import type { Db } from '../db.ts';

/** people read in one run, and the messages read in all */
const SWEEP_PEOPLE = 3000;
const SWEEP_MESSAGES = 30_000;

type Candidate = {
  id: string;
  title: string | null;
  headline: string | null;
  cold_pitch: ColdPitchMark | null;
  warm: boolean;
  met: boolean;
  connected_at: Date | string | null;
};

/**
 * Read people's conversations and mark (or clear Orbit's own mark on) cold pitchers. `personIds` limits the read to
 * those people (a sync's touched people, a reply's sender); without it, everyone who ever wrote to the student.
 */
export async function markColdPitches(
  db: Db,
  userId: string,
  now: Date,
  opts: { personIds?: string[] } = {},
): Promise<{ looked: number; flagged: string[]; cleared: string[] }> {
  const only = opts.personIds;
  if (only && !only.length) return { looked: 0, flagged: [], cleared: [] };
  const people = await db.sql<Candidate>`
    select p.id, p.title, p.headline, p.cold_pitch,
           (cardinality(p.tags) > 0 or coalesce(p.notes, '') <> ''
             or exists (select 1 from orbit.tie_labels l where l.user_id = p.user_id and l.person_id = p.id)
             or exists (select 1 from orbit.chats c where c.user_id = p.user_id and c.person_id = p.id
                          and coalesce(c.data->>'source', 'detected') <> 'detected')) as warm,
           (exists (select 1 from orbit.calendar_events e
                     where e.user_id = p.user_id and e.attendee_person_ids @> array[p.id])
             or exists (select 1 from orbit.notes n where n.user_id = p.user_id and n.person_ids @> array[p.id])) as met,
           (select min(i.created_at) from orbit.person_identities i
             where i.user_id = p.user_id and i.person_id = p.id and i.source = 'linkedin_relation') as connected_at
      from orbit.people p
     where p.user_id = ${userId}::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
       and (p.cold_pitch is null or p.cold_pitch->>'by' is distinct from 'student')
       and (${only ?? null}::uuid[] is null or p.id = any(${only ?? []}::uuid[]))
       and exists (select 1 from orbit.messages m
                    where m.user_id = p.user_id and m.from_person_id = p.id and m.direction = 'in')
     limit ${SWEEP_PEOPLE}`;
  if (!people.length) return { looked: 0, flagged: [], cleared: [] };
  const ids = people.map((p) => p.id);
  const rows = await db.sql<{
    direction: 'in' | 'out';
    from_person_id: string | null;
    to_person_ids: string[] | null;
    sent_at: Date | string;
    text: string | null;
    list_unsubscribe: boolean | null;
    content_type: string | null;
  }>`
    select m.direction, m.from_person_id, m.to_person_ids, m.sent_at, m.list_unsubscribe, t.content_type,
           left(coalesce(m.subject || E'\n', '') || coalesce(m.body_text, m.snippet, ''), 4000) as text
      from orbit.messages m
      left join orbit.threads t on t.id = m.thread_id
     where m.user_id = ${userId}::uuid
       and (m.from_person_id = any(${ids}::uuid[]) or m.to_person_ids && ${ids}::uuid[]
            or m.cc_person_ids && ${ids}::uuid[])
     order by m.sent_at desc
     limit ${SWEEP_MESSAGES}`;
  // what the student sent from Orbit counts as written by them, synced back yet or not
  const sent = await db.sql<{ person_id: string; sent_at: Date | string; body: string | null }>`
    select person_id, sent_at, body from orbit.drafts
     where user_id = ${userId}::uuid and status = 'sent' and sent_at is not null and person_id = any(${ids}::uuid[])`;
  const wanted = new Set(ids);
  const byPerson = new Map<string, PitchMessage[]>();
  const push = (pid: string, m: PitchMessage) => {
    if (!wanted.has(pid)) return;
    const list = byPerson.get(pid) ?? [];
    list.push(m);
    byPerson.set(pid, list);
  };
  for (const r of rows) {
    const base = {
      text: r.text ?? '',
      at: new Date(r.sent_at).toISOString(),
      ...(r.content_type === 'inmail' ? { inmail: true } : {}),
      ...(r.content_type === 'sponsored' ? { sponsored: true } : {}),
    };
    if (r.direction === 'in') {
      if (r.from_person_id)
        push(r.from_person_id, { ...base, direction: 'in', unsubscribe: !!r.list_unsubscribe });
    } else for (const pid of r.to_person_ids ?? []) push(pid, { ...base, direction: 'out' });
  }
  for (const d of sent)
    push(d.person_id, { direction: 'out', text: d.body ?? '', at: new Date(d.sent_at).toISOString() });

  // the same opening from several of these senders: a template
  const senders = new Map<string, number>();
  const openingOf = new Map<string, string>();
  for (const [pid, list] of byPerson) {
    const first = list.filter((m) => m.direction === 'in').sort((a, b) => a.at.localeCompare(b.at))[0];
    const key = first ? openingKey(first.text) : '';
    if (!key) continue;
    openingOf.set(pid, key);
    senders.set(key, (senders.get(key) ?? 0) + 1);
  }

  const flagged: string[] = [];
  const cleared: string[] = [];
  for (const p of people) {
    const key = openingOf.get(p.id);
    const v = coldPitchVerdict({
      messages: byPerson.get(p.id) ?? [],
      title: p.title ?? undefined,
      headline: p.headline ?? undefined,
      warm: !!p.warm,
      met: !!p.met,
      connectedAt: p.connected_at ? new Date(p.connected_at).toISOString() : undefined,
      sameOpeningElsewhere: key ? (senders.get(key) ?? 1) - 1 : 0,
    });
    const next = nextColdPitchMark(p.cold_pitch, v, now);
    if (next === undefined) continue;
    await db.sql`
      update orbit.people set cold_pitch = ${next}::jsonb, updated_at = ${now}::timestamptz
       where id = ${p.id}::uuid and user_id = ${userId}::uuid
         and (cold_pitch is null or cold_pitch->>'by' is distinct from 'student')`;
    (next ? flagged : cleared).push(p.id);
  }
  await settleColdPitches(db, userId, now);
  return { looked: people.length, flagged, cleared };
}

/**
 * What still waits for a flagged person is put away without a word: open cards expire, and the follow-up drafts
 * Orbit wrote on its own (bumps, check-ins) are cancelled. A draft the student is writing is left alone.
 */
export async function settleColdPitches(db: Db, userId: string, now: Date): Promise<void> {
  await db.sql`
    update orbit.suggestions s set status = 'expired', decided_at = ${now}::timestamptz, updated_at = ${now}::timestamptz
      from orbit.people p
     where s.user_id = ${userId}::uuid and s.status in ('pending', 'snoozed') and p.id = s.person_id
       and p.user_id = s.user_id and p.cold_pitch->>'verdict' = 'pitch'`;
  await db.sql`
    update orbit.drafts d set status = 'cancelled', cancel_reason = 'cold_pitch', updated_at = ${now}::timestamptz
      from orbit.people p
     where d.user_id = ${userId}::uuid and d.status = 'draft' and d.kind in ('bump', 'nurture', 'reengage')
       and p.id = d.person_id and p.user_id = d.user_id and p.cold_pitch->>'verdict' = 'pitch'`;
}

/** Whether someone is flagged as a cold pitch, reading their conversation first when nobody has said yet. */
export async function isColdPitchPerson(
  db: Db,
  userId: string,
  personId: string,
  now: Date,
): Promise<boolean> {
  const [p] = await db.sql<{ cold_pitch: ColdPitchMark | null }>`
    select cold_pitch from orbit.people where id = ${personId}::uuid and user_id = ${userId}::uuid`;
  if (p?.cold_pitch?.by === 'student') return p.cold_pitch.verdict === 'pitch';
  await markColdPitches(db, userId, now, { personIds: [personId] });
  const [after] = await db.sql<{ pitch: boolean }>`
    select coalesce(cold_pitch->>'verdict' = 'pitch', false) as pitch from orbit.people
     where id = ${personId}::uuid and user_id = ${userId}::uuid`;
  return !!after?.pitch;
}
