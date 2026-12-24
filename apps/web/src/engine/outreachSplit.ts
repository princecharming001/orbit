/**
 * How the people of an outreach are split into groups, and changing it: Orbit's own ways, the student's words ("split
 * by seniority"), the groups they named in the /email or /linkedin message, and a new group of their own.
 *
 * Everyone is in exactly one group. In one split the first group that names someone has them, in the order of the
 * student's words, and whoever none does is in "Everyone else", always last. A group added later wins: the people who
 * fit leave the groups they were in. A group whose name stays keeps what it was told, its mode and its changes. A
 * message that was edited, went, waits on a request or was there before is never touched, and every change can be
 * undone.
 */
import type { OutreachSplitRequest, Person, User } from '@orbit/core';
import { type BatchGroup, type BatchOutreach, type BatchRow, db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { changeBatch, outreachFrozen } from './batch';
import { namesGroups, REST, readAsks } from './outreachAsks';
import { type MoreFacts, moreFactsOf } from './outreachFacts';
import type { OutreachPerson } from './outreachFind';
import {
  type Aside,
  arrange,
  bringBack,
  bringSampleBack,
  cleanName,
  draftsOf,
  EVERYONE_ELSE,
  fillGroup,
  type GroupablePerson,
  type GroupBy,
  groupablesOf,
  groupIdOf,
  groupIn,
  groupNamed,
  labelsOf,
  movePeople,
  newGroup,
  peopleIn,
  roleOf,
  type SuggestedGroup,
  sameName,
  sampleAgain,
  setAside,
  suggestGroups,
  toldTheSame,
} from './outreachGroups';

const WORDS_MAX = 600;
const PEOPLE_MAX = 60;
const GONE = 'That outreach is gone.';

/** Why Orbit could not sort them: the day's allowance is used up, sorting is off, or it did not work this time. */
export type SplitTrouble = 'limit' | 'unavailable' | 'failed';
type NotSorted = { ok: false; error: string; why?: SplitTrouble };

/** The groups as they were before a split, for `undoSplit`. */
export interface SplitUndo {
  groups?: BatchGroup[];
  groupOf?: Record<string, string>;
  by?: BatchOutreach['by'];
  byWords?: string;
  /** the groups the split made, to tell what the student changed since */
  made: BatchGroup[];
  aside: Aside[];
  /** the messages that had gone already */
  gone: string[];
}

export type SplitDone =
  | {
      ok: true;
      undo: SplitUndo;
      /** what the split took away, for a line beside Undo */
      loses: {
        /** groups that went, with something the student had told them, written for them or asked to change */
        groups: string[];
        /** how many messages Orbit had written for the old groups were set aside */
        messages: number;
      };
    }
  | NotSorted;

// ---------- making a split ----------

/** A group with one message for all gives it to whoever joins, so theirs is filled in and not set aside. */
const fills = (g: BatchGroup | undefined) => !!g && g.mode !== 'each' && !!g.template;

const goneOf = async (b: BatchRow): Promise<string[]> =>
  [...(await draftsOf(b)).values()].filter(outreachFrozen).map((d) => d.id);

/** Who has a message in `b` that says something their group in `next` is not told. */
const staleIn = (b: BatchRow, next: BatchRow): string[] =>
  next.personIds.filter((p) => {
    const from = groupIn(b, groupIdOf(b, p));
    const to = groupIn(next, groupIdOf(next, p));
    return !!to && !(from?.id === to.id && from.say === to.say) && !toldTheSame(from, to);
  });

/** After the groups changed: old messages are set aside, and one message for all goes to who joined. */
async function settle(b: BatchRow, stale: string[]): Promise<Aside[]> {
  const aside = await setAside(
    b,
    stale.filter((p) => !fills(groupIn(b, groupIdOf(b, p)))),
  );
  for (const g of b.groups ?? []) if (fills(g)) await fillGroup(b.id, g.id);
  return aside;
}

async function split(
  batchId: string,
  by: NonNullable<BatchOutreach['by']>,
  groups: SuggestedGroup[],
  byWords?: string,
): Promise<SplitDone> {
  const start = await db.batches.get(batchId);
  if (!start?.outreach) return { ok: false, error: GONE };
  const undo: SplitUndo = { made: [], aside: [], gone: await goneOf(start) };
  let stale: string[] = [];
  let lost: string[] = [];
  const b = await changeBatch(batchId, (x) => {
    const before = structuredClone(x);
    const next: Record<string, string> = {};
    x.groups = arrange(x.personIds, groups).map((w) => {
      const old = before.groups?.find((g) => sameName(g.name, w.name));
      const g = old ? structuredClone(old) : newGroup(w.name);
      const say = w.say && newGroup(w.name, w.say).say;
      if (say && say !== g.say) {
        g.say = say;
        if (g.sample) {
          delete g.sample.approvedAt;
          delete g.sample.said;
        }
        if (g.mode === 'same') delete g.template;
      }
      if (g.sample && !w.personIds.includes(g.sample.personId)) delete g.sample;
      for (const p of w.personIds) next[p] = g.id;
      return g;
    });
    x.groupOf = next;
    Object.assign(undo, {
      groups: before.groups,
      groupOf: before.groupOf,
      by: before.outreach?.by,
      byWords: before.outreach?.byWords,
      made: structuredClone(x.groups),
    });
    lost = (before.groups ?? [])
      .filter((g) => !groupIn(x, g.id) && (g.say.trim() || g.template?.body.trim() || g.changes?.length))
      .map((g) => g.name);
    stale = staleIn(before, x);
    setBy(x, by, byWords);
  });
  if (!b) return { ok: false, error: GONE };
  undo.aside = await settle(b, stale);
  return { ok: true, undo, loses: { groups: lost, messages: undo.aside.length } };
}

function setBy(b: BatchRow, by: BatchOutreach['by'], byWords?: string): void {
  if (!b.outreach) return;
  delete b.outreach.by;
  delete b.outreach.byWords;
  if (by) b.outreach.by = by;
  if (byWords) b.outreach.byWords = byWords;
}

const said = (g: BatchGroup) => JSON.stringify([g.name, g.mode, g.say, g.template, g.changes]);

/**
 * Put the groups back as they were before a split, with the messages it set aside. A group that is in both keeps what
 * the student changed in it since. False once anything was sent after the split.
 */
export async function undoSplit(batchId: string, undo: SplitUndo): Promise<boolean> {
  const now = await db.batches.get(batchId);
  if (!now?.outreach || (await goneOf(now)).some((id) => !undo.gone.includes(id))) return false;
  let stale: string[] = [];
  const b = await changeBatch(batchId, (x) => {
    const before = structuredClone(x);
    x.groups = undo.groups?.map((old) => {
      const g = groupIn(before, old.id);
      const made = undo.made.find((m) => m.id === old.id);
      const changed = g && made && said(g) !== said(made);
      return structuredClone(changed ? { ...g, sample: g.sample ?? old.sample } : old);
    });
    x.groupOf = { ...undo.groupOf };
    // someone picked since is in the last group: "Everyone else" when there is one
    const last = x.groups?.at(-1)?.id;
    for (const p of x.personIds) if (last && !x.groupOf[p]) x.groupOf[p] = last;
    setBy(x, undo.by, undo.byWords);
    stale = staleIn(before, x);
  });
  if (!b) return false;
  await settle(b, stale);
  await bringBack(batchId, undo.aside);
  // a sample stands only on a message that is there
  const live = new Set([...(await draftsOf((await db.batches.get(batchId))!)).values()].map((d) => d.id));
  await changeBatch(batchId, (x) => {
    for (const g of x.groups ?? []) {
      const s = b.groups?.find((y) => y.id === g.id)?.sample;
      if (s && live.has(s.draftId)) g.sample = sampleAgain(g, s);
      else delete g.sample;
    }
  });
  return true;
}

/**
 * A change to the groups made by hand (people moved, a group removed), and how to take it back with `undoSplit`: the
 * people, what each group was told, and every message and sample the change set aside.
 */
export async function undoable(
  batchId: string,
  change: () => Promise<unknown>,
): Promise<SplitUndo | undefined> {
  const b = await db.batches.get(batchId);
  if (!b) return undefined;
  const before = structuredClone(b);
  const drafts = await draftsOf(b);
  const gone = await goneOf(b);
  await change();
  const after = await db.batches.get(batchId);
  return {
    groups: before.groups,
    groupOf: before.groupOf,
    by: before.outreach?.by,
    byWords: before.outreach?.byWords,
    made: structuredClone(after?.groups ?? []),
    aside: [...drafts.values()]
      .filter((d) => !after?.draftIds.includes(d.id))
      .map((d) => ({ personId: d.personId, draftId: d.id })),
    gone,
  };
}

// ---------- asking for one ----------

export type SortablePerson = GroupablePerson & { name: string } & Partial<MoreFacts>;

async function open(batchId: string): Promise<{ user: User; people: SortablePerson[] } | undefined> {
  const b = await db.batches.get(batchId);
  const user = b && (await db.users.get(b.userId));
  if (!b?.outreach || !user) return undefined;
  return { user, people: await sortableOf((await db.people.bulkGet(b.personIds)).filter((p) => !!p)) };
}

export async function sortableOf(rows: Person[]): Promise<SortablePerson[]> {
  const more = await moreFactsOf(rows);
  return (await groupablesOf(rows)).map((p, i) => ({ ...p, name: rows[i]!.displayName, ...more.get(p.id) }));
}

/** One of Orbit's own splits. No network. */
export async function splitBy(batchId: string, by: GroupBy): Promise<SplitDone> {
  const o = await open(batchId);
  return o ? split(batchId, by, suggestGroups(o.people, by)) : { ok: false, error: GONE };
}

const TROUBLE: Record<SplitTrouble, string> = {
  limit: 'Orbit cannot sort more people today. Move them by hand, or try tomorrow.',
  unavailable: 'Orbit cannot sort people right now. Move them by hand, or try later.',
  failed: 'Orbit could not sort them this time. Try again.',
};

/** The people sorted by the student's words: by the server for an account, else by the words in what they do. */
async function sort(
  user: Pick<User, 'id'>,
  people: SortablePerson[],
  use: OutreachSplitRequest['use'],
  words: string,
  signal?: AbortSignal,
): Promise<{ ok: true; groups: SuggestedGroup[] } | NotSorted> {
  if (!isServerUser(user.id)) return { ok: true, groups: sortHere(people, use, words) };
  const r = await callApi(
    '/outreach/split',
    {
      use,
      words: words.slice(0, WORDS_MAX),
      people: people.slice(0, PEOPLE_MAX).map((p) => ({
        id: p.id,
        name: p.name,
        ...(p.title ? { title: p.title } : {}),
        ...(p.company ? { company: p.company } : {}),
        ...(p.school ? { school: p.school } : {}),
        ...(p.headline ? { headline: p.headline } : {}),
        ...(p.more ? { more: p.more } : {}),
        connected: !!p.connected,
      })),
    },
    { signal },
  );
  if (r.ok) return { ok: true, groups: r.value.groups };
  const has = (...codes: string[]) => [r.code, r.reason].some((c) => !!c && codes.includes(c));
  const why: SplitTrouble = has('budget_exceeded', 'budget', 'rate_limited')
    ? 'limit'
    : has('unconfigured', 'unavailable')
      ? 'unavailable'
      : 'failed';
  return { ok: false, error: TROUBLE[why], why };
}

/** Everyone split the way the student says ("partners and everyone else", "by how senior they are"). */
export async function splitByWords(batchId: string, words: string): Promise<SplitDone> {
  const text = words.trim();
  if (!text) return { ok: false, error: 'Say how to split them.' };
  const o = await open(batchId);
  if (!o) return { ok: false, error: GONE };
  const r = await sort(o.user, o.people, 'split', text);
  if (!r.ok) return r;
  if (!r.groups.some((g) => g.personIds.length))
    return { ok: false, error: 'Orbit could not tell who goes where from that. Try other words.' };
  return split(batchId, 'own', r.groups, text.slice(0, WORDS_MAX));
}

/**
 * The groups the student named in their /email or /linkedin message (`OutreachAsk.message`), with what each gets, for
 * `startOutreach` with `by: 'own'`. Everyone given is in one of them, by their row's key. Undefined when the words
 * name none, or Orbit could not read them now: then Orbit's own split stands. A message that plainly names none asks
 * nobody.
 */
export async function groupsFromMessage(
  user: User,
  words: string,
  people: OutreachPerson[],
  signal?: AbortSignal,
): Promise<SuggestedGroup[] | undefined> {
  const text = words.trim();
  if (!people.length || !namesGroups(text)) return undefined;
  // a row of someone in People has what Orbit knows of them too
  const saved = await db.people.bulkGet(people.map((p) => p.personId ?? ''));
  const more = await moreFactsOf(saved.filter((p) => !!p));
  const r = await sort(
    user,
    people.map((p) => ({ ...p, ...(p.personId ? more.get(p.personId) : {}) })),
    'message',
    text,
    signal,
  );
  if (!r.ok || !r.groups.length) return undefined;
  return arrange(
    people.map((p) => p.id),
    r.groups,
  );
}

/**
 * Which of the batch's groups someone new belongs in, by the split it has: the group's id, or nothing for "Everyone
 * else". Only the student's own words need the server, and when it cannot say they are placed nowhere.
 */
export async function placeNew(
  b: BatchRow,
  user: User,
  people: SortablePerson[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = b.groups ?? [];
  const by = b.outreach?.by;
  if (!people.length) return out;
  if (groups.length === 1) return new Map(people.map((p) => [p.id, groups[0]!.id]));
  if (by && by !== 'own') {
    for (const p of people) {
      const g = labelsOf(p, by).flatMap((l) => groups.find((x) => sameName(x.name, l)) ?? [])[0];
      if (g) out.set(p.id, g.id);
    }
    return out;
  }
  const names = groups.map((g) => g.name).filter((n) => !REST.test(n));
  // the groups' own names say who is in them, the ones added by hand too
  const r = await sort(user, people, 'split', names.join('; '));
  if (r.ok)
    for (const w of r.groups) {
      const g = groups.find((x) => sameName(x.name, w.name));
      if (g) for (const p of w.personIds) if (!out.has(p)) out.set(p, g.id);
    }
  return out;
}

// ---------- one group of their own ----------

/** "Move 2 to: New group": a group with these people in it, to be named and told something. Its id. */
export async function emptyGroup(
  batchId: string,
  name?: string,
  personIds: string[] = [],
): Promise<string | undefined> {
  const b = await db.batches.get(batchId);
  if (!b) return undefined;
  let called = cleanName(name ?? '');
  for (let n = 1; !called; n++) {
    const next = n === 1 ? 'New group' : `New group ${n}`;
    if (!b.groups?.some((g) => sameName(g.name, next))) called = next;
  }
  const g = await groupNamed(batchId, called);
  if (g && personIds.length) await movePeople(batchId, personIds, g.id);
  return g?.id;
}

export interface AddedGroup {
  ok: true;
  groupId: string;
  /** who fits the words and is in it now, with the group each was in; empty when nobody does, to fill by hand */
  moved: { personId: string; from: string }[];
  /** false: a group with that name was already there, and took them */
  made: boolean;
  /** messages Orbit wrote for the old groups, set aside to be written for this one */
  aside: Aside[];
  /** samples of the old groups that went with their person */
  samples: { groupId: string; sample: NonNullable<BatchGroup['sample']> }[];
  /** Orbit could not look for who fits: the group is there, and empty */
  error?: string;
  why?: SplitTrouble;
}

/**
 * A new group named with the student's words ("Partners at big funds"), and the people who fit moved into it.
 * Everyone else, and whoever Orbit is not sure of, stays in the group they were in.
 */
export async function addGroup(
  batchId: string,
  words: string,
): Promise<AddedGroup | { ok: false; error: string }> {
  const name = cleanName(words);
  if (!name) return { ok: false, error: 'Say who belongs in it.' };
  const o = await open(batchId);
  const g = o && (await groupNamed(batchId, name));
  if (!o || !g) return { ok: false, error: GONE };
  const r = await sort(o.user, o.people, 'group', words.trim());
  // read again: people may have been moved by hand while Orbit looked
  const b = await db.batches.get(batchId);
  if (!b || !groupIn(b, g.id)) return { ok: false, error: 'That group is gone.' };
  const out: AddedGroup = { ok: true, groupId: g.id, moved: [], made: g.made, aside: [], samples: [] };
  if (!r.ok) return { ...out, error: r.error, ...(r.why ? { why: r.why } : {}) };
  const fits = new Set(r.groups.flatMap((x) => x.personIds));
  for (const personId of b.personIds) {
    const from = groupIdOf(b, personId);
    if (from && from !== g.id && fits.has(personId)) out.moved.push({ personId, from });
  }
  const going = out.moved.map((m) => m.personId);
  for (const x of b.groups ?? [])
    if (x.id !== g.id && x.sample && going.includes(x.sample.personId))
      out.samples.push({ groupId: x.id, sample: x.sample });
  out.aside = await movePeople(batchId, going, g.id);
  return out;
}

/**
 * Take an added group back: whoever is still in it goes back where they came from ("Everyone else" when that group is
 * gone, or when they joined it another way), then it goes. Someone the student moved on by hand stays where they are.
 */
export async function undoAddGroup(batchId: string, r: AddedGroup): Promise<void> {
  const b = await db.batches.get(batchId);
  if (!b || !groupIn(b, r.groupId)) return;
  const cameFrom = new Map(r.moved.map((m) => [m.personId, m.from]));
  const back = new Map<string, string[]>();
  for (const p of peopleIn(b, r.groupId)) {
    const from = cameFrom.get(p);
    // a group that was there before keeps the people it had
    if (!from && !r.made) continue;
    const to = groupIn(b, from) ? from! : '';
    back.set(to, [...(back.get(to) ?? []), p]);
  }
  for (const [to, people] of back) {
    const into = to || (await groupNamed(batchId, EVERYONE_ELSE))?.id;
    if (into) await movePeople(batchId, people, into);
  }
  if (r.made)
    await changeBatch(batchId, (x) => {
      if ((x.groups?.length ?? 0) > 1) x.groups = x.groups?.filter((g) => g.id !== r.groupId);
    });
  const home = new Set([...back].flatMap(([to, people]) => (to ? people : [])));
  await bringBack(
    batchId,
    r.aside.filter((a) => home.has(a.personId)),
  );
  for (const s of r.samples) await bringSampleBack(batchId, s.groupId, s.sample);
}

// ---------- without a server ----------

const SMALL = new Set(
  'a an the and or of in at on to for from with by who whose that which are is be was were been people person those them all any everyone everybody folks someone work works working worked group groups my their'.split(
    ' ',
  ),
);
const wordsIn = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** "Investors" and "investor" are one word here. */
const stem = (w: string) => (w.length > 3 ? w.replace(/(?:ies|es|s)$/, '') : w);

/** "Used to be founders", "ex-Google": only a job that ended counts. */
const ENDED =
  /^(?:(?:people|those)\s+)?(?:(?:who|that)\s+)?(?:(?:used\s+to|previously|formerly|former|past)\b|ex[-\s])\s*/i;
/** "Worked at Google" is true of both. */
const EVER = /\b(?:worked|been)\s+(?:at|for|in)\b/i;

/** Every word the student used about them is in what they do, where they work, or where they studied. */
function fitsHere(p: SortablePerson, who: string): boolean {
  const ended = ENDED.test(who);
  const asked = wordsIn(who.replace(ENDED, '')).filter((w) => !SMALL.has(w));
  if (!asked.length) return false;
  const has = (texts: (string | undefined)[]) => {
    const known = texts.flatMap((t) => wordsIn(t ?? '').map(stem));
    return asked.every((w) => known.includes(stem(w)));
  };
  if (!ended && has([p.title, p.headline, p.company, p.school, roleOf(p), ...(p.now ?? [])])) return true;
  // one job has to fit whole: a founder once, and at Google another time, is not "a founder at Google"
  return (
    (ended || EVER.test(who)) &&
    (p.past ?? []).some((j) => has([j.title, j.company, j.title && roleOf({ id: p.id, title: j.title })]))
  );
}

const WAYS: [RegExp, GroupBy][] = [
  [/^(?:connections?|who i know|connected)$/i, 'connection'],
  [/^(?:roles?|jobs?|titles?|what they do)$/i, 'role'],
  [/^(?:compan(?:y|ies)|firms?|employers?)$/i, 'company'],
  [/^(?:schools?|universit(?:y|ies)|colleges?)$/i, 'school'],
];
const LEAD =
  /^\s*(?:(?:split|sort|divide|group)\s+(?:(?:them|it|everyone|everybody|people)\s+)?(?:up\s+)?)?(?:(?:by|into)\s+)?/i;

/** The same questions answered by matching words, and nothing guessed: no match leaves someone unplaced. */
export function sortHere(
  people: SortablePerson[],
  use: OutreachSplitRequest['use'],
  words: string,
): SuggestedGroup[] {
  if (use === 'group') {
    const ids = people.filter((p) => fitsHere(p, words)).map((p) => p.id);
    return ids.length ? [{ name: words, personIds: ids }] : [];
  }
  let named: { who: string; say?: string }[] = use === 'message' ? readAsks(words) : [];
  if (!named.length) {
    // the words after "split them by" or "split into"; a message has other sentences around them
    const how = use === 'split' ? words : /\bsplit\b[^.;\n]*/i.exec(words)?.[0];
    const ways = how?.replace(LEAD, '').trim() ?? '';
    const by = WAYS.find(([re]) => re.test(ways))?.[1];
    if (by) return suggestGroups(people, by);
    const parts = ways.includes(';') ? /\s*;\s*/ : /\s*(?:,|\/|\bvs\.?|\bversus\b|\band\b|\bthen\b)\s*/i;
    named = ways
      .split(parts)
      .filter(Boolean)
      .map((who) => ({ who }));
  }
  const left = new Set(people);
  const out = named.map(({ who, say }) => {
    const mine = REST.test(who) ? [] : [...left].filter((p) => fitsHere(p, who));
    for (const p of mine) left.delete(p);
    return {
      name: `${who[0]!.toUpperCase()}${who.slice(1)}`,
      ...(say ? { say } : {}),
      personIds: mine.map((p) => p.id),
    };
  });
  return out.some((g) => g.personIds.length) ? out : [];
}
