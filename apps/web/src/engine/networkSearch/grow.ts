/**
 * A search that found too few people can end on one gentle way to reach more of them: join a group, add a friend, or
 * get on with the day's goal. Which one depends on the student: what is open to them, what they already did, and what
 * was said lately. Never two at once, and never the same one again soon.
 *   pickGrow    which one fits, or none; only reads what it is given
 *   growFacts   what it needs to know, mostly from this browser; what cannot be read is unknown, never zero
 *   markGrowSaid, readGrowSaid   what was said and when
 */
import type { SchoolGroup, User } from '@orbit/core';
import { db } from '../../db/schema';
import { readLastAnswer } from '../../lib/lastAnswer';
import { friendsAvailable, listGroups } from '../friends';
import { readHere } from '../onDevice';
import { readGoal, readToday } from '../orbiGoals';

export type GrowKind = 'group' | 'friends' | 'goals';

export interface GrowGroup {
  slug: string;
  name: string;
  short: string;
  /** how many people its members share */
  people: number;
  members: number;
  proof: 'email' | 'none' | 'open';
  /** the student's own school (always, for an open group) */
  yours: boolean;
  open: boolean;
}

export type GrowGoal =
  /** could not be read: nothing is said about goals */
  | { state: 'unknown' }
  /** no daily numbers set yet */
  | { state: 'unset' }
  /** set, and nothing is due today */
  | { state: 'off' }
  /** today's goal is finished, or the day's LinkedIn messages are used up */
  | { state: 'done' }
  /** something is left today */
  | { state: 'left'; name?: string; did?: number; of?: number; share: number };

export interface GrowSaid {
  at: Partial<Record<GrowKind, number>>;
  conversationId?: string;
  lastAt?: number;
}

export interface GrowFacts {
  /** signed in to an Orbit account: friends and groups need one */
  account: boolean;
  /** how many friends and classmates share their people with the student; undefined when not known */
  sharing?: number;
  /** friends on Orbit; undefined when not known (no rows here can mean they were never fetched) */
  friends?: number;
  /** false when the list of groups could not be read: then nothing is said about groups */
  groupsKnown: boolean;
  /** the group to suggest: their school's when not joined, else an open one not joined */
  group?: GrowGroup;
  goal: GrowGoal;
  said: GrowSaid;
}

export interface GrowAsk {
  /** people who fit the ask in the student's own network */
  fit: number;
  /** people found through friends and classmates */
  through: number;
  /** how many are enough */
  enough: number;
  /** the ask names a school */
  school?: boolean;
  now: Date;
  conversationId?: string;
}

export interface GrowSuggestion {
  kind: GrowKind;
  /** one honest sentence the reply can end on: a statement, never a question */
  say: string;
  /** the page in Orbit where it is done */
  href: string;
  /** the facts behind it, for the model to word it from */
  facts: Record<string, string | number | boolean>;
}

const HOUR = 3_600_000;
/** The same suggestion is not made again for this long. */
export const GROW_SAME_KIND_MS = 72 * HOUR;
/** After any suggestion, none at all for this long. */
export const GROW_ANY_MS = 4 * HOUR;

// ---- which one fits -------------------------------------------------------------------------------------------------

/** Under this many people a group's number would put someone off rather than draw them in. */
const WORTH_A_NUMBER = 20;

/** A round figure, always down, so it never promises more than there is. */
function tidy(n: number): string {
  const step = n < 100 ? 10 : n < 1000 ? 50 : 100;
  return (Math.floor(n / step) * step).toLocaleString('en-US');
}

const isOpen = (g: GrowGroup) => g.open || g.proof === 'open';

function groupWords(g: GrowGroup): string {
  if (isOpen(g))
    return `The ${g.name} group on Orbit is open to join, and its members' people would show up in your searches.`;
  if (g.proof === 'none')
    return `Joining the ${g.short} group on Orbit with your school email would add its members' people to your searches.`;
  const adds = g.people < WORTH_A_NUMBER ? "its members' people" : `about ${tidy(g.people)} people`;
  return `The ${g.short} group on Orbit would add ${adds} to your searches, and your school email already gets you in.`;
}

