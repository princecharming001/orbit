/**
 * Who gets what in a mass outreach batch (docs/plan/47-outreach-commands.md §0.1): the people in a few groups, each
 * with what to tell it and who writes it (Orbit for each person, one message for all, or the student).
 *
 * The first part is pure: groups Orbit suggests from what it knows of the people, with no model call. The second
 * changes a saved batch. A message the student edited, one that went, one whose request is out and one that was there
 * before the batch are never rewritten or set aside by a change here.
 */
import { newId, type OutboundMessage, type Person, reallyKnows, schoolShort, shortOrg } from '@orbit/core';
import { readTitle, type TitleFamily } from '@orbit/core/search';
import { type BatchGroup, type BatchRow, db, type GroupMode } from '../db/schema';
import { changeBatch, outreachFrozen } from './batch';
import { fillTemplate, type TemplateField } from './batchText';
import { discardDraft } from './drafts';
import { messageableAmong } from './linkedinReach';

export type { BatchGroup, GroupMode };

export type GroupBy = 'connection' | 'role' | 'closeness' | 'company' | 'school' | 'none';

/** What the groups are made from: someone saved, or a row a search found. */
export interface GroupablePerson {
  id: string;
  title?: string;
  headline?: string;
  company?: string;
  school?: string;
  /** the student really knows them (a connection, mail both ways) */
  known?: boolean;
  /** they went to the student's school */
  alumni?: boolean;
  /** the student can write to them on LinkedIn now: a 1st-degree connection, or a conversation already open */
  connected?: boolean;
}

export interface SuggestedGroup {
  name: string;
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
    known: reallyKnows(p),
    alumni: p.isAlumni,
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

const roleOf = (p: GroupablePerson): string | undefined => {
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
    case 'mid':
    case 'entry':
      return 'Earlier in their career';
    case 'intern':
    case 'student':
      return 'Interns and students';
    default:
      return undefined;
  }
};

const closenessOf = (p: GroupablePerson): string =>
  p.known ? 'People you know' : p.alumni ? 'From your school' : 'New people';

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
  // everyone does the same job (a list of investors): by how senior they are, which is what changes the ask
  const levels = split(people, levelOf);
  return levels.length > 1 ? levels : roles;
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
    case 'closeness':
      return split(people, closenessOf);
    case 'company':
      return split(people, (p) => {
        const org = p.company?.trim();
        return org ? (shortOrg(org) ?? org) : undefined;
      });
    case 'school':
      return split(people, (p) => {
        const s = p.school?.trim();
        return s ? schoolShort(s) || s : undefined;
      });
    default:
      return [{ name: EVERYONE, personIds: people.map((p) => p.id) }];
  }
}

const cut = (text: string, max: number) => text.trim().slice(0, max).trimEnd();

