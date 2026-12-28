/**
 * Entity resolution in batches (§1.3, §12.3). One page of addresses and profiles is resolved together:
 *   1. person_identities by value_norm (email, LinkedIn member id, LinkedIn slug), and people by the same columns;
 *   2. for the rest, candidates by blocking keys: name_norm, last name (for first-name variants), and the address
 *      domain (for bare addresses at a company);
 *   3. core `resolveIdentity` on each, with the user's do_not_merge pairs:
 *        match / ≥ 0.92  → the identity is added to that person (and the same-mailbox proof merges a LinkedIn-only
 *                          namesake into it),
 *        0.6–0.92        → a new person plus an open merge_suggestions row,
 *        below           → a new person.
 * Role inboxes, applicant-tracking and other automated senders never become people (§1.7), and neither does anything
 * else that is not a person: an organisation, an event, a team or a system, read by core `isNotAPerson`
 * (entity/notPerson.ts) from the name and the address. Someone the student wrote to is a person unless the address
 * itself says otherwise (`Incoming.acted`). The self person is found through its identities only. Identities are inserted with on conflict do nothing.
 *
 * One call is one transaction under a per-user advisory lock, so two ingests for the same user (the webhook storing a
 * message while the worker files a page of relations) resolve one after the other: the second finds the person the
 * first created instead of creating them again.
 */

import { isNotAPerson } from '@orbit/core/entity/notPerson';
import {
  assumeSamePair,
  doNotMergeKey,
  type IncomingIdentity,
  isPersonalEmailDomain,
  isPlaceholderName,
  resolveIdentity,
} from '@orbit/core/entity/resolve';
import {
  companyIdentity,
  companyKeyAlternatives,
  emailDomain,
  emailLocalPart,
  isLinkedInMemberId,
  linkedInProfileUrl,
  linkedInSlug,
  nameFromParts,
  normalizeEmail,
  normalizeLinkedInUrl,
  parseName,
} from '@orbit/core/text/normalize';
import type { Person, PersonSource } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { linkedInImageSize } from '../providers/linkedinCompanies.ts';
import { refuseSocialMerge, SocialMergeRefused } from '../social/links.ts';
import { KEPT_FIELDS, type MergeUndo, MOVED_LISTS, pick } from './unmerge.ts';
import { PERSON_COLUMNS, toPerson } from './util.ts';

export type IngestSource = 'gmail' | 'calendar' | 'contacts' | 'linkedin';

export interface Incoming {
  /** the caller's key for this item; the result maps it to a person id */
  key: string;
  email?: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  linkedinMemberId?: string;
  linkedinUrl?: string;
  /** LinkedIn public identifier */
  linkedinSlug?: string;
  unipileAttendeeId?: string;
  companyRaw?: string;
  title?: string;
  headline?: string;
  location?: string;
  photoUrl?: string;
  source: IngestSource;
  /** when the source first saw them */
  seenAt?: string;
  /** the identity rows' source (default: the item's source) and creation time (a LinkedIn connection date) */
  identitySource?: string;
  identityAt?: string;
  /** when the student connected with them on LinkedIn: people.linkedin_connected_on, kept once set */
  connectedAt?: string;
  /**
   * The student's own action: they wrote to this address (a recipient of their mail, or the sender in a thread they
   * wrote in). Then only an address that is a shared or no-reply inbox by its own words is refused; what Orbit infers
   * from the name and the shape of the address does not count. Saved contacts are the student's own doing too.
   */
  acted?: boolean;
}

export interface ResolveResult {
  /** item key → person id (absent: not a person, or not created) */
  byKey: Map<string, string>;
  /** people created by this call */
  created: Set<string>;
  /** people merged away by this call (loser → survivor) */
  merged: Map<string, string>;
}

const CORE_SOURCE: Record<IngestSource, PersonSource> = {
  gmail: 'gmail',
  calendar: 'calendar',
  contacts: 'gmail',
  linkedin: 'linkedin_csv',
};

/** "priya.patel", "erodriguez" for erodriguez@x: a header name that is only the address handle is no name. */
export function isHandle(name: string | undefined, email: string | undefined): boolean {
  const t = (name ?? '').trim();
  if (!t || /\s/.test(t)) return false;
  if (t.includes('@')) return true;
  if (/^[\p{L}\d]+(?:[._][\p{L}\d]+)+$/u.test(t)) return true;
  if (!email) return false;
  const squash = (x: string) => x.toLowerCase().replace(/[._+-]/g, '');
  return squash(t) === squash(emailLocalPart(email.toLowerCase()).replace(/\+.*$/, ''));
}

/**
 * An address that is not a person: role inboxes, ATS and no-reply senders, notification and team addresses, and
 * organisations, events and systems by their name or the shape of their address (core entity/notPerson.ts).
 */
export function notAPerson(email: string | undefined, name?: string, acted = false): boolean {
  if (!email?.includes('@')) return false;
  return isNotAPerson(email, name, { acted });
}

function slugOf(i: Incoming): string | undefined {
  if (i.linkedinSlug) return i.linkedinSlug.toLowerCase();
  return linkedInSlug(i.linkedinUrl) ?? undefined;
}

function urlOf(i: Incoming): string | undefined {
  const fromUrl = normalizeLinkedInUrl(i.linkedinUrl);
  if (fromUrl) return linkedInProfileUrl(fromUrl, i.linkedinMemberId);
  // a member id keeps its case in the link (lowercased, LinkedIn does not know it); a public name is lower case
  if (isLinkedInMemberId(i.linkedinSlug)) return `https://www.linkedin.com/in/${i.linkedinSlug}`;
  const slug = slugOf(i);
  return slug ? `https://www.linkedin.com/in/${slug}` : undefined;
}

/** The item's real name, if it has one. */
function nameOf(i: Incoming) {
  if (i.firstName || i.lastName) return nameFromParts(i.firstName, i.lastName);
  if (!i.name || isHandle(i.name, i.email)) return parseName('');
  return parseName(i.name);
}

