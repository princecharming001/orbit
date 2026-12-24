/**
 * A mass outreach from the picks to the written messages (docs/plan/47-outreach-commands.md §0.1, §5.1, §6): save the
 * new people, look their addresses up, keep the batch, write one sample for a group, and the rest once the student
 * approved it. Nothing here sends anything (engine/outreachSend.ts does, on a press).
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { type BatchGroup, type BatchRow, db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import {
  type BatchWriter,
  changeBatch,
  createBatch,
  draftForBatch,
  FIRST_KINDS,
  outreachFrozen,
  recipientState,
  removeFromBatch,
  stateWords,
} from './batch';
import { discardDraft, nextMessageKind, restoreDraft, setDraftText } from './drafts';
import { addLinkedInFound, LINKEDIN_FOUND_PREFIX } from './linkedinSearch';
import type { OutreachPerson } from './outreachFind';
import {
  arrange,
  askKey,
  defaultGroupBy,
  draftsOf,
  EVERYONE_ELSE,
  fillGroup,
  type GroupNeed,
  groupIdOf,
  groupIn,
  groupNamed,
  groupsNeeding,
  isCurrent,
  mayRewrite,
  newGroups,
  peopleIn,
  type SuggestedGroup,
  sampleStale,
  saysTheAsk,
  setPersonNote,
  sharedFor,
  suggestGroups,
  textKey,
  wantedFrom,
  writtenFrom,
} from './outreachGroups';
import { addRowDraft, changeHere, followSample, registerFor } from './outreachWords';
import { addPersonByHand, unhidePerson } from './people';
import { addToPipeline } from './pipelineAdd';
import { addSourced, findEmail } from './sourcing';

export interface StartOutreach {
  channel: 'email' | 'linkedin';
  purpose: NonNullable<BatchRow['outreach']>['purpose'];
  /** the batch's name: "Email outreach: seed investors in fintech" */
  title: string;
  query: string;
  count?: number;
  /** LinkedIn: put a note on the request (off by default) */
  withNote?: boolean;
  /** the chat action that found these people */
  sourceActionId?: string;
  /** how `groups` split them, and the student's words when it was those */
  by?: NonNullable<BatchRow['outreach']>['by'];
  byWords?: string;
}

export type StartedOutreach =
  | {
      ok: true;
      batch: BatchRow;
      /** picked, but could not be saved */
      lost: OutreachPerson[];
      /** done once every missing address was looked up; the batch says as it goes who has none */
      lookups: Promise<void>;
    }
  | { ok: false; error: string };

/** Who each row became when it was saved, so going back to the picks never saves or pays for someone twice. */
const savedAs = new Map<string, string>();
const rowKey = (user: User, p: OutreachPerson) =>
  `${user.id}:${p.recommendationId ?? p.pasted?.email ?? p.id}`;

/** Save the picked people who are not in People yet: row key -> person id. Nothing is sent. */
async function savePicked(user: User, all: OutreachPerson[]): Promise<Map<string, string> | string> {
  const ids = new Map<string, string>();
  for (const p of all) {
    const id = p.personId ?? savedAs.get(rowKey(user, p));
    if (id && (p.personId || (await db.people.get(id)))) ids.set(p.id, id);
  }
  const picked = all.filter((p) => !ids.has(p.id));
  const demo = picked.filter((p) => !p.personId && p.recommendationId?.startsWith(LINKEDIN_FOUND_PREFIX));
  for (const p of demo) {
    const r = await addLinkedInFound(user, [p.recommendationId!]);
    if (r.ok && r.people[0]) ids.set(p.id, r.people[0].id);
  }
  const sourced = picked.filter((p) => !p.personId && p.recommendationId && !demo.includes(p));
  if (sourced.length) {
    const r = await addSourced(
      user,
      sourced.map((p) => p.recommendationId!),
    );
    if (!r.ok) return r.message;
    // the server answers in the order asked
    for (const [i, p] of sourced.entries()) {
      const made = r.people[i];
      if (!made) continue;
      ids.set(p.id, made.id);
      if ((await db.people.get(made.id))?.hiddenAt) await unhidePerson(made.id);
    }
  }
  const pasted = picked.filter((p) => !p.personId && p.pasted);
  for (const p of pasted) {
    const r = await addPersonByHand(
      user.id,
      { name: p.name, email: p.pasted!.email, company: p.company },
      user.school,
    );
    if (!r) continue;
    ids.set(p.id, r.person.id);
    await addToPipeline(user, r.person.id, { channel: 'gmail', reason: 'outreach:pasted' });
  }
  // the server writes to them next, so it has to know them first
  if (pasted.length && isServerUser(user.id)) {
    const { pushOutbox } = await import('./serverSync');
    await pushOutbox().catch(() => undefined);
  }
  for (const p of picked) if (ids.has(p.id)) savedAs.set(rowKey(user, p), ids.get(p.id)!);
  return ids;
}

