/**
 * How the student's drafts sound. Orbit learns it from what they actually wrote: emails they sent (Gmail), messages
 * they sent on LinkedIn (live LinkedIn), messages they edited and sent from Orbit, and examples they paste in. They
 * can then change any part by hand (greeting, sign-off, tone, length, contractions, exclamation marks, emoji,
 * phrases they use and phrases they never use, notes for Orbit), and what they set stays theirs when Orbit learns
 * again. The presets are only starting points.
 */
import type { CoachType, StyleCard, StyleChange, StyleSource, User } from '@orbit/core';
import {
  applyStyleChange,
  buildStyleCard,
  defaultStyleCard,
  mergeStyleCard,
  newId,
  presetStyleCard,
  revertStyleChange,
  type StylePreset,
} from '@orbit/core';
import { db, type StyleProfile } from '../db/schema';
import { usesMockConnectors } from '../integrations/mockFlag';
import { linkedInSentMessages, unipileConfigured } from '../integrations/unipile';
import { liveLinkedInAccount } from './linkedinLive';

/** How far back LinkedIn messages are read for the student's voice. */
const LINKEDIN_LOOKBACK_DAYS = 180;
/** How long the LinkedIn messages read for the voice are reused before an automatic relearn reads them again. */
const LINKEDIN_REREAD_MS = 7 * 86_400_000;
/**
 * At most this many examples are kept from any one place, newest first: a sample is enough to hear a voice (the
 * server learns from the same number, _shared/voice/voice.ts).
 */
const PER_SOURCE = 60;
/** Pasted examples kept at once. */
export const MAX_PASTED = 20;

export type SampleCounts = Record<StyleSource, number> & {
  /** live LinkedIn is connected, so its messages can be read */
  linkedinAvailable: boolean;
  /** Google is connected, so sent mail can be read */
  emailAvailable: boolean;
};

export async function styleProfile(userId: string): Promise<StyleProfile | undefined> {
  return db.styles.get(userId);
}

/** The card drafts use now: the student's own, else the preset they picked. */
export async function currentStyleCard(user: Pick<User, 'id' | 'firstName'>): Promise<StyleCard> {
  const [style, settings] = await Promise.all([db.styles.get(user.id), db.settings.get(user.id)]);
  return style?.card ?? defaultStyleCard(settings?.tonePreset ?? 'warm', user.firstName);
}

async function sentEmails(userId: string): Promise<string[]> {
  const sent = await db.messages
    .where('userId')
    .equals(userId)
    .filter((m) => m.direction === 'outbound' && !m.isAutomated)
    .toArray();
  return sent
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))
    .slice(0, PER_SOURCE)
    .map((m) => m.bodyText);
}

/** Messages the student changed before sending from Orbit: the edits are their voice, the rest was Orbit's. */
async function editedFromOrbit(userId: string): Promise<string[]> {
  const out = await db.outbound
    .where('userId')
    .equals(userId)
    .filter(
      (o) =>
        (o.status === 'sent' || o.status === 'handed_off') &&
        !!o.bodyFinal &&
        o.bodyFinal.trim() !== o.bodyDraft.trim(),
    )
    .toArray();
  return out.slice(-PER_SOURCE).map((o) => o.bodyFinal!);
}

async function linkedInReady(
  user: Pick<User, 'id'>,
): Promise<{ accountId: string; token?: string } | undefined> {
  const row = await liveLinkedInAccount(user.id);
  if (!row || row.status === 'revoked' || !row.externalAccountId) return undefined;
  if (usesMockConnectors(user.id)) return { accountId: row.externalAccountId };
  if (!unipileConfigured() || !row.accessToken) return undefined;
  return { accountId: row.externalAccountId, token: row.accessToken };
}

/** The demo student's LinkedIn messages: short, friendly, the way students write there. */
const DEMO_LINKEDIN = [
  'Hi Maya! Thanks so much for accepting. Would love to hear how you made the jump to Stripe when you have a sec.',
  'Hey Diego, saw your post on the infra team, super cool stuff. Any chance you have 15 min this week?',
  'Thanks again for the chat yesterday, really appreciated the advice on the take-home!',
  'Hi Priya, fellow Cornellian here :) Would love to learn more about your path to Stripe.',
  'Totally understand, thanks for letting me know! Good luck with the launch.',
];

