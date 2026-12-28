/**
 * LinkedIn (through Unipile) into orbit rows (§12.3):
 *   relations → people with linkedin_member / linkedin_slug identities (source linkedin_relation, created at the
 *               connection date, which is how the tie score knows they are connected) and a current employment
 *               affiliation read from the headline ("Designer at Figma"); a new employer closes the old one (§1.7);
 *               a message kept for after they accept a request becomes a ready draft (sending/requests.ts);
 *   chats     → threads (provider linkedin) and messages for chats with at most 3 attendees. A message is the
 *               user's own (outbound) when Unipile marks it is_sender or its sender is the user's member id; it is
 *               never stored as inbound. Unipile's chat and message ids belong to one Unipile account, so after a
 *               reconnect under a new account the same message arrives under a new id: one that is stored already
 *               (same person, direction, time and words) is not stored again.
 * Used by sync.linkedin and by the Unipile webhooks; `recordLinkedinSend` records a message Orbit itself sent.
 * Whatever is stored moves the people's chats' reply and send times (chatTimes.ts).
 */
import { normalizeLinkedInUrl } from '@orbit/core/text/normalize';
import type { Db } from '../db.ts';
import { largestLinkedInImage } from '../providers/linkedinCompanies.ts';
import { parseHeadline, type UnipileRelation, unipileTime } from '../providers/unipileSync.ts';
import type { Queue } from '../queue.ts';
import { readyAfterAccept } from '../sending/requests.ts';
import { keepChatTimesQuietly } from './chatTimes.ts';
import { recountThread } from './gmail.ts';
import { type Incoming, resolvePeople, upsertOrganization } from './people.ts';
import { rowsJson, type SelfInfo } from './util.ts';

export const CHAT_MAX_ATTENDEES = 3;

export interface RelationInput {
  memberId: string;
  publicIdentifier?: string | null;
  profileUrl?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  headline?: string | null;
  photoUrl?: string | null;
  connectedAt?: string;
}

export function relationFromUnipile(r: UnipileRelation): RelationInput | undefined {
  if (!r.member_id) return undefined;
  return {
    memberId: r.member_id,
    publicIdentifier: r.public_identifier,
    profileUrl: r.public_profile_url,
    firstName: r.first_name,
    lastName: r.last_name,
    headline: r.headline,
    photoUrl:
      largestLinkedInImage(r.profile_picture_url_large, r.profile_picture_url) ?? r.profile_picture_url,
    connectedAt: unipileTime(r.created_at),
  };
}

/** Relations into people, identities and affiliations; returns member id → person id. */
export async function ingestRelations(
  db: Db,
  userId: string,
  relations: RelationInput[],
  now: Date,
  /** the send queue: a follow-up the student approved with the request is queued for a few minutes after the accept */
  opts: { queue?: Queue } = {},
): Promise<{ byMember: Map<string, string>; created: number }> {
  const items: Incoming[] = relations.map((r) => {
    const { title, company } = parseHeadline(r.headline);
    return {
      key: `li:${r.memberId}`,
      linkedinMemberId: r.memberId,
      linkedinSlug: r.publicIdentifier ?? undefined,
      linkedinUrl: normalizeLinkedInUrl(r.profileUrl) ?? undefined,
      firstName: r.firstName ?? undefined,
      lastName: r.lastName ?? undefined,
      name: r.fullName ?? undefined,
      headline: r.headline ?? undefined,
      title,
      companyRaw: company,
      photoUrl: r.photoUrl ?? undefined,
      source: 'linkedin',
      seenAt: r.connectedAt ?? now.toISOString(),
      identitySource: 'linkedin_relation',
      identityAt: r.connectedAt,
      // a relation is an accepted connection: the browser counts them as someone the student knows
      connectedAt: r.connectedAt ?? now.toISOString(),
    };
  });
  const res = await resolvePeople(db, userId, items, { now });
  const byMember = new Map<string, string>();
  const members = relations.map((r) => r.memberId);
  // a member first seen in a chat is now a connection
  await db.sql`
    update orbit.person_identities set source = 'linkedin_relation'
     where user_id = ${userId}::uuid and kind = 'linkedin_member' and value_norm = any(${members}::text[])
       and source <> 'linkedin_relation'`;
  for (const [i, r] of relations.entries()) {
    const pid = res.byKey.get(items[i]!.key);
    if (!pid) continue;
    byMember.set(r.memberId, pid);
    const { title, company } = parseHeadline(r.headline);
    if (company) await upsertCurrentEmployment(db, userId, pid, company, title, 'linkedin', now);
  }
  // a connection is an accepted request: a message kept for after they accept is ready to send now, or, approved
  // with the request, goes a few minutes after the accept (sending/requests.ts; never sent here)
  await readyAfterAccept(
    db,
    userId,
    relations.flatMap((r) => {
      const personId = byMember.get(r.memberId);
      return personId ? [{ personId, acceptedAt: r.connectedAt ?? null }] : [];
    }),
    now,
    { queue: opts.queue },
  );
  return { byMember, created: res.created.size };
}

