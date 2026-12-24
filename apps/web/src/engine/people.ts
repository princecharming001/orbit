import type {
  Actor,
  ChatStage,
  CoffeeChat,
  Edge,
  IncomingIdentity,
  Organization,
  Person,
  PersonField,
  PersonSource,
  Touchpoint,
} from '@orbit/core';
import {
  assumeSamePair,
  companyIdentity,
  companyKeyAlternatives,
  compareNames,
  differentLinkedInProfiles,
  doNotMergeKey,
  findDuplicatePairs,
  incomingName,
  isLinkedInMemberName,
  isPlaceholderName,
  isRecruiter,
  linkedInSlug,
  nameFromEmailLocal,
  newId,
  normalizeCompany,
  normalizeEmail,
  normalizeLinkedInUrl,
  parseName,
  resolveIdentity,
  roleFromHeadline,
  SUGGEST_THRESHOLD,
  sharePhone,
  storedPersonVerdict,
} from '@orbit/core';
import { isEmailShape } from '../data/profileInput';
import { suggestionsIn } from '../db/reads';
import { replaying } from '../db/replay';
import { feedback, recomputePersonStrength } from '../db/repo';
import { allCompanies, allPeople } from '../db/rows';
import { db, type TextThread } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import { journalWrites, recordMerge } from './mergeUndo';

export async function upsertOrganization(
  nameRaw: string | undefined,
  extra: Partial<Organization> = {},
  /** every organization by normalised name (`PeopleCache.orgs`): a company is found without asking the database */
  known?: Map<string, Organization>,
): Promise<Organization | undefined> {
  const norm = normalizeCompany(nameRaw);
  if (!norm) return undefined;
  const hit = known?.get(norm);
  if (hit) {
    // a row keyed before the normalisation learned "& Company" / aliases is keyed again
    if (hit.nameNormalized !== norm) {
      await db.organizations.update(hit.id, { nameNormalized: norm });
      hit.nameNormalized = norm;
    }
    return hit;
  }
  // one made since the map was read (another part of the app) is found by its key
  const existing = await db.organizations.where('nameNormalized').equals(norm).first();
  if (existing) {
    known?.set(norm, existing);
    return existing;
  }
  // rows keyed before the normalisation learned "& Company" / aliases: match on the name and re-key them (the map,
  // when there is one, already holds those under their names)
  const legacy = known ? undefined : (await allCompanies()).find((o) => normalizeCompany(o.name) === norm);
  if (legacy) {
    await db.organizations.update(legacy.id, { nameNormalized: norm });
    return { ...legacy, nameNormalized: norm };
  }
  // the student's company under another name: a site one of their organizations lists, then a site's name without its
  // try/get/use prefix ("tryclean.ai" is their Clean) or a name without a last "AI" (core companyKeyAlternatives).
  // Found, not re-keyed: the row keeps its own key
  const id = companyIdentity(nameRaw);
  const alts = companyKeyAlternatives(id);
  if (id.domain || alts.length) {
    const all = known ? [...new Set(known.values())] : await allCompanies();
    const alt =
      (id.domain ? all.find((o) => o.domains.includes(id.domain!)) : undefined) ??
      alts.map((k) => known?.get(k) ?? all.find((o) => o.nameNormalized === k)).find((o) => o !== undefined);
    if (alt) {
      known?.set(norm, alt);
      // a copy when it came from the rows in memory: the caller may write onto what it is given
      return known ? alt : { ...alt };
    }
  }
  const org: Organization = {
    id: newId('org'),
    name: nameRaw!.trim(),
    nameNormalized: norm,
    domains: [],
    ...extra,
  };
  await db.organizations.add(org);
  known?.set(norm, org);
  return org;
}

export interface UpsertPersonInput extends IncomingIdentity {
  userId: string;
  position?: string;
  connectedOn?: string;
  photoUrl?: string;
  location?: string;
  headline?: string;
  userSchool?: string;
  firstSeenAt?: string;
}

const PRECEDENCE: Record<PersonSource, number> = {
  manual: 100,
  // what a LinkedIn search said about them (name, headline, profile), before their profile is read
  linkedin_search: 85,
  // their own LinkedIn profile, read live: the truth about their current position, under only the student's own edit
  linkedin_profile: 90,
  enrichment: 80,
  linkedin_csv: 70,
  // a name from the student's own Contacts
  imessage: 65,
  tracker_import: 60,
  note: 50,
  gmail: 40,
  calendar: 30,
  recommendation: 20,
  // an Instagram or X account made into a person (plan 43 §3.3): a display name the owner chose, the weakest word
  instagram: 15,
  x: 15,
  demo: 10,
};

/**
 * Whether `source` may write `field` on this person: an empty field always; otherwise only a source at least as
 * trusted as the one that wrote it (people stored before fieldSources existed: their most trusted source), the rule
 * upsertPerson applies.
 */
export function mayOverwrite(
  person: Pick<Person, 'fieldSources' | 'sources'>,
  field: PersonField,
  source: PersonSource,
  current: unknown,
): boolean {
  if (current === undefined || current === '' || current === null) return true;
  const writer = person.fieldSources?.[field];
  const legacyRank = Math.max(...person.sources.map((x) => PRECEDENCE[x] ?? 0), 0);
  return PRECEDENCE[source] >= (writer ? PRECEDENCE[writer] : legacyRank);
}

export interface PeopleCache {
  people: Person[];
  orgDomains: Map<string, string[]>;
  /** every organization by its normalised name, so a long import never asks the database for a company it knows */
  orgs?: Map<string, Organization>;
  /** pairs the student said are two people (a rejected "Possible duplicate"): never merged or suggested again */
  doNotMerge?: Set<string>;
}
export async function loadPeopleCache(userId: string): Promise<PeopleCache> {
  const [shared, sharedOrgs, doNotMerge] = await Promise.all([
    allPeople(userId),
    allCompanies(),
    loadDoNotMerge(userId),
  ]);
  // the cache's own copies: an import writes what it learned about someone onto them as it goes (upsertPerson), and
  // the rows in memory belong to every page
  const people = shared.map((p) => ({ ...p }));
  const orgs = sharedOrgs.map((o) => ({ ...o }));
  const byName = new Map<string, Organization>();
  for (const o of orgs) {
    if (o.nameNormalized && !byName.has(o.nameNormalized)) byName.set(o.nameNormalized, o);
  }
  // rows keyed before the normalisation learned "& Company" / aliases are found by their name, and keyed again on use
  for (const o of orgs) {
    const key = normalizeCompany(o.name);
    if (key && !byName.has(key)) byName.set(key, o);
  }
  return { people, orgDomains: new Map(orgs.map((o) => [o.id, o.domains])), orgs: byName, doNotMerge };
}

/**
 * The pairs the student said are not the same person: in this browser, the "Possible duplicate" cards they answered
 * no to (the server keeps the same thing as orbit.do_not_merge).
 */
export async function loadDoNotMerge(userId: string): Promise<Set<string>> {
  const rows = await db.merges
    .where('userId')
    .equals(userId)
    .filter((m) => m.status === 'rejected')
    .toArray();
  return new Set(rows.map((m) => doNotMergeKey(m.personAId, m.personBId)));
}

/**
 * True when a display name is an address handle rather than a name: one token joined by dots or
 * underscores in any case ("priya.patel", "Priya.Patel", "priya_patel"), or by dashes in lower case, or a
 * lower-case form of the address ("erodriguez" for erodriguez@bain.com, "jdoe" or "john" for john.doe@).
 */
export function isHandleName(displayName: string | undefined, email: string | undefined): boolean {
  const t = (displayName ?? '').trim();
  if (!t || /\s/.test(t)) return false;
  // a capitalised single token joined by a dash is a real name ("Mary-Jane"); a dot or underscore is not
  if (/^[\p{L}\d]+(?:[._][\p{L}\d]+)+$/u.test(t)) return true;
  if (t !== t.toLowerCase()) return false;
  if (/^[\p{Ll}\d]+(?:[._-][\p{Ll}\d]+)+$/u.test(t)) return true;
  const local = localPart(email);
  if (!local) return false;
  const squash = (x: string) => x.toLowerCase().replace(/[._+-]/g, '');
  if (squash(t) === squash(local)) return true;
  // the short forms of the name the address spells out
  const parts = nameFromEmailLocal(local).toLowerCase().split(' ');
  if (parts.length < 2) return false;
  const f = parts[0]!;
  const l = parts[parts.length - 1]!;
  return [f, `${f}${l}`, `${f[0]}${l}`, `${l}${f}`, `${f}${l[0]}`].includes(squash(t));
}

