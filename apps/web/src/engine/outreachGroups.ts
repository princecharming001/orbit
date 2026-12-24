/**
 * Who gets what in a mass outreach batch (docs/plan/47-outreach-commands.md §0.1): the people in a few groups, each
 * with what to tell it and who writes it (Orbit for each person, one message for all, or the student).
 *
 * The first part is pure: groups Orbit suggests from what it knows of the people, with no model call. The second
 * changes a saved batch. A message the student edited, one that went, one whose request is out and one that was there
 * before the batch are never rewritten or set aside by a change here.
 */
import { newId, type OutboundMessage, type Person, schoolShort, shortOrg } from '@orbit/core';
import { readTitle, type TitleFamily } from '@orbit/core/search';
import { type BatchGroup, type BatchOutreach, type BatchRow, db, type GroupMode } from '../db/schema';
import { changeBatch, outreachFrozen } from './batch';
import { fillTemplate, type TemplateField } from './batchText';
import { discardDraft, restoreDraft } from './drafts';
import { messageableAmong } from './linkedinReach';
import { REST } from './outreachAsks';

export type { BatchGroup, GroupMode };

/** The splits Orbit makes itself, with no model; the student's own words are the other one (engine/outreachSplit.ts). */
export type GroupBy = Exclude<NonNullable<BatchOutreach['by']>, 'own'>;

/** What the groups are made from: someone saved, or a row a search found. */
export interface GroupablePerson {
  id: string;
  title?: string;
  headline?: string;
  company?: string;
  school?: string;
  /** the student can write to them on LinkedIn now: a 1st-degree connection, or a conversation already open */
  connected?: boolean;
}

export interface SuggestedGroup {
  name: string;
  /** what the student said this group gets, when their message did */
  say?: string;
  personIds: string[];
}

export const MAX_GROUPS = 5;
/** The most the student can say to one group, and about one person. */
export const SAY_MAX = 550;
export const NOTE_MAX = 200;
export const EVERYONE = 'Everyone';
export const EVERYONE_ELSE = 'Everyone else';

export async function groupablesOf(people: Person[]): Promise<GroupablePerson[]> {
  const connected = await messageableAmong(people);
  return people.map((p) => ({
    id: p.id,
    title: p.currentTitle,
    headline: p.headline,
    company: p.currentOrganizationRaw,
    school: p.school,
    connected: connected.has(p.id),
  }));
}

/** The people a job family is, in the order one is picked when a title says two ("Founder and angel investor"). */
const ROLE_NAMES: [TitleFamily, string][] = [
  ['investing', 'Investors'],
  ['founder', 'Founders'],
  ['people_recruiting', 'Recruiters'],
  ['education_academia', 'Professors and teachers'],
  ['research', 'Researchers'],
  ['product', 'Product'],
  ['data_ml', 'Data and ML'],
  ['engineering', 'Engineers'],
  ['design', 'Designers'],
  ['banking', 'Bankers'],
  ['consulting', 'Consultants'],
  ['finance', 'Finance'],
  ['sales', 'Sales'],
  ['marketing', 'Marketing'],
  ['growth', 'Growth'],
  ['operations', 'Operations'],
  ['legal', 'Lawyers'],
  ['healthcare', 'Health care'],
  ['life_sciences', 'Life sciences'],
  ['customer', 'Customer teams'],
  ['policy_government', 'Policy and government'],
  ['media', 'Media'],
  ['creator', 'Creators'],
  ['real_estate', 'Real estate'],
  ['military', 'Military'],
  ['executive', 'Executives'],
  ['student', 'Students'],
];

/** What they do, in the words a group is named with: "Investors", "Engineers". */
export const roleOf = (p: GroupablePerson): string | undefined => {
  const f = readTitle(p.title ?? p.headline, p.company).families;
  return ROLE_NAMES.find(([key]) => f.includes(key))?.[1];
};

/** For people who all do the same job: how senior they are. */
const levelOf = (p: GroupablePerson): string | undefined => {
  const t = p.title ?? p.headline ?? '';
  if (/\bangel\b/i.test(t)) return 'Angels';
  if (/\bpartner\b/i.test(t)) return 'Partners';
  switch (readTitle(t, p.company).seniority) {
    case 'c_level':
    case 'vp':
    case 'director_head':
      return 'Heads and directors';
    case 'manager':
    case 'staff_lead':
    case 'senior':
      return 'Senior people';
    case 'entry':
      return 'Earlier in their career';
    // 'mid' is a title that says no level at all ("VC", "Engineer"): nothing to call them by
    case 'intern':
    case 'student':
      return 'Interns and students';
    default:
      return undefined;
  }
};