/**
 * The press on the picks: new people are saved, the batch is made with its groups (by the rows' keys, from
 * `suggestGroups` or `groupsFromMessage`; Orbit's own split when none are given), and missing addresses are looked up
 * behind. Nobody picked is left out of the groups: whoever none has is in "Everyone else".
 */
export async function startOutreach(
  user: User,
  what: StartOutreach,
  picked: OutreachPerson[],
  groups?: SuggestedGroup[],
): Promise<StartedOutreach> {
  if (!picked.length) return { ok: false, error: 'Pick someone first.' };
  const ids = await savePicked(user, picked);
  if (typeof ids === 'string') return { ok: false, error: ids };
  const personIds = [...new Set(picked.flatMap((p) => ids.get(p.id) ?? []))];
  if (!personIds.length) return { ok: false, error: 'Orbit could not save them. Try again.' };
  const own = groups?.length ? groups : suggestGroups(picked, defaultGroupBy(what.channel));
  const by = groups?.length ? what.by : defaultGroupBy(what.channel);
  const kept = newGroups(
    arrange(
      personIds,
      own.map((g) => ({ ...g, personIds: g.personIds.flatMap((k) => ids.get(k) ?? []) })),
    ),
  );
  const batch = await createBatch(user, personIds, {
    name: what.title,
    outreach: {
      channel: what.channel,
      query: what.query,
      purpose: what.purpose,
      ...(what.count ? { count: what.count } : {}),
      ...(what.channel === 'linkedin' && what.withNote ? { withNote: true } : {}),
      ...(what.sourceActionId ? { sourceActionId: what.sourceActionId } : {}),
      ...(by ? { by } : {}),
      ...(by === 'own' && what.byWords ? { byWords: what.byWords } : {}),
    },
    ...kept,
  });
  return {
    ok: true,
    batch,
    lost: picked.filter((p) => !ids.has(p.id)),
    lookups: lookUpAddresses(user, batch.id).catch(() => undefined),
  };
}

/**
 * Back to People and picked again: new ones are saved, put in the group they fit by the split the batch has
 * ("Everyone else" when none does) and looked up behind; ones no longer picked are taken out, unless something went
 * to them. Everyone else keeps their group, their message and their note.
 */
export async function changePicked(
  user: User,
  batchId: string,
  picked: OutreachPerson[],
): Promise<{ ok: true; lost: OutreachPerson[] } | { ok: false; error: string }> {
  if (!picked.length) return { ok: false, error: 'Pick someone first.' };
  const start = await db.batches.get(batchId);
  if (!start?.outreach) return { ok: false, error: 'That outreach is gone.' };
  const ids = await savePicked(user, picked);
  if (typeof ids === 'string') return { ok: false, error: ids };
  const want = [...new Set(picked.flatMap((p) => ids.get(p.id) ?? []))];
  if (!want.length) return { ok: false, error: 'Orbit could not save them. Try again.' };
  const lost = picked.filter((p) => !ids.has(p.id));
  for (const id of start.personIds) if (!want.includes(id)) await removeFromBatch(batchId, id);
  const fresh = want.filter((id) => !start.personIds.includes(id));
  if (fresh.length) {
    const { placeNew, sortableOf } = await import('./outreachSplit');
    const rows = (await db.people.bulkGet(fresh)).filter((p) => !!p);
    const place = await placeNew(start, user, await sortableOf(rows));
    const now = await db.batches.get(batchId);
    const rest =
      now?.groups?.length && fresh.some((id) => !groupIn(now, place.get(id)))
        ? (await groupNamed(batchId, EVERYONE_ELSE))?.id
        : undefined;
    await changeBatch(batchId, (b) => {
      b.groupOf = { ...(b.groupOf ?? {}) };
      for (const id of fresh) {
        const to = groupIn(b, place.get(id))?.id ?? rest;
        if (to) b.groupOf[id] = to;
      }
      // in the order picked, then whoever something went to
      b.personIds = [...want, ...b.personIds.filter((id) => !want.includes(id))];
    });
    void lookUpAddresses(user, batchId).catch(() => undefined);
  }
  return { ok: true, lost };
}