const ofGroup = (g: GrowGroup): GrowSuggestion => ({
  kind: 'group',
  say: groupWords(g),
  href: '/friends',
  facts: { group: isOpen(g) ? g.name : g.short, people: g.people, proof: g.proof },
});

const ofFriends = (): GrowSuggestion => ({
  kind: 'friends',
  say: 'Adding a friend or two on Orbit puts their people in your searches too.',
  href: '/friends',
  facts: { friends: 0 },
});

function ofGoal(goal: GrowGoal): GrowSuggestion | undefined {
  const href = '/settings/goals';
  if (goal.state === 'unset')
    return {
      kind: 'goals',
      say: 'Setting a small daily goal in Goals is the steady way to grow who you can reach.',
      href,
      facts: { goalSet: false },
    };
  if (goal.state !== 'left') return undefined;
  const { name, did, of } = goal;
  const counted = did !== undefined && of !== undefined;
  return {
    kind: 'goals',
    say: counted
      ? `You are at ${did} of ${of} on today's goal, and finishing it is how lists like this get longer.`
      : "Today's goal is still open, and finishing it is how lists like this get longer.",
    href,
    facts: { goalSet: true, ...(name ? { name } : {}), ...(counted ? { did, of } : {}) },
  };
}

/** Which one suggestion fits this search, or none. */
export function pickGrow(f: GrowFacts, a: GrowAsk): GrowSuggestion | undefined {
  if (a.fit + a.through >= a.enough) return undefined;
  const { said } = f;
  const now = a.now.getTime();
  const within = (at: number | undefined, ms: number) => at !== undefined && now - at < ms;
  if (said.conversationId && said.conversationId === a.conversationId) return undefined;
  if (within(said.lastAt, GROW_ANY_MS)) return undefined;

  const group = f.account && f.groupsKnown && f.group ? ofGroup(f.group) : undefined;
  const ownSchool = !!f.group?.yours && !f.group.open;
  // only when it is known that nobody shares: an unread list is not an empty one
  const alone = f.account && (f.sharing === 0 || (f.sharing === undefined && f.friends === 0));
  const goals = ofGoal(f.goal);
  // someone who has people sharing already gains more from their own steady work than from one more group
  const shared = (f.sharing ?? 0) > 0;

  const order = [
    // a school's people are in that school's group
    a.school || ownSchool ? group : undefined,
    alone ? ofFriends() : undefined,
    ...(shared ? [goals, group] : [group, goals]),
  ];
  return order.find((s) => s && !within(said.at[s.kind], GROW_SAME_KIND_MS));
}

// ---- what it needs to know ------------------------------------------------------------------------------------------

const GROUPS_WAIT_MS = 2500;
const GOAL_WAIT_MS = 1500;
const GROUPS_KEEP_MS = 10 * 60_000;

/** The groups asked of the server here, by student, so the next search does not ask again. */
const asked = new Map<string, { at: number; groups: SchoolGroup[] }>();

/** tests only */
export function resetGrowForTests(): void {
  asked.clear();
}

/** The answer, or undefined when it fails, takes too long or the student stopped the reply. */
function inTime<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve) => {
    const end = (v?: T) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(v);
    };
    const stop = () => end();
    const timer = setTimeout(stop, ms);
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
    work.then(end, stop);
  });
}

async function groupsOf(
  user: Pick<User, 'id'>,
  now: number,
  waitMs: number,
  signal?: AbortSignal,
): Promise<SchoolGroup[] | undefined> {
  // what the Friends page showed last. It keeps an empty list when the read failed, so an empty one tells nothing
  const page = await readLastAnswer<{ groups?: SchoolGroup[] }>(`friends:${user.id}`).catch(() => undefined);
  if (Array.isArray(page?.groups) && page.groups.length) return page.groups;
  const had = asked.get(user.id);
  if (had && now - had.at < GROUPS_KEEP_MS) return had.groups;
  if (signal?.aborted) return undefined;
  const ask = listGroups(user).then((r) => {
    if (!r.ok) return undefined;
    // kept even when it comes too late for this search: the next one has it
    asked.set(user.id, { at: now, groups: r.value });
    return r.value;
  });
  return inTime(ask, waitMs, signal);
}

