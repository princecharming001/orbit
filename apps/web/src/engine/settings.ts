import type {
  EmailChoice,
  MeetingLinkChoice,
  ProfileSettingsRequest,
  RecruitingGoals,
  TargetCompany,
  User,
  UserSettings,
} from '@orbit/core';
import { cleanAnswer, cleanCurrentJob, OWN_WORDS_KEYS, ownWordsOf, SEND_CAPS } from '@orbit/core';
import { cleanLinkedInUrl, cleanName, hasLink, isEmailShape } from '../data/profileInput';
import { recomputeAllStrengths } from '../db/repo';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { bringEmptyBack, setAsideEmptyProfiles } from './emptyProfiles';
import { inferredZone, isUnsetZone } from './profileZone';
import { pullNow } from './serverSync';
import { learnStyle } from './style';

// ---------- what the server reads ----------

/** Per account: what is still to send, and the sends one after another (typing a link saves on every key). */
const profileSends = new Map<string, { pending?: ProfileSettingsRequest; chain: Promise<boolean> }>();

/**
 * Account mode: the settings the server's drafting and sending read (the postal address sales email needs, the
 * booking link, the time zone send windows follow) go to /settings/profile as well as into this browser. Changes
 * made while a send is out are merged into the next one, so the server ends on the latest value. Best effort: the
 * local copy is already saved, and a refusal (an http link, a zone the server does not know) changes nothing here.
 * Resolves to whether the server took the send that carried this change; false outside account mode.
 */
export function pushProfileSettings(userId: string, p: ProfileSettingsRequest): Promise<boolean> {
  if (!isServerUser(userId) || !Object.keys(p).length) return Promise.resolve(false);
  let q = profileSends.get(userId);
  if (!q) {
    q = { chain: Promise.resolve(false) };
    profileSends.set(userId, q);
  }
  const queue = q;
  queue.pending = { ...queue.pending, ...p };
  queue.chain = queue.chain.then(async (previous) => {
    const body = queue.pending;
    if (!body) return previous;
    queue.pending = undefined;
    return (await callApi('/settings/profile', body)).ok;
  });
  return queue.chain;
}

// ---------- profile ----------

/** "Alex Rivera" -> first "Alex", last "Rivera" (everything after the first word). */
export function splitFullName(fullName: string): { fullName: string; firstName: string; lastName: string } {
  const clean = fullName.trim();
  const [first, ...rest] = clean.split(/\s+/);
  return { fullName: clean, firstName: first ?? '', lastName: rest.join(' ') };
}

export type ProfilePatch = Partial<
  Pick<
    User,
    | 'fullName'
    | 'email'
    | 'school'
    | 'schoolDomain'
    | 'graduationYear'
    | 'degree'
    | 'majors'
    | 'currentCity'
    | 'linkedinUrl'
    | 'timezone'
  >
>;

/**
 * Save profile fields (Settings autosave, the About you setup step, the chat). The name is split into first and
 * last for signatures; empty optional fields are cleared. A missing name is refused: it signs every message. So is a
 * link, and a name longer than 60 characters is cut there.
 */