// ---------- addresses ----------

/** The lookups going now, so a batch opened twice pays for each person once. */
const looking = new Set<string>();

async function lookUp(user: User, batchId: string, personId: string): Promise<boolean> {
  const key = `${batchId}:${personId}`;
  if (looking.has(key)) return false;
  looking.add(key);
  try {
    let found = !!(await db.people.get(personId))?.primaryEmail;
    let none = false;
    if (!found) {
      const r = isServerUser(user.id) ? await findEmail(user, { personId }) : undefined;
      found = !!(r?.ok && r.value.email);
      // "could not check just now" is not an answer: they keep waiting, and the next visit asks again
      none = !r || (r.ok && r.value.emailStatus === 'not found');
    }
    await changeBatch(batchId, (b) => {
      if (!b.outreach) return;
      const rest = (b.outreach.noAddress ?? []).filter((id) => id !== personId);
      b.outreach.noAddress = none ? [...rest, personId] : rest;
    });
    return found;
  } finally {
    looking.delete(key);
  }
}

/**
 * Look up everyone in an email outreach who has no address, three at a time. Someone looked up before with nothing
 * found is not asked about again. Safe to call each time the batch is opened.
 */
export async function lookUpAddresses(user: User, batchId: string): Promise<void> {
  const b = await db.batches.get(batchId);
  if (b?.outreach?.channel !== 'email') return;
  const people = await db.people.bulkGet(b.personIds);
  const todo = people.filter(
    (p): p is Person => !!p && !p.primaryEmail && !b.outreach?.noAddress?.includes(p.id),
  );
  const next = async (): Promise<void> => {
    for (let p = todo.shift(); p; p = todo.shift()) await lookUp(user, batchId, p.id).catch(() => false);
  };
  await Promise.all([next(), next(), next()]);
}

/** "Look again" on one person: asks once more. Whether there is an address now. */
export async function lookAgain(user: User, batchId: string, personId: string): Promise<boolean> {
  return lookUp(user, batchId, personId);
}

// ---------- writing ----------

const LIMIT = 'Writing limit reached today. Use one message for all, or finish tomorrow.';
const NO_SAMPLE = 'Write the sample first.';
const SAMPLE_WENT = 'This one has already gone. Try someone else for a new sample.';
const NEEDS = 'Say what to tell each group first.';

type Wrote = { draft: OutboundMessage; reused?: boolean } | { why: string; limit?: true };

const via = (b: BatchRow): 'gmail' | 'linkedin' =>
  b.outreach?.channel === 'linkedin' ? 'linkedin' : 'gmail';

/** Whether a message can be written to them in this batch now, and why not. */
async function blockedFor(user: User, b: BatchRow, person: Person, now: Date): Promise<string | undefined> {
  const s = await recipientState(user, person, now, {
    linkedIn: true,
    only: b.outreach?.channel ?? 'email',
    ownDraftIds: new Set(b.draftIds),
  });
  if (s.state === 'ready') return undefined;
  if (s.state === 'no_email' && s.only === 'email')
    return b.outreach?.noAddress?.includes(person.id) ? 'No address found' : 'Looking for an address';
  return stateWords(s, person.firstName);
}