/**
 * People by label, as groups: biggest first, nobody alone, five at most with whoever is left in "Everyone else".
 * Undefined label: left over. One group for everyone when a split would leave a side with one person.
 */
function split(
  people: GroupablePerson[],
  labelOf: (p: GroupablePerson) => string | undefined,
): SuggestedGroup[] {
  const by = new Map<string, string[]>();
  let rest: string[] = [];
  for (const p of people) {
    const label = labelOf(p);
    if (!label) rest.push(p.id);
    else by.set(label, [...(by.get(label) ?? []), p.id]);
  }
  const groups: SuggestedGroup[] = [];
  for (const [name, personIds] of [...by].sort((a, b) => b[1].length - a[1].length))
    if (personIds.length >= 2) groups.push({ name, personIds });
    else rest.push(...personIds);
  // the smallest join "Everyone else" until there is room for it, and until nobody is alone in it
  while (groups.length > (rest.length ? MAX_GROUPS - 1 : MAX_GROUPS) || (rest.length === 1 && groups.length))
    rest = [...groups.pop()!.personIds, ...rest];
  if (!groups.length) return [{ name: EVERYONE, personIds: people.map((p) => p.id) }];
  if (!rest.length) return groups;
  // in the order the people were listed
  const left = new Set(rest);
  return [
    ...groups,
    { name: EVERYONE_ELSE, personIds: people.filter((p) => left.has(p.id)).map((p) => p.id) },
  ];
}

/** Connections get a message now and everyone else a request first, so these two stay apart whatever their size. */
function byConnection(people: GroupablePerson[]): SuggestedGroup[] {
  const ids = (yes: boolean) => people.filter((p) => !!p.connected === yes).map((p) => p.id);
  return [
    { name: 'Connected', personIds: ids(true) },
    { name: 'Not connected', personIds: ids(false) },
  ].filter((g) => g.personIds.length);
}

function byRole(people: GroupablePerson[]): SuggestedGroup[] {
  const roles = split(people, roleOf);
  if (roles.length > 1) return roles;
  // most do the same job (a list of investors): by how senior they are, which is what changes the ask. A list with
  // nothing in common stays one group.
  const jobs = people.map(roleOf);
  if (!jobs.some((j) => j && jobs.filter((k) => k === j).length * 2 > people.length)) return roles;
  const levels = split(people, levelOf);
  return levels.length > 1 ? levels : roles;
}

const companyOf = (p: GroupablePerson): string | undefined => {
  const org = p.company?.trim();
  return org ? (shortOrg(org) ?? org) : undefined;
};
const schoolOf = (p: GroupablePerson): string | undefined => {
  const s = p.school?.trim();
  return s ? schoolShort(s) || s : undefined;
};

/** The groups someone would be in under one of Orbit's splits, the likelier first. */
export function labelsOf(p: GroupablePerson, by: GroupBy): string[] {
  const all =
    by === 'connection'
      ? [p.connected ? 'Connected' : 'Not connected']
      : by === 'role'
        ? [roleOf(p), levelOf(p)]
        : [by === 'company' ? companyOf(p) : by === 'school' ? schoolOf(p) : EVERYONE];
  return all.filter((l): l is string => !!l);
}

/** The split Orbit starts with: LinkedIn by who is a connection, email by what people do. */
export const defaultGroupBy = (channel: 'email' | 'linkedin'): GroupBy =>
  channel === 'linkedin' ? 'connection' : 'role';

export function suggestGroups(people: GroupablePerson[], by: GroupBy): SuggestedGroup[] {
  if (!people.length) return [];
  switch (by) {
    case 'connection':
      return byConnection(people);
    case 'role':
      return byRole(people);
    case 'company':
      return split(people, companyOf);
    case 'school':
      return split(people, schoolOf);
    default:
      return [{ name: EVERYONE, personIds: people.map((p) => p.id) }];
  }
}

/**
 * Groups with everyone in exactly one: the first that names someone has them, whoever none does is in "Everyone
 * else", and that one is last. A group nobody is in stays only when the student said what it gets.
 */
