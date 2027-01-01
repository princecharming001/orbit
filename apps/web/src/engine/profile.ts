/**
 * The Profile page's data: the student's rows read once into core's ProfileInput (core profile/stats.ts), and the
 * marks the page keeps (db.profileMarks, synced as orbit.profile_marks): the day a medal was first seen earned, the
 * three pinned medals, the self-reported big moments and the unlocks already shown.
 *
 * An Orbit account's browser holds only the last 180 days of networking threads, which is not enough to count from: a
 * conversation already running looked like a first message, and half the year was empty. So the messages and meetings
 * counted here come from the server's whole record (POST /profile/history, times only); without it the page says it
 * could not load rather than show numbers from a part of the story.
 *
 * `checkMedals` runs in the background (AppShell): it works the medals out, records any new one as earned, and returns
 * the new ones so the shell can show one quiet toast. The first run for a student records what they already have
 * without a toast, so nobody opens Orbit to a dozen at once; the nav dot still says there is something to see.
 */
import { ownWordsOf, type Touchpoint, type TouchpointKind } from '@orbit/core';
import {
  type MedalProgress,
  type MedalTier,
  type Moments,
  type ProfileInput,
  personalElo,
  profileStats,
  profileSummary,
  RETIRED_MEDALS,
  withoutSelf,
} from '@orbit/core/profile';
import { allCompanies, allPeople } from '../db/rows';
import type { ProfileMarkRow } from '../db/schema';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { savedStanding } from './community';
import { broughtByExtension } from './linkedinExtension';
import { joinedAt, markCalls } from './realCalls';
import { googleSignedOut, pulledOnce } from './serverSync';

export const TIER_NUM: Record<MedalTier, number> = { bronze: 1, silver: 2, gold: 3 };
export const MOMENT_IDS = ['got_referral', 'landed_interview', 'signed_offer'] as const;
export type MomentId = (typeof MOMENT_IDS)[number];

const s = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export interface ProfileHistory {
  self: string[];
  people: [string, number][];
  touches: [number, number, number][];
  /** what the student did this year, once each: [0 message | 1 meeting, seconds] */
  activity?: [number, number][];
}
const TOUCH_KINDS: readonly TouchpointKind[] = [
  'email_in',
  'email_out',
  'linkedin_in',
  'linkedin_out',
  'meeting',
  // connection notes: dated by their acceptance for certain (5), or perhaps (6)
  'linkedin_out',
  'linkedin_out',
];
const CLOCK: Record<number, 'accepted' | 'unsure'> = { 5: 'accepted', 6: 'unsure' };
const historyKey = (userId: string) => `profile-history:${userId}`;
/** The page asks again after ten minutes; the background medal check is happy with half a day old. */
const PAGE_HISTORY_MS = 10 * 60_000;
export const WATCH_HISTORY_MS = 12 * 3_600_000;

/** The whole record could not be read, and there is no earlier copy to count from. */
export class ProfileHistoryError extends Error {}

/** The server's record of messages and meetings for an Orbit account; undefined for a browser-only student. */
export async function profileHistory(userId: string, maxAgeMs: number): Promise<ProfileHistory | undefined> {
  if (!isServerUser(userId)) return undefined;
  const kept = (await db.kv.get(historyKey(userId)))?.value as
    | { at: number; history: ProfileHistory }
    | undefined;
  if (kept && Date.now() - kept.at < maxAgeMs) return kept.history;
  const r = await callApi('/profile/history', {}).catch(() => undefined);
  if (r?.ok) {
    await db.kv.put({ key: historyKey(userId), value: { at: Date.now(), history: r.value } });
    return r.value;
  }
  if (kept) return kept.history;
  throw new ProfileHistoryError('profile history unavailable');
}