/**
 * The user's organization of this name, created when it is new. A known one is only read: the upsert that returned
 * its id rewrote the row every time (96,719 updates of 2,807 rows), and the name a row was created with is kept
 * anyway. `known` (normalized name → id) spares the read within one batch.
 *
 * The name is matched by the company it names (core companyIdentity): "Clean • YC F26" and "Clean (YC W24)" find the
 * student's Clean. When no organization has the name's own key, a site the student lists on an organization finds
 * that one, and then a site's name without its try/get/use prefix ("tryclean.ai" finds Clean) or a name without a last
 * "AI" ("Character AI" finds Character), so a new ingest lands on the row the student already has.
 */
export async function upsertOrganization(
  db: Db,
  userId: string,
  name: string | undefined,
  known?: Map<string, string>,
): Promise<string | null> {
  const id = companyIdentity(name);
  const norm = id.key;
  if (!name || !norm) return null;
  const cached = known?.get(norm);
  if (cached) return cached;
  const alts = companyKeyAlternatives(id);
  const site = id.domain ?? null;
  // most names hold no site: then the names' own index answers, and the student's other companies are not read
  // (an import asks this for every person, so reading them all grew with the network)
  const rows = site
    ? await db.sql<{ id: string; name_norm: string; listed: boolean | null }>`
        select id, name_norm, ${site}::text = any(domains) as listed from orbit.organizations
         where user_id = ${userId}::uuid
           and (name_norm = any(${[norm, ...alts]}::text[]) or ${site}::text = any(domains))
         order by created_at, id`
    : await db.sql<{ id: string; name_norm: string; listed: boolean | null }>`
        select id, name_norm, null::boolean as listed from orbit.organizations
         where user_id = ${userId}::uuid and name_norm = any(${[norm, ...alts]}::text[])
         order by created_at, id`;
  const have =
    rows.find((r) => r.name_norm === norm) ??
    rows.find((r) => r.listed === true) ??
    alts.map((k) => rows.find((r) => r.name_norm === k)).find((r) => r !== undefined);
  // on conflict: another writer created it between the read and the insert
  const [row] = have
    ? [have]
    : await db.sql<{ id: string }>`
        insert into orbit.organizations (user_id, name, name_norm) values (${userId}::uuid, ${name.trim()}, ${norm})
        on conflict (user_id, name_norm) do update set name = orbit.organizations.name
        returning id`;
  if (row?.id) known?.set(norm, row.id);
  return row?.id ?? null;
}

interface Ctx {
  db: Db;
  userId: string;
  now: Date;
  people: Person[];
  doNotMerge: Set<string>;
  orgDomains: Map<string, string[]>;
  result: ResolveResult;
  /** identities the user already has (`kind:value_norm`), whoever owns them: inserting one again does nothing */
  identities: Set<string>;
  /** organizations met in this batch (normalized name → id) */
  orgIds: Map<string, string>;
}

/** The lock two ingests for one user queue on (resolvePeople); held to the end of the caller's transaction. */
export const peopleLockKey = (userId: string) => `orbit.people:${userId}`;

export async function resolvePeople(
  db: Db,
  userId: string,
  input: Incoming[],
  opts: { now: Date; create?: boolean },
): Promise<ResolveResult> {
  const result: ResolveResult = { byKey: new Map(), created: new Set(), merged: new Map() };
  const create = opts.create ?? true;
  const items: Incoming[] = [];
  const seenKey = new Set<string>();
  for (const raw of input) {
    if (seenKey.has(raw.key)) continue;
    seenKey.add(raw.key);
    items.push(raw);
  }
  if (!items.length) return result;
  // 34 pairs of people shared a linkedin_member_id on 2026-11-24, each pair created within 5 seconds: the webhook
  // and the worker both looked, both found nobody and both created. The lock makes the second wait for the first's
  // commit, and it then reads the person the first created. Inside a caller's transaction the lock is held until
  // that one commits, which is when its people become visible to anyone else.
  return db.begin(async (tx) => {
    await tx.sql`select pg_advisory_xact_lock(hashtextextended(${peopleLockKey(userId)}, 0))`;
    return resolveLocked(tx, userId, items, { now: opts.now, create }, result);
  });
}