function localPart(email: string | undefined): string {
  const addr = (email?.match(/<([^>]+)>/)?.[1] ?? email ?? '').trim();
  return addr.includes('@') ? addr.slice(0, addr.lastIndexOf('@')).replace(/\+.*$/, '') : '';
}

/** The name a handle spells out ("priya_patel" -> "Priya Patel"), or undefined when it does not split into one. */
export function nameFromHandle(handle: string | undefined): string | undefined {
  if (!handle) return undefined;
  const n = nameFromEmailLocal(handle.trim().toLowerCase());
  return n.includes(' ') ? n : undefined;
}

/** Resolve an incoming identity against the user's people and create/update a Person. Returns the person and whether it was created. */
export async function upsertPerson(
  raw: UpsertPersonInput,
  cache?: PeopleCache,
): Promise<{ person: Person; created: boolean; merged?: boolean }> {
  // a header "name" that is only the address handle ("priya.patel", "erodriguez") is no name at all
  // (it is not name evidence for matching, but the name it spells out can stand in until a real one arrives)
  const handle = isHandleName(raw.displayName, raw.email) ? raw.displayName : undefined;
  const inp = handle ? { ...raw, displayName: undefined } : raw;
  const c = cache ?? (await loadPeopleCache(inp.userId));
  const people = c.people;
  const orgDomains = c.orgDomains;
  c.doNotMerge ??= await loadDoNotMerge(inp.userId);
  // the same rules as the server (supabase/functions/_shared/ingest/people.ts): pairs the student rejected are never
  // matched, and an address that proves a LinkedIn-only namesake is its owner merges the two
  const decision = resolveIdentity(inp, { people, orgDomains, doNotMerge: c.doNotMerge });
  const now = new Date().toISOString();
  const email = inp.email ? normalizeEmail(inp.email) : undefined;
  // shown as written: Gmail ignores dots, but a student checking "marcus.bell@gmail.com" expects to see the dot
  const asWritten =
    inp.email && email ? (inp.email.match(/<([^>]+)>/)?.[1] ?? inp.email).trim().toLowerCase() : undefined;
  const writtenField = asWritten && asWritten !== email ? asWritten : undefined;
  const liUrl = normalizeLinkedInUrl(inp.linkedinUrl);
  const name = incomingName(inp);
  const title = inp.title ?? inp.position;
  const phones = [...new Set((inp.phones ?? []).filter(Boolean))];
  const org = inp.companyRaw ? await upsertOrganization(inp.companyRaw, {}, c.orgs) : undefined;
  let target: Person | undefined;
  if (decision.kind === 'match' || decision.kind === 'probable')
    target = people.find((p) => p.id === decision.personId);
  if (target && decision.kind === 'match' && decision.mergeWith?.length) {
    // the same mailbox under a LinkedIn-only person's name: that person is this one
    for (const other of decision.mergeWith) {
      await mergePeople(inp.userId, target.id, other, { by: 'system', rule: 'same_mailbox' });
      const i = people.findIndex((p) => p.id === other);
      if (i >= 0) people.splice(i, 1);
    }
    const fresh = await db.people.get(target.id);
    if (fresh) Object.assign(target, fresh);
  }
  if (decision.kind === 'suggest') {
    // create new, and record a merge suggestion for the user
    const other = people.find((p) => p.id === decision.personId);
    const created = await createPerson();
    if (other) {
      const existing = await db.merges
        .where('userId')
        .equals(inp.userId)
        .filter(
          (m) =>
            (m.personAId === other.id && m.personBId === created.id) ||
            (m.personAId === created.id && m.personBId === other.id),
        )
        .first();
      if (!existing)
        await db.merges.add({
          id: newId('mrg'),
          userId: inp.userId,
          personAId: other.id,
          personBId: created.id,
          score: decision.score,
          features: decision.features as unknown as Record<string, number>,
          status: 'pending',
          createdAt: now,
        });
    }
    return { person: created, created: true };
  }
  if (!target) {
    const created = await createPerson();
    return { person: created, created: true };
  }
  // update by precedence: a field is only overwritten by a source at least as trusted as the one that wrote it
  const changes: Partial<Person> = {};
  const incomingRank = PRECEDENCE[inp.source];
  const fieldSources: Partial<Record<PersonField, PersonSource>> = { ...(target.fieldSources ?? {}) };
  // people stored before fieldSources existed: assume their most trusted source wrote every field
  const legacyRank = Math.max(...target.sources.map((x) => PRECEDENCE[x] ?? 0), 0);
  const canWrite = (field: PersonField, current: unknown) => {
    if (current === undefined || current === '' || current === null) return true;
    const writer = fieldSources[field];
    return incomingRank >= (writer ? PRECEDENCE[writer] : legacyRank);
  };
  const wrote = (field: PersonField) => {
    fieldSources[field] = inp.source;
  };
  if (email && !target.emails.includes(email)) {
    changes.emails = [...target.emails, email];
    if (!target.primaryEmail) {
      changes.primaryEmail = email;
      if (writtenField) changes.primaryEmailAsWritten = writtenField;
    }
  }
  if (liUrl && !target.linkedinUrl) {
    changes.linkedinUrl = liUrl;
    changes.linkedinSlug = linkedInSlug(liUrl);
  }
  if (
    inp.linkedinMemberId &&
    !target.linkedinMemberId &&
    !differentLinkedInProfiles({ linkedinSlug: linkedInSlug(liUrl) }, target)
  )
    changes.linkedinMemberId = inp.linkedinMemberId;
  if (phones.some((ph) => !(target.phones ?? []).includes(ph)))
    changes.phones = [...new Set([...(target.phones ?? []), ...phones])];
  if (title && title !== target.currentTitle && canWrite('currentTitle', target.currentTitle)) {
    changes.currentTitle = title;
    wrote('currentTitle');
  }
  if (
    org &&
    org.id !== target.currentOrganizationId &&
    canWrite('currentOrganizationId', target.currentOrganizationId)
  ) {
    changes.currentOrganizationId = org.id;
    changes.currentOrganizationRaw = org.name;
    wrote('currentOrganizationId');
  }
  if (inp.headline && inp.headline !== target.headline && canWrite('headline', target.headline)) {
    changes.headline = inp.headline;
    wrote('headline');
  }
  if (inp.location && inp.location !== target.location && canWrite('location', target.location)) {
    changes.location = inp.location;
    wrote('location');
  }
  if (inp.photoUrl && !target.photoUrl) changes.photoUrl = inp.photoUrl;
  if (inp.school && inp.school !== target.school && canWrite('school', target.school)) {
    // the same school is not evidence they graduated from it (a classmate, a professor): engine/alumni.ts decides
    changes.school = inp.school;
    wrote('school');
  }
  // a stand-in name derived from the address ("erodriguez") gives way to the first real name we see
  if (name.full && isPlaceholderName(target)) {
    changes.displayName = name.full;
    changes.firstName = name.first;
    changes.lastName = name.last;
    changes.nameNormalized = name.normalized;
    changes.namePlaceholder = false;
    wrote('displayName');
  }
  const identityOnly = new Set([
    'emails',
    'primaryEmail',
    'linkedinUrl',
    'linkedinSlug',
    'linkedinMemberId',
    'phones',
  ]);
  if (Object.keys(changes).some((k) => !identityOnly.has(k))) changes.fieldSources = fieldSources;
  if (inp.connectedOn && !target.linkedinConnectedOn) changes.linkedinConnectedOn = inp.connectedOn;
  if (!target.sources.includes(inp.source)) changes.sources = [...target.sources, inp.source];
  if (inp.firstSeenAt && (!target.firstSeenAt || inp.firstSeenAt < target.firstSeenAt))
    changes.firstSeenAt = inp.firstSeenAt;
  if (Object.keys(changes).length) {
    changes.updatedAt = now;
    await db.people.update(target.id, changes);
    Object.assign(target, changes);
  }
  return { person: target, created: false };

  async function createPerson(): Promise<Person> {
    const placeholder = !name.full;
    // the raw address keeps the dots that gmail normalisation drops ("tom.wu" -> "Tom Wu")
    const rawAddr = (inp.email?.match(/<([^>]+)>/)?.[1] ?? inp.email ?? '').trim().toLowerCase();
    // a stand-in name: the one the address spells out, else the one the handle spells out, else the address
    const fromAddress = email ? nameFromEmailLocal(rawAddr || email) : undefined;
    const display =
      name.full ||
      (fromAddress?.includes(' ') ? fromAddress : undefined) ||
      nameFromHandle(handle) ||
      fromAddress ||
      'Unknown';
    const n = name.full ? name : parseName(display);
    const fieldSources: Partial<Record<PersonField, PersonSource>> = {};
    if (!placeholder) fieldSources.displayName = inp.source;
    if (title) fieldSources.currentTitle = inp.source;
    if (org) fieldSources.currentOrganizationId = inp.source;
    if (inp.headline) fieldSources.headline = inp.source;
    if (inp.location) fieldSources.location = inp.source;
    if (inp.school) fieldSources.school = inp.source;
    const p: Person = {
      id: newId('p'),
      userId: inp.userId,
      displayName: display,
      firstName: placeholder && !display.includes(' ') ? display : n.first,
      lastName: placeholder && !display.includes(' ') ? '' : n.last,
      nameNormalized: n.normalized,
      namePlaceholder: placeholder || undefined,
      fieldSources,
      primaryEmail: email,
      primaryEmailAsWritten: writtenField,
      emails: email ? [email] : [],
      phones: phones.length ? phones : undefined,
      linkedinUrl: liUrl,
      linkedinSlug: linkedInSlug(liUrl),
      linkedinMemberId: inp.linkedinMemberId,
      headline: inp.headline ?? (title && org ? `${title} at ${org.name}` : title),
      currentTitle: title,
      currentOrganizationId: org?.id,
      currentOrganizationRaw: org?.name,
      location: inp.location,
      photoUrl: inp.photoUrl,
      school: inp.school,
      // alumni only from evidence they studied there (engine/alumni.ts), never from the same school string
      isAlumni: false,
      relationshipType: isRecruiter(title) ? 'recruiter' : 'unknown',
      strength: 0,
      interactionCount: 0,
      sources: [inp.source],
      linkedinConnectedOn: inp.connectedOn,
      firstSeenAt: inp.firstSeenAt ?? now,
      // LinkedIn's stand-in for a private profile is not a person
      isHuman: !isLinkedInMemberName(display),
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    await db.people.add(p);
    people.push(p);
    return p;
  }
}

/** Which source wrote a field, as a rank (people stored before fieldSources: their most trusted source). */
function fieldRank(p: Person, field: PersonField): number {
  const writer = p.fieldSources?.[field];
  return writer ? PRECEDENCE[writer] : Math.max(0, ...p.sources.map((x) => PRECEDENCE[x] ?? 0));
}

const blank = (v: unknown) => v === undefined || v === null || v === '';

/**
 * What the survivor of a merge keeps: its own name (unless it is only a stand-in from an address), every address,
 * number and source of both, and for each profile field the value from the more trusted source (the student's own
 * edit over LinkedIn over an email signature). The LinkedIn profile, its member id and its photo stay together: they
 * are one profile, so they come from the same side.
 */
export function mergedFields(s: Person, m: Person, now: string): Partial<Person> {
  const out: Partial<Person> = { updatedAt: now };
  const fieldSources: Partial<Record<PersonField, PersonSource>> = { ...(s.fieldSources ?? {}) };
  const take = (field: PersonField, keys: (keyof Person)[]) => {
    const has = (p: Person) => keys.some((k) => !blank(p[k]));
    const fromM = has(m) && (!has(s) || fieldRank(m, field) > fieldRank(s, field));
    if (!fromM) return;
    for (const k of keys) (out as Record<string, unknown>)[k] = m[k];
    const w = m.fieldSources?.[field];
    if (w) fieldSources[field] = w;
    else delete fieldSources[field];
  };
  take('currentTitle', ['currentTitle']);
  take('currentOrganizationId', ['currentOrganizationId', 'currentOrganizationRaw']);
  take('headline', ['headline']);
  take('location', ['location']);
  take('school', ['school']);
  if (isPlaceholderName(s) && !isPlaceholderName(m)) {
    out.displayName = m.displayName;
    out.firstName = m.firstName;
    out.lastName = m.lastName;
    out.nameNormalized = m.nameNormalized;
    out.namePlaceholder = undefined;
    if (m.fieldSources?.displayName) fieldSources.displayName = m.fieldSources.displayName;
  }
  out.fieldSources = fieldSources;
  out.emails = [...new Set([...s.emails, ...m.emails])];
  if (!s.primaryEmail && m.primaryEmail) {
    out.primaryEmail = m.primaryEmail;
    out.primaryEmailAsWritten = m.primaryEmailAsWritten;
  }
  const phones = [...new Set([...(s.phones ?? []), ...(m.phones ?? [])])];
  if (phones.length) out.phones = phones;
  const sHasProfile = !!(s.linkedinSlug || s.linkedinUrl || s.linkedinMemberId);
  if (!sHasProfile && (m.linkedinSlug || m.linkedinUrl || m.linkedinMemberId)) {
    out.linkedinUrl = m.linkedinUrl;
    out.linkedinSlug = m.linkedinSlug;
    out.linkedinMemberId = m.linkedinMemberId;
    out.linkedinConnectedOn = s.linkedinConnectedOn ?? m.linkedinConnectedOn;
    // the photo goes with the profile it came from
    out.photoUrl = m.photoUrl ?? s.photoUrl;
  } else {
    // the same profile seen twice may carry the member id on one side only
    if (!s.linkedinMemberId && m.linkedinMemberId && !differentLinkedInProfiles(s, m))
      out.linkedinMemberId = m.linkedinMemberId;
    out.linkedinConnectedOn = s.linkedinConnectedOn ?? m.linkedinConnectedOn;
    out.photoUrl = s.photoUrl ?? m.photoUrl;
  }
  out.isAlumni = !!(s.isAlumni || m.isAlumni);
  out.sources = [...new Set([...s.sources, ...m.sources])];
  out.tags = [...new Set([...(s.tags ?? []), ...(m.tags ?? [])])];
  if (m.notes && m.notes !== s.notes) out.notes = s.notes ? `${s.notes}\n\n${m.notes}` : m.notes;
  if (s.relationshipType === 'unknown' && m.relationshipType !== 'unknown')
    out.relationshipType = m.relationshipType;
  const first = [s.firstSeenAt, m.firstSeenAt].filter(Boolean).sort()[0];
  if (first) out.firstSeenAt = first;
  const last = [s.lastInteractionAt, m.lastInteractionAt].filter(Boolean).sort().at(-1);
  if (last) out.lastInteractionAt = last;
  out.interactionCount = (s.interactionCount ?? 0) + (m.interactionCount ?? 0);
  if (m.doNotContact) out.doNotContact = true;
  // shown if either was shown: the student hid one record, not the person
  if (s.hiddenAt && !m.hiddenAt) out.hiddenAt = undefined;
  if (!s.summary && m.summary) {
    out.summary = m.summary;
    out.summaryUpdatedAt = m.summaryUpdatedAt;
    out.talkingPoints = m.talkingPoints;
  }
  return out;
}

/**
 * `mergedId` → `survivorId` anywhere in a row: its own fields, lists of people, and inside nested parts (a thread's
 * introduction, the facts a note read, a card's payload). A list of ids that ends up naming the survivor twice keeps
 * it once.
 */
function repoint<T>(row: T, mergedId: string, survivorId: string): { row: T; changed: boolean } {
  let changed = false;
  const fix = (v: unknown, depth: number): unknown => {
    if (v === mergedId) {
      changed = true;
      return survivorId;
    }
    if (depth > 6) return v;
    if (Array.isArray(v)) {
      const before = changed;
      changed = false;
      const mapped = v.map((x) => fix(x, depth + 1));
      const here = changed;
      changed = before || here;
      if (!here) return v;
      return mapped.every((x) => typeof x === 'string') ? [...new Set(mapped)] : mapped;
    }
    // plain objects only: a Date or a Blob is kept as it is
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const o = v as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(o)) next[k] = fix(x, depth + 1);
      return next;
    }
    return v;
  };
  const next = fix(row, 0) as T;
  return { row: changed ? next : row, changed };
}