/** Everything the stats read: this browser's rows, and the server's record of messages and meetings when given. */
export async function loadProfileInput(
  userId: string,
  now = new Date(),
  history?: ProfileHistory,
): Promise<ProfileInput> {
  const [
    user,
    settings,
    goals,
    people,
    orgs,
    chats,
    events,
    outbound,
    touchpoints,
    stageEvents,
    introRequests,
    friendAsks,
    targets,
    resumes,
    integrations,
    standing,
  ] = await Promise.all([
    db.users.get(userId),
    db.settings.get(userId),
    db.goals.get(userId),
    allPeople(userId),
    allCompanies(),
    db.chats.where('userId').equals(userId).toArray(),
    db.events
      .where('userId')
      .equals(userId)
      .toArray()
      .then((all) => markCalls(userId, all)),
    db.outbound.where('userId').equals(userId).toArray(),
    db.touchpoints.where('userId').equals(userId).toArray(),
    db.stageEvents.where('userId').equals(userId).toArray(),
    db.introRequests.where('userId').equals(userId).toArray(),
    db.friendAsks.toArray(),
    db.targetCompanies.where('userId').equals(userId).toArray(),
    db.resumes.where('userId').equals(userId).toArray(),
    db.integrations.where('userId').equals(userId).toArray(),
    savedStanding(userId),
  ]);
  const orgName = new Map(orgs.map((o) => [o.id, o.name]));
  const firstContact = new Map((history?.people ?? []).map(([id, sec]) => [id, sec]));
  const iso = (sec: number | undefined) =>
    sec === undefined ? undefined : new Date(sec * 1000).toISOString();
  const touches = touchesFrom(touchpoints, history);
  const active = (p: string) => integrations.some((i) => i.provider === p && i.status === 'active');
  const input: ProfileInput = {
    now,
    user: { createdAt: joinedAt(user), school: user?.school, name: user?.fullName },
    people: people.map((p) => ({
      id: p.id,
      name: p.displayName,
      isHuman: p.isHuman !== false,
      hiddenAt: p.hiddenAt,
      tieScore: p.tieScore,
      tieBand: p.tieBand,
      title: p.currentTitle,
      org: (p.currentOrganizationId && orgName.get(p.currentOrganizationId)) || p.currentOrganizationRaw,
      school: p.school,
      isAlumni: p.isAlumni,
      connectedOn: p.linkedinConnectedOn,
      firstSeenAt: p.firstSeenAt,
      firstContactAt: iso(firstContact.get(p.id)),
    })),
    chats: chats.map((c) => ({ id: c.id, personId: c.personId, completedAt: c.completedAt })),
    events: events.map((e) => ({
      startAt: e.startAt,
      status: e.status,
      isCoffeeChat: e.isCoffeeChat,
    })),
    outbound: outbound.map((m) => ({
      personId: m.personId,
      kind: m.kind,
      status: m.status,
      sentAt: m.sentAt,
    })),
    touchpoints: touches.all,
    activity: history?.activity && [
      ...history.activity.map(([meeting, sec]) => ({
        at: new Date(sec * 1000).toISOString(),
        meeting: meeting === 1,
      })),
      // a call only this browser knows of: a note about it, never on the calendar
      ...touches.own.flatMap((t) => (t.kind === 'meeting' ? [{ at: t.occurredAt, meeting: true }] : [])),
    ],
    stageEvents: stageEvents.map((e) => ({
      chatId: e.chatId,
      toStage: e.toStage,
      status: e.status,
      createdAt: e.createdAt,
    })),
    introRequests: introRequests.map((r) => ({
      targetPersonId: s(r.targetPersonId),
      status: s(r.status),
      outcomeAt: s(r.outcomeAt),
      askedAt: s(r.askedAt) ?? s(r.createdAt),
    })),
    friendAsksForwarded: friendAsks.filter((a) => a.ownerId === userId && a.status === 'forwarded').length,
    connectRequests: [
      ...chats.map((c) => c.connectionRequestedAt).filter((x): x is string => !!x),
      ...outbound
        .filter((m) => m.handoffVia === 'linkedin_connect' && m.status === 'sent' && !!m.sentAt)
        .filter((m) => !chats.some((c) => c.personId === m.personId && c.connectionRequestedAt))
        .map((m) => m.sentAt as string),
    ],
    warmupSteps: chats.flatMap((c) =>
      (c.warmUp?.actions ?? [])
        .filter((a) => !!a.doneAt && a.kind !== 'connect' && a.kind !== 'message')
        .map((a) => a.doneAt as string),
    ),
    groups: standing ? { elo: standing.elo, reach: standing.reach, helped: standing.helped } : undefined,
    targetCompanies: targets.map((t) => ({ name: t.nameRaw, status: t.status })),
    weeklyTarget: settings?.weeklyOutreachTarget ?? 4,
    linkedinConnected:
      active('linkedin_live') ||
      active('linkedin_csv') ||
      integrations.some(broughtByExtension) ||
      active('linkedin'),
    // an Orbit account signs in with Google: the server holds that connection, and this browser keeps no row for it
    gmailConnected: isServerUser(userId) ? !googleSignedOut() : active('google'),
    goalsWritten: !!goals && !!ownWordsOf(goals).aim?.trim(),
    resumeOnFile: resumes.some((r) => r.isCurrent && !!r.parsedAt),
  };
  return withoutSelf(input, history?.self);
}