export function arrange(ids: string[], groups: SuggestedGroup[]): SuggestedGroup[] {
  const left = new Set(ids);
  const out: SuggestedGroup[] = [];
  const rest: SuggestedGroup = { name: EVERYONE_ELSE, personIds: [] };
  for (const g of groups) {
    const name = cleanName(g.name);
    if (!name) continue;
    const personIds = g.personIds.filter((p) => left.delete(p));
    const say = g.say?.trim();
    const had = REST.test(name) ? rest : out.find((x) => sameName(x.name, name));
    if (had) {
      had.personIds.push(...personIds);
      if (say && !had.say) had.say = say;
    } else if (personIds.length || say) out.push({ name, personIds, ...(say ? { say } : {}) });
  }
  rest.personIds.push(...left);
  return rest.personIds.length || rest.say ? [...out, rest] : out;
}

const cut = (text: string, max: number) => text.trim().slice(0, max).trimEnd();

export const newGroup = (name: string, say = ''): BatchGroup => ({
  id: newId('grp'),
  name,
  mode: 'each',
  say: cut(say, SAY_MAX),
});

/** Suggested groups as a batch keeps them: Orbit writes each, and `say` is the student's or empty for them to fill. */
export function newGroups(suggested: SuggestedGroup[]): {
  groups: BatchGroup[];
  groupOf: Record<string, string>;
} {
  const groupOf: Record<string, string> = {};
  const groups = suggested.map((s): BatchGroup => {
    const g = newGroup(s.name, s.say);
    for (const p of s.personIds) groupOf[p] = g.id;
    return g;
  });
  return { groups, groupOf };
}

// ---------- a saved batch ----------

/** Whether a change to the batch may write over this message or set it aside. */
export function mayRewrite(
  b: Pick<BatchRow, 'editedIds' | 'keptDraftIds'>,
  d: Pick<OutboundMessage, 'id' | 'status' | 'error'>,
): boolean {
  return (
    d.status === 'draft' &&
    !outreachFrozen(d) &&
    !b.editedIds?.includes(d.id) &&
    !b.keptDraftIds?.includes(d.id)
  );
}

// ---------- what a message was written from ----------