/** Chats that are still going: a second one for the same person is the same conversation counted twice. */
const IN_MOTION: ReadonlySet<ChatStage> = new Set([
  'identified',
  'warming',
  'outreach_sent',
  'replied',
  'scheduling',
  'scheduled',
]);
const STAGE_RANK: Record<string, number> = {
  identified: 0,
  warming: 1,
  outreach_sent: 2,
  replied: 3,
  scheduling: 4,
  scheduled: 5,
};
const earlier = (a?: string, b?: string) => (a && b ? (a < b ? a : b) : (a ?? b));
const later = (a?: string, b?: string) => (a && b ? (a > b ? a : b) : (a ?? b));

/**
 * After two people become one: their chats in motion become one chat (the furthest along wins, the others lend it
 * their counts and dates), what pointed at a folded chat points at the winner, and a card the winner already has
 * (the second "Follow-up: Hi Daniel") is retired with its untouched draft. Chats that were over (a chat that
 * happened, a decline, an archive) are history and stay as they are. Runs inside mergePeople's transaction.
 */
async function collapseDuplicateChats(personId: string, now: string): Promise<void> {
  const live = (await db.chats.where('personId').equals(personId).toArray())
    .filter((c) => IN_MOTION.has(c.stage) && !c.archivedAt)
    .sort(
      (a, b) =>
        (STAGE_RANK[b.stage] ?? 0) - (STAGE_RANK[a.stage] ?? 0) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id),
    );
  if (live.length < 2) return;
  const winner = live[0]!;
  for (const lost of live.slice(1)) {
    // cards first: one the winner already has says the same thing, so the folded chat's copy goes
    const winnerCards = await db.suggestions
      .where('chatId')
      .equals(winner.id)
      .filter((x) => x.status === 'pending' || x.status === 'snoozed')
      .toArray();
    const lostCards = await db.suggestions
      .where('chatId')
      .equals(lost.id)
      .filter((x) => x.status === 'pending' || x.status === 'snoozed')
      .toArray();
    for (const c of lostCards) {
      if (!winnerCards.some((w) => w.kind === c.kind)) continue;
      await db.suggestions.update(c.id, { status: 'expired', expiredReason: 'merged', decidedAt: now });
      if (c.outboundMessageId) {
        const out = await db.outbound.get(c.outboundMessageId);
        if (out?.status === 'draft') await db.outbound.update(out.id, { status: 'cancelled' });
      }
    }
    for (const t of [db.suggestions, db.outbound, db.stageEvents, db.notes, db.events, db.threads]) {
      await (t as unknown as typeof db.suggestions)
        .where('chatId')
        .equals(lost.id)
        .modify({ chatId: winner.id });
    }
    await db.actionItems.where('chatId').equals(lost.id).modify({ chatId: winner.id });
    const fold: Partial<CoffeeChat> = {
      bumpCount: Math.max(winner.bumpCount, lost.bumpCount),
      firstOutreachAt: earlier(winner.firstOutreachAt, lost.firstOutreachAt),
      lastOutboundAt: later(winner.lastOutboundAt, lost.lastOutboundAt),
      lastInboundAt: later(winner.lastInboundAt, lost.lastInboundAt),
      threadId: winner.threadId ?? lost.threadId,
      scheduledEventId: winner.scheduledEventId ?? lost.scheduledEventId,
      warmUp: winner.warmUp ?? lost.warmUp,
      referrerPersonId: winner.referrerPersonId ?? lost.referrerPersonId,
      referrerName: winner.referrerName ?? lost.referrerName,
      introducedAt: winner.introducedAt ?? lost.introducedAt,
      outreachChannel: winner.outreachChannel ?? lost.outreachChannel,
      prepQuestions: winner.prepQuestions ?? lost.prepQuestions,
      updatedAt: now,
    };
    await db.chats.update(winner.id, fold);
    Object.assign(winner, fold);
    await db.chats.delete(lost.id);
  }
}