/**
 * Title and company from the headline Orbit already holds, for people who have neither: connections synced before the
 * server read headlines the way the app does were left with a blank title and company (and so no logo). Reads no
 * LinkedIn; a batch a sync, so a big network is filled over a few passes. A profile read later still wins.
 */
export async function fillRolesFromHeadlines(
  db: Db,
  userId: string,
  now: Date,
  limit = 500,
): Promise<string[]> {
  const rows = await db.sql<{ id: string; headline: string }>`
    select id, headline from orbit.people
     where user_id = ${userId}::uuid and deleted_at is null and merged_into is null and not coalesce(is_self, false)
       and title is null and org_raw is null and headline is not null and headline <> ''
       and coalesce(roles_from_headline_at, 'epoch'::timestamptz) < ${HEADLINE_READER_SINCE}::timestamptz
     order by updated_at desc
     limit ${limit}`;
  const filled: string[] = [];
  for (const r of rows) {
    const { title, company } = parseHeadline(r.headline);
    if (company) await upsertCurrentEmployment(db, userId, r.id, company, title, 'linkedin', now);
    else if (title)
      await db.sql`update orbit.people set title = ${title} where id = ${r.id}::uuid and title is null`;
    if (title || company) filled.push(r.id);
  }
  // each row is read once by this reader, filled or not, so a headline with no role in it is not read every pass
  if (rows.length)
    await db.sql`update orbit.people set roles_from_headline_at = ${now.toISOString()}::timestamptz
                  where id = any(${rows.map((r) => r.id)}::uuid[])`;
  return filled;
}
/** when this headline reader replaced the old one: rows read before it are read again */
const HEADLINE_READER_SINCE = '2026-11-11T00:00:00Z';

/**
 * The person's current employer: kept when it is the same organization, otherwise the previous current LinkedIn
 * employment is closed and a new one opened, and people.org_id / org_raw / title follow it.
 */
export async function upsertCurrentEmployment(
  db: Db,
  userId: string,
  personId: string,
  company: string,
  title: string | undefined,
  source: string,
  now: Date,
): Promise<void> {
  const orgId = await upsertOrganization(db, userId, company);
  if (!orgId) return;
  const current = await db.sql<{ id: string; org_id: string | null; source: string }>`
    select id, org_id, source from orbit.affiliations
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and kind = 'employment' and is_current`;
  const same = current.find((a) => a.org_id === orgId);
  if (same) {
    if (title)
      await db.sql`update orbit.affiliations set title = coalesce(title, ${title}) where id = ${same.id}::uuid`;
    return;
  }
  const today = now.toISOString().slice(0, 10);
  await db.sql`
    update orbit.affiliations set is_current = false, end_date = coalesce(end_date, ${today}::date)
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and kind = 'employment' and is_current
       and source = ${source}`;
  await db.sql`
    insert into orbit.affiliations (user_id, person_id, org_id, org_raw, kind, title, is_current, source)
    select ${userId}::uuid, ${personId}::uuid, ${orgId}::uuid, ${company.trim()}, 'employment', ${title ?? null},
           true, ${source}
     where not exists (
       -- another import of this person may have just added the same job
       select 1 from orbit.affiliations
        where person_id = ${personId}::uuid and kind = 'employment' and is_current and org_id = ${orgId}::uuid)`;
  await db.sql`
    update orbit.people set org_id = ${orgId}::uuid, org_raw = ${company.trim()}, title = coalesce(${title ?? null}, title)
     where id = ${personId}::uuid and user_id = ${userId}::uuid and not is_self`;
}