async function resolveLocked(
  db: Db,
  userId: string,
  items: Incoming[],
  opts: { now: Date; create: boolean },
  result: ResolveResult,
): Promise<ResolveResult> {
  const { create } = opts;
  // 1. exact identities
  const emails = [...new Set(items.filter((i) => i.email).map((i) => normalizeEmail(i.email!)))];
  const members = [...new Set(items.map((i) => i.linkedinMemberId).filter((x): x is string => !!x))];
  const slugs = [...new Set(items.map(slugOf).filter((x): x is string => !!x))];
  const attendees = [...new Set(items.map((i) => i.unipileAttendeeId).filter((x): x is string => !!x))];
  const hits = await db.sql<{ kind: string; value: string; person_id: string; stored: boolean }>`
    select pi.kind, pi.value_norm as value, coalesce(p.merged_into, p.id) as person_id, true as stored
      from orbit.person_identities pi join orbit.people p on p.id = pi.person_id
     where pi.user_id = ${userId}::uuid and p.deleted_at is null
       and ((pi.kind = 'email' and pi.value_norm = any(${emails}::text[]))
         or (pi.kind = 'linkedin_member' and pi.value_norm = any(${members}::text[]))
         or (pi.kind = 'linkedin_slug' and pi.value_norm = any(${slugs}::text[]))
         or (pi.kind = 'unipile_attendee' and pi.value_norm = any(${attendees}::text[])))
    union all
    select 'email', p.primary_email, coalesce(p.merged_into, p.id), false from orbit.people p
     where p.user_id = ${userId}::uuid and p.deleted_at is null and p.primary_email = any(${emails}::text[])
    union all
    select 'linkedin_member', p.linkedin_member_id, coalesce(p.merged_into, p.id), false from orbit.people p
     where p.user_id = ${userId}::uuid and p.deleted_at is null and p.linkedin_member_id = any(${members}::text[])
    union all
    select 'linkedin_slug', p.linkedin_slug, coalesce(p.merged_into, p.id), false from orbit.people p
     where p.user_id = ${userId}::uuid and p.deleted_at is null and p.linkedin_slug = any(${slugs}::text[])`;
  const byIdentity = new Map(hits.map((h) => [`${h.kind}:${h.value}`, h.person_id]));
  // the identity rows among the hits: nine in ten identities an ingest brings are stored already, and are not
  // inserted again only to conflict (a people column that matched is not an identity row, so it is not in here)
  const identities = new Set(hits.filter((h) => h.stored).map((h) => `${h.kind}:${h.value}`));
  const found = (i: Incoming): string | undefined =>
    (i.linkedinMemberId && byIdentity.get(`linkedin_member:${i.linkedinMemberId}`)) ||
    (i.email && byIdentity.get(`email:${normalizeEmail(i.email)}`)) ||
    (slugOf(i) && byIdentity.get(`linkedin_slug:${slugOf(i)}`)) ||
    undefined;

  const misses: Incoming[] = [];
  const known: { item: Incoming; personId: string }[] = [];
  for (const i of items) {
    const pid = found(i);
    if (pid) known.push({ item: i, personId: pid });
    else if (
      !(
        i.email &&
        notAPerson(i.email, i.name, i.acted ?? i.source === 'contacts') &&
        !i.linkedinMemberId &&
        !slugOf(i)
      )
    )
      misses.push(i);
  }

  // 2. candidates for the rest, by blocking keys
  const names = new Set<string>();
  const lasts = new Set<string>();
  const domains = new Set<string>();
  // blocking keys for the misses, and for known addresses that arrive under a name (a same-mailbox proof may merge
  // a LinkedIn-only namesake into the owner)
  for (const i of [...misses, ...known.filter((k) => k.item.email).map((k) => k.item)]) {
    const n = nameOf(i);
    if (n.normalized) names.add(n.normalized);
    if (n.last) lasts.add(n.last.toLowerCase());
    if (i.email) {
      const d = emailDomain(normalizeEmail(i.email));
      if (d && !isPersonalEmailDomain(d)) domains.add(d);
    }
  }
  const knownIds = [...new Set(known.map((k) => k.personId))];
  const rows =
    misses.length || knownIds.length
      ? await db.query<Record<string, unknown>>(
          `select ${PERSON_COLUMNS} from orbit.people p
          where p.user_id = $1::uuid and p.deleted_at is null and p.merged_into is null and not p.is_self
            and (p.name_norm = any($2::text[]) or lower(p.last_name) = any($3::text[]) or p.id = any($5::uuid[])
              or exists (select 1 from orbit.person_identities pi where pi.person_id = p.id and pi.kind = 'email'
                           and split_part(pi.value_norm, '@', 2) = any($4::text[])))
          limit 5000`,
          [userId, [...names], [...lasts], [...domains], knownIds],
        )
      : [];
  const ids = rows.map((r) => r.id as string);
  const idRows = ids.length
    ? await db.sql<{ person_id: string; kind: string; value_norm: string }>`
        select person_id, kind, value_norm from orbit.person_identities
         where user_id = ${userId}::uuid and person_id = any(${ids}::uuid[])`
    : [];
  const idsBy = new Map<string, { kind: string; value_norm: string }[]>();
  for (const r of idRows) {
    const arr = idsBy.get(r.person_id) ?? [];
    arr.push(r);
    idsBy.set(r.person_id, arr);
  }
  const people = rows.map((r) => toPerson(r, idsBy.get(r.id as string)));
  const dnm = await db.sql<{ person_a: string; person_b: string }>`
    select person_a, person_b from orbit.do_not_merge where user_id = ${userId}::uuid`;
  const orgs = await db.sql<{ id: string; domains: string[] }>`
    select id, domains from orbit.organizations
     where user_id = ${userId}::uuid and cardinality(domains) > 0`;
  const ctx: Ctx = {
    db,
    userId,
    now: opts.now,
    people,
    doNotMerge: new Set(dnm.map((d) => doNotMergeKey(d.person_a, d.person_b))),
    orgDomains: new Map(orgs.map((o) => [o.id, o.domains])),
    result,
    identities,
    orgIds: new Map(),
  };

  for (const k of known) {
    result.byKey.set(k.item.key, k.personId);
    await attach(ctx, k.personId, k.item);
    const n = nameOf(k.item);
    if (!k.item.email || !n.full) continue;
    const d = resolveIdentity(
      { email: k.item.email, displayName: n.full, source: CORE_SOURCE[k.item.source] },
      { people: ctx.people, doNotMerge: ctx.doNotMerge, orgDomains: ctx.orgDomains },
    );
    if (d.kind === 'match' && d.personId === k.personId)
      for (const other of d.mergeWith ?? []) await absorb(ctx, k.personId, other);
  }

  // 3. resolveIdentity, one at a time, so later items see the people earlier ones created
  for (const i of misses) {
    // an earlier item of this batch may have added the same address or profile
    const again = ctx.people.find(
      (p) =>
        (i.email && p.emails.includes(normalizeEmail(i.email))) ||
        (i.linkedinMemberId && p.linkedinMemberId === i.linkedinMemberId),
    );
    if (again) {
      result.byKey.set(i.key, again.id);
      await attach(ctx, again.id, i);
      continue;
    }
    const n = nameOf(i);
    const inc: IncomingIdentity = {
      email: i.email,
      linkedinUrl: urlOf(i),
      displayName: n.full || undefined,
      firstName: i.firstName,
      lastName: i.lastName,
      companyRaw: i.companyRaw,
      title: i.title,
      source: CORE_SOURCE[i.source],
    };
    const d = resolveIdentity(inc, {
      people: ctx.people,
      doNotMerge: ctx.doNotMerge,
      orgDomains: ctx.orgDomains,
    });
    if (d.kind === 'role') continue;
    if (d.kind === 'match' || d.kind === 'probable') {
      result.byKey.set(i.key, d.personId);
      await attach(ctx, d.personId, i);
      if (d.kind === 'match') for (const other of d.mergeWith ?? []) await absorb(ctx, d.personId, other);
      continue;
    }
    if (!create) continue;
    const pid = await createPerson(ctx, i);
    result.byKey.set(i.key, pid);
    if (d.kind === 'suggest') await suggestMerge(db, userId, d.personId, pid, d.score, d.features);
  }
  return result;
}