export async function updateProfile(userId: string, patch: ProfilePatch): Promise<User | undefined> {
  const user = await db.users.get(userId);
  if (!user) return undefined;
  const changes: Partial<User> = { ...patch };
  if (patch.fullName !== undefined) {
    // a link is not a name, and a name is kept to the length a card can show
    if (!patch.fullName.trim() || hasLink(patch.fullName, true)) return undefined;
    Object.assign(changes, splitFullName(cleanName(patch.fullName)));
  }
  // an email that is not shaped like one is never stored: the saved address stays as it was
  if (patch.email !== undefined) {
    if (isEmailShape(patch.email)) changes.email = patch.email.trim();
    else delete changes.email;
  }
  if (patch.school !== undefined) changes.school = patch.school.trim();
  if ('schoolDomain' in patch) changes.schoolDomain = patch.schoolDomain?.trim().toLowerCase() || undefined;
  // only a LinkedIn profile address is kept (a "javascript:" value or another site is never stored); empty clears it,
  // and anything else leaves the saved link as it was
  if ('linkedinUrl' in patch) {
    const raw = patch.linkedinUrl?.trim();
    const clean = cleanLinkedInUrl(raw);
    if (!raw) changes.linkedinUrl = undefined;
    else if (clean) changes.linkedinUrl = clean;
    else delete changes.linkedinUrl;
  }
  if ('graduationYear' in patch) changes.graduationYear = patch.graduationYear || undefined;
  if ('degree' in patch) changes.degree = patch.degree?.trim() || undefined;
  if ('currentCity' in patch) changes.currentCity = patch.currentCity?.trim() || undefined;
  if (patch.majors !== undefined) changes.majors = patch.majors.map((m) => m.trim()).filter(Boolean);
  if (patch.timezone !== undefined && !patch.timezone.trim()) delete changes.timezone;
  // a zone that was never set (UTC) follows what the profile says: the city, this browser, the school's place. One the
  // student chose is never moved, and nothing is looked up unless the zone is unset.
  if (patch.timezone === undefined && isUnsetZone(user.timezone)) {
    const zone = await inferredZone({
      currentCity: 'currentCity' in changes ? changes.currentCity : user.currentCity,
      school: changes.school ?? user.school,
    });
    if (zone) changes.timezone = zone;
  }
  await db.users.update(userId, changes);
  // account mode: the server's drafts and research introduce the student with their school, degree, majors, year and
  // city, so those go up with the time zone whenever they change
  const push: ProfileSettingsRequest = {};
  if (changes.timezone && changes.timezone !== user.timezone) push.timezone = changes.timezone;
  if ('school' in changes && (changes.school ?? '') !== (user.school ?? ''))
    push.school = changes.school || null;
  if ('degree' in changes && (changes.degree ?? '') !== (user.degree ?? ''))
    push.degree = changes.degree ?? null;
  if ('majors' in changes && JSON.stringify(changes.majors ?? []) !== JSON.stringify(user.majors ?? []))
    push.majors = changes.majors ?? [];
  if ('graduationYear' in changes && changes.graduationYear !== user.graduationYear)
    push.graduationYear = changes.graduationYear ?? null;
  if ('currentCity' in changes && (changes.currentCity ?? '') !== (user.currentCity ?? ''))
    push.currentCity = changes.currentCity ?? null;
  if (Object.keys(push).length) await pushProfileSettings(userId, push);
  return db.users.get(userId);
}