/**
 * The touches to count: with the server's record, its messages and meetings stand for the browser's (which are a part
 * of the same ones), and the browser adds what only it knows, such as a call the student wrote a note about that was
 * never on the calendar.
 */
function touchesFrom(
  local: Touchpoint[],
  history: ProfileHistory | undefined,
): { all: ProfileInput['touchpoints']; own: ProfileInput['touchpoints'] } {
  const slim = (t: Touchpoint) => ({ personId: t.personId, kind: t.kind, occurredAt: t.occurredAt });
  if (!history) return { all: local.map(slim), own: [] };
  const own: ProfileInput['touchpoints'] = [];
  const met = new Map<string, number[]>();
  const out: ProfileInput['touchpoints'] = [];
  for (const [who, code, sec] of history.touches) {
    const personId = history.people[who]?.[0];
    const kind = TOUCH_KINDS[code];
    if (!personId || !kind) continue;
    if (kind === 'meeting') met.set(personId, [...(met.get(personId) ?? []), sec * 1000]);
    const clock = CLOCK[code];
    out.push({ personId, kind, occurredAt: new Date(sec * 1000).toISOString(), ...(clock && { clock }) });
  }
  for (const t of local) {
    if (t.kind === 'meeting') {
      const at = Date.parse(t.occurredAt);
      if (t.refTable === 'events' || met.get(t.personId)?.some((m) => Math.abs(m - at) < 86_400_000))
        continue;
    } else if (TOUCH_KINDS.includes(t.kind)) continue;
    own.push(slim(t));
  }
  return { all: [...out, ...own], own };
}

// ---- marks --------------------------------------------------------------------------------------------------------

export async function liveMarks(userId: string): Promise<ProfileMarkRow[]> {
  return (await db.profileMarks.where('userId').equals(userId).toArray()).filter((m) => !m.deletedAt);
}

export function momentsOf(marks: ProfileMarkRow[]): Moments {
  const out: Moments = {};
  for (const m of marks)
    if (m.kind === 'moment' && (MOMENT_IDS as readonly string[]).includes(m.markKey))
      out[m.markKey as MomentId] = m.at;
  return out;
}

async function addMark(
  userId: string,
  row: Omit<ProfileMarkRow, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
) {
  const at = new Date().toISOString();
  await db.profileMarks.add({ id: crypto.randomUUID(), userId, createdAt: at, updatedAt: at, ...row });
}

async function takeBack(id: string) {
  const at = new Date().toISOString();
  await db.profileMarks.update(id, { deletedAt: at, updatedAt: at });
}

/**
 * The medals counted from messages, meetings and people: the ones a part of the history could get wrong, and (since
 * recount 3, Dec 31 2026) the ones that used to count what happened before the student joined.
 */