/** The same-mailbox proof (core `mergeWith`): the LinkedIn-only namesake becomes the address's owner. */
async function absorb(ctx: Ctx, survivor: string, loser: string) {
  const merged = await mergePeople(ctx.db, ctx.userId, survivor, loser).catch((e) => {
    // someone who owns a social account stays a person of their own (plan 43 §3.4)
    if (e instanceof SocialMergeRefused) return false;
    throw e;
  });
  if (!merged) return;
  ctx.result.merged.set(loser, survivor);
  const gone = ctx.people.find((p) => p.id === loser);
  const kept = ctx.people.find((p) => p.id === survivor);
  if (gone && kept) {
    kept.linkedinMemberId ??= gone.linkedinMemberId;
    kept.linkedinSlug ??= gone.linkedinSlug;
    kept.linkedinUrl ??= gone.linkedinUrl;
    kept.currentOrganizationRaw ??= gone.currentOrganizationRaw;
  }
  ctx.people = ctx.people.filter((p) => p.id !== loser);
  for (const [k, v] of ctx.result.byKey) if (v === loser) ctx.result.byKey.set(k, survivor);
}

async function insertIdentities(ctx: Ctx, personId: string, i: Incoming) {
  const src = i.identitySource ?? i.source;
  const at = i.identityAt ?? ctx.now.toISOString();
  const rows: [string, string, string][] = [];
  if (i.email?.includes('@')) rows.push(['email', normalizeEmail(i.email), i.email.trim()]);
  if (i.linkedinMemberId) rows.push(['linkedin_member', i.linkedinMemberId, i.linkedinMemberId]);
  const slug = slugOf(i);
  if (slug) rows.push(['linkedin_slug', slug, urlOf(i) ?? slug]);
  if (i.unipileAttendeeId) rows.push(['unipile_attendee', i.unipileAttendeeId, i.unipileAttendeeId]);
  for (const [kind, norm, raw] of rows) {
    if (ctx.identities.has(`${kind}:${norm}`)) continue;
    await ctx.db.sql`
      insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source, created_at)
      values (${ctx.userId}::uuid, ${personId}::uuid, ${kind}, ${norm}, ${raw}, ${src}, ${at}::timestamptz)
      on conflict (user_id, kind, value_norm) do nothing`;
    ctx.identities.add(`${kind}:${norm}`);
  }
}

/** The width in a LinkedIn picture link's name, as linkedInImageSize reads it. */
const PHOTO_SIZE = '(?:shrink|scale|crop)_([0-9]+)_[0-9]+';

/** A stored photo a newer LinkedIn link may replace: LinkedIn's own (they expire) or a Gravatar. */
const REPLACEABLE_PHOTO = '^https?://([a-z0-9-]+\\.)*(licdn\\.com|gravatar\\.com)/';

/**
 * When a LinkedIn picture link stops working (its `e=`, seconds since 1970); 0 for a link that carries none or is not
 * LinkedIn's, which never replaces a photo Orbit already has.
 */
export function linkedInPhotoExpiry(url: string | undefined | null): number {
  if (!url) return 0;
  try {
    const u = new URL(url);
    if (u.hostname !== 'licdn.com' && !u.hostname.endsWith('.licdn.com')) return 0;
    const e = Number(u.searchParams.get('e'));
    return Number.isFinite(e) && e > 0 ? Math.floor(e) : 0;
  } catch {
    return 0;
  }
}

/** Adds the item's identities to a known person and fills what the person lacks (a real name for a stand-in). */
async function attach(ctx: Ctx, personId: string, i: Incoming) {
  await insertIdentities(ctx, personId, i);
  const p = ctx.people.find((x) => x.id === personId);
  const n = nameOf(i);
  const rename = !!p && !!n.full && isPlaceholderName(p);
  const orgId = i.companyRaw ? await upsertOrganization(ctx.db, ctx.userId, i.companyRaw, ctx.orgIds) : null;
  const slug = slugOf(i) ?? null;
  // an address the person wrote from takes the place of one Orbit only built or found invalid, and nothing is left
  // saying it is unconfirmed (a guess used to stay for good, even after they replied from their real address)
  const email = i.email ? normalizeEmail(i.email) : null;
  const size = linkedInImageSize(i.photoUrl);
  await ctx.db.sql`
    update orbit.people set
      display_name = case when ${rename}::boolean then ${n.full} else display_name end,
      first_name = case when ${rename}::boolean then ${n.first || null} else first_name end,
      last_name = case when ${rename}::boolean then ${n.last || null} else last_name end,
      name_norm = case when ${rename}::boolean then ${n.normalized || null} else name_norm end,
      primary_email = case
        when ${email}::text is not null
             and (primary_email is null or email_confidence in ('pattern', 'guess', 'invalid'))
          then ${email}
        else primary_email end,
      email_confidence = case
        when ${email}::text is not null and email_confidence in ('pattern', 'guess', 'invalid') then null
        else email_confidence end,
      linkedin_member_id = coalesce(linkedin_member_id, ${i.linkedinMemberId ?? null}),
      linkedin_slug = coalesce(linkedin_slug, ${slug}),
      linkedin_url = coalesce(linkedin_url, ${urlOf(i) ?? null}),
      headline = coalesce(headline, ${i.headline ?? null}),
      title = coalesce(title, ${i.title ?? null}),
      org_id = coalesce(org_id, ${orgId}::uuid),
      org_raw = coalesce(org_raw, ${orgId ? i.companyRaw!.trim() : null}),
      location = coalesce(location, ${i.location ?? null}),
      photo_url = case
        when ${i.photoUrl ?? null}::text is null then photo_url
        when photo_url is null then ${i.photoUrl ?? null}::text
        -- LinkedIn's picture links expire after a few weeks: a newer one replaces an older one (or a Gravatar), so
        -- every pass over the connections keeps the photos working; a photo from anywhere else is kept
        when ${linkedInPhotoExpiry(i.photoUrl)}::bigint > 0 and photo_url ~* ${REPLACEABLE_PHOTO}
             and case
               -- LinkedIn's lists give any size, now 100 pixels wide and now 800: the larger one is kept while it works
               when ${size}::int > 0 and ${size}::int < coalesce(substring(photo_url from ${PHOTO_SIZE})::int, 0)
                    and coalesce(substring(photo_url from '[?&]e=([0-9]+)')::bigint, 0)
                        > extract(epoch from now() + interval '7 days')
                 then false
               when coalesce(substring(photo_url from ${PHOTO_SIZE})::int, 0) between 1 and ${size}::int - 1
                    and ${linkedInPhotoExpiry(i.photoUrl)}::bigint > extract(epoch from now() + interval '1 day')
                 then true
               else coalesce(substring(photo_url from '[?&]e=([0-9]+)')::bigint, 0) < ${linkedInPhotoExpiry(i.photoUrl)}::bigint
             end
          then ${i.photoUrl ?? null}::text
        else photo_url end,
      sources = case when ${i.source} = any(sources) then sources else sources || ${[i.source]}::text[] end,
      first_seen_at = least(first_seen_at, ${i.seenAt ?? null}::timestamptz),
      linkedin_connected_on = coalesce(linkedin_connected_on, ${i.connectedAt ?? null}::timestamptz)
    where id = ${personId}::uuid and user_id = ${ctx.userId}::uuid and not is_self`;
  if (p) {
    if (i.email && !p.emails.includes(normalizeEmail(i.email))) p.emails.push(normalizeEmail(i.email));
    if (rename) {
      p.displayName = n.full;
      p.firstName = n.first;
      p.lastName = n.last;
      p.nameNormalized = n.normalized;
    }
    p.linkedinMemberId ??= i.linkedinMemberId;
    p.linkedinSlug ??= slug ?? undefined;
  }
}