/** Suggested groups as a batch keeps them: Orbit writes each, and `say` is empty for the student to fill in. */
export function newGroups(suggested: SuggestedGroup[]): {
  groups: BatchGroup[];
  groupOf: Record<string, string>;
} {
  const groupOf: Record<string, string> = {};
  const groups = suggested.map((s): BatchGroup => {
    const id = newId('grp');
    for (const p of s.personIds) groupOf[p] = id;
    return { id, name: s.name, mode: 'each', say: '' };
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

/** Set aside the messages these people have from the batch, where it may. They are written again when asked. */
async function setAside(
  b: BatchRow,
  personIds: string[],
  only: (d: OutboundMessage) => boolean = () => true,
): Promise<void> {
  const drafts = await draftsOf(b);
  const gone = new Set<string>();
  for (const p of personIds) {
    const d = drafts.get(p);
    if (d && mayRewrite(b, d) && only(d) && (await discardDraft(d.id))) gone.add(d.id);
  }
  if (!gone.size) return;
  await changeBatch(b.id, (x) => {
    x.draftIds = x.draftIds.filter((id) => !gone.has(id));
    for (const g of x.groups ?? []) if (g.sample && gone.has(g.sample.draftId)) delete g.sample;
  });
}

export async function addGroup(
  batchId: string,
  name: string,
  personIds: string[] = [],
): Promise<BatchGroup | undefined> {
  const group: BatchGroup = { id: newId('grp'), name: name.trim() || 'New group', mode: 'each', say: '' };
  const b = await changeBatch(batchId, (x) => {
    x.groups = [...(x.groups ?? []), group];
  });
  if (!b) return undefined;
  if (personIds.length) await movePeople(batchId, personIds, group.id);
  return group;
}

export async function renameGroup(batchId: string, groupId: string, name: string): Promise<void> {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!clean) return;
  await changeBatch(batchId, (b) => {
    const g = groupIn(b, groupId);
    if (g) g.name = clean;
  });
}

/**
 * Move people to another group. The words Orbit wrote for the old one are set aside when the new one is told
 * something else; when the new one has a message for everyone, theirs becomes that at once.
 */
export async function movePeople(batchId: string, personIds: string[], groupId: string): Promise<void> {
  const b = await db.batches.get(batchId);
  const to = b && groupIn(b, groupId);
  if (!b || !to) return;
  const moving = personIds.filter((p) => b.personIds.includes(p) && groupIdOf(b, p) !== groupId);
  if (!moving.length) return;
  const stale = moving.filter((p) => {
    const from = groupIn(b, groupIdOf(b, p));
    return !(from && from.mode === to.mode && from.mode === 'each' && from.say === to.say);
  });
  await changeBatch(batchId, (x) => {
    const ids = new Set(moving);
    x.groupOf = { ...(x.groupOf ?? {}), ...Object.fromEntries(moving.map((p) => [p, groupId])) };
    // a group whose sample left needs a new one
    for (const g of x.groups ?? [])
      if (g.id !== groupId && g.sample && ids.has(g.sample.personId)) delete g.sample;
  });
  if (to.mode !== 'each' && to.template) await fillGroup(batchId, groupId);
  else await setAside(b, stale);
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

/** Remove a group; its people go to the first one left. The last group stays: false. */
export async function removeGroup(batchId: string, groupId: string): Promise<boolean> {
  const b = await db.batches.get(batchId);
  const into = b?.groups?.find((g) => g.id !== groupId);
  if (!b || !into || !groupIn(b, groupId)) return false;
  await mergeGroups(batchId, groupId, into.id);
  return true;
}

/**
 * Who writes this group's messages: Orbit for each person, Orbit once for all of them, or the student. Orbit writes
 * from `say`, so a message it did not write from there is set aside, with the sample it had. Going from one message
 * for all to "I write it", the shared message stays as what the student starts from.
 */
export async function setGroupMode(batchId: string, groupId: string, mode: GroupMode): Promise<void> {
  const b = await db.batches.get(batchId);
  const g = b && groupIn(b, groupId);
  if (!b || !g || g.mode === mode) return;
  await changeBatch(batchId, (x) => {
    const y = groupIn(x, groupId);
    if (!y) return;
    y.mode = mode;
    delete y.sample;
    if (mode !== 'mine') delete y.template;
  });
  if (mode === 'mine' && g.template) await fillGroup(batchId, groupId);
  else await setAside(b, peopleIn(b, groupId));
}

/**
 * What to tell or ask this group. The sample was written for the old words, so it is approved again (or written
 * again) before the rest is. Nothing already written changes until it is asked for (`writeGroup` with `again`).
 */
export async function setGroupSay(batchId: string, groupId: string, say: string): Promise<void> {
  const text = cut(say, SAY_MAX);
  await changeBatch(batchId, (b) => {
    const g = groupIn(b, groupId);
    if (!g || g.say === text) return;
    g.say = text;
    if (g.sample) delete g.sample.approvedAt;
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
  if (!b || !g || g.mode === 'each' || !g.template) return missing;
  const user = await db.users.get(b.userId);
  const drafts = await draftsOf(b);
  for (const personId of peopleIn(b, groupId)) {
    const d = drafts.get(personId);
    const person = await db.people.get(personId);
    if (!d || !person || !mayRewrite(b, d)) continue;
    const gaps = await fillDraft(d, person, g.template, user?.school);
    if (gaps.length) missing[personId] = gaps;
  }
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