/**
 * Two records with the same name told apart by what differs: their email, else their job. For "Merge Daniel Okafor into
 * Daniel Okafor?", which reads as nonsense, this gives "Daniel Okafor (dan@old.com)" and "Daniel Okafor (dan@new.com)".
 */
export function mergeNames(
  a: Pick<Person, 'displayName' | 'primaryEmail' | 'currentTitle' | 'currentOrganizationRaw' | 'linkedinUrl'>,
  b: Pick<Person, 'displayName' | 'primaryEmail' | 'currentTitle' | 'currentOrganizationRaw' | 'linkedinUrl'>,
): { a: string; b: string } {
  if (a.displayName.trim().toLowerCase() !== b.displayName.trim().toLowerCase())
    return { a: a.displayName, b: b.displayName };
  const job = (p: typeof a) =>
    [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' at ') || undefined;
  const ways: ((p: typeof a) => string | undefined)[] = [
    (p) => p.primaryEmail,
    job,
    (p) => p.linkedinUrl?.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''),
  ];
  for (const way of ways) {
    const x = way(a);
    const y = way(b);
    if ((x || y) && x !== y)
      return {
        a: x ? `${a.displayName} (${x})` : a.displayName,
        b: y ? `${b.displayName} (${y})` : b.displayName,
      };
  }
  return { a: `${a.displayName} (this record)`, b: `${b.displayName} (the other record)` };
}

/**
 * Merge `mergedId` into `survivorId`: everything kept about the merged person moves to the survivor (touches, facts,
 * chats, drafts, cards, notes, threads, events, text history, affiliations, ties, the student's closeness rating,
 * research, identities, intro requests, recommendations, merge cards), duplicates are dropped, and the merged
 * record is deleted. Pairs the student rejected with the merged person stay rejected for the survivor. Ties and the
 * score are worked out again from what the survivor now has.
 *
 * Every merge keeps a record so it can be taken back (engine/mergeUndo.ts): who was kept, who was folded in, whether
 * the student did it or Orbit did (`by`: 'system' for a merge Orbit makes on its own), and exactly which rows changed.
 */