function writerFor(
  b: BatchRow,
  g: BatchGroup,
  personId: string,
  example?: BatchWriter['example'],
  plain = false,
): BatchWriter {
  const register = registerFor(b.outreach?.purpose ?? 'other');
  const note = b.notes?.[personId]?.trim();
  return {
    outreach: true,
    ...(register ? { register } : {}),
    ...(g.say.trim() ? { brief: g.say.trim() } : {}),
    ...(note ? { note } : {}),
    ...(example ? { example } : {}),
    ...(!plain && g.changes?.length ? { changes: g.changes } : {}),
    ...(b.outreach?.channel === 'linkedin' && !b.outreach.withNote ? { asMessage: true } : {}),
  };
}

/**
 * Keep a message just written on the batch, with what it was written from. One for a person taken out or moved to
 * another group meanwhile is set aside: it was written for where they were.
 */
async function keep(b: BatchRow, d: OutboundMessage, reused?: boolean, from?: string): Promise<boolean> {
  let still = false;
  await changeBatch(b.id, (x) => {
    still =
      x.personIds.includes(d.personId) && (!from || groupIdOf(x, d.personId) === groupIdOf(b, d.personId));
    if (!still) return;
    if (from) x.wroteFrom = { ...(x.wroteFrom ?? {}), [d.id]: from };
    if (!x.draftIds.includes(d.id)) x.draftIds = [...x.draftIds, d.id];
    if (reused && !x.keptDraftIds?.includes(d.id)) x.keptDraftIds = [...(x.keptDraftIds ?? []), d.id];
  });
  if (!still && !reused) await discardDraft(d.id);
  return still;
}

/** Orbit writes one message. A draft that was already there for them is theirs, and keeps its words. */
async function writeOne(
  user: User,
  b: BatchRow,
  g: BatchGroup,
  personId: string,
  now: Date,
  example?: BatchWriter['example'],
  /** without the group's changes: the sample's words before any */
  plain = false,
): Promise<Wrote> {
  const person = await db.people.get(personId);
  if (!person) return { why: 'Not found' };
  const why = await blockedFor(user, b, person, now);
  if (why) return { why };
  const r = await draftForBatch(user, personId, now, via(b), writerFor(b, g, personId, example, plain));
  if (!r.draft)
    return { why: r.why ?? 'Orbit could not write this one', ...(r.limit ? { limit: true } : {}) };
  return (await keep(b, r.draft, r.reused, r.reused ? undefined : writtenFrom(b, g, personId)))
    ? { draft: r.draft, ...(r.reused ? { reused: true } : {}) }
    : { why: 'Taken out' };
}

/**
 * `writeOne` for a message of its own. When the server fell back to a template, its writing for today is used up: that
 * is said, and nobody gets a generic message as if it had been written for them.
 */
async function writeNew(...args: Parameters<typeof writeOne>): Promise<Wrote> {
  const [user, b, g] = args;
  const w = await writeOne(...args);
  if ('why' in w || w.reused || g.mode !== 'each') return w;
  if (!isServerUser(user.id) || w.draft.generatedBy !== 'template') return w;
  await dropFrom(b.id, w.draft.id);
  return { why: LIMIT, limit: true };
}

/** One person's copy of the message for everyone: no writer, no limit. */
async function fillOne(user: User, b: BatchRow, g: BatchGroup, personId: string, now: Date): Promise<Wrote> {
  const person = await db.people.get(personId);
  if (!person || !g.template) return { why: 'Not found' };
  const why = await blockedFor(user, b, person, now);
  if (why) return { why };
  const next = await nextMessageKind(user, personId, now);
  if ('wait' in next) return { why: 'A message does not fit yet' };
  const started = await startedFor(b, personId);
  if (started) {
    await keep(b, started, true);
    return { draft: started, reused: true };
  }
  const words = sharedFor(g.template, person, via(b), user.school);
  const draft = await addRowDraft(user, person, via(b), next.kind, words);
  return (await keep(b, draft, false, wantedFrom(b, g, personId))) ? { draft } : { why: 'Taken out' };
}

/** A first message to them already waiting outside this batch. */
async function startedFor(b: BatchRow, personId: string): Promise<OutboundMessage | undefined> {
  return (await db.outbound.where('personId').equals(personId).toArray()).find(
    (o) =>
      o.status === 'draft' &&
      o.channel === via(b) &&
      FIRST_KINDS.includes(o.kind) &&
      !outreachFrozen(o) &&
      !b.draftIds.includes(o.id),
  );
}