async function linkedInMessages(user: Pick<User, 'id'>, now: Date): Promise<string[] | undefined> {
  const ready = await linkedInReady(user);
  if (!ready) return undefined;
  if (usesMockConnectors(user.id)) return DEMO_LINKEDIN;
  const r = await linkedInSentMessages(
    ready.accountId,
    new Date(now.getTime() - LINKEDIN_LOOKBACK_DAYS * 86_400_000),
    { token: ready.token },
  );
  return r.ok ? r.value.slice(0, PER_SOURCE).map((m) => m.text) : undefined;
}

/** How many examples Orbit has in each place right now (LinkedIn is counted when Orbit learns, not before). */
export async function sampleCounts(user: Pick<User, 'id'>): Promise<SampleCounts> {
  const [emails, orbit, style, google, linkedin] = await Promise.all([
    sentEmails(user.id),
    editedFromOrbit(user.id),
    db.styles.get(user.id),
    db.integrations
      .where('userId')
      .equals(user.id)
      .filter((i) => i.provider === 'google' && i.status !== 'revoked')
      .first(),
    linkedInReady(user),
  ]);
  return {
    email: emails.length,
    orbit: orbit.length,
    pasted: style?.samples?.length ?? 0,
    linkedin: style?.card.sources?.linkedin ?? 0,
    linkedinAvailable: !!linkedin,
    emailAvailable: !!google || emails.length > 0,
  };
}

export type LearnResult =
  | { ok: true; card: StyleCard; learnedFrom: number; sources: Partial<Record<StyleSource, number>> }
  | { ok: false; reason: string };

/**
 * Learn the student's voice from everything Orbit can read, and lay it over what they set by hand. With too few
 * examples it says so and changes nothing.
 */
export async function learnStyle(
  user: Pick<User, 'id' | 'firstName'>,
  opts: { now?: Date; force?: boolean } = {},
): Promise<LearnResult> {
  const now = opts.now ?? new Date();
  const [style, settings, emails, orbit] = await Promise.all([
    db.styles.get(user.id),
    db.settings.get(user.id),
    sentEmails(user.id),
    editedFromOrbit(user.id),
  ]);
  // the LinkedIn messages are read at most once a week (plan 34 A8): an automatic relearn after a sync reuses the
  // last read; the student's own Learn or Relearn button passes force and reads them again
  const readAt = style?.linkedinReadAt ? Date.parse(style.linkedinReadAt) : Number.NaN;
  const fresh =
    !opts.force &&
    !!style?.linkedinSamples &&
    now.getTime() - readAt < LINKEDIN_REREAD_MS &&
    readAt <= now.getTime();
  const read = fresh ? undefined : await linkedInMessages(user, now);
  const linkedin = fresh ? style?.linkedinSamples : read;
  const linkedinCache = read ? { linkedinSamples: read, linkedinReadAt: now.toISOString() } : {};
  const samples = [
    ...emails.map((text) => ({ text, source: 'email' as const })),
    ...(linkedin ?? []).map((text) => ({ text, source: 'linkedin' as const })),
    ...orbit.map((text) => ({ text, source: 'orbit' as const })),
    ...(style?.samples ?? []).map((text) => ({ text, source: 'pasted' as const })),
  ];
  const learned = buildStyleCard(samples, user.firstName, settings?.tonePreset ?? 'warm');
  if (learned.builtFromCount === 0)
    return {
      ok: false,
      reason:
        'Orbit needs at least three messages you wrote. Connect Gmail or LinkedIn, or paste a few messages you sent.',
    };
  const card = mergeStyleCard(learned, style?.card);
  await db.styles.put({ ...style, ...linkedinCache, userId: user.id, card, updatedAt: now.toISOString() });
  return { ok: true, card, learnedFrom: learned.builtFromCount, sources: learned.sources ?? {} };
}

/** Change parts of the style by hand. Whatever is set here wins over what Orbit learns later. */
export async function updateStyle(
  user: Pick<User, 'id' | 'firstName'>,
  patch: Partial<StyleCard>,
  now = new Date(),
): Promise<StyleCard> {
  const style = await db.styles.get(user.id);
  const base = style?.card ?? (await currentStyleCard(user));
  const card: StyleCard = { ...base, ...patch, custom: true };
  await db.styles.put({ ...style, userId: user.id, card, updatedAt: now.toISOString() });
  return card;
}