export async function mergePeople(
  userId: string,
  survivorId: string,
  mergedId: string,
  o: { by?: Actor; mergeId?: string; rule?: string; now?: Date } = {},
): Promise<void> {
  if (survivorId === mergedId) return;
  const [s, m] = await Promise.all([db.people.get(survivorId), db.people.get(mergedId)]);
  if (!s || !m || s.userId !== userId || m.userId !== userId) return;
  const now = new Date().toISOString();
  const touched = [
    db.people,
    db.touchpoints,
    db.facts,
    db.chats,
    db.affiliations,
    db.edges,
    db.threads,
    db.events,
    db.messages,
    db.outbound,
    db.suggestions,
    db.notes,
    db.actionItems,
    db.recommendations,
    db.merges,
    db.dossiers,
    db.personIdentities,
    db.introRequests,
    db.tieLabels,
    db.tieScores,
    db.textThreads,
    db.textDays,
    db.memories,
    db.researchRuns,
    db.facetAssertions,
    db.profileReads,
    db.socialLinks,
    db.socialAsks,
    db.socialLookups,
    db.socialTies,
    db.warmups,
    db.actionDismissals,
    db.stageEvents,
  ];
  await db.transaction('rw', [...touched, db.audit, db.kv], async () => {
    // everything the merge writes is noted as it happens, so the record says exactly what to put back
    const journal = await journalWrites(touched, async () => {
      // touches: one per source item and person, so a touch both records have is kept once
      const tpKey = (t: Touchpoint) => `${t.refTable}|${t.refId}`;
      const had = new Set((await db.touchpoints.where('personId').equals(survivorId).toArray()).map(tpKey));
      const moving = await db.touchpoints.where('personId').equals(mergedId).toArray();
      await db.touchpoints.bulkDelete(moving.filter((t) => had.has(tpKey(t))).map((t) => t.id));
      await db.touchpoints.where('personId').equals(mergedId).modify({ personId: survivorId });
      // rows that belong to one person move as they are
      await db.facts.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.chats.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.outbound.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.actionItems.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.personIdentities.where('personId').equals(mergedId).modify({ personId: survivorId });
      // the month's research log counts people: the merged one's briefs count as the survivor's
      await db.researchRuns.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.facetAssertions.where('personId').equals(mergedId).modify({ personId: survivorId });
      // their LinkedIn profile as read (plan 33): the survivor keeps its own when it has one
      const readM = await db.profileReads.get(mergedId);
      if (readM) {
        if (!(await db.profileReads.get(survivorId)))
          await db.profileReads.put({ ...readM, personId: survivorId });
        await db.profileReads.delete(mergedId);
      }
      // what the student told the chat about them stays with them
      await db.memories.where('personId').equals(mergedId).modify({ personId: survivorId });
      // plan 43: Instagram and X accounts, questions, checks and the demo's follow ties follow the person
      await db.socialLinks.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.socialAsks.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.socialLookups.where('targetPersonId').equals(mergedId).modify({ targetPersonId: survivorId });
      await db.socialTies.where('aId').equals(mergedId).modify({ aId: survivorId });
      await db.socialTies.where('bId').equals(mergedId).modify({ bId: survivorId });
      // a warm-up Orbit ran or is running for them follows the chat to the survivor
      await db.warmups.where('personId').equals(mergedId).modify({ personId: survivorId });
      // a next step the student put away on the Drafts strip stays put away for the one person they are now
      await db.actionDismissals.where('personId').equals(mergedId).modify({ personId: survivorId });
      await db.messages.where('fromPersonId').equals(mergedId).modify({ fromPersonId: survivorId });
      // affiliations: the same employer or school on both is kept once
      const affKey = (a: { kind: string; organizationId?: string; nameRaw: string; title?: string }) =>
        `${a.kind}|${a.organizationId ?? normalizeCompany(a.nameRaw)}|${(a.title ?? '').toLowerCase()}`;
      const affs = new Set(
        (await db.affiliations.where('personId').equals(survivorId).toArray()).map(affKey),
      );
      const movingAffs = await db.affiliations.where('personId').equals(mergedId).toArray();
      await db.affiliations.bulkDelete(movingAffs.filter((a) => affs.has(affKey(a))).map((a) => a.id));
      await db.affiliations.where('personId').equals(mergedId).modify({ personId: survivorId });
      // one recommendation and one research dossier per person: the survivor's wins
      if (await db.recommendations.where('personId').equals(survivorId).count())
        await db.recommendations.where('personId').equals(mergedId).delete();
      else await db.recommendations.where('personId').equals(mergedId).modify({ personId: survivorId });
      if (await db.dossiers.where('personId').equals(survivorId).count()) {
        // the merged record's brief goes, and with it the facts that brief wrote
        const gone = await db.dossiers.where('personId').equals(mergedId).primaryKeys();
        if (gone.length)
          await db.facts
            .where('[sourceTable+sourceId]')
            .anyOf(gone.map((g) => ['dossiers', g]))
            .delete();
        await db.dossiers.where('personId').equals(mergedId).delete();
      } else await db.dossiers.where('personId').equals(mergedId).modify({ personId: survivorId });
      // the student's closeness rating moves unless the survivor has one; the model's score is worked out again
      const label = await db.tieLabels.get(mergedId);
      if (label && !(await db.tieLabels.get(survivorId)))
        await db.tieLabels.put({ ...label, personId: survivorId, updatedAt: now });
      await db.tieLabels.delete(mergedId);
      await db.tieScores.delete(mergedId);
      // text history (one row per person): the two histories become one
      const mt = await db.textThreads.get(mergedId);
      if (mt) {
        const st = await db.textThreads.get(survivorId);
        const joined: TextThread = st
          ? {
              ...st,
              handles: [...new Set([...st.handles, ...mt.handles])],
              inCount: st.inCount + mt.inCount,
              outCount: st.outCount + mt.outCount,
              firstAt: st.firstAt < mt.firstAt ? st.firstAt : mt.firstAt,
              lastAt: st.lastAt > mt.lastAt ? st.lastAt : mt.lastAt,
              recent: [...st.recent, ...mt.recent].sort((a, b) => a.at.localeCompare(b.at)).slice(-8),
              groups: (st.groups ?? 0) + (mt.groups ?? 0),
            }
          : { ...mt, id: survivorId, personId: survivorId };
        await db.textThreads.put(joined);
        await db.textThreads.delete(mergedId);
      }
      // the server's days of texts (another device's import) follow the person
      {
        const days = await db.textDays.where('personId').equals(mergedId).toArray();
        await db.textDays.bulkDelete(days.map((d) => d.id));
        await db.textDays.bulkPut(
          days.map((d) => ({ ...d, id: `${survivorId}:${d.day}`, personId: survivorId })),
        );
      }
      // ties: pointed at the survivor; a tie between the two is gone, and a tie both had is kept once (the stronger)
      const edgeKey = (e: Pick<Edge, 'personAId' | 'personBId' | 'type'>) =>
        `${[e.personAId, e.personBId].sort().join('|')}|${e.type}`;
      const edges = [
        ...(await db.edges.where('personAId').anyOf(survivorId, mergedId).toArray()),
        ...(await db.edges.where('personBId').anyOf(survivorId, mergedId).toArray()),
      ];
      const byKey = new Map<string, Edge>();
      const drop = new Set<string>();
      for (const e of [...new Map(edges.map((x) => [x.id, x])).values()]) {
        const a = e.personAId === mergedId ? survivorId : e.personAId;
        const b = e.personBId === mergedId ? survivorId : e.personBId;
        if (a === b) {
          drop.add(e.id);
          continue;
        }
        const next = { ...e, personAId: a, personBId: b };
        const k = edgeKey(next);
        const prev = byKey.get(k);
        if (prev) {
          const [keep, lose] = prev.weight >= next.weight ? [prev, next] : [next, prev];
          drop.add(lose.id);
          byKey.set(k, keep);
        } else byKey.set(k, next);
      }
      await db.edges.bulkDelete([...drop]);
      await db.edges.bulkPut([...byKey.values()].filter((e) => !drop.has(e.id)));
      // merge cards: the card about these two is done; the merged person's other cards and the student's "not the
      // same" answers carry over to the survivor (a rejected pair stays rejected)
      const merges = await db.merges.where('userId').equals(userId).toArray();
      const pairKey = (a: string, b: string) => [a, b].sort().join('|');
      const taken = new Set(
        merges
          .filter((x) => x.personAId !== mergedId && x.personBId !== mergedId)
          .map((x) => pairKey(x.personAId, x.personBId)),
      );
      const staled = new Set<string>();
      for (const x of merges) {
        if (x.personAId !== mergedId && x.personBId !== mergedId) continue;
        const other = x.personAId === mergedId ? x.personBId : x.personAId;
        if (other === survivorId) {
          if (x.status === 'pending') {
            await db.merges.update(x.id, { status: 'stale' });
            staled.add(x.id);
          }
          continue;
        }
        const k = pairKey(survivorId, other);
        const a = x.personAId === mergedId ? survivorId : x.personAId;
        const b = x.personBId === mergedId ? survivorId : x.personBId;
        const status = x.status === 'pending' && taken.has(k) ? 'stale' : x.status;
        if (status === 'stale' && x.status === 'pending') staled.add(x.id);
        await db.merges.update(x.id, { personAId: a, personBId: b, status });
        taken.add(k);
      }
      // a second question about the same two people (or about a pair now one record) has nothing left to ask
      if (staled.size)
        await db.suggestions
          .where('userId')
          .equals(userId)
          .filter(
            (x) =>
              x.kind === 'confirm_merge' &&
              (x.status === 'pending' || x.status === 'snoozed') &&
              staled.has(x.payload.mergeId as string),
          )
          .modify({ status: 'expired', decidedAt: now });
      // rows that list people: threads (and the introductions in them), events, notes (and the facts they read),
      // chats' referrer, intro requests, cards' payloads
      const lists = [
        db.threads.where('userId').equals(userId),
        db.events.where('userId').equals(userId),
        db.notes.where('userId').equals(userId),
        db.chats.where('userId').equals(userId),
        db.introRequests.where('userId').equals(userId),
        db.suggestions.where('userId').equals(userId),
      ] as const;
      const tables = [db.threads, db.events, db.notes, db.chats, db.introRequests, db.suggestions] as const;
      for (let i = 0; i < lists.length; i++) {
        const rows = (await lists[i]!.toArray()) as unknown as { id: string }[];
        const table = tables[i]! as unknown as { put: (r: unknown) => Promise<unknown> };
        for (const r of rows) {
          const { row, changed } = repoint(r, mergedId, survivorId);
          if (changed) await table.put(row);
        }
      }
      // one person, one chat in motion: two chats about the same human (each record had its own) become one
      await collapseDuplicateChats(survivorId, now);
      await db.people.update(survivorId, mergedFields(s, m, now));
      await db.people.delete(mergedId);
    });
    await recordMerge(userId, survivorId, mergedId, journal, {
      by: o.by ?? 'user',
      at: (o.now ?? new Date()).toISOString(),
      mergeId: o.mergeId,
      rule: o.rule,
    });
  });
  // the survivor's closeness, from the touches it now has
  await recomputePersonStrength(survivorId).catch(() => undefined);
}