async function createPerson(ctx: Ctx, i: Incoming): Promise<string> {
  const n = nameOf(i);
  const email = i.email ? normalizeEmail(i.email) : undefined;
  // a stand-in name: the address handle as written, which isPlaceholderName recognizes until a real name arrives
  const handle = i.email
    ? emailLocalPart(i.email.trim().toLowerCase().replace(/^.*</, '').replace(/>.*$/, '')).replace(
        /\+.*$/,
        '',
      )
    : '';
  const display = n.full || handle || slugOf(i) || 'Unknown';
  const orgId = i.companyRaw ? await upsertOrganization(ctx.db, ctx.userId, i.companyRaw, ctx.orgIds) : null;
  const slug = slugOf(i) ?? null;
  const [row] = await ctx.db.sql<Record<string, unknown>>`
    insert into orbit.people (user_id, display_name, first_name, last_name, name_norm, primary_email, headline, title,
                              org_id, org_raw, location, photo_url, linkedin_url, linkedin_slug, linkedin_member_id,
                              relationship_type, sources, first_seen_at, linkedin_connected_on)
    values (${ctx.userId}::uuid, ${display}, ${n.first || null}, ${n.last || null},
            ${n.normalized || display.toLowerCase()}, ${email ?? null}, ${i.headline ?? null}, ${i.title ?? null},
            ${orgId}::uuid, ${orgId ? i.companyRaw!.trim() : null}, ${i.location ?? null}, ${i.photoUrl ?? null},
            ${urlOf(i) ?? null}, ${slug}, ${i.linkedinMemberId ?? null},
            ${/recruit/i.test(i.title ?? '') ? 'recruiter' : null}, ${[i.source]}::text[],
            ${i.seenAt ?? ctx.now.toISOString()}::timestamptz, ${i.connectedAt ?? null}::timestamptz)
    returning *`;
  const id = row!.id as string;
  await insertIdentities(ctx, id, i);
  ctx.people.push(toPerson({ ...row!, id }, email ? [{ kind: 'email', value_norm: email }] : []));
  ctx.result.created.add(id);
  return id;
}

async function suggestMerge(
  db: Db,
  userId: string,
  a: string,
  b: string,
  score: number,
  features: object,
): Promise<void> {
  const open = await db.sql`
    select 1 from orbit.merge_suggestions
     where user_id = ${userId}::uuid and status = 'open'
       and ((person_a = ${a}::uuid and person_b = ${b}::uuid) or (person_a = ${b}::uuid and person_b = ${a}::uuid))`;
  if (open.length) return;
  // "are these the same person?" is never asked about something that is not a person
  const notPeople = await db.sql`
    select 1 from orbit.people
     where user_id = ${userId}::uuid and id = any(${[a, b]}::uuid[]) and hidden_reason = 'not_person'`;
  if (notPeople.length) return;
  await db.sql`
    insert into orbit.merge_suggestions (user_id, person_a, person_b, score, features)
    values (${userId}::uuid, ${a}::uuid, ${b}::uuid, ${score}::real, ${features}::jsonb)`;
}

const dedupeArray = (col: string) =>
  `array(select distinct x from unnest(array_replace(${col}, $2::uuid, $3::uuid)) x)`;

/**
 * Folds `loser` into `survivor`: identities, messages, threads, events, affiliations, pipeline rows and notes point
 * at the survivor; ties and the tie score of the loser are dropped (the next score run rebuilds them); the survivor
 * keeps its own fields and takes the loser's where it has none; the loser keeps `merged_into`. Never across a
 * do_not_merge pair.
 */