/** FNV-1a: to tell one text from another, not a secret. */
export function textKey(...parts: unknown[]): string {
  const s = JSON.stringify(parts);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

/** What a group is told, whoever is in it. */
export const askKey = (g: BatchGroup): string => textKey(g.mode, g.say, g.changes ?? []);

const askedOf = (b: BatchRow, g: BatchGroup, personId: string) => textKey(g.say, b.notes?.[personId] ?? '');

/** What this person's message has to be written from to be the one the student wants now. */
export const wantedFrom = (b: BatchRow, g: BatchGroup, personId: string): string =>
  g.mode === 'each'
    ? `${askedOf(b, g, personId)}.${textKey(g.changes ?? [], g.sample?.said ?? '')}`
    : `${textKey(g.template ?? '')}.all`;

/** What a message Orbit writes now is written from. Before the sample is approved it follows nothing yet. */
export const writtenFrom = (b: BatchRow, g: BatchGroup, personId: string): string =>
  g.mode === 'each' && g.sample?.approvedAt ? wantedFrom(b, g, personId) : `${askedOf(b, g, personId)}.`;

/** Whether Orbit wrote this from what the group and the person are told now, whatever sample it followed. */
export const saysTheAsk = (
  b: BatchRow,
  g: BatchGroup,
  d: Pick<OutboundMessage, 'id' | 'personId'>,
): boolean => !!b.wroteFrom?.[d.id]?.startsWith(`${askedOf(b, g, d.personId)}.`);

/**
 * Whether a group's sample was written for something else than it is told now, and there can be another: one that was
 * not touched is written again, one that already went gives way to someone else's. The student's own edit stands.
 */
export const sampleStale = (b: BatchRow, g: BatchGroup, d: OutboundMessage): boolean =>
  !saysTheAsk(b, g, d) && (outreachFrozen(d) ? !g.sample?.approvedAt : mayRewrite(b, d));

/**
 * Whether this message is what the student wants to send: their own words, an approved sample, or one Orbit wrote
 * from what the group is told now. One from before a change waits to be written again, and is never sent.
 */
export function isCurrent(b: BatchRow, d: OutboundMessage): boolean {
  const g = groupIn(b, groupIdOf(b, d.personId));
  if (!g || outreachFrozen(d)) return true;
  if (g.mode !== 'mine' && g.sample?.draftId === d.id) return !!g.sample.approvedAt;
  if (b.editedIds?.includes(d.id) || b.keptDraftIds?.includes(d.id)) return true;
  return b.wroteFrom?.[d.id] === wantedFrom(b, g, d.personId);
}

/** A sample brought back is approved only for what it was approved for. */
export function sampleAgain(g: BatchGroup, s: NonNullable<BatchGroup['sample']>): typeof s {
  if (!s.approvedAt || s.asked === askKey(g)) return s;
  const { approvedAt: _at, said: _said, asked: _asked, ...rest } = s;
  return rest;
}

export const groupIn = (b: BatchRow, groupId: string | undefined): BatchGroup | undefined =>
  b.groups?.find((g) => g.id === groupId);

/** Whose group someone is in: a person who joined late, or whose group is gone, is in the first. */
export function groupIdOf(b: BatchRow, personId: string): string | undefined {
  const id = b.groupOf?.[personId];
  return groupIn(b, id) ? id : b.groups?.[0]?.id;
}

export const peopleIn = (b: BatchRow, groupId: string): string[] =>
  b.personIds.filter((p) => groupIdOf(b, p) === groupId);

export interface GroupNeed {
  groupId: string;
  /** `say`: what to tell them, for Orbit to write from; `template`: the student's own message */
  needs: 'say' | 'template';
}

/** The groups that still need something from the student before a sample can be written. An empty group needs nothing. */
export function groupsNeeding(b: BatchRow): GroupNeed[] {
  const out: GroupNeed[] = [];
  for (const g of b.groups ?? []) {
    if (!peopleIn(b, g.id).length) continue;
    if (g.mode === 'mine') {
      if (!g.template?.body.trim()) out.push({ groupId: g.id, needs: 'template' });
    } else if (!g.say.trim()) out.push({ groupId: g.id, needs: 'say' });
  }
  return out;
}

/** The batch's message for each person: the newest that was not set aside. */
export async function draftsOf(b: Pick<BatchRow, 'draftIds'>): Promise<Map<string, OutboundMessage>> {
  const out = new Map<string, OutboundMessage>();
  for (const d of await db.outbound.bulkGet(b.draftIds))
    if (d && d.status !== 'cancelled') out.set(d.personId, d);
  return out;
}

/** A message a change to the groups set aside, so undoing the change can bring it back. */
export interface Aside {
  personId: string;
  draftId: string;
}

/** Set aside the messages these people have from the batch, where it may. They are written again when asked. */
export async function setAside(b: BatchRow, personIds: string[]): Promise<Aside[]> {
  const drafts = await draftsOf(b);
  const out: Aside[] = [];
  for (const personId of personIds) {
    const d = drafts.get(personId);
    if (d && mayRewrite(b, d) && (await discardDraft(d.id))) out.push({ personId, draftId: d.id });
  }
  if (!out.length) return out;
  const gone = new Set(out.map((a) => a.draftId));
  await changeBatch(b.id, (x) => {
    x.draftIds = x.draftIds.filter((id) => !gone.has(id));
    for (const g of x.groups ?? []) if (g.sample && gone.has(g.sample.draftId)) delete g.sample;
  });
  return out;
}

/** Bring messages back that were set aside, for people still in the batch who have no newer one. */
export async function bringBack(batchId: string, aside: Aside[]): Promise<void> {
  const b = await db.batches.get(batchId);
  if (!b) return;
  const drafts = await draftsOf(b);
  for (const a of aside) {
    if (!b.personIds.includes(a.personId) || drafts.has(a.personId) || !(await restoreDraft(a.draftId)))
      continue;
    await changeBatch(batchId, (x) => {
      if (!x.draftIds.includes(a.draftId)) x.draftIds = [...x.draftIds, a.draftId];
    });
  }
}

/** Give a group its sample back when its person is in it again, their message is still there, and it has no other. */
export async function bringSampleBack(
  batchId: string,
  groupId: string,
  sample: NonNullable<BatchGroup['sample']>,
): Promise<void> {
  const d = await db.outbound.get(sample.draftId);
  if (!d || d.status === 'cancelled') return;
  await changeBatch(batchId, (x) => {
    const g = groupIn(x, groupId);
    if (g && !g.sample && groupIdOf(x, sample.personId) === groupId && x.draftIds.includes(d.id))
      g.sample = sampleAgain(g, sample);
  });
}

export const cleanName = (name: string): string => cut(name.replace(/\s+/g, ' '), 60);
export const sameName = (a: string, b: string): boolean =>
  cleanName(a).toLowerCase() === cleanName(b).toLowerCase();

/** Whether what Orbit wrote for one group still says what the other is told. */
export const toldTheSame = (from: BatchGroup | undefined, to: BatchGroup): boolean =>
  from?.mode === 'each' &&
  to.mode === 'each' &&
  from.say === to.say &&
  JSON.stringify(from.changes ?? []) === JSON.stringify(to.changes ?? []);

/** Put a group in a batch: "Everyone else" stays last. */
export function insertGroup(b: BatchRow, g: BatchGroup): void {
  const last = (b.groups ?? []).filter((x) => sameName(x.name, EVERYONE_ELSE));
  b.groups = [...(b.groups ?? []).filter((x) => !last.includes(x)), g, ...last];
}

export async function renameGroup(batchId: string, groupId: string, name: string): Promise<void> {
  const clean = cleanName(name);
  if (!clean) return;
  await changeBatch(batchId, (b) => {
    const g = groupIn(b, groupId);
    if (g) g.name = clean;
  });
}

/**
 * Move people to another group. The words Orbit wrote for the old one are set aside when the new one is told
 * something else; when the new one has a message for everyone, theirs becomes that at once. What was set aside.
 */
export async function movePeople(batchId: string, personIds: string[], groupId: string): Promise<Aside[]> {
  const b = await db.batches.get(batchId);
  const to = b && groupIn(b, groupId);
  if (!b || !to) return [];
  const moving = personIds.filter((p) => b.personIds.includes(p) && groupIdOf(b, p) !== groupId);
  if (!moving.length) return [];
  const stale = moving.filter((p) => !toldTheSame(groupIn(b, groupIdOf(b, p)), to));
  await changeBatch(batchId, (x) => {
    const ids = new Set(moving);
    x.groupOf = { ...(x.groupOf ?? {}), ...Object.fromEntries(moving.map((p) => [p, groupId])) };
    // a group whose sample left needs a new one
    for (const g of x.groups ?? [])
      if (g.id !== groupId && g.sample && ids.has(g.sample.personId)) delete g.sample;
  });
  if (to.mode === 'each' || !to.template) return setAside(b, stale);
  await fillGroup(batchId, groupId);
  return [];
}

/** Put every person of one group into another, and drop the empty one. */
export async function mergeGroups(batchId: string, fromId: string, intoId: string): Promise<void> {
  const b = await db.batches.get(batchId);
  if (!b || fromId === intoId || !groupIn(b, fromId) || !groupIn(b, intoId)) return;
  await movePeople(batchId, peopleIn(b, fromId), intoId);
  await changeBatch(batchId, (x) => {
    x.groups = x.groups?.filter((g) => g.id !== fromId);
  });
}

/** The batch's group with this name, made when there is none. */
export async function groupNamed(
  batchId: string,
  name: string,
): Promise<{ id: string; made: boolean } | undefined> {
  let out: { id: string; made: boolean } | undefined;
  await changeBatch(batchId, (x) => {
    const had = x.groups?.find((y) => sameName(y.name, name));
    const g = had ?? newGroup(cleanName(name));
    out = { id: g.id, made: !had };
    if (!had) insertGroup(x, g);
  });
  return out;
}

/**
 * Remove a group; its people go to "Everyone else", made when there is none (that one removed: to the first left).
 * The last group stays: false.
 */
export async function removeGroup(batchId: string, groupId: string): Promise<boolean> {
  const b = await db.batches.get(batchId);
  const g = b && groupIn(b, groupId);
  if (!b || !g || (b.groups?.length ?? 0) < 2) return false;
  const into =
    !peopleIn(b, groupId).length || sameName(g.name, EVERYONE_ELSE)
      ? b.groups!.find((x) => x.id !== groupId)!.id
      : (await groupNamed(batchId, EVERYONE_ELSE))?.id;
  if (into) await mergeGroups(batchId, groupId, into);
  return !!into;
}

/**
 * Who writes this group's messages: Orbit for each person, Orbit once for all of them, or the student. Orbit writes
 * from `say`, so a message it did not write from there is set aside, with the sample it had. The student's own message
 * is kept for when they come back to "I write it"; the first time, one message for all is what they start from.
 */
export async function setGroupMode(batchId: string, groupId: string, mode: GroupMode): Promise<void> {
  const b = await db.batches.get(batchId);
  const g = b && groupIn(b, groupId);
  if (!b || !g || g.mode === mode) return;
  let filled = false;
  await changeBatch(batchId, (x) => {
    const y = groupIn(x, groupId);
    if (!y) return;
    if (y.mode === 'mine' && y.template?.body.trim()) y.own = y.template;
    y.mode = mode;
    delete y.sample;
    if (mode !== 'mine') delete y.template;
    else if (y.own) y.template = y.own;
    filled = !!y.template;
  });
  if (filled) await fillGroup(batchId, groupId);
  else await setAside(b, peopleIn(b, groupId));
}

/**
 * What to tell or ask this group. The sample was written for the old words, so it is approved again (or written
 * again) before the rest is. What was written for the old words is not sent (`isCurrent`): `writeGroup` writes it again.
 */
export async function setGroupSay(batchId: string, groupId: string, say: string): Promise<void> {
  const text = cut(say, SAY_MAX);
  await changeBatch(batchId, (b) => {
    const g = groupIn(b, groupId);
    if (!g || g.say === text) return;
    g.say = text;
    if (g.sample) {
      delete g.sample.approvedAt;
      delete g.sample.said;
    }
    if (g.mode === 'same') delete g.template;
  });
}

/** One line about one person, for their message only; empty takes it away. Nothing is written until it is asked for. */
export async function setPersonNote(batchId: string, personId: string, note: string): Promise<void> {
  const text = cut(note.replace(/\s+/g, ' '), NOTE_MAX);
  await changeBatch(batchId, (b) => {
    const notes = { ...(b.notes ?? {}) };
    if (text) notes[personId] = text;
    else delete notes[personId];
    b.notes = notes;
  });
}

/** Fields the shared message could not fill, by person: each of those waits for a line. */
export type MissingFields = Record<string, TemplateField[]>;

/** The one message for everyone in this group (the student's own, or a change to Orbit's), in each it may write. */
export async function setGroupTemplate(
  batchId: string,
  groupId: string,
  template: { subject: string; body: string },
): Promise<MissingFields> {
  await changeBatch(batchId, (b) => {
    const g = groupIn(b, groupId);
    if (g) g.template = { subject: template.subject, body: template.body };
  });
  return fillGroup(batchId, groupId);
}

/** The shared message in each message already there that it may write; people without one get theirs in `writeGroup`. */
export async function fillGroup(batchId: string, groupId: string): Promise<MissingFields> {
  const b = await db.batches.get(batchId);
  const g = b && groupIn(b, groupId);
  const missing: MissingFields = {};
  const filled: string[] = [];
  if (!b || !g || g.mode === 'each' || !g.template) return missing;
  const user = await db.users.get(b.userId);
  const drafts = await draftsOf(b);
  for (const personId of peopleIn(b, groupId)) {
    const d = drafts.get(personId);
    const person = await db.people.get(personId);
    // the sample is where the shared message came from: it reads as the student left it
    if (!d || !person || !mayRewrite(b, d) || d.id === g.sample?.draftId) continue;
    const gaps = await fillDraft(d, person, g.template, user?.school);
    filled.push(d.id);
    if (gaps.length) missing[personId] = gaps;
  }
  const from = wantedFrom(b, g, '');
  if (filled.length)
    await changeBatch(batchId, (x) => {
      x.wroteFrom = { ...(x.wroteFrom ?? {}), ...Object.fromEntries(filled.map((id) => [id, from])) };
    });
  return missing;
}

/** One person's copy of the shared message. A LinkedIn message has no subject. */
export function sharedFor(
  template: { subject: string; body: string },
  person: Person,
  channel: OutboundMessage['channel'],
  school?: string,
): { subject?: string; body: string; missing: TemplateField[] } {
  const fill = { ...person, school };
  const body = fillTemplate(template.body, fill);
  if (channel === 'linkedin') return { body: body.text, missing: body.missing };
  const subject = fillTemplate(template.subject, fill);
  return {
    subject: subject.text,
    body: body.text,
    missing: [...new Set([...body.missing, ...subject.missing])],
  };
}

async function fillDraft(
  d: OutboundMessage,
  person: Person,
  template: { subject: string; body: string },
  school?: string,
): Promise<TemplateField[]> {
  const words = sharedFor(template, person, d.channel, school);
  await db.outbound
    .where('id')
    .equals(d.id)
    .filter((m) => m.status === 'draft' && !outreachFrozen(m))
    .modify({
      bodyFinal: words.body,
      needsInput: undefined,
      ...(words.subject !== undefined ? { subject: words.subject } : {}),
    });
  return words.missing;
}