/** What the student did themselves with a person: wrote to them, met them, logged something. */
const OWN_TOUCHES = new Set(['email_out', 'linkedin_out', 'meeting', 'manual_log']);

/** The people (by id) the student acted on: wrote to, met, put on their pipeline or took a note about. */
export async function peopleActedOn(userId: string): Promise<Set<string>> {
  const acted = new Set<string>();
  const [touches, chats, notes] = await Promise.all([
    db.touchpoints.where('userId').equals(userId).toArray(),
    db.chats.where('userId').equals(userId).toArray(),
    db.notes.where('userId').equals(userId).toArray(),
  ]);
  for (const t of touches) if (OWN_TOUCHES.has(t.kind)) acted.add(t.personId);
  // a chat Orbit opened from mail that only came in is not the student's doing
  for (const c of chats) if (c.source !== 'detected') acted.add(c.personId);
  for (const n of notes) for (const id of n.personIds ?? []) acted.add(id);
  return acted;
}

/**
 * True when a stored record is not a person: marked so already, or an organisation, an event, a team or a system by
 * the shared rule (core entity/notPerson.ts). `acted` is `peopleActedOn`: the student's own action wins.
 */
export function isNonPerson(p: Person, acted?: ReadonlySet<string>): boolean {
  if (!p.isHuman || isLinkedInMemberName(p.displayName)) return true;
  if (p.hiddenReason === 'not_person' && p.hiddenAt) return true;
  const own = !!acted?.has(p.id) || p.tags.length > 0 || !!p.notes || p.hiddenReason === 'kept';
  return storedPersonVerdict(p, { acted: own }).notPerson;
}

/**
 * Look for people who are probably the same person across the whole list (run after every import) and
 * record a merge suggestion for each pair the student has not already decided on; the pairs Orbit decides itself
 * (`settleSamePeople`) are merged at once. Returns how many questions were added and are still waiting.
 */
export async function suggestDuplicateMerges(userId: string, now = new Date()): Promise<number> {
  if (replaying()) return 0; // asked once, at its end
  const { people, orgDomains } = await loadPeopleCache(userId);
  const visible = people.filter((p) => !p.hiddenAt);
  const found = findDuplicatePairs(visible, { orgDomains, doNotMerge: await loadDoNotMerge(userId) });
  if (!found.length) return 0;
  // "the same person?" is only ever asked about people: never about an organisation, an event or a system. Only the
  // few people in a likely pair are read for that (the rule is not cheap, and this runs after every import)
  const acted = await peopleActedOn(userId);
  const verdicts = new Map<string, boolean>();
  const nonPerson = (p: Person) => {
    let v = verdicts.get(p.id);
    if (v === undefined) {
      v = isNonPerson(p, acted);
      verdicts.set(p.id, v);
    }
    return v;
  };
  const pairs = found.filter(({ a, b }) => !nonPerson(a) && !nonPerson(b));
  if (!pairs.length) return 0;
  // read again and written in one step: two imports finishing together would otherwise both ask about the same pair
  const added = await db.transaction('rw', db.merges, async () => {
    const known = new Set(
      (await db.merges.where('userId').equals(userId).toArray()).map((m) =>
        [m.personAId, m.personBId].sort().join('|'),
      ),
    );
    let added = 0;
    for (const { a, b, score, features } of pairs) {
      if (score < SUGGEST_THRESHOLD) continue;
      const key = [a.id, b.id].sort().join('|');
      if (known.has(key)) continue;
      known.add(key);
      // the older record survives a merge, so it is shown first
      const [first, second] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
      await db.merges.add({
        id: newId('mrg'),
        userId,
        personAId: first.id,
        personBId: second.id,
        score,
        features: features as unknown as Record<string, number>,
        status: 'pending',
        createdAt: now.toISOString(),
      });
      added++;
    }
    return added;
  });
  // the pairs Orbit decides itself (the only one by that name) are merged now, not asked
  const settled = await settleSamePeople(userId, now).catch(() => 0);
  return Math.max(0, added - settled);
}

/**
 * The "same person?" questions waiting in the browser that Orbit now decides without asking (core `assumeSamePair`:
 * the same full name, nobody else by it, nothing against it, and for a common surname a mailbox that spells the name
 * or a bare address beside a LinkedIn profile). Each is merged like a "Same person" answer (the LinkedIn record stays,
 * else the older one), recorded in the audit log as Orbit's own merge, and its card is closed. With an Orbit account
 * the server settles them (functions/_shared/ingest/people.ts `settleSamePeople`) and the browser only follows.
 * Returns how many were merged.
 */
export async function settleSamePeople(userId: string, now = new Date()): Promise<number> {
  if (isServerUser(userId)) return 0;
  const open = await db.merges
    .where('userId')
    .equals(userId)
    .filter((m) => m.status === 'pending')
    .toArray();
  if (!open.length) return 0;
  const { people: all, orgDomains } = await loadPeopleCache(userId);
  const doNotMerge = await loadDoNotMerge(userId);
  let people = all.filter((p) => p.isHuman);
  let merged = 0;
  for (const m of open.sort((x, y) => x.createdAt.localeCompare(y.createdAt))) {
    const a = people.find((p) => p.id === m.personAId);
    const b = people.find((p) => p.id === m.personBId);
    if (!a || !b || a.hiddenAt || b.hiddenAt) continue;
    if (!assumeSamePair(a, b, { people, doNotMerge, orgDomains })) continue;
    // the LinkedIn record stays (a sync keeps it up to date), else the older one
    const linked = (p: Person) => !!(p.linkedinMemberId || p.linkedinSlug);
    const keep = linked(a) === linked(b) ? (a.createdAt <= b.createdAt ? a : b) : linked(a) ? a : b;
    const lose = keep === a ? b : a;
    // recorded as Orbit's own merge, with what it takes to undo it (People, "Merged for you")
    await mergePeople(userId, keep.id, lose.id, {
      by: 'system',
      mergeId: m.id,
      rule: 'only_one_by_that_name',
      now,
    });
    await db.merges.update(m.id, { status: 'accepted' });
    const cards = (await suggestionsIn(userId, 'pending', 'snoozed')).filter(
      (s) => s.kind === 'confirm_merge' && s.payload.mergeId === m.id,
    );
    for (const s of cards)
      await db.suggestions.update(s.id, { status: 'done', decidedAt: now.toISOString() });
    people = people.filter((p) => p.id !== lose.id);
    merged++;
  }
  return merged;
}

export interface ManualPersonInput {
  name: string;
  company?: string;
  title?: string;
  email?: string;
  linkedinUrl?: string;
  school?: string;
  /** 'manual' (typed in by the student) unless they were found on LinkedIn and saved to contact */
  source?: 'manual' | 'linkedin_search';
}

/**
 * Add someone the student wants to talk to by hand (no Google, no LinkedIn export needed). An existing record with the
 * same email or LinkedIn profile is updated instead of duplicated. Returns undefined when the name is missing.
 */