/** Start over from a preset (Warm, Direct, Formal), keeping the "never say" list and notes. */
export async function applyStylePreset(
  user: Pick<User, 'id' | 'firstName'>,
  preset: StylePreset,
  now = new Date(),
): Promise<StyleCard> {
  const style = await db.styles.get(user.id);
  const card = presetStyleCard(preset, user.firstName, style?.card);
  await db.settings.update(user.id, { tonePreset: preset });
  await db.styles.put({ ...style, userId: user.id, card, updatedAt: now.toISOString() });
  return card;
}

/** Add an example of how the student writes (an email or message they sent before). */
export async function addStyleSample(user: Pick<User, 'id' | 'firstName'>, text: string, now = new Date()) {
  const clean = text.trim();
  if (clean.split(/\s+/).length < 4)
    return { ok: false as const, reason: 'Paste a whole message, at least a sentence.' };
  const style = await db.styles.get(user.id);
  const samples = [clean, ...(style?.samples ?? []).filter((s) => s !== clean)].slice(0, MAX_PASTED);
  const card = style?.card ?? (await currentStyleCard(user));
  await db.styles.put({ ...style, userId: user.id, card, samples, updatedAt: now.toISOString() });
  return { ok: true as const, count: samples.length };
}

export async function removeStyleSample(userId: string, index: number): Promise<void> {
  const style = await db.styles.get(userId);
  if (!style?.samples) return;
  await db.styles.put({ ...style, samples: style.samples.filter((_, i) => i !== index) });
}

// ---------- the outreach coach's tuning log ----------

/** One change the coach made to the card, with what it was before, so it can be undone on its own. */
export interface StyleTuningEntry {
  id: string;
  at: string;
  /** who asked for it: the student's own words, a finding in the coach's review, or Claude reading their words */
  by: 'you' | 'coach' | 'claude';
  /** what they said ("shorter"), or the finding it fixes */
  said: string;
  /** what changed: "about 40 words, was 60" */
  summary: string;
  change: StyleChange;
  /** the card's values for the changed fields before this change */
  before: Partial<StyleCard>;
  /** the kind of outreach on screen when it was made */
  type?: CoachType;
  /** whether the card was already the student's own before this change */
  custom?: boolean;
  undoneAt?: string;
}

/** Entries kept per student, newest first. */
export const STYLE_TUNING_MAX = 60;
export const styleTuningKey = (userId: string) => `styleTuning:${userId}`;

export async function styleTuningLog(userId: string): Promise<StyleTuningEntry[]> {
  const row = await db.kv.get(styleTuningKey(userId));
  return Array.isArray(row?.value) ? (row.value as StyleTuningEntry[]) : [];
}

/**
 * Apply the coach's changes to the card (as the student's own, so learning again keeps them) and log each one.
 * Changes the card already reflects are skipped; the result lists only what was logged.
 */
export async function tuneStyle(
  user: Pick<User, 'id' | 'firstName'>,
  changes: StyleChange[],
  meta: { by: StyleTuningEntry['by']; said: string; type?: CoachType },
  now = new Date(),
): Promise<{ card: StyleCard; entries: StyleTuningEntry[] }> {
  let card = await currentStyleCard(user);
  const custom = !!card.custom;
  const entries: StyleTuningEntry[] = [];
  let patch: Partial<StyleCard> = {};
  for (const change of changes) {
    const a = applyStyleChange(card, change, user.firstName);
    if (!a) continue;
    const before = Object.fromEntries(
      Object.keys(a.patch).map((k) => [k, card[k as keyof StyleCard]]),
    ) as Partial<StyleCard>;
    card = { ...card, ...a.patch };
    patch = { ...patch, ...a.patch };
    entries.push({
      id: newId('tune'),
      at: now.toISOString(),
      by: meta.by,
      said: meta.said.trim().slice(0, 200),
      summary: a.summary,
      change,
      before,
      type: meta.type,
      custom,
    });
  }
  if (!entries.length) return { card, entries };
  card = await updateStyle(user, patch, now);
  const log = await styleTuningLog(user.id);
  await db.kv.put({
    key: styleTuningKey(user.id),
    value: [...[...entries].reverse(), ...log].slice(0, STYLE_TUNING_MAX),
  });
  return { card, entries };
}