export async function mergePeople(
  db: Db,
  userId: string,
  survivor: string,
  loser: string,
  /**
   * `pickedByStudent`: the student picked which of the two stays after attaching an Instagram or X account (plan 43
   * §3.4, social/keep.ts). Their word is the merge, so the attached-account refusal and do_not_merge do not apply, and
   * what the account layer holds of the loser (its links, questions, lookups and text days) moves too.
   * `byStudent`: the student said the two are one person (a call matched to someone). Their word beats an earlier
   * "different people", and the merge can be undone like Orbit's own; a person with an attached account is refused.
   */
  o: { pickedByStudent?: boolean; byStudent?: boolean } = {},
): Promise<boolean> {
  if (survivor === loser) return false;
  const picked = !!o.pickedByStudent;
  // plan 43 §3.4: a person who owns an Instagram or X account is never merged; the account is attached instead
  if (!picked) await refuseSocialMerge(db, userId, [survivor, loser]);
  const [a, b] = survivor < loser ? [survivor, loser] : [loser, survivor];
  const blocked =
    picked || o.byStudent
      ? []
      : await db.sql`
    select 1 from orbit.do_not_merge where user_id = ${userId}::uuid
       and ((person_a = ${a}::uuid and person_b = ${b}::uuid) or (person_a = ${b}::uuid and person_b = ${a}::uuid))`;
  if (blocked.length) return false;
  return db.begin(async (tx) => {
    const p = [userId, loser, survivor];
    // What it takes to undo this merge is gathered as it goes and kept in its audit row (ingest/unmerge.ts): the two
    // people's fields as they are now, the ids of the rows pointed at the survivor, and the rows deleted.
    const was = await tx.query<{ id: string; row: Record<string, unknown> }>(
      `select q.id::text as id, to_jsonb(q) as row from orbit.people q
        where q.user_id = $1::uuid and q.id = any($2::uuid[])`,
      [userId, [survivor, loser]],
    );
    const fieldsOf = (id: string) => pick(was.find((r) => r.id === id.toLowerCase())?.row ?? {}, KEPT_FIELDS);
    const undo: MergeUndo = {
      v: 1,
      survivor: fieldsOf(survivor),
      loser: fieldsOf(loser),
      moved: {},
      deleted: {},
      survivorHadLabel: false,
    };
    const moved = (key: string, rows: { id: string }[]) => {
      if (rows.length) undo.moved[key] = rows.map((r) => r.id);
    };
    const gone = (table: string, rows: { row: Record<string, unknown> }[]) => {
      if (rows.length) undo.deleted[table] = rows.map((r) => r.row);
    };
    moved(
      'person_identities.person_id',
      await tx.query<{ id: string }>(
        `update orbit.person_identities set person_id = $3::uuid where user_id = $1::uuid and person_id = $2::uuid
         returning id`,
        p,
      ),
    );
    await tx.query(
      `update orbit.people s set
         primary_email = coalesce(s.primary_email, l.primary_email), headline = coalesce(s.headline, l.headline),
         title = coalesce(s.title, l.title), org_id = coalesce(s.org_id, l.org_id), org_raw = coalesce(s.org_raw, l.org_raw),
         location = coalesce(s.location, l.location), school = coalesce(s.school, l.school),
         photo_url = coalesce(s.photo_url, l.photo_url), linkedin_url = coalesce(s.linkedin_url, l.linkedin_url),
         linkedin_slug = coalesce(s.linkedin_slug, l.linkedin_slug),
         linkedin_member_id = coalesce(s.linkedin_member_id, l.linkedin_member_id),
         contact_mark = coalesce(s.contact_mark, l.contact_mark),
         sources = array(select distinct x from unnest(s.sources || l.sources) x),
         first_seen_at = least(s.first_seen_at, l.first_seen_at),
         last_interaction_at = greatest(s.last_interaction_at, l.last_interaction_at),
         do_not_contact = s.do_not_contact or l.do_not_contact
        from orbit.people l
       where s.id = $3::uuid and l.id = $2::uuid and s.user_id = $1::uuid and l.user_id = $1::uuid`,
      p,
    );
    await tx.query(
      `update orbit.people set merged_into = $3::uuid, primary_email = null, linkedin_member_id = null,
         linkedin_slug = null where id = $2::uuid and user_id = $1::uuid`,
      p,
    );
    moved(
      'messages.from_person_id',
      await tx.query<{ id: string }>(
        `update orbit.messages set from_person_id = $3::uuid where user_id = $1::uuid and from_person_id = $2::uuid
         returning id`,
        p,
      ),
    );
    // lists of people: which rows named the loser, and which named both (one entry is dropped below)
    for (const [table, column] of MOVED_LISTS) {
      const rows = await tx.query<{ id: string; both: boolean }>(
        `select id, ($3::uuid = any(${column})) as both from orbit.${table}
          where user_id = $1::uuid and ${column} @> array[$2::uuid]`,
        p,
      );
      moved(
        `${table}.${column}`,
        rows.filter((r) => !r.both),
      );
      moved(
        `${table}.${column}+`,
        rows.filter((r) => r.both),
      );
    }
    await tx.query(
      `update orbit.messages set to_person_ids = ${dedupeArray('to_person_ids')},
         cc_person_ids = ${dedupeArray('cc_person_ids')}
       where user_id = $1::uuid and (to_person_ids @> array[$2::uuid] or cc_person_ids @> array[$2::uuid])`,
      p,
    );
    await tx.query(
      `update orbit.threads set participant_person_ids = ${dedupeArray('participant_person_ids')}
        where user_id = $1::uuid and participant_person_ids @> array[$2::uuid]`,
      p,
    );
    await tx.query(
      `update orbit.calendar_events set attendee_person_ids = ${dedupeArray('attendee_person_ids')}
        where user_id = $1::uuid and attendee_person_ids @> array[$2::uuid]`,
      p,
    );
    await tx.query(
      `update orbit.notes set person_ids = ${dedupeArray('person_ids')}
        where user_id = $1::uuid and person_ids @> array[$2::uuid]`,
      p,
    );
    await tx.query(
      `update orbit.send_batches set person_ids = ${dedupeArray('person_ids')}
        where user_id = $1::uuid and person_ids @> array[$2::uuid]`,
      p,
    );
    for (const table of [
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
    ])
      moved(
        `${table}.person_id`,
        await tx.query<{ id: string }>(
          `update orbit.${table} set person_id = $3::uuid where user_id = $1::uuid and person_id = $2::uuid
           returning id`,
          p,
        ),
      );
    gone(
      'dossiers',
      await tx.query<{ row: Record<string, unknown> }>(
        `delete from orbit.dossiers d where d.user_id = $1::uuid and d.person_id = $2::uuid
           and exists (select 1 from orbit.dossiers s where s.user_id = $1::uuid and s.person_id = $3::uuid)
         returning to_jsonb(d) as row`,
        p,
      ),
    );
    moved(
      'dossiers.person_id',
      await tx.query<{ id: string }>(
        `update orbit.dossiers set person_id = $3::uuid where user_id = $1::uuid and person_id = $2::uuid
         returning id`,
        p,
      ),
    );
    for (const column of ['target_person_id', 'introducer_person_id'])
      moved(
        `intro_requests.${column}`,
        await tx.query<{ id: string }>(
          `update orbit.intro_requests set ${column} = $3::uuid where user_id = $1::uuid and ${column} = $2::uuid
           returning id`,
          p,
        ),
      );
    {
      const labels = await tx.query<{ id: string; row: Record<string, unknown> }>(
        `select t.person_id::text as id, to_jsonb(t) as row from orbit.tie_labels t
          where t.user_id = $1::uuid and t.person_id = any($2::uuid[])`,
        [userId, [survivor, loser]],
      );
      undo.survivorHadLabel = labels.some((l) => l.id === survivor.toLowerCase());
      gone(
        'tie_labels',
        labels.filter((l) => l.id === loser.toLowerCase()),
      );
    }
    await tx.query(
      `insert into orbit.tie_labels (user_id, person_id, closeness, created_at)
       select user_id, $3::uuid, closeness, created_at from orbit.tie_labels where user_id = $1::uuid and person_id = $2::uuid
       on conflict (user_id, person_id) do nothing`,
      p,
    );
    await tx.query(
      `delete from orbit.tie_labels where user_id = $1::uuid and person_id = $2::uuid`,
      p.slice(0, 2),
    );
    gone(
      'tie_scores',
      await tx.query<{ row: Record<string, unknown> }>(
        `delete from orbit.tie_scores t where t.user_id = $1::uuid and t.person_id = $2::uuid
         returning to_jsonb(t) as row`,
        p.slice(0, 2),
      ),
    );
    await tx.query(
      `delete from orbit.ties where user_id = $1::uuid and (a_person_id = $2::uuid or b_person_id = $2::uuid)`,
      p.slice(0, 2),
    );
    await tx.query(
      `update orbit.merge_suggestions set status = 'merged', decided_at = now()
        where user_id = $1::uuid and status = 'open'
          and ((person_a = $2::uuid and person_b = $3::uuid) or (person_a = $3::uuid and person_b = $2::uuid))`,
      p,
    );
    // the other questions open about the loser, as they are before they move or go
    gone(
      'merge_suggestions',
      await tx.query<{ row: Record<string, unknown> }>(
        `select to_jsonb(m) as row from orbit.merge_suggestions m
          where m.user_id = $1::uuid and m.status = 'open' and (m.person_a = $2::uuid or m.person_b = $2::uuid)`,
        p.slice(0, 2),
      ),
    );
    // A question that was open about the record folded away is now a question about the one it became: it moves
    // over, unless the same question is already open there. (It used to be deleted, so "is this address the same
    // person?" was dropped unanswered whenever its LinkedIn record turned out to be a double.)
    await tx.query(
      `update orbit.merge_suggestions m
          set person_a = case when m.person_a = $2::uuid then $3::uuid else m.person_a end,
              person_b = case when m.person_b = $2::uuid then $3::uuid else m.person_b end
        where m.user_id = $1::uuid and m.status = 'open'
          and (m.person_a = $2::uuid or m.person_b = $2::uuid)
          and not exists (
            select 1 from orbit.merge_suggestions o
             where o.user_id = m.user_id and o.status = 'open' and o.id <> m.id
               and $3::uuid in (o.person_a, o.person_b)
               and (case when m.person_a = $2::uuid then m.person_b else m.person_a end) in (o.person_a, o.person_b))`,
      p.slice(0, 3),
    );
    await tx.query(
      `delete from orbit.merge_suggestions where user_id = $1::uuid and status = 'open'
          and (person_a = $2::uuid or person_b = $2::uuid)`,
      p.slice(0, 2),
    );
    if (picked) await moveSocialRows(tx, p);
    // Orbit's own merge keeps what undoes it (People, "Merged for you"). The student's pick after attaching an account
    // also moved what the account layer holds, which is not kept: that one says it cannot be undone.
    await tx.query(
      `insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
       values ($1::uuid, $4::text, 'people.merge', 'people', $3::text,
               jsonb_build_object('merged', $2::text) || $5::jsonb)`,
      [...p, picked || o.byStudent ? 'user' : 'system', picked ? { undoable: false } : { undo }],
    );
    return true;
  });
}