async function open(
  batchId: string,
  groupId: string,
): Promise<{ b: BatchRow; g: BatchGroup; user: User } | undefined> {
  const b = await db.batches.get(batchId);
  const g = b && groupIn(b, groupId);
  const user = b && (await db.users.get(b.userId));
  return b?.outreach && g && user ? { b, g, user } : undefined;
}

export type SampleResult =
  | {
      ok: true;
      personId: string;
      draft: OutboundMessage;
      /** changes asked for that this message does not have: Orbit could not make them without a writer */
      notApplied?: string[];
      /** the message is there, but the changes asked for could not be made in it this time */
      changeError?: string;
    }
  /** `needs`: groups that still wait for the student's words. `limit`: Orbit has written all it writes today */
  | { ok: false; error: string; needs?: GroupNeed[]; limit?: true };

/**
 * The one message of a group written before any other. Asked again it is the same one, or written again when the group
 * is told something else since; another `personId` writes it for them instead. No sample is written for any group until every group has what it needs (`groupsNeeding`).
 */
export function writeSample(
  batchId: string,
  groupId: string,
  personId?: string,
  now = new Date(),
): Promise<SampleResult> {
  return inTurn(groupId, () => sampleFor(batchId, groupId, personId, now));
}

async function sampleFor(
  batchId: string,
  groupId: string,
  personId: string | undefined,
  now: Date,
): Promise<SampleResult> {
  const o = await open(batchId, groupId);
  if (!o) return { ok: false, error: 'That group is gone.' };
  const { b, g, user } = o;
  const needs = groupsNeeding(b);
  if (needs.length) return { ok: false, error: NEEDS, needs };
  if (g.mode === 'mine') return { ok: false, error: 'You wrote this one yourself, so there is no sample.' };
  const drafts = await draftsOf(b);
  const had = g.sample && drafts.get(g.sample.personId);
  const isIt = !!had && had.id === g.sample?.draftId;
  if (had && isIt && (!personId || personId === had.personId) && !sampleStale(b, g, had))
    return { ok: true, personId: had.personId, draft: had };
  let why: string | undefined;
  const members = peopleIn(b, groupId);
  // written again for the same person when it can be
  const first = had && isIt ? [had.personId] : [];
  for (const id of personId ? members.filter((p) => p === personId) : [...new Set([...first, ...members])]) {
    const mine = drafts.get(id);
    // a sample is Orbit's own reading of what the student said: not a message that was there, went, or was edited
    if (mine && !mayRewrite(b, mine)) continue;
    if (!personId && !mine && (await startedFor(b, id))) continue;
    const r: Wrote =
      mine && saysTheAsk(b, g, mine)
        ? { draft: mine }
        : await replace(b, mine, () => writeNew(user, b, g, id, now, undefined, true));
    if ('why' in r) {
      if (r.limit) return { ok: false, error: LIMIT, limit: true };
      why ??= r.why;
      continue;
    }
    await changeBatch(batchId, (x) => {
      const y = groupIn(x, groupId);
      if (y) y.sample = { personId: id, draftId: r.draft.id };
    });
    return changedSample(batchId, groupId, id, (await db.outbound.get(r.draft.id)) ?? r.draft, now);
  }
  return { ok: false, error: why ?? 'Nobody in this group can get a new message now.' };
}

/** A sample just written, with the changes asked for already made in it. When they could not be, it stands plain. */
async function changedSample(
  batchId: string,
  groupId: string,
  personId: string,
  draft: OutboundMessage,
  now: Date,
): Promise<Extract<SampleResult, { ok: true }>> {
  const b = await db.batches.get(batchId);
  if (!b || !groupIn(b, groupId)?.changes?.length) return { ok: true, personId, draft };
  const r = await makeChanges(batchId, groupId, now);
  if (r.ok) return r;
  const d = await db.outbound.get(draft.id);
  return { ok: true, personId, draft: d ?? draft, changeError: r.error };
}