export interface ChatAttendeeInput {
  providerId?: string | null;
  attendeeId?: string | null;
  name?: string | null;
  profileUrl?: string | null;
  headline?: string | null;
  isSelf?: boolean;
}

export interface ChatMessageInput {
  id: string;
  text?: string | null;
  senderId?: string | null;
  timestamp?: string | number | null;
  isSender?: boolean | number | null;
  skip?: boolean;
}

/** True for the user's own message: Unipile's is_sender, or a sender that is one of the user's member ids. */
export function isOwnMessage(
  m: Pick<ChatMessageInput, 'isSender' | 'senderId'>,
  ownIds: Set<string>,
): boolean {
  return m.isSender === true || m.isSender === 1 || (!!m.senderId && ownIds.has(m.senderId));
}

export interface StoredChat {
  threadId: string;
  /** newly stored inbound messages (row id, external id, sent at) */
  inbound: { id: string; externalId: string; sentAt: string }[];
  inserted: number;
  personIds: string[];
}

/** One chat's messages into a linkedin thread; see the file comment. */
export async function storeChat(
  db: Db,
  userId: string,
  self: Pick<SelfInfo, 'selfId' | 'emails' | 'memberIds'>,
  /** `contentType`: Unipile's kind of chat (inmail, sponsored, linkedin_offer), kept on the thread for cold pitches */
  chat: { id: string; attendees: ChatAttendeeInput[]; contentType?: string | null },
  messages: ChatMessageInput[],
  now: Date,
  ownIds: Set<string>,
): Promise<StoredChat> {
  const others = chat.attendees.filter((a) => !a.isSelf && !(a.providerId && ownIds.has(a.providerId)));
  const items: Incoming[] = others
    .filter((a) => a.providerId)
    .map((a) => ({
      key: `li:${a.providerId}`,
      linkedinMemberId: a.providerId!,
      unipileAttendeeId: a.attendeeId ?? undefined,
      linkedinUrl: normalizeLinkedInUrl(a.profileUrl) ?? undefined,
      name: a.name ?? undefined,
      headline: a.headline ?? undefined,
      source: 'linkedin',
      identitySource: 'linkedin_chat',
    }));
  const res = await resolvePeople(db, userId, items, { now });
  const personOf = (providerId: string | null | undefined) =>
    providerId ? res.byKey.get(`li:${providerId}`) : undefined;
  let otherIds = [...new Set(others.map((a) => personOf(a.providerId)).filter((x): x is string => !!x))];
  // no one LinkedIn named could be told apart (an attendee without a member id): the person the chat is already
  // stored with, when there is one (a chat Orbit started records its person as it sends: recordLinkedinSend)
  if (!otherIds.length) {
    const [known] = await db.sql<{ ids: string[] }>`
      select participant_person_ids as ids from orbit.threads
       where user_id = ${userId}::uuid and provider = 'linkedin' and external_id = ${chat.id}`;
    if (known?.ids?.length === 1) otherIds = [...known.ids];
  }

  // what there is to store, less the messages stored already under another id (an earlier Unipile account's). The
  // match is the person, the direction, the time and the words; a body that retention has cleared is matched by its
  // snippet. One read for the chat, by (user_id, sent_at), which messages_sent_idx serves.
  const wanted: { m: ChatMessageInput; text: string; sentAt: string; own: boolean; from: string | null }[] =
    [];
  for (const m of messages) {
    if (m.skip) continue;
    const text = (m.text ?? '').trim();
    const sentAt = unipileTime(m.timestamp ?? null);
    if (!text || !sentAt) continue;
    const own = isOwnMessage(m, ownIds);
    const from = own ? null : (personOf(m.senderId) ?? (otherIds.length === 1 ? otherIds[0]! : null));
    wanted.push({ m, text, sentAt, own, from });
  }
  // text[] parameters, not JSON: the snippet is cut at 200 UTF-16 units as the stored one was, and travels the same way
  const twins = wanted.length
    ? await db.sql<{ i: number | string; thread_id: string }>`
        select r.i, x.thread_id
          from unnest(${wanted.map((w) => w.m.id)}::text[], ${wanted.map((w) => w.sentAt)}::timestamptz[],
                      ${wanted.map((w) => w.own)}::boolean[], ${wanted.map((w) => w.from)}::uuid[],
                      ${wanted.map((w) => w.text)}::text[], ${wanted.map((w) => w.text.slice(0, 200))}::text[])
               with ordinality as r(id, at, own, from_id, body, snip, i)
          join orbit.messages x
            on x.user_id = ${userId}::uuid and x.provider = 'linkedin' and x.sent_at = r.at
           and x.external_id <> r.id and x.direction = case when r.own then 'out' else 'in' end
           and x.from_person_id is not distinct from r.from_id
           and x.to_person_ids @> (case when r.own then ${otherIds}::uuid[] else '{}'::uuid[] end)
           and x.to_person_ids <@ (case when r.own then ${otherIds}::uuid[] else '{}'::uuid[] end)
           and (x.body_text = r.body or (x.body_text is null and x.snippet = r.snip))`
    : [];
  const already = new Set(twins.map((t) => Number(t.i) - 1));
  const fresh = wanted.filter((_, i) => !already.has(i));
  // every message of the chat is stored already, in the thread of the chat's earlier id: no second, empty thread
  if (!fresh.length && twins.length) {
    const [known] = await db.sql<{ id: string }>`
      select id from orbit.threads
       where user_id = ${userId}::uuid and provider = 'linkedin' and external_id = ${chat.id}`;
    if (!known) return { threadId: twins[0]!.thread_id, inbound: [], inserted: 0, personIds: otherIds };
  }

  const [thread] = await db.sql<{ id: string }>`
    insert into orbit.threads (user_id, provider, external_id, category, is_networking, content_type)
    values (${userId}::uuid, 'linkedin', ${chat.id}, 'networking', true, ${chat.contentType ?? null})
    on conflict (user_id, provider, external_id) do update
      set is_networking = true, content_type = coalesce(excluded.content_type, orbit.threads.content_type)
    returning id`;
  const threadId = thread!.id;
  const out: StoredChat = { threadId, inbound: [], inserted: 0, personIds: otherIds };
  const stored = new Map(
    fresh.length
      ? (
          await db.sql<{ id: string; external_id: string }>`
            insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id,
                                        to_person_ids, sent_at, snippet, body_text)
            select ${userId}::uuid, ${threadId}::uuid, 'linkedin', r.id, case when r.own then 'out' else 'in' end,
                   r.from_id, case when r.own then ${otherIds}::uuid[] else '{}'::uuid[] end, r.at, r.snippet, r.body
              from jsonb_to_recordset(${rowsJson(
                fresh.map(({ m, text, sentAt, own, from }) => ({
                  id: m.id,
                  own,
                  from_id: from,
                  at: sentAt,
                  snippet: text.slice(0, 200),
                  body: text,
                })),
              )}::jsonb) as r(id text, own boolean, from_id uuid, at timestamptz, snippet text, body text)
            on conflict (user_id, provider, external_id) do nothing
            returning id, external_id`
        ).map((r) => [r.external_id, r.id])
      : [],
  );
  for (const { m, sentAt, own } of fresh) {
    const id = stored.get(m.id);
    if (!id) continue;
    stored.delete(m.id);
    out.inserted++;
    if (!own) out.inbound.push({ id, externalId: m.id, sentAt });
  }
  await recountThread(db, threadId, self);
  // everyone in the chat is on the thread, written or not
  if (otherIds.length)
    await db.sql`
      update orbit.threads set
        participant_person_ids = array(select distinct x from unnest(participant_person_ids || ${otherIds}::uuid[]) x),
        participant_count = greatest(participant_count,
          cardinality(array(select distinct x from unnest(participant_person_ids || ${otherIds}::uuid[]) x)))
       where id = ${threadId}::uuid`;
  // the people's chats get their reply and send times (chatTimes.ts)
  if (out.inserted) await keepChatTimesQuietly(db, userId, { threadIds: [threadId] });
  return out;
}