const FROM_HISTORY: ReadonlySet<string> = new Set([
  'first_contact',
  'first_coffee',
  'regular',
  'inside_track',
  'inner_circle',
  'bridge',
  'wide_orbit',
  'same_day',
  'full_circle',
  'home_team',
  'heard_back',
  'sharpshooter',
  'the_bump',
  'cold_to_warm',
  'target_acquired',
  'full_calendar',
  'gracious',
  'rekindled',
  'long_game',
  'streak',
  'steady_hand',
  'clean_inbox',
]);

/** Everything needed to judge an old medal is here: a new browser still filling up must not take real ones back. */
async function readyToRecount(userId: string): Promise<boolean> {
  if (!isServerUser(userId)) return true;
  const kept = (await db.kv.get(historyKey(userId)))?.value as { history: ProfileHistory } | undefined;
  if (!kept?.history.people.length) return false;
  const ids = kept.history.people.map(([id]) => id);
  const here = (await db.people.bulkGet(ids)).filter(Boolean).length;
  return here >= ids.length * 0.8;
}

const recounting = new Set<string>();
const RECOUNT_KEY = (userId: string) => `profile-recount-3:${userId}`;

/**
 * Once per browser: medals recorded before the page counted from the whole record are checked again. One that was
 * never earned is taken back with its pin; one with the wrong tier or day gets the right one.
 */
async function recount(userId: string, medals: MedalProgress[]): Promise<void> {
  if (recounting.has(userId) || (await db.kv.get(RECOUNT_KEY(userId)))) return;
  if (!(await readyToRecount(userId))) return;
  recounting.add(userId);
  try {
    await correctMarks(userId, medals);
    await db.kv.put({ key: RECOUNT_KEY(userId), value: new Date().toISOString() });
  } finally {
    recounting.delete(userId);
  }
}

async function correctMarks(userId: string, medals: MedalProgress[]): Promise<void> {
  const now = Date.now();
  const byId = new Map(medals.map((m) => [m.id, m]));
  const marks = await liveMarks(userId);
  // medals for setting up an account are gone, with their pins and dots
  for (const m of marks) if (RETIRED_MEDALS.includes(m.markKey)) await takeBack(m.id);
  for (const mark of marks.filter((m) => m.kind === 'earned' && FROM_HISTORY.has(m.markKey))) {
    const m = byId.get(mark.markKey);
    if (!m) continue;
    if (!m.earned) {
      for (const gone of marks.filter((x) => x.markKey === mark.markKey && x.kind !== 'moment'))
        await takeBack(gone.id);
      continue;
    }
    const tier = TIER_NUM[m.tier ?? 'bronze'];
    const at = m.earnedAt ? Date.parse(m.earnedAt) : now;
    // a medal the rows give no day for is dated the day it was first seen: that day stays
    const dated = Math.abs(at - now) > 5 * 60_000;
    if ((mark.tier ?? 1) === tier && (!dated || mark.at.slice(0, 10) === m.earnedAt!.slice(0, 10))) continue;
    await takeBack(mark.id);
    await addMark(userId, { markKey: m.id, kind: 'earned', tier, at: dated ? m.earnedAt! : mark.at });
  }
}

/**
 * Whether the marks of an Orbit account have come down to this browser. Before that every medal looks new: a second
 * browser opened on Profile recorded them all again, and the server refused each one.
 */
const marksHere = async (userId: string) => !isServerUser(userId) || (await pulledOnce(userId));

/**
 * Records medals that are earned now and have no 'earned' mark yet (or reached a higher tier), with the day the rows
 * give, else today. Returns the medals that are new since the last check.
 */