/** One write at a time for a group's sample, so two changes in a row never race. */
const turns = new Map<string, Promise<unknown>>();
export function inTurn<T>(groupId: string, run: () => Promise<T>): Promise<T> {
  const mine = (turns.get(groupId) ?? Promise.resolve()).then(run, run);
  turns.set(groupId, mine);
  const done = () => {
    if (turns.get(groupId) === mine) turns.delete(groupId);
  };
  mine.then(done, done);
  return mine;
}

/** What each sample here was last written from, so a change that an earlier write already made costs nothing. */
const madeOf = new Map<string, string>();
const CHANGE_FAILED = 'Orbit could not make that change just now. Try again.';

/**
 * Write a group's sample again from its words before any change, with every change asked for so far; with none, those
 * words come back and nothing is spent. Call it `inTurn`. When it does not work the old words stay.
 */
export async function makeChanges(batchId: string, groupId: string, now = new Date()): Promise<SampleResult> {
  for (let tries = 0; ; tries++) {
    const o = await open(batchId, groupId);
    const s = o?.g.sample;
    const d = s && (await db.outbound.get(s.draftId));
    if (!o || !s || !d || d.status === 'cancelled') return { ok: false, error: NO_SAMPLE };
    if (outreachFrozen(d)) return { ok: false, error: SAMPLE_WENT };
    const { b, g, user } = o;
    const changes = g.changes ?? [];
    const base = s.base ?? { ...(d.subject ? { subject: d.subject } : {}), body: wordsOf(d) };
    const from = JSON.stringify([base, changes]);
    const here = !changes.length || !isServerUser(user.id);
    const words = here ? changeHere(base, changes) : undefined;
    const answer = (draft: OutboundMessage): SampleResult => ({
      ok: true,
      personId: s.personId,
      draft,
      ...(words?.notApplied.length ? { notApplied: words.notApplied } : {}),
    });
    if (madeOf.get(d.id) === from) return answer(d);

    let draft = d;
    if (words) {
      const { subject, body } = words;
      draft = (await setDraftText(d.id, { body, ...(subject ? { subject } : {}) })) ?? d;
    } else {
      const example = { ...base, body: base.body.slice(0, 1_800), personId: s.personId };
      const r = await replace(b, d, async () => {
        const w = await writeOne(user, b, g, s.personId, now, example);
        // a template has none of the changes in it: that is the day's writing used up, not a change made
        if ('why' in w || w.draft.generatedBy !== 'template') return w;
        await dropFrom(batchId, w.draft.id);
        return d.generatedBy === 'template' ? { why: CHANGE_FAILED } : { why: LIMIT, limit: true };
      });
      if ('why' in r) {
        // what they typed while it was being written is theirs
        const typed = groupIn((await db.batches.get(batchId))!, groupId)?.sample?.base;
        if (typed && JSON.stringify(typed) !== JSON.stringify(base)) await setDraftText(d.id, typed);
        return r.limit ? { ok: false, error: LIMIT, limit: true } : { ok: false, error: CHANGE_FAILED };
      }
      draft = r.draft;
    }
    let typed = false;
    await changeBatch(batchId, (x) => {
      const y = groupIn(x, groupId);
      if (y?.sample?.draftId !== d.id) return;
      const was = y.sample.base;
      typed = !!was && JSON.stringify(was) !== JSON.stringify(base);
      y.sample = { personId: s.personId, draftId: draft.id, base: was ?? base };
      if (y.mode === 'same') delete y.template;
      // their own words are in it, so nothing else writes over it
      if (x.editedIds?.includes(d.id) && !x.editedIds.includes(draft.id)) x.editedIds.push(draft.id);
    });
    madeOf.set(draft.id, from);
    if (typed && tries < 3) continue;
    return answer((await db.outbound.get(draft.id)) ?? draft);
  }
}

const wordsOf = (d: OutboundMessage) => (d.bodyFinal ?? d.bodyDraft).trim();

/**
 * The student is happy with the sample, as it reads now. In a group with one message for all it becomes that
 * message, with fields where the sample's own person was named. Writes nothing else.
 */