/**
 * A LinkedIn message Orbit just sent from the student's account (sending/send.ts), recorded at once: its chat as a
 * linkedin thread with the person on it (linked to their chat in Orbit, when they have one) and the message itself,
 * outbound, under Unipile's own message id. The webhook's and the sync's copies of the same message carry that id, so
 * they are not stored again, and the person's answer lands in this thread. Before this, a chat Orbit started was
 * stored only if Unipile's webhook or the hourly sync saw it, and a reply had nothing to attach to. A connection
 * request opens no chat: there is nothing to record until they accept and write. Returns the thread's id.
 */
export async function recordLinkedinSend(
  db: Db,
  userId: string,
  self: Pick<SelfInfo, 'selfId' | 'emails'>,
  sent: {
    /** Unipile's chat id */
    chatExternalId: string;
    /** Unipile's message id */
    messageId: string;
    personId: string;
    /** the person's chat in Orbit */
    chatId?: string | null;
    text: string;
    at: string;
  },
): Promise<string> {
  const text = sent.text.trim();
  const [thread] = await db.sql<{ id: string }>`
    insert into orbit.threads (user_id, provider, external_id, category, is_networking, participant_person_ids,
                               participant_count, chat_id)
    values (${userId}::uuid, 'linkedin', ${sent.chatExternalId}, 'networking', true, ${[sent.personId]}::uuid[], 1,
            ${sent.chatId ?? null}::uuid)
    on conflict (user_id, provider, external_id) do update set
      is_networking = true,
      chat_id = coalesce(orbit.threads.chat_id, excluded.chat_id),
      participant_person_ids = array(select distinct x from unnest(orbit.threads.participant_person_ids
                                                                   || excluded.participant_person_ids) x),
      participant_count = greatest(orbit.threads.participant_count,
        cardinality(array(select distinct x from unnest(orbit.threads.participant_person_ids
                                                        || excluded.participant_person_ids) x)))
    returning id`;
  const threadId = thread!.id;
  await db.sql`
    insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_person_id, to_person_ids,
                                sent_at, snippet, body_text)
    values (${userId}::uuid, ${threadId}::uuid, 'linkedin', ${sent.messageId}, 'out', null, ${[sent.personId]}::uuid[],
            ${sent.at}::timestamptz, ${text.slice(0, 200)}, ${text})
    on conflict (user_id, provider, external_id) do nothing`;
  await recountThread(db, threadId, self);
  // the counts above rebuild the participants from the messages: the person stays on, whoever else is in the chat
  await db.sql`
    update orbit.threads set
      participant_person_ids = array(select distinct x from unnest(participant_person_ids || ${[sent.personId]}::uuid[]) x),
      participant_count = greatest(participant_count, 1)
     where id = ${threadId}::uuid and not (participant_person_ids @> array[${sent.personId}::uuid])`;
  return threadId;
}
