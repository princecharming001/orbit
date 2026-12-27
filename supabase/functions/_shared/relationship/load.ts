/**
 * What the draft writer reads about two people: the messages between them on every channel, as the brief
 * (@orbit/core relationship/brief), and the student's own newest messages on the channel, for how they write
 * (@orbit/core relationship/register). Two reads, no model, nothing stored.
 */
import { type BriefInput, buildBrief, type RelationshipBrief } from '@orbit/core/relationship/brief';
import type { TalkMessage } from '@orbit/core/relationship/open';
import { moveOf, type SentMessage, standingOf } from '@orbit/core/relationship/register';
import type { Db } from '../db.ts';
import { iso } from '../rows.ts';

/** Enough for what is waiting, what they already know and the last dozen lines. */
export const PAIR_MESSAGES = 60;
/** The student's newest messages on a channel: enough for a habit per kind of message, few enough to follow a change. */
export const SENT_MESSAGES = 160;
/** Everyone on a direct thread, the student included (the rule core scoring/contact.ts holds). */
const DIRECT_THREAD = 3;

type PairRow = {
  id: string;
  provider: string;
  direction: 'in' | 'out';
  sent_at: Date;
  body_text: string | null;
  reply_class: string | null;
  tone: string | null;
  participants: number;
};

/** The newest messages between the student and one person, on every channel in use, sent drafts not yet synced included. */
export async function pairMessages(
  db: Db,
  userId: string,
  personId: string,
  excludedProviders: readonly string[],
): Promise<TalkMessage[]> {
  const rows = await db.sql<PairRow>`
    with pair as (
      (select id from orbit.messages
        where user_id = ${userId}::uuid and from_person_id = ${personId}::uuid and not is_automated
        order by sent_at desc limit ${PAIR_MESSAGES}::int)
      union
      (select id from orbit.messages
        where user_id = ${userId}::uuid and direction = 'out' and to_person_ids @> array[${personId}]::uuid[]
        order by sent_at desc limit ${PAIR_MESSAGES}::int))
    select m.id::text as id, m.provider, m.direction, m.sent_at, m.body_text, m.reply_class,
           m.extraction -> 'rapport' ->> 'tone' as tone, coalesce(t.participant_count, 2)::int as participants
      from pair join orbit.messages m on m.id = pair.id join orbit.threads t on t.id = m.thread_id
     where m.provider <> all(${[...excludedProviders]}::text[]) and not m.is_automated and not m.list_unsubscribe
    union all
    select d.id::text, d.channel, 'out', d.sent_at, d.body, null, null, 2
      from orbit.drafts d
     where d.user_id = ${userId}::uuid and d.person_id = ${personId}::uuid and d.status = 'sent'
       and d.kind <> 'forwardable_blurb' and d.sent_at is not null
       and not exists (select 1 from orbit.messages m where m.user_id = d.user_id
                        and m.external_id = d.provider_message_id)
     order by 4 desc limit ${PAIR_MESSAGES}::int`;
  return rows.map((r) => ({
    id: r.id,
    at: iso(r.sent_at)!,
    out: r.direction === 'out',
    channel: r.provider,
    text: r.body_text,
    group: r.participants > DIRECT_THREAD,
    replyClass: r.reply_class,
    tone: toneOf(r.tone),
  }));
}

const toneOf = (t: string | null): TalkMessage['tone'] =>
  t === 'warm' || t === 'neutral' || t === 'cold' || t === 'negative' ? t : null;

/** Direct meetings with them the student did not decline, past and booked. */
async function callsWith(db: Db, userId: string, personId: string, now: Date) {
  const rows = await db.sql<{ start_at: Date }>`
    select start_at from orbit.calendar_events
     where user_id = ${userId}::uuid and status is distinct from 'cancelled'
       and attendee_person_ids @> array[${personId}]::uuid[]
       and coalesce(nullif(attendee_count, 0), cardinality(attendee_person_ids) + 1) <= 4
       and not exists (select 1 from jsonb_array_elements(attendees) a
                        where (a->>'self')::boolean is true and a->>'responseStatus' = 'declined')
       and start_at < ${new Date(now.getTime() + 60 * 86_400_000)}::timestamptz
     order by start_at desc limit 20`;
  return rows.map((r) => ({ at: iso(r.start_at)! }));
}

export interface PairState {
  brief: RelationshipBrief;
  messages: TalkMessage[];
}