export async function approveSample(batchId: string, groupId: string, now = new Date()): Promise<boolean> {
  const o = await open(batchId, groupId);
  const d = o?.g.sample && (await db.outbound.get(o.g.sample.draftId));
  // one written for what they were told before is not the answer to what they are told now
  if (!o || !d || d.status === 'cancelled' || !wordsOf(d) || sampleStale(o.b, o.g, d)) return false;
  const from = await db.people.get(d.personId);
  await changeBatch(batchId, (b) => {
    const g = groupIn(b, groupId);
    if (!g?.sample) return;
    g.sample.approvedAt = now.getTime();
    g.sample.said = sampleSays(d);
    g.sample.asked = askKey(g);
    if (g.mode === 'same' && from)
      g.template = {
        subject: followSample(d.subject ?? '', from),
        body: followSample(wordsOf(d), from),
      };
  });
  if (o.g.mode === 'same') await fillGroup(batchId, groupId);
  return true;
}

/** A sample's words, to tell whether the rest still follow them. */
export const sampleSays = (d: OutboundMessage): string => textKey(d.subject ?? '', wordsOf(d));

export type GroupWritten =
  | {
      ok: true;
      written: number;
      /** still without a message, for the limit or a stop */
      left: number;
      /** cannot get one now, and why */
      skipped: { personId: string; why: string }[];
      /** the day's writing is used up: `limitText` says so */
      limit?: true;
      limitText?: string;
      stopped?: true;
    }
  | { ok: false; error: string };

/**
 * Everyone in the group who has no message yet, or one from before what the group is told changed. Orbit writes each
 * following the approved sample as the student left it; one message for all, and the student's own, are filled in
 * without a writer. `again` also writes over what Orbit wrote before (never one that was edited, went, was there
 * before, or the sample itself). It stops when the group is told something else on the way.
 */
export async function writeGroup(
  batchId: string,
  groupId: string,
  opts: {
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
    again?: boolean;
    now?: Date;
  } = {},
): Promise<GroupWritten> {
  const o = await open(batchId, groupId);
  if (!o) return { ok: false, error: 'That group is gone.' };
  const { b, g, user } = o;
  const now = opts.now ?? new Date();
  const sample = g.mode === 'mine' ? undefined : g.sample && (await db.outbound.get(g.sample.draftId));
  let example: BatchWriter['example'];
  if (g.mode === 'each') {
    if (!g.sample?.approvedAt || !sample || sample.status === 'cancelled' || !wordsOf(sample))
      return { ok: false, error: 'Approve the sample first.' };
    const note = b.notes?.[sample.personId];
    example = {
      ...(sample.subject ? { subject: sample.subject.slice(0, 200) } : {}),
      body: wordsOf(sample).slice(0, 1_800),
      personId: sample.personId,
      ...(note ? { note } : {}),
    };
  } else if (!g.template?.body.trim())
    return {
      ok: false,
      error: g.mode === 'same' ? 'Approve the sample first.' : 'Write your message first.',
    };

  const drafts = await draftsOf(b);
  const todo = peopleIn(b, groupId).filter((id) => {
    const d = drafts.get(id);
    return !d || (d.id !== sample?.id && mayRewrite(b, d) && (!!opts.again || !isCurrent(b, d)));
  });
  const told = (x: BatchGroup) => textKey(askKey(x), x.template ?? '', x.sample?.said ?? '');
  const out: Extract<GroupWritten, { ok: true }> = { ok: true, written: 0, left: 0, skipped: [] };
  for (const [i, id] of todo.entries()) {
    if (opts.signal?.aborted) {
      out.stopped = true;
      out.left = todo.length - i;
      break;
    }
    // the batch may have changed since the last one: someone taken out, moved, or with a new line about them
    const at = await db.batches.get(batchId);
    const as = at && groupIn(at, groupId);
    if (!at) break;
    if (!as || told(as) !== told(g)) {
      out.stopped = true;
      out.left = todo.length - i;
      break;
    }
    if (!at.personIds.includes(id) || groupIdOf(at, id) !== groupId) continue;
    const old = drafts.get(id);
    const r =
      g.mode === 'each'
        ? await replace(at, old, () => writeNew(user, at, as, id, now, example))
        : await replace(at, old, () => fillOne(user, at, as, id, now));
    if ('why' in r && r.limit) {
      out.limit = true;
      out.limitText = LIMIT;
      out.left = todo.length - i;
      break;
    }
    if ('why' in r) out.skipped.push({ personId: id, why: r.why });
    else out.written++;
    opts.onProgress?.(i + 1, todo.length);
  }
  return out;
}