/** "CS, Economics" -> ["CS", "Economics"], as the forms split lists. */
export function splitList(s: string): string[] {
  return s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

// ---------- goals ----------

/** How many first messages a week each ambition level means (the setup step's choice). */
export const AMBITION_WEEKLY_TARGET: Record<1 | 2 | 3, number> = { 1: 2, 2: 4, 3: 7 };

export type GoalsPatch = Partial<Omit<RecruitingGoals, 'userId'>>;

/**
 * Save goals (Settings autosave, the setup step, the chat). Fields not given keep their stored value; a written
 * answer given as '' (or a job with neither link nor note) is cleared. With `applyAmbition` the weekly first-message
 * target follows the ambition, as the setup step does.
 */
export async function saveGoals(
  userId: string,
  patch: GoalsPatch,
  opts: { applyAmbition?: boolean } = {},
): Promise<RecruitingGoals> {
  const cur = await db.goals.get(userId);
  const words = ownWordsOf(cur);
  for (const k of OWN_WORDS_KEYS) if (k in patch) words[k] = cleanAnswer(patch[k]);
  if ('currentJob' in patch) words.currentJob = cleanCurrentJob(patch.currentJob);
  const goals: RecruitingGoals = {
    userId,
    cycleLabel: (patch.cycleLabel ?? cur?.cycleLabel ?? '').trim() || 'This cycle',
    targetRoles: patch.targetRoles ?? cur?.targetRoles ?? [],
    targetFunctions: patch.targetFunctions ?? cur?.targetFunctions ?? [],
    targetIndustries: patch.targetIndustries ?? cur?.targetIndustries ?? [],
    targetLocations: patch.targetLocations ?? cur?.targetLocations ?? [],
    ambition: patch.ambition ?? cur?.ambition ?? 2,
    // only the answers there are: an unset one is not kept as an empty key
    ...Object.fromEntries(Object.entries(words).filter(([, v]) => v !== undefined)),
  };
  await db.goals.put(goals);
  if (opts.applyAmbition)
    await db.settings.update(userId, { weeklyOutreachTarget: AMBITION_WEEKLY_TARGET[goals.ambition] });
  return goals;
}

// ---------- target companies ----------

export async function setTargetPriority(id: string, priority: 1 | 2 | 3): Promise<boolean> {
  return (await db.targetCompanies.update(id, { priority })) > 0;
}

/** The application status drives the applied, interviewing and offer update cards, dated from this change. */
export async function setTargetStatus(
  id: string,
  status: TargetCompany['status'],
  now = new Date(),
): Promise<boolean> {
  return (await db.targetCompanies.update(id, { status, statusChangedAt: now.toISOString() })) > 0;
}

export async function setTargetDeadline(id: string, deadline: string | undefined): Promise<boolean> {
  return (await db.targetCompanies.update(id, { deadline: deadline || undefined })) > 0;
}

/** Remove a target; the row comes back with restoreTargetCompany (the Undo on the toast). */
export async function removeTargetCompany(id: string): Promise<TargetCompany | undefined> {
  const t = await db.targetCompanies.get(id);
  if (!t) return undefined;
  await db.targetCompanies.delete(id);
  return t;
}

export async function restoreTargetCompany(t: TargetCompany): Promise<void> {
  await db.targetCompanies.put(t);
}

// ---------- limits, schedule, tone ----------

export type LimitsPatch = Partial<
  Pick<
    UserSettings,
    | 'weeklyOutreachTarget'
    | 'dailySendCapGmail'
    | 'dailySendCapLinkedin'
    | 'maxBumps'
    | 'warmUpEnabled'
    | 'warmUpAuto'
  >
>;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The ranges the Limits page allows for each setting; the daily caps never go above the cap table (plan 29 §B2.1). */
export const LIMIT_RANGES = {
  weeklyOutreachTarget: [1, 350],
  dailySendCapGmail: [1, SEND_CAPS.gmailPerDay],
  dailySendCapLinkedin: [1, SEND_CAPS.linkedinPerDay],
  maxBumps: [0, 2],
} as const;

/**
 * Save sending limits and the warm-up settings, kept inside the ranges the page allows. In account mode the daily
 * caps go up too, so the server's send job honours the student's own lower limit as the browser does, and so does
 * the weekly target.
 */
export async function updateLimits(userId: string, patch: LimitsPatch): Promise<UserSettings | undefined> {
  const changes: Partial<UserSettings> = {};
  for (const key of Object.keys(LIMIT_RANGES) as (keyof typeof LIMIT_RANGES)[]) {
    const v = patch[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const [lo, hi] = LIMIT_RANGES[key];
    changes[key] = clamp(Math.round(v), lo, hi);
  }
  if (typeof patch.warmUpEnabled === 'boolean') changes.warmUpEnabled = patch.warmUpEnabled;
  if (typeof patch.warmUpAuto === 'boolean') changes.warmUpAuto = patch.warmUpAuto;
  if (Object.keys(changes).length) await db.settings.update(userId, changes);
  const caps: ProfileSettingsRequest = {};
  // "Run warm-ups for me" is the server's to honour: off stops the warm-ups it is running for this student
  if (changes.warmUpAuto !== undefined) caps.warmUpAuto = changes.warmUpAuto;
  if (changes.dailySendCapGmail !== undefined) caps.dailySendCapGmail = changes.dailySendCapGmail;
  if (changes.dailySendCapLinkedin !== undefined) caps.dailySendCapLinkedin = changes.dailySendCapLinkedin;
  if (changes.weeklyOutreachTarget !== undefined) caps.weeklyOutreachTarget = changes.weeklyOutreachTarget;
  if (Object.keys(caps).length) await pushProfileSettings(userId, caps);
  return db.settings.get(userId);
}

export async function setTonePreset(userId: string, tonePreset: UserSettings['tonePreset']): Promise<void> {
  await db.settings.update(userId, { tonePreset });
}

/** The booking link drafts include when proposing times; an empty value removes it. */
export async function setSchedulingLink(userId: string, link: string | undefined): Promise<void> {
  const clean = link?.trim() || undefined;
  const before = (await db.settings.get(userId))?.schedulingLink;
  await db.settings.update(userId, { schedulingLink: clean });
  if (clean !== before) await pushProfileSettings(userId, { schedulingLink: clean ?? null });
}

/** The call link Orbit puts on invites it books: Google Meet (the default), a Zoom meeting, or none. */
export async function setMeetingLink(userId: string, choice: MeetingLinkChoice): Promise<void> {
  const before = (await db.settings.get(userId))?.meetingLink ?? 'meet';
  await db.settings.update(userId, { meetingLink: choice });
  if (choice !== before) await pushProfileSettings(userId, { meetingLink: choice });
}

export async function setBriefTime(userId: string, briefTimeLocal: string): Promise<void> {
  await db.settings.update(userId, { briefTimeLocal });
}

/** The setup step's preferences, saved together. */
export async function savePreferences(
  userId: string,
  prefs: Partial<Pick<UserSettings, 'briefTimeLocal' | 'tonePreset' | 'schedulingLink' | 'warmUpEnabled'>>,
): Promise<void> {
  const changes: Partial<UserSettings> = { ...prefs };
  if ('schedulingLink' in prefs) changes.schedulingLink = prefs.schedulingLink?.trim() || undefined;
  await db.settings.update(userId, changes);
  if ('schedulingLink' in prefs)
    await pushProfileSettings(userId, { schedulingLink: changes.schedulingLink ?? null });
}

/** Close a first-run hint for good. */
export async function dismissHint(userId: string, id: string): Promise<void> {
  const cur = (await db.settings.get(userId))?.dismissedHints ?? [];
  if (!cur.includes(id)) await db.settings.update(userId, { dismissedHints: [...cur, id] });
}

// ---------- writing style ----------

export const STYLE_MIN_SENT = 5;

/**
 * Learn the student's style from what they wrote (sent mail, LinkedIn messages, messages edited in Orbit, pasted
 * examples). Kept for the chat's update_settings tool; engine/style.ts does the work.
 */
export async function learnStyleFromSent(
  user: Pick<User, 'id' | 'firstName'>,
  now = new Date(),
): Promise<{ ok: true; count: number } | { ok: false; reason: string }> {
  const r = await learnStyle(user, { now, force: true });
  return r.ok ? { ok: true, count: r.learnedFrom } : r;
}

/** Forget the learned style card: drafts follow the picked tone again. */
export async function forgetLearnedStyle(userId: string): Promise<boolean> {
  const had = await db.styles.get(userId);
  if (!had) return false;
  await db.styles.delete(userId);
  return true;
}

/**
 * Read the tone of replies for closeness (plan 27), on unless turned off. Local mode rescores here; account mode
 * tells the server, which rescores.
 */
/**
 * Set aside people who only ever pitched the student and were never answered (on unless turned off). The server
 * hides them, and brings them back when this is turned off; without an Orbit account there is nobody to set aside.
 */
export async function setHideMarketers(userId: string, on: boolean): Promise<void> {
  await db.settings.update(userId, { hideMarketers: on });
  if (isServerUser(userId)) await pushProfileSettings(userId, { hideMarketers: on });
}

/**
 * Set aside people with nothing on their LinkedIn profile (plan 49), on unless turned off. The server hides them and
 * brings them back; an account kept in this browser does the same here.
 */
export async function setHideEmptyProfiles(userId: string, on: boolean): Promise<void> {
  await db.settings.update(userId, { hideEmptyProfiles: on });
  if (isServerUser(userId)) {
    await pushProfileSettings(userId, { hideEmptyProfiles: on });
    // who was hidden or brought back is on the server: shown now, not at the next sync
    await pullNow(userId).catch(() => undefined);
  } else if (on) await setAsideEmptyProfiles(userId);
  else await bringEmptyBack(userId);
}

/** "Email me about bounty chats" (plan 52): on unless turned off. The server sends them, so only it needs to know. */
export async function setBountyEmails(userId: string, on: boolean): Promise<boolean> {
  await db.settings.update(userId, { bountyEmails: on });
  return !isServerUser(userId) || (await pushProfileSettings(userId, { bountyEmails: on }));
}

/** "Email me about inviting friends": on unless turned off, here or from the email's Unsubscribe. */
export async function setFriendsEmails(userId: string, on: boolean): Promise<boolean> {
  await db.settings.update(userId, { friendsEmails: on });
  return !isServerUser(userId) || (await pushProfileSettings(userId, { friendsEmails: on }));
}

/** Which emails Orbit sends: all of them, only when a person is waiting, or none. Kept here and on the server. */
export async function setEmails(userId: string, emails: EmailChoice): Promise<boolean> {
  await db.settings.update(userId, { emails });
  return !isServerUser(userId) || (await pushProfileSettings(userId, { emails }));
}

/** "Only people active on LinkedIn": a search leaves out anyone with no post in a year. Off unless turned on. */
export async function setOnlyActiveOnLinkedIn(userId: string, on: boolean): Promise<void> {
  await db.settings.update(userId, { onlyActiveOnLinkedIn: on });
  if (isServerUser(userId)) await pushProfileSettings(userId, { onlyActiveOnLinkedIn: on });
}

export async function setReadReplyTone(userId: string, on: boolean): Promise<void> {
  await db.settings.update(userId, { readReplyTone: on });
  if (isServerUser(userId)) await pushProfileSettings(userId, { readReplyTone: on });
  else await recomputeAllStrengths(userId);
}