/** The brief for a draft. `extra` is a conversation only the browser holds (Instagram, X, texts read on the device). */
export async function loadBrief(
  db: Db,
  i: {
    userId: string;
    personId: string;
    now: Date;
    excludedProviders: readonly string[];
    extra?: readonly TalkMessage[];
    student?: BriefInput['student'];
  },
): Promise<PairState> {
  const [messages, calls, [person]] = await Promise.all([
    pairMessages(db, i.userId, i.personId, i.excludedProviders),
    callsWith(db, i.userId, i.personId, i.now),
    db.sql<{ mark: 'talked' | 'not' | null; state: string | null; dnc: boolean }>`
      select p.contact_mark->>'verdict' as mark, ts.contact_state as state, p.do_not_contact as dnc
        from orbit.people p left join orbit.tie_scores ts on ts.user_id = p.user_id and ts.person_id = p.id
       where p.id = ${i.personId}::uuid and p.user_id = ${i.userId}::uuid`,
  ]);
  const all = mergeTalk(messages, i.extra ?? []);
  return {
    messages: all,
    brief: buildBrief({
      messages: all,
      now: i.now,
      calls,
      mark: person?.mark ?? null,
      talked: person?.state === 'talked',
      doNotContact: person?.dnc,
      student: i.student,
    }),
  };
}

/** The two lists without what both hold: the same words the same way within two minutes. */
export function mergeTalk(a: readonly TalkMessage[], b: readonly TalkMessage[]): TalkMessage[] {
  const key = (t: string | null | undefined) =>
    (t ?? '').replace(/\s+/g, ' ').trim().slice(0, 60).toLowerCase();
  return [
    ...a,
    ...b.filter(
      (m) =>
        !a.some(
          (x) =>
            x.id === m.id ||
            (x.out === m.out &&
              Math.abs(Date.parse(x.at) - Date.parse(m.at)) < 120_000 &&
              (!m.text || !x.text || key(x.text).startsWith(key(m.text).slice(0, 40)))),
        ),
    ),
  ];
}

type SentRow = {
  body_text: string;
  sent_at: Date;
  to_person_ids: string[];
  to_them: boolean;
  title: string | null;
  headline: string | null;
  orbit_wrote: string | null;
  prev_out: boolean | null;
  prev_at: Date | null;
  recipients: number;
  first_name: string | null;
  last_name: string | null;
};

export interface SentText extends SentMessage {
  /** names to leave out when the message is shown as an example for someone else */
  names: string[];
}

/** The student's newest messages on a channel to one person each, with where each stood in its conversation. */
export async function sentMessages(
  db: Db,
  userId: string,
  personId: string,
  channel: string,
  excludedProviders: readonly string[],
): Promise<SentText[]> {
  if (excludedProviders.includes(channel)) return [];
  const rows = await db.sql<SentRow>`
    with newest as (
      (select id from orbit.messages
        where user_id = ${userId}::uuid and provider = ${channel} and direction = 'out' and body_text is not null
        order by sent_at desc limit ${SENT_MESSAGES}::int)
      union
      (select id from orbit.messages
        where user_id = ${userId}::uuid and provider = ${channel} and direction = 'out' and body_text is not null
          and to_person_ids @> array[${personId}]::uuid[]
        order by sent_at desc limit 40))
    select m.body_text, m.sent_at, m.to_person_ids, m.to_person_ids @> array[${personId}]::uuid[] as to_them,
           p.title, p.headline, p.first_name, p.last_name,
           coalesce(e.before, case when d.generated_by in ('llm', 'template') then d.body_original end) as orbit_wrote,
           prev.direction = 'out' as prev_out, prev.sent_at as prev_at,
           greatest(cardinality(m.to_person_ids), cardinality(m.to_addrs) + cardinality(m.cc_addrs))::int as recipients
      from newest join orbit.messages m on m.id = newest.id
      left join orbit.people p on p.id = m.to_person_ids[1]
      left join lateral (select id, body, body_original, generated_by from orbit.drafts d
                          where d.user_id = m.user_id and d.provider_message_id = m.external_id limit 1) d on true
      left join orbit.draft_edits e on e.draft_id = d.id
      left join lateral (select x.direction, x.sent_at from orbit.messages x
                          where x.thread_id = m.thread_id and x.sent_at < m.sent_at
                          order by x.sent_at desc limit 1) prev on true
     order by m.sent_at desc`;
  const seen = new Map<string, string>();
  // oldest first, so a new email thread to someone the student has written to before is not read as a first message
  const out = rows
    .filter((r) => r.recipients <= 2)
    .reverse()
    .map((r): SentText => {
      const to = r.to_person_ids[0] ?? '';
      const at = iso(r.sent_at)!;
      const before = r.prev_at
        ? { out: !!r.prev_out, at: iso(r.prev_at)! }
        : seen.has(to)
          ? { out: true, at: seen.get(to)! }
          : undefined;
      seen.set(to, at);
      return {
        text: r.body_text,
        at,
        move: moveOf(before, at),
        toThem: r.to_them,
        standing: standingOf({ title: r.title, headline: r.headline }),
        orbitWrote: r.orbit_wrote,
        names: [r.first_name, r.last_name].filter((n): n is string => !!n && n.trim().length > 1),
      };
    });
  return out.reverse();
}