async function dropFrom(batchId: string, draftId: string): Promise<void> {
  await discardDraft(draftId);
  await changeBatch(batchId, (x) => {
    x.draftIds = x.draftIds.filter((id) => id !== draftId);
  });
}

/** Write a new message in place of `old`; when that does not work, the old one is put back as it was. */
async function replace(
  b: BatchRow,
  old: OutboundMessage | undefined,
  write: () => Promise<Wrote>,
): Promise<Wrote> {
  if (!old) return write();
  await dropFrom(b.id, old.id);
  const r = await write().catch((): Wrote => ({ why: 'Orbit could not write this one' }));
  if ('why' in r) {
    await restoreDraft(old.id);
    await keep(b, old);
  }
  return r;
}

export type RewriteResult =
  | { ok: true; draft: OutboundMessage; notApplied?: string[]; changeError?: string }
  | { ok: false; error: string; limit?: true };

/**
 * Write one person's message again, with a line about them when one is given. Never one that was edited by hand,
 * went, waits on a request, or was there before the batch. A sample written again is approved again.
 */
export async function rewriteOne(
  batchId: string,
  personId: string,
  note?: string,
  now = new Date(),
): Promise<RewriteResult> {
  const was = (await db.batches.get(batchId))?.notes?.[personId] ?? '';
  if (note !== undefined) await setPersonNote(batchId, personId, note);
  const b = await db.batches.get(batchId);
  const groupId = b && groupIdOf(b, personId);
  if (!groupId) return { ok: false, error: 'They are not in this outreach.' };
  const r = await inTurn(groupId, () => rewrite(batchId, groupId, personId, now));
  // not written: the old message is back, and so is the line it was written with
  if (!r.ok && note !== undefined) await setPersonNote(batchId, personId, was);
  return r;
}

async function rewrite(
  batchId: string,
  groupId: string,
  personId: string,
  now: Date,
): Promise<RewriteResult> {
  const o = await open(batchId, groupId);
  if (!o?.b.personIds.includes(personId)) return { ok: false, error: 'They are not in this outreach.' };
  const { g, user } = o;
  if (g.mode !== 'each')
    return { ok: false, error: 'This group has one message for everyone. Change that, or edit this one.' };
  if (!g.say.trim()) return { ok: false, error: NEEDS };
  const old = (await draftsOf(o.b)).get(personId);
  if (old && !mayRewrite(o.b, old))
    return {
      ok: false,
      error: outreachFrozen(old)
        ? 'This one has already gone.'
        : 'These are your own words, so Orbit leaves them as they are.',
    };
  const isSample = !!old && g.sample?.draftId === old.id;
  const from = !isSample && g.sample?.approvedAt ? await db.outbound.get(g.sample.draftId) : undefined;
  const about = from && o.b.notes?.[from.personId];
  const r = await replace(o.b, old, () =>
    writeNew(
      user,
      o.b,
      g,
      personId,
      now,
      from && wordsOf(from)
        ? {
            ...(from.subject ? { subject: from.subject.slice(0, 200) } : {}),
            body: wordsOf(from).slice(0, 1_800),
            personId: from.personId,
            ...(about ? { note: about } : {}),
          }
        : undefined,
      isSample,
    ),
  );
  if ('why' in r) return { ok: false, error: r.limit ? LIMIT : r.why, ...(r.limit ? { limit: true } : {}) };
  const draft = (await db.outbound.get(r.draft.id)) ?? r.draft;
  if (!isSample) return { ok: true, draft };
  await changeBatch(batchId, (x) => {
    const y = groupIn(x, g.id);
    if (y) y.sample = { personId, draftId: draft.id };
  });
  return changedSample(batchId, g.id, personId, draft, now);
}