export async function recordEarned(userId: string, medals: MedalProgress[]): Promise<MedalProgress[]> {
  if (!(await marksHere(userId))) return [];
  await recount(userId, medals);
  const marks = await liveMarks(userId);
  const earned = new Map(marks.filter((m) => m.kind === 'earned').map((m) => [m.markKey, m]));
  const fresh: MedalProgress[] = [];
  const now = new Date().toISOString();
  for (const m of medals) {
    if (!m.earned) continue;
    const tier = TIER_NUM[m.tier ?? 'bronze'];
    const had = earned.get(m.id);
    if (had && (had.tier ?? 1) >= tier) continue;
    if (had) await takeBack(had.id);
    await addMark(userId, { markKey: m.id, kind: 'earned', tier, at: m.earnedAt ?? now });
    fresh.push(m);
  }
  return fresh;
}

/** The earned medals the student has not looked at yet: they light the dot on the nav. */
export function unseenOf(marks: ProfileMarkRow[]): string[] {
  const seen = new Map(marks.filter((m) => m.kind === 'seen').map((m) => [m.markKey, m.tier ?? 1]));
  return marks
    .filter((m) => m.kind === 'earned' && (seen.get(m.markKey) ?? 0) < (m.tier ?? 1))
    .map((m) => m.markKey);
}

/** Opening the Profile page: every earned medal (at its tier) counts as seen. */
export async function markAllSeen(userId: string): Promise<void> {
  if (!(await marksHere(userId))) return;
  const marks = await liveMarks(userId);
  const seen = new Map(marks.filter((m) => m.kind === 'seen').map((m) => [m.markKey, m]));
  for (const e of marks.filter((m) => m.kind === 'earned')) {
    const had = seen.get(e.markKey);
    if (had && (had.tier ?? 1) >= (e.tier ?? 1)) continue;
    if (had) await takeBack(had.id);
    await addMark(userId, {
      markKey: e.markKey,
      kind: 'seen',
      tier: e.tier ?? 1,
      at: new Date().toISOString(),
    });
  }
}

/** Marks a big moment (self-reported) on a day, or takes it back. */
export async function setMoment(userId: string, id: MomentId, day: string | undefined): Promise<void> {
  const had = (await liveMarks(userId)).find((m) => m.kind === 'moment' && m.markKey === id);
  if (had) await takeBack(had.id);
  if (day)
    await addMark(userId, { markKey: id, kind: 'moment', at: new Date(`${day}T12:00:00`).toISOString() });
}

/** The whole page, worked out once. */
export async function loadProfile(userId: string, now = new Date(), maxAgeMs = PAGE_HISTORY_MS) {
  const input = await loadProfileInput(userId, now, await profileHistory(userId, maxAgeMs));
  const marks = await liveMarks(userId);
  const stats = profileStats(input);
  const summary = profileSummary(input, stats, momentsOf(marks));
  return { input, stats, elo: personalElo(input, stats), ...summary };
}
export type ProfileView = Awaited<ReturnType<typeof loadProfile>>;

/**
 * The page from the server's record as it was last read, however old, to show while the new one is on its way.
 * Undefined when there is nothing to show early: no record kept yet, one new enough for `loadProfile` to use as it
 * is, or a browser-only student. Only for showing: medals are recorded from the fresh page.
 */
export async function keptProfile(userId: string, now = new Date()): Promise<ProfileView | undefined> {
  if (!isServerUser(userId)) return undefined;
  const kept = (await db.kv.get(historyKey(userId)))?.value as { at: number } | undefined;
  if (!kept || Date.now() - kept.at < PAGE_HISTORY_MS) return undefined;
  return loadProfile(userId, now, Number.POSITIVE_INFINITY);
}

/**
 * The background check: new medals are recorded; returned for a toast unless this is the student's first check, when
 * what they already had is recorded quietly.
 */
export async function checkMedals(userId: string): Promise<MedalProgress[]> {
  const first = (await db.profileMarks.where('userId').equals(userId).count()) === 0;
  const view = await loadProfile(userId, new Date(), WATCH_HISTORY_MS);
  const fresh = await recordEarned(userId, view.medals);
  return first ? [] : fresh;
}