export async function addPersonByHand(
  userId: string,
  inp: ManualPersonInput,
  userSchool?: string,
): Promise<{ person: Person; created: boolean } | undefined> {
  const name = inp.name.trim().replace(/\s+/g, ' ');
  if (!name) return undefined;
  const clean = (x?: string) => x?.trim() || undefined;
  const r = await upsertPerson({
    userId,
    displayName: name,
    email: clean(inp.email),
    linkedinUrl: clean(inp.linkedinUrl),
    companyRaw: clean(inp.company),
    title: clean(inp.title),
    school: clean(inp.school),
    userSchool,
    source: inp.source ?? 'manual',
  });
  // adding someone again is asking to see them again: an add that was undone (or a person hidden earlier) comes
  // back, and a record Orbit had read as not a person is one by the student's word
  if (r.person.hiddenAt || !r.person.isHuman) {
    const back = {
      hiddenAt: undefined,
      isHuman: true,
      ...(r.person.hiddenReason ? { hiddenReason: 'kept' as const } : {}),
    };
    await db.people.update(r.person.id, back);
    return { person: { ...r.person, ...back }, created: r.created };
  }
  return { person: r.person, created: r.created };
}

// ---------- the student's edits to a person ----------

/** "How you know them": Orbit adjusts the tone of drafts and its suggestions to it. */
export async function setRelationshipType(
  personId: string,
  relationshipType: Person['relationshipType'],
  now = new Date(),
): Promise<boolean> {
  return (await db.people.update(personId, { relationshipType, updatedAt: now.toISOString() })) > 0;
}

/** Hide a person from People, Today, the Map and Discover; sending to them is refused until they are shown again. */
export async function hidePerson(personId: string, now = new Date()): Promise<boolean> {
  return (await db.people.update(personId, { hiddenAt: now.toISOString() })) > 0;
}

export async function unhidePerson(personId: string): Promise<boolean> {
  return (await db.people.update(personId, { hiddenAt: undefined })) > 0;
}

/** The student's own tags and private note on a person. */
export async function updatePersonDetails(
  personId: string,
  changes: { tags?: string[]; notes?: string },
  now = new Date(),
): Promise<boolean> {
  const patch: Partial<Person> = { updatedAt: now.toISOString() };
  if (changes.tags) patch.tags = [...new Set(changes.tags.map((t) => t.trim()).filter(Boolean))];
  if (changes.notes !== undefined) patch.notes = changes.notes.trim() || undefined;
  return (await db.people.update(personId, patch)) > 0;
}

export interface PersonEdit {
  name: string;
  company: string;
  title: string;
  email: string;
  linkedinUrl: string;
}

/** The fields an edit writes, as they were, so Undo puts them back. */
const EDIT_FIELDS = [
  'displayName',
  'firstName',
  'lastName',
  'nameNormalized',
  'namePlaceholder',
  'currentTitle',
  'currentOrganizationId',
  'currentOrganizationRaw',
  'primaryEmail',
  'primaryEmailAsWritten',
  'emailConfidence',
  'emails',
  'linkedinUrl',
  'linkedinSlug',
  'linkedinMemberId',
  'fieldSources',
  'updatedAt',
] as const satisfies readonly (keyof Person)[];

/** What the fields were before an edit, to hand back to `restorePersonEdit`. */
export type PersonEditBefore = { [K in (typeof EDIT_FIELDS)[number]]?: Person[K] };

/**
 * The student's own correction of a person's details: name, company, title, email and LinkedIn link. What they type is
 * final (it is marked as their own word, so a later import never writes over it); a field left empty is cleared.
 * An email or profile that another person in Orbit already has is not taken: the answer names that person, so the page
 * can offer to merge the two instead of making two records with one address.
 */
export async function editPersonDetails(
  userId: string,
  personId: string,
  edit: PersonEdit,
  now = new Date(),
): Promise<
  | { ok: true; person: Person; before: PersonEditBefore }
  | { ok: false; reason: 'missing' | 'name' | 'email' | 'linkedin'; otherId?: string }
> {
  const p = await db.people.get(personId);
  if (!p || p.userId !== userId) return { ok: false, reason: 'missing' };
  const name = parseName(edit.name.trim().replace(/\s+/g, ' '));
  if (!name.full) return { ok: false, reason: 'name' };
  const email = edit.email.trim() ? normalizeEmail(edit.email.trim()) : undefined;
  if (edit.email.trim() && (!email || !isEmailShape(email))) return { ok: false, reason: 'email' };
  const li = edit.linkedinUrl.trim() ? normalizeLinkedInUrl(edit.linkedinUrl) : undefined;
  if (edit.linkedinUrl.trim() && !li) return { ok: false, reason: 'linkedin' };
  const slug = linkedInSlug(li);
  // someone else already has this address or profile: two records with one address is what Merge is for
  const others = (await allPeople(userId)).filter((o) => o.id !== p.id);
  if (email) {
    const dup = others.find((o) =>
      [o.primaryEmail, ...o.emails].some((e) => e && normalizeEmail(e) === email),
    );
    if (dup) return { ok: false, reason: 'email', otherId: dup.id };
  }
  if (slug) {
    const dup = others.find((o) => o.linkedinSlug === slug);
    if (dup) return { ok: false, reason: 'linkedin', otherId: dup.id };
  }
  const before: PersonEditBefore = {};
  for (const k of EDIT_FIELDS) (before as Record<string, unknown>)[k] = p[k];
  const changes: Partial<Person> = { updatedAt: now.toISOString() };
  const fieldSources: Partial<Record<PersonField, PersonSource>> = { ...(p.fieldSources ?? {}) };
  if (name.full !== p.displayName || p.namePlaceholder) {
    changes.displayName = name.full;
    changes.firstName = name.first;
    changes.lastName = name.last;
    changes.nameNormalized = name.normalized;
    changes.namePlaceholder = false;
  }
  fieldSources.displayName = 'manual';
  const title = edit.title.trim() || undefined;
  if (title !== p.currentTitle) changes.currentTitle = title;
  fieldSources.currentTitle = 'manual';
  const company = edit.company.trim();
  if (company !== (p.currentOrganizationRaw ?? '')) {
    const org = company ? await upsertOrganization(company) : undefined;
    changes.currentOrganizationId = org?.id;
    changes.currentOrganizationRaw = org?.name;
  }
  fieldSources.currentOrganizationId = 'manual';
  if (email !== p.primaryEmail) {
    changes.primaryEmail = email;
    changes.primaryEmailAsWritten = undefined;
    // the old address stays on the record (mail from it is still theirs); the new one is the one drafts go to
    changes.emails = [...new Set([...(email ? [email] : []), ...p.emails])];
    // typed by the student: not a guess Orbit made
    changes.emailConfidence = undefined;
  }
  if (li !== p.linkedinUrl) {
    changes.linkedinUrl = li;
    changes.linkedinSlug = slug;
    // the member id belongs to the profile that was there
    if (p.linkedinSlug !== slug) changes.linkedinMemberId = undefined;
  }
  changes.fieldSources = fieldSources;
  await db.people.update(p.id, changes);
  return { ok: true, person: { ...p, ...changes }, before };
}

/** Put the fields an edit wrote back as they were (Undo). */
export async function restorePersonEdit(personId: string, before: PersonEditBefore): Promise<void> {
  await db.people.update(personId, { ...before, updatedAt: new Date().toISOString() });
}

/**
 * Other records that are probably the same person as this one, closest first: the pairs Orbit already asked about
 * (still waiting) and what the duplicate check finds among everyone now. Pairs the student said are two people stay out.
 */