/**
 * What the account layer (plan 43) holds of a merged person, moved to the survivor: attached accounts, the "same
 * person" questions (one already asked of the survivor wins), lookups, "not the same" answers and text days (counts
 * added up). A survivor made from an account is known from more than it now, and is listed when either was.
 */
async function moveSocialRows(tx: Db, p: string[]): Promise<void> {
  await tx.query(
    `update orbit.people s set
       listed = s.listed or l.listed,
       source_account = case when s.source_account is not null and l.source_account is null then null
                             else s.source_account end
      from orbit.people l
     where s.id = $3::uuid and l.id = $2::uuid and s.user_id = $1::uuid and l.user_id = $1::uuid`,
    p,
  );
  await tx.query(
    `update orbit.social_links set person_id = $3::uuid where user_id = $1::uuid and person_id = $2::uuid`,
    p,
  );
  await tx.query(
    `update orbit.social_match_asks k set person_id = $3::uuid
      where k.user_id = $1::uuid and k.person_id = $2::uuid
        and not exists (select 1 from orbit.social_match_asks x where x.user_id = $1::uuid and x.platform = k.platform
                          and x.account_id = k.account_id and x.person_id = $3::uuid)`,
    p,
  );
  await tx.query(
    `delete from orbit.social_match_asks where user_id = $1::uuid and person_id = $2::uuid`,
    p.slice(0, 2),
  );
  await tx.query(
    `update orbit.social_lookups set target_person_id = $3::uuid where user_id = $1::uuid and target_person_id = $2::uuid`,
    p,
  );
  await tx.query(
    `insert into orbit.social_not_same (user_id, platform, account_id, person_id)
     select user_id, platform, account_id, $3::uuid from orbit.social_not_same where user_id = $1::uuid and person_id = $2::uuid
     on conflict do nothing`,
    p,
  );
  await tx.query(
    `delete from orbit.social_not_same where user_id = $1::uuid and person_id = $2::uuid`,
    p.slice(0, 2),
  );
  await tx.query(
    `insert into orbit.text_days (user_id, person_id, day, in_count, out_count, group_size, words)
     select user_id, $3::uuid, day, in_count, out_count, group_size, words from orbit.text_days
      where user_id = $1::uuid and person_id = $2::uuid
     on conflict (user_id, person_id, day) do update set
       in_count = orbit.text_days.in_count + excluded.in_count,
       out_count = orbit.text_days.out_count + excluded.out_count,
       group_size = least(orbit.text_days.group_size, excluded.group_size),
       words = orbit.text_days.words or excluded.words`,
    p,
  );
  await tx.query(
    `delete from orbit.text_days where user_id = $1::uuid and person_id = $2::uuid`,
    p.slice(0, 2),
  );
}

