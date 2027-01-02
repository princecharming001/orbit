/**
 * The browser's side of an Orbit account (plan 16 §11.3, §17): after Google sign-in the local user row takes the
 * account's id, so every row the server sends (keyed by that user) belongs to it; signing out keeps the data on this
 * device and stops syncing; deleting the account removes it on the server and here.
 */
import type { RecruitingGoals, StyleCard, User, UserSettings, VoiceNote } from '@orbit/core';
import { ownWordsOf } from '@orbit/core';
import { getCurrentUserId, setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { type AccountUser, callApi, clearSession, isAccountMode, isSignedIn } from '../integrations/orbitApi';
import { createLocalUser, deleteAllData, ONBOARDING_DONE_STEP } from './account';
import { featureOn } from './features';
import { isBrowserOnly } from './ownProfile';
import { resetSyncState } from './serverSync';
import { saveGoals } from './settings';

/** The step setup goes to after Google: You, with the name and email Google gave already filled in. */
export const AFTER_GOOGLE_STEP = 2;
/** The same where signing in connects nothing: Welcome, which has the buttons for Gmail and Calendar. */
const CONNECT_FIRST_STEP = 1;

/**
 * Make the signed-in account the current local user. A fresh profile made by "Get started" (no people, setup not
 * finished) is replaced; a returning student on this device keeps their row and their setup progress. A new account
 * always goes through setup, whatever this browser held before: the pay step is part of it, and another person's
 * account on a shared computer says nothing about this one.
 */
export async function adoptAccountUser(a: AccountUser, now = new Date()): Promise<User> {
  const previousId = await getCurrentUserId();
  // only a profile made here before signing in is the same person: the demo's sample student is nobody, and another
  // account in this browser is someone else
  const previous = previousId && isBrowserOnly(previousId) ? await db.users.get(previousId) : undefined;
  const existing = await db.users.get(a.id);
  // setup finished on another device (or before): this one skips it
  const doneAt = typeof a.onboarding?.completed_at === 'string' ? a.onboarding.completed_at : undefined;
  let user: User;
  if (existing) {
    // back to an account this browser had before, but another one synced since: the stored cursor is that other
    // account's, so this pull starts from the beginning (otherwise everything older than it never comes down)
    if (previousId !== a.id) await resetSyncState();
    const patch: Partial<User> = {};
    if (doneAt && !existing.onboardingCompletedAt) {
      patch.onboardingCompletedAt = doneAt;
      patch.onboardingStep = ONBOARDING_DONE_STEP;
    }
    if (!existing.email) patch.email = a.email;
    if (!existing.fullName && a.fullName) patch.fullName = a.fullName;
    if (!existing.firstName && a.firstName) patch.firstName = a.firstName;
    if (!existing.lastName && a.lastName) patch.lastName = a.lastName;
    if (Object.keys(patch).length) await db.users.update(a.id, patch);
    user = { ...existing, ...patch };
  } else {
    // a different account than the one this browser last synced: start its pull from the beginning
    await resetSyncState();
    user = await createLocalUser({
      id: a.id,
      email: a.email,
      fullName: a.fullName ?? previous?.fullName ?? '',
      firstName: a.firstName ?? previous?.firstName ?? '',
      lastName: a.lastName ?? previous?.lastName ?? '',
      school: a.school ?? previous?.school ?? '',
      graduationYear: a.gradYear ?? previous?.graduationYear,
      timezone: a.timezone || previous?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      avatarUrl: a.avatarUrl ?? undefined,
      onboardingStep: doneAt
        ? ONBOARDING_DONE_STEP
        : featureOn('google_via_composio', a.id)
          ? CONNECT_FIRST_STEP
          : AFTER_GOOGLE_STEP,
      onboardingCompletedAt: doneAt,
      createdAt: now.toISOString(),
    });
  }
  if (previous && previous.id !== a.id && !previous.onboardingCompletedAt) {
    const people = await db.people.where('userId').equals(previous.id).count();
    if (people === 0) {
      await db.users.delete(previous.id);
      await db.settings.delete(previous.id);
      await db.goals.delete(previous.id);
    }
  }
  // the postal address and booking link the server drafts with, where this browser has none yet
  const local = (await db.settings.get(user.id)) as (UserSettings & { postalAddress?: string }) | undefined;
  const fromServer: Record<string, string> = {};
  if (typeof a.settings?.postal_address === 'string' && !local?.postalAddress)
    fromServer.postalAddress = a.settings.postal_address;
  if (typeof a.settings?.scheduling_link === 'string' && !local?.schedulingLink)
    fromServer.schedulingLink = a.settings.scheduling_link;
  // the call link on invites Orbit books: Google Meet unless the server keeps another choice
  if ((a.settings?.meeting_link === 'zoom' || a.settings?.meeting_link === 'none') && !local?.meetingLink)
    fromServer.meetingLink = a.settings.meeting_link;
  if (local && Object.keys(fromServer).length)
    await db.settings.update(user.id, fromServer as Partial<UserSettings>);
  // the student's own daily limits are the server's copy, kept there by every browser they use; this one takes them
  // as they stand (an autopilot mode, ladder kinds or pause an older build stored there are not read: they are gone)
  const ladder: Partial<UserSettings> = {};
  const s = a.settings ?? {};
  if (typeof s.daily_send_cap_gmail === 'number') ladder.dailySendCapGmail = s.daily_send_cap_gmail;
  if (typeof s.daily_send_cap_linkedin === 'number') ladder.dailySendCapLinkedin = s.daily_send_cap_linkedin;
  // people with nothing on their LinkedIn profile are hidden unless the student said otherwise, on any device
  if (local && (local.hideEmptyProfiles !== false) !== (s.hide_empty_profiles !== false))
    ladder.hideEmptyProfiles = s.hide_empty_profiles !== false;
  // emails about bounty chats, on unless the student said otherwise
  if (local && (local.bountyEmails !== false) !== (s.bounty_emails !== false))
    ladder.bountyEmails = s.bounty_emails !== false;
  // and the one about inviting friends, which its Unsubscribe link turns off too
  if (local && (local.friendsEmails !== false) !== (s.friends_emails !== false))
    ladder.friendsEmails = s.friends_emails !== false;
  // which emails, all unless the student chose otherwise here, in an email or on another device
  const emails = s.emails === 'people' || s.emails === 'none' ? s.emails : 'all';
  if (local && (local.emails ?? 'all') !== emails) ladder.emails = emails;
  if (local && !!local.onlyActiveOnLinkedIn !== (s.only_active_linkedin === true))
    ladder.onlyActiveOnLinkedIn = s.only_active_linkedin === true;
  if (local && Object.keys(ladder).length) await db.settings.update(user.id, ladder);
  // the student's own words from setup (plan 24), on a device that has none yet
  const about = ownWordsOf(a.settings?.about as Partial<RecruitingGoals> | undefined);
  if (Object.keys(about).length && !Object.keys(ownWordsOf(await db.goals.get(user.id))).length)
    await saveGoals(user.id, about);
  // the style card the server drafts with (plan 29 §B2.4a), taken where this device has none, or only a learned one
  // the student never set by hand that is smaller, or older than the server's last look (the server learns the card
  // on its own, from a sample of their sent emails and LinkedIn messages: _shared/voice/voice.ts)
  const serverCard = styleCardFrom(s.style_card);
  if (serverCard) {
    const mine = await db.styles.get(user.id);
    const learnedAt = typeof s.voice_relearned_at === 'string' ? Date.parse(s.voice_relearned_at) : NaN;
    const newer = Number.isFinite(learnedAt) && !!mine && learnedAt > Date.parse(mine.updatedAt);
    if (!mine || (!mine.card.custom && (mine.card.builtFromCount < serverCard.builtFromCount || newer)))
      await db.styles.put({ ...mine, userId: user.id, card: serverCard, updatedAt: now.toISOString() });
  }
  // what Orbit learned from the student's edits, the forgotten ones too so they never show again here
  if (local && Array.isArray(s.voice_notes)) {
    const notes = (s.voice_notes as Partial<VoiceNote>[]).filter(
      (n): n is VoiceNote =>
        typeof n?.id === 'string' && typeof n.text === 'string' && Array.isArray(n.evidence),
    );
    await db.settings.update(user.id, { voiceNotes: notes });
  }
  await setCurrentUserId(user.id);
  return user;
}

/** A style card as the server keeps it (users.settings.style_card), when it has the shape drafting needs. */
function styleCardFrom(v: unknown): StyleCard | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const c = v as Partial<StyleCard>;
  return Array.isArray(c.greetingPatterns) &&
    Array.isArray(c.signoffs) &&
    Array.isArray(c.avoid) &&
    typeof c.builtFromCount === 'number' &&
    typeof c.avgSentenceWords === 'number'
    ? (c as StyleCard)
    : undefined;
}

/** Download everything the server holds for the account, as one JSON file. */
export async function exportAccount(): Promise<{ ok: true; json: string } | { ok: false; message: string }> {
  const r = await callApi('/account/export', {});
  if (!r.ok) return { ok: false, message: r.message };
  return { ok: true, json: JSON.stringify(r.value, null, 2) };
}

/** Delete the account on the server (Google access revoked, LinkedIn unlinked), then everything in this browser. */
export async function deleteAccount(): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!isAccountMode() || !isSignedIn())
    return { ok: false, message: 'You are not signed in to an Orbit account.' };
  const r = await callApi('/account/delete', { confirm: 'DELETE' });
  if (!r.ok) return { ok: false, message: r.message };
  await clearSession();
  await deleteAllData();
  return { ok: true };
}