export async function possibleDuplicatesOf(userId: string, personId: string): Promise<Person[]> {
  const { people, orgDomains } = await loadPeopleCache(userId);
  const me = people.find((p) => p.id === personId);
  if (!me) return [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const found = new Map<string, number>();
  const pending = await db.merges
    .where('userId')
    .equals(userId)
    .filter((m) => m.status === 'pending' && (m.personAId === personId || m.personBId === personId))
    .toArray();
  for (const m of pending) found.set(m.personAId === personId ? m.personBId : m.personAId, 2);
  const pairs = findDuplicatePairs(
    people.filter((p) => !p.hiddenAt || p.id === personId),
    { orgDomains, doNotMerge: await loadDoNotMerge(userId) },
  );
  for (const { a, b, score } of pairs) {
    if (a.id !== personId && b.id !== personId) continue;
    const other = a.id === personId ? b.id : a.id;
    found.set(other, Math.max(found.get(other) ?? 0, score));
  }
  return [...found.entries()]
    .sort((x, y) => y[1] - x[1])
    .flatMap(([id]) => {
      const o = byId.get(id);
      return o && o.isHuman ? [o] : [];
    })
    .slice(0, 5);
}

/** "ana silva": the first and last name as written, lowercased, for telling two records of one name from two names. */
function fullNameKey(p: Pick<Person, 'firstName' | 'lastName' | 'displayName'>): string {
  const joined = p.firstName && p.lastName ? `${p.firstName} ${p.lastName}` : p.displayName;
  return (joined ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface DuplicateQuestion {
  mergeId: string;
  /** the record that stays when they are merged ("Same person" folds `b` into it, as `decideMerge` does) */
  a: Person;
  b: Person;
}

/**
 * The "same person?" questions Orbit could not decide itself, for the one quiet line on People: never a card in Today,
 * Drafts or the morning brief. Only a pair with the exact same first and last name is asked about: names that merely
 * look alike are two people. Left out: a pair with a side gone, hidden or not a person, two LinkedIn profiles, a
 * guess that argues against itself (different first names at different employers, no shared address), and a pair
 * Orbit decides without asking (core `assumeSamePair`; with an Orbit account the server merges it on its next pass).
 */
export async function openDuplicateQuestions(userId: string): Promise<DuplicateQuestion[]> {
  const open = await db.merges
    .where('userId')
    .equals(userId)
    .filter((m) => m.status === 'pending')
    .toArray();
  if (!open.length) return [];
  const { people, orgDomains } = await loadPeopleCache(userId);
  const doNotMerge = await loadDoNotMerge(userId);
  const byId = new Map(people.map((p) => [p.id, p]));
  const acted = await peopleActedOn(userId);
  const lower = (x?: string) => (x ?? '').trim().toLowerCase();
  const seen = new Set<string>();
  const out: DuplicateQuestion[] = [];
  for (const m of open.sort((x, y) => y.score - x.score || x.createdAt.localeCompare(y.createdAt))) {
    const x = byId.get(m.personAId);
    const y = byId.get(m.personBId);
    if (!x || !y || x.id === y.id || x.hiddenAt || y.hiddenAt) continue;
    const key = doNotMergeKey(x.id, y.id);
    if (seen.has(key) || doNotMerge.has(key)) continue;
    seen.add(key);
    if (isNonPerson(x, acted) || isNonPerson(y, acted) || differentLinkedInProfiles(x, y)) continue;
    const emails = new Set([x.primaryEmail, ...x.emails].filter(Boolean).map((e) => lower(e)));
    const sharedEmail = [y.primaryEmail, ...y.emails].some((e) => e && emails.has(lower(e)));
    const orgX = lower(x.currentOrganizationRaw);
    const orgY = lower(y.currentOrganizationRaw);
    if (!sharedEmail && lower(x.firstName) !== lower(y.firstName) && orgX && orgY && orgX !== orgY) continue;
    // names that only look alike are two people: a question is asked only when the first and last names are the same
    if (fullNameKey(x) !== fullNameKey(y)) continue;
    if (assumeSamePair(x, y, { people, doNotMerge, orgDomains })) continue;
    out.push({ mergeId: m.id, a: x, b: y });
  }
  return out;
}

/** What two records have in common and where they differ, in plain words, so the student can judge a merge. */
export function mergeEvidence(a: Person, b: Person): { same: string[]; differ: string[] } {
  const same: string[] = [];
  const differ: string[] = [];
  const eq = (x?: string, y?: string) => !!x && !!y && x.trim().toLowerCase() === y.trim().toLowerCase();
  const emailsA = new Set([a.primaryEmail, ...a.emails].filter(Boolean).map((e) => e!.toLowerCase()));
  if ([b.primaryEmail, ...b.emails].some((e) => e && emailsA.has(e.toLowerCase())))
    same.push('the same email address');
  // the shared name matcher: "José"/"Jose", "Bill"/"William" and "王伟"/"Wei Wang" are not different first names
  const names = compareNames(a.displayName, b.displayName);
  if (eq(a.firstName, b.firstName) || names.given === 'same') same.push('the same first name');
  else if (names.given === 'nickname' || names.given === 'variant')
    same.push('first names that are one name and its nickname');
  else if (a.firstName && b.firstName) differ.push('different first names');
  if (eq(a.lastName, b.lastName)) same.push('the same last name');
  if (eq(a.currentOrganizationRaw, b.currentOrganizationRaw)) same.push('the same company');
  else if (a.currentOrganizationRaw && b.currentOrganizationRaw) differ.push('different companies');
  if (eq(a.school, b.school)) same.push('the same school');
  if (eq(a.linkedinSlug, b.linkedinSlug) || eq(a.linkedinMemberId, b.linkedinMemberId))
    same.push('the same LinkedIn profile');
  else if (differentLinkedInProfiles(a, b)) differ.push('different LinkedIn profiles');
  if (sharePhone(a, b)) same.push('the same phone number');
  return { same, differ };
}

/**
 * The student's answer to "Possible duplicate": yes merges B into A (the older record) and deletes B; no keeps them
 * as two people and Orbit never asks about the pair again. The card, if any, is closed either way.
 */
export async function decideMerge(
  userId: string,
  mergeId: string,
  accept: boolean,
  opts: { suggestionId?: string; now?: Date } = {},
): Promise<'merged' | 'kept' | 'missing'> {
  const m = await db.merges.get(mergeId);
  if (!m || m.userId !== userId) return 'missing';
  const now = (opts.now ?? new Date()).toISOString();
  if (accept) {
    await mergePeople(userId, m.personAId, m.personBId);
    await db.merges.update(mergeId, { status: 'accepted' });
    await feedback(userId, 'merge_accept', { refTable: 'merges', refId: mergeId });
  } else {
    await db.merges.update(mergeId, { status: 'rejected' });
    await feedback(userId, 'merge_reject', { refTable: 'merges', refId: mergeId });
  }
  const cards = opts.suggestionId
    ? [await db.suggestions.get(opts.suggestionId)]
    : await db.suggestions
        .where('userId')
        .equals(userId)
        .filter((s) => s.kind === 'confirm_merge' && s.payload.mergeId === mergeId)
        .toArray();
  for (const s of cards) if (s) await db.suggestions.update(s.id, { status: 'done', decidedAt: now });
  return accept ? 'merged' : 'kept';
}

/**
 * People added from a LinkedIn search by older versions took their company from the headline's last " at ": "Product
 * @ Google | Growing Ads for SMBs at scale" was filed at "scale". Their company is read again from the headline's
 * first part. Only a company that came from that misreading is changed.
 */
export async function repairHeadlineCompanies(userId: string): Promise<number> {
  const people = await db.people
    .where('userId')
    .equals(userId)
    .filter((p) => !!p.headline && !!p.currentOrganizationRaw)
    .toArray();
  let fixed = 0;
  for (const p of people) {
    // a headline Orbit wrote itself from the title and the company ("Associate at Smith, Jones & Co", from a LinkedIn
    // file) is not a misreading: the company is whatever the file said, commas and all. A headline a source gave
    // (a LinkedIn search) has its source on record, and that one can still be read wrong.
    if (!p.fieldSources?.headline && p.headline === `${p.currentTitle} at ${p.currentOrganizationRaw}`)
      continue;
    const parts = p.headline!.split(/\s+at\s+/i);
    const misread = parts.length > 1 ? parts.slice(1).join(' at ').trim().toLowerCase() : undefined;
    if (!misread || misread !== p.currentOrganizationRaw!.trim().toLowerCase()) continue;
    const { title, org } = roleFromHeadline(p.headline);
    if (org?.toLowerCase() === misread) continue;
    const o = org ? await upsertOrganization(org) : undefined;
    await db.people.update(p.id, {
      currentOrganizationId: o?.id,
      currentOrganizationRaw: o?.name,
      currentTitle: title ?? p.currentTitle,
      // the summary said where they work: it is written again from the corrected company
      summary: undefined,
      summaryUpdatedAt: undefined,
      talkingPoints: undefined,
    });
    fixed++;
  }
  return fixed;
}