/** How many of a user's waiting questions one run settles: a run is one short job. */
const SETTLE_PER_RUN = 200;

/**
 * What Orbit can decide about who is who without asking, for the people a user already has:
 *
 *   1. two people on one LinkedIn member id are one person. LinkedIn gives a person one id; the two rows came from
 *      two ingests arriving at the same moment (34 pairs on 2026-11-24, before resolvePeople took a lock);
 *   2. a "same person?" question that is the only-one-by-that-name pair (core `assumeSamePair`): the same full
 *      name, nobody else by it, nothing against it. A student answered eighty of these and said yes to every one.
 *
 * Everything else stays a question. Each pair is folded with `mergePeople`, so a pair the student said is not one
 * person, or one that owns an Instagram or X account, is left alone. Returns who was kept, for a rescore.
 */
export async function settleSamePeople(
  db: Db,
  userId: string,
): Promise<{ sameProfile: number; assumed: number; survivors: string[] }> {
  const survivors = new Set<string>();
  const fold = async (survivor: string, loser: string): Promise<boolean> => {
    try {
      const merged = await mergePeople(db, userId, survivor, loser);
      if (merged) survivors.add(survivor);
      return merged;
    } catch (e) {
      if (e instanceof SocialMergeRefused) return false;
      throw e;
    }
  };

  // 1. one LinkedIn profile, two rows: the one that owns the identity stays, else the older
  const doubles = await db.sql<{ ids: string[]; owner: string | null }>`
    select array_agg(p.id order by p.created_at, p.id) as ids,
           (select pi.person_id from orbit.person_identities pi
             where pi.user_id = ${userId}::uuid and pi.kind = 'linkedin_member'
               and pi.value_norm = p.linkedin_member_id limit 1) as owner
      from orbit.people p
     where p.user_id = ${userId}::uuid and p.linkedin_member_id is not null and p.deleted_at is null
       and p.merged_into is null and not p.is_self
     group by p.linkedin_member_id having count(*) > 1
     limit ${SETTLE_PER_RUN}`;
  let sameProfile = 0;
  for (const d of doubles) {
    const keep = d.owner && d.ids.includes(d.owner) ? d.owner : d.ids[0]!;
    for (const id of d.ids) if (id !== keep && (await fold(keep, id))) sameProfile++;
  }

  // 2. the questions already waiting
  const open = await db.sql<{ person_a: string; person_b: string }>`
    select person_a, person_b from orbit.merge_suggestions
     where user_id = ${userId}::uuid and status = 'open' order by score desc limit ${SETTLE_PER_RUN}`;
  if (!open.length) return { sameProfile, assumed: 0, survivors: [...survivors] };
  const rows = await db.query<Record<string, unknown>>(
    `select ${PERSON_COLUMNS} from orbit.people p
      where p.user_id = $1::uuid and p.deleted_at is null and p.merged_into is null and not p.is_self`,
    [userId],
  );
  const asked = [...new Set(open.flatMap((o) => [o.person_a, o.person_b]))];
  const idRows = await db.sql<{ person_id: string; kind: string; value_norm: string }>`
    select person_id, kind, value_norm from orbit.person_identities
     where user_id = ${userId}::uuid and person_id = any(${asked}::uuid[])`;
  const idsBy = new Map<string, { kind: string; value_norm: string }[]>();
  for (const r of idRows) idsBy.set(r.person_id, [...(idsBy.get(r.person_id) ?? []), r]);
  let people = rows.map((r) => toPerson(r, idsBy.get(r.id as string)));
  const dnm = await db.sql<{ person_a: string; person_b: string }>`
    select person_a, person_b from orbit.do_not_merge where user_id = ${userId}::uuid`;
  const orgs = await db.sql<{ id: string; domains: string[] }>`
    select id, domains from orbit.organizations where user_id = ${userId}::uuid and cardinality(domains) > 0`;
  const doNotMerge = new Set(dnm.map((d) => doNotMergeKey(d.person_a, d.person_b)));
  const orgDomains = new Map(orgs.map((o) => [o.id, o.domains]));
  let assumed = 0;
  for (const o of open) {
    const a = people.find((p) => p.id === o.person_a);
    const b = people.find((p) => p.id === o.person_b);
    if (!a || !b) continue;
    if (!assumeSamePair(a, b, { people, doNotMerge, orgDomains })) continue;
    // the LinkedIn record stays (it is the one a sync keeps up to date), else the older one
    const linked = (p: Person) => !!(p.linkedinMemberId || p.linkedinSlug);
    const keep = linked(a) === linked(b) ? (a.createdAt <= b.createdAt ? a : b) : linked(a) ? a : b;
    const lose = keep === a ? b : a;
    if (!(await fold(keep.id, lose.id))) continue;
    assumed++;
    // the one folded away is nobody's namesake any more
    people = people.filter((p) => p.id !== lose.id);
  }
  return { sameProfile, assumed, survivors: [...survivors] };
}