function groupToSuggest(groups: SchoolGroup[]): GrowGroup | undefined {
  const left = groups.filter((g) => !g.joined);
  const g = left.find((x) => x.yours && !x.open) ?? left.find((x) => x.open);
  if (!g) return undefined;
  const { slug, name, short, people, members, proof, yours } = g;
  return { slug, name, short, people, members, proof, yours, open: !!g.open };
}

/** Whether this browser keeps anything: where it does not, no goal found is no sign that none was set. */
function keepsGoals(userId: string): boolean {
  try {
    localStorage.getItem('orbit:goal');
    return true;
  } catch {
    return readHere(`orbit:goal:${userId}`) !== null;
  }
}

async function goalOf(user: Pick<User, 'id' | 'timezone'>, now: Date): Promise<GrowGoal> {
  const g = readGoal(user.id);
  // asked twice and put off both times: Orbit does not ask again, and neither does a search
  if (!g.setAt && (g.putOff ?? 0) >= 2) return { state: 'off' };
  // numbers to hit, or the habits of a goal set before there were numbers
  if (!g.setAt || !(g.acts?.length || g.habits.length))
    return keepsGoals(user.id) ? { state: 'unset' } : { state: 'unknown' };
  const t = await readToday(user, g, now);
  if (t.unsure) return { state: 'unknown' };
  // with the day's LinkedIn messages used up, Orbit counts the day as done
  if (t.done || t.stopped) return { state: 'done' };
  const part = t.parts.find((p) => p.done < 1);
  if (!t.on || t.ahead || !part) return { state: 'off' };
  return { state: 'left', name: part.name, did: part.did, of: part.of, share: t.share };
}

/** Gather the facts. Never throws; anything that cannot be read comes back as unknown. */
export async function growFacts(
  user: Pick<User, 'id' | 'email' | 'school' | 'schoolDomain' | 'timezone'>,
  opts: { now: Date; sharing?: number; signal?: AbortSignal; groupsWaitMs?: number },
): Promise<GrowFacts> {
  const account = friendsAvailable(user);
  const { now, sharing, signal } = opts;
  const [groups, rows, goal, said] = await Promise.all([
    account
      ? groupsOf(user, now.getTime(), opts.groupsWaitMs ?? GROUPS_WAIT_MS, signal).catch(() => undefined)
      : undefined,
    db.friends
      .where('ownerId')
      .equals(user.id)
      .count()
      .catch(() => undefined),
    inTime(goalOf(user, now), GOAL_WAIT_MS, signal),
    readGrowSaid(user.id),
  ]);
  return {
    account,
    sharing,
    // no rows: nobody, or never fetched. Only the server saying that nobody shares makes it nobody
    friends: rows || (rows === 0 && sharing === 0 ? 0 : undefined),
    groupsKnown: !!groups,
    group: groups && groupToSuggest(groups),
    goal: goal ?? { state: 'unknown' },
    said,
  };
}

// ---- what was said --------------------------------------------------------------------------------------------------

const saidKey = (userId: string) => `grow:said:${userId}`;

export async function readGrowSaid(userId: string): Promise<GrowSaid> {
  try {
    const v = (await db.kv.get(saidKey(userId)))?.value as Partial<GrowSaid> | undefined;
    return { ...v, at: { ...v?.at } };
  } catch {
    return { at: {} };
  }
}

/** Remember that a kind was suggested, so it is not said again soon. */
export async function markGrowSaid(
  userId: string,
  kind: GrowKind,
  now: Date,
  conversationId?: string,
): Promise<void> {
  const at = now.getTime();
  const was = await readGrowSaid(userId);
  const value: GrowSaid = { at: { ...was.at, [kind]: at }, lastAt: at, conversationId };
  // a full store only means it may be said again
  await db.kv.put({ key: saidKey(userId), value }).catch(() => undefined);
}
