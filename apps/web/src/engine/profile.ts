/**
 * The Profile page's data: the student's rows read once into core's ProfileInput (core profile/stats.ts), and the
 * marks the page keeps (db.profileMarks, synced as orbit.profile_marks): the day a medal was first seen earned, the
 * three pinned medals, the self-reported big moments and the unlocks already shown.
 *
 * `checkMedals` runs in the background (AppShell): it works the medals out, records any new one as earned, and returns
 * the new ones so the shell can show one quiet toast. The first run for a student records what they already have
 * without a toast, so nobody opens Orbit to a dozen at once; the nav dot still says there is something to see.
 */
import { ownWordsOf } from '@orbit/core';
import {
  type MedalProgress,
  type MedalTier,
  type Moments,
  type ProfileInput,
  profileStats,
  profileSummary,
} from '@orbit/core/profile';
import type { ProfileMarkRow } from '../db/schema';
import { db } from '../db/schema';

export const TIER_NUM: Record<MedalTier, number> = { bronze: 1, silver: 2, gold: 3 };
export const MOMENT_IDS = ['got_referral', 'landed_interview', 'signed_offer'] as const;
export type MomentId = (typeof MOMENT_IDS)[number];

const s = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Everything the stats read, from this browser's rows. One pass over each table; no per-person queries. */
export async function loadProfileInput(userId: string, now = new Date()): Promise<ProfileInput> {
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
  ] = await Promise.all([
    db.users.get(userId),
    db.settings.get(userId),
    db.goals.get(userId),
    db.people.where('userId').equals(userId).toArray(),
    db.organizations.toArray(),
    db.chats.where('userId').equals(userId).toArray(),
    db.events.where('userId').equals(userId).toArray(),
    db.outbound.where('userId').equals(userId).toArray(),
    db.touchpoints.where('userId').equals(userId).toArray(),
    db.stageEvents.where('userId').equals(userId).toArray(),
    db.introRequests.where('userId').equals(userId).toArray(),
    db.friendAsks.toArray(),
    db.targetCompanies.where('userId').equals(userId).toArray(),
    db.resumes.where('userId').equals(userId).toArray(),
    db.integrations.where('userId').equals(userId).toArray(),
  ]);
  const orgName = new Map(orgs.map((o) => [o.id, o.name]));
  const active = (p: string) => integrations.some((i) => i.provider === p && i.status === 'active');
  return {
    now,
    user: { createdAt: user?.createdAt, school: user?.school },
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
      firstSeenAt: p.firstSeenAt,
    })),
    chats: chats.map((c) => ({ id: c.id, personId: c.personId, completedAt: c.completedAt })),
    events: events.map((e) => ({
      startAt: e.startAt,
      status: e.status,
      isCoffeeChat: e.isCoffeeChat,
      chatId: e.chatId,
    })),
    outbound: outbound.map((m) => ({
      personId: m.personId,
      kind: m.kind,
      status: m.status,
      sentAt: m.sentAt,
    })),
    touchpoints: touchpoints.map((t) => ({ personId: t.personId, kind: t.kind, occurredAt: t.occurredAt })),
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
    targetCompanies: targets.map((t) => ({ name: t.nameRaw, status: t.status })),
    weeklyTarget: settings?.weeklyOutreachTarget ?? 4,
    linkedinConnected: active('linkedin_live') || active('linkedin_csv') || active('linkedin'),
    gmailConnected: active('google'),
    goalsWritten: !!goals && !!ownWordsOf(goals).aim?.trim(),
    resumeOnFile: resumes.some((r) => r.isCurrent && !!r.parsedAt),
  };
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
 * Records medals that are earned now and have no 'earned' mark yet (or reached a higher tier), with the day the rows
 * give, else today. Returns the medals that are new since the last check.
 */
export async function recordEarned(userId: string, medals: MedalProgress[]): Promise<MedalProgress[]> {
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

/** Pins a medal to the trophy case (three at most: the oldest pin gives way), or takes the pin off. */
export async function togglePin(userId: string, markKey: string): Promise<void> {
  const pins = (await liveMarks(userId))
    .filter((m) => m.kind === 'pinned')
    .sort((a, b) => a.at.localeCompare(b.at));
  const had = pins.find((p) => p.markKey === markKey);
  if (had) return takeBack(had.id);
  if (pins.length >= 3) await takeBack(pins[0]!.id);
  const used = new Set(pins.slice(pins.length >= 3 ? 1 : 0).map((p) => p.rank));
  const rank = [1, 2, 3].find((r) => !used.has(r)) ?? 3;
  await addMark(userId, { markKey, kind: 'pinned', rank, at: new Date().toISOString() });
}

/** Marks a big moment (self-reported) on a day, or takes it back. */
export async function setMoment(userId: string, id: MomentId, day: string | undefined): Promise<void> {
  const had = (await liveMarks(userId)).find((m) => m.kind === 'moment' && m.markKey === id);
  if (had) await takeBack(had.id);
  if (day)
    await addMark(userId, { markKey: id, kind: 'moment', at: new Date(`${day}T12:00:00`).toISOString() });
}

/** The whole page, worked out once. */
export async function loadProfile(userId: string, now = new Date()) {
  const input = await loadProfileInput(userId, now);
  const marks = await liveMarks(userId);
  const stats = profileStats(input);
  const summary = profileSummary(input, stats, momentsOf(marks));
  return { input, stats, ...summary };
}
export type ProfileView = Awaited<ReturnType<typeof loadProfile>>;

/**
 * The background check: new medals are recorded; returned for a toast unless this is the student's first check, when
 * what they already had is recorded quietly.
 */
export async function checkMedals(userId: string): Promise<MedalProgress[]> {
  const first = (await db.profileMarks.where('userId').equals(userId).count()) === 0;
  const view = await loadProfile(userId);
  const fresh = await recordEarned(userId, view.medals);
  return first ? [] : fresh;
}