/** Undo one logged change: a phrase or note is taken back out, a setting goes back to what it was. */
export async function undoStyleTuning(
  user: Pick<User, 'id' | 'firstName'>,
  entryId: string,
  now = new Date(),
): Promise<boolean> {
  const log = await styleTuningLog(user.id);
  const entry = log.find((e) => e.id === entryId);
  if (!entry || entry.undoneAt) return false;
  const card = await currentStyleCard(user);
  await updateStyle(user, revertStyleChange(card, entry.change, entry.before), now);
  const after = log.map((e) => (e.id === entryId ? { ...e, undoneAt: now.toISOString() } : e));
  await db.kv.put({ key: styleTuningKey(user.id), value: after });
  // every change taken back on a card that was never set by hand: it is Orbit's to go on learning again
  if (after.every((e) => e.undoneAt) && after.at(-1)?.custom === false) {
    const row = await db.styles.get(user.id);
    if (row) await db.styles.put({ ...row, card: { ...row.card, custom: undefined } });
  }
  return true;
}

// ---------- tone and length, as the Writing style page sets them ----------

/** The three tones the page offers. */
export const STYLE_TONES: readonly StylePreset[] = ['warm', 'direct', 'formal'];

/** Which of the three tones a card reads as (a learned card lands on the nearest). */
export function toneOfCard(card: Pick<StyleCard, 'formality' | 'exclamationsPerMessage'>): StylePreset {
  if (card.formality >= 0.7) return 'formal';
  if (card.formality < 0.45 || card.exclamationsPerMessage >= 0.5) return 'warm';
  return 'direct';
}

/**
 * The changes that move a card to a tone: how formal it reads (and contractions), the greeting, the sign-off and
 * exclamation marks, taken from that tone's starting style. Length, phrases and the "never say" list are untouched.
 */
export function toneChanges(tone: StylePreset, firstName: string): StyleChange[] {
  const def = defaultStyleCard(tone, firstName);
  return [
    { kind: 'formality', value: def.formality, contractions: def.contractions },
    { kind: 'greeting', pattern: def.greetingPatterns[0]! },
    { kind: 'signoff', word: def.signoffs[0]!.split('\n')[0]!.replace(/,$/, '') },
    { kind: 'exclamations', on: def.exclamationsPerMessage >= 0.5 },
  ];
}

/** Set the tone: logged like any change (so it can be undone), and kept as the tone new cards start from. */
export async function setStyleTone(
  user: Pick<User, 'id' | 'firstName'>,
  tone: StylePreset,
  now = new Date(),
): Promise<StyleTuningEntry[]> {
  const label = `${tone.charAt(0).toUpperCase()}${tone.slice(1)} tone`;
  const r = await tuneStyle(user, toneChanges(tone, user.firstName), { by: 'you', said: label }, now);
  await db.settings.update(user.id, { tonePreset: tone });
  return r.entries;
}

export type StyleLength = 'shorter' | 'standard' | 'longer';
/** The words a message aims for at each length. */
export const STYLE_LENGTH_WORDS: Record<StyleLength, number> = { shorter: 55, standard: 90, longer: 140 };

/** Which of the three lengths a card reads as. */
export function lengthOfCard(card: Pick<StyleCard, 'avgMessageWords'>): StyleLength {
  if (card.avgMessageWords < 70) return 'shorter';
  if (card.avgMessageWords > 115) return 'longer';
  return 'standard';
}

/** Set the length, logged like any change. */
export async function setStyleLength(
  user: Pick<User, 'id' | 'firstName'>,
  length: StyleLength,
  now = new Date(),
): Promise<StyleTuningEntry[]> {
  const label = `${length.charAt(0).toUpperCase()}${length.slice(1)}`;
  const r = await tuneStyle(
    user,
    [{ kind: 'length', words: STYLE_LENGTH_WORDS[length] }],
    { by: 'you', said: label },
    now,
  );
  return r.entries;
}

/** Undo several logged changes made together (the newest first, so each goes back to what it replaced). */
export async function undoStyleTunings(
  user: Pick<User, 'id' | 'firstName'>,
  entryIds: string[],
  now = new Date(),
): Promise<void> {
  for (const id of [...entryIds].reverse()) await undoStyleTuning(user, id, now);
}
