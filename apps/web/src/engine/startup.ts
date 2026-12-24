/**
 * What Orbit does by itself every time the app opens on a profile (the app shell mounts
 * components/MeetingNotesAutoSync.tsx once, which calls this): repairs to what older versions saved, expired research,
 * the notetaker and call-app imports, a LinkedIn sync left unfinished and today's share of enrichment.
 *
 * Every pass is quiet: a failure is recorded where Settings shows it, never raised here. The promise ends when the
 * last pass has, so the work an open costs can be measured (startupWork.test.ts keeps it within a budget: every page
 * load pays for whatever is added here).
 */
import type { User } from '@orbit/core';
import { idle } from '../lib/afterOpen';
import { fillWhyThemGaps, retireTwoProfileMerges } from './brief';
import { CALL_APPS, refreshCallApp } from './callNotes';
import { cleanUpGuesses } from './cleanup';
import { refitLongNotes } from './connectionNote';
import { expireBriefs } from './deepResearch';
import { runEnrichment } from './enrichment';
import { autoSyncFathom } from './fathom';
import { liveLinkedInAccount, resumeLinkedInConnect, syncLinkedInLive } from './linkedinLive';
import { autoSyncMeetingApps } from './meetingApps';
import { dropOldMergeRecords } from './mergeUndo';
import { repairHeadlineCompanies, settleSamePeople } from './people';
import { repairClaims } from './repair';

const quiet = (p: Promise<unknown>): Promise<void> =>
  p.then(
    () => undefined,
    () => undefined,
  );

/**
 * One pass after the other, each in an idle moment of its own. They used to start together, six at a time, on the page
 * the student had just opened, and each reads whole tables: nothing answered a press until all of them were through.
 */
async function inTurn(passes: (() => Promise<unknown>)[]): Promise<void> {
  for (const pass of passes) {
    await new Promise<void>((next) => idle(next));
    await quiet(pass());
  }
}

export function startupPasses(u: User): Promise<void> {
  // before setup ends too: what older versions said without evidence (alum labels, meetings from a mention) is
  // repaired; after setup, cleanUpGuesses runs it
  if (!u.onboardingCompletedAt) return quiet(repairClaims(u));
  return Promise.all([
    // a LinkedIn sign-in that was still finishing when the page closed: keep waiting for it in the background. It
    // waits on LinkedIn for minutes, so nothing waits on it
    quiet(resumeLinkedInConnect(u)),
    inTurn([
      // what is already in the lists follows today's rules at once, not only what is made from now on: no duplicate
      // question about two LinkedIn profiles, no draft with a blank to fill (fixed again below once lookups land)
      // and the questions Orbit now decides itself (the only one by that name) are merged, not asked
      () => retireTwoProfileMerges(u.id),
      () => settleSamePeople(u.id),
      () => fillWhyThemGaps(u),
      // a connection note Orbit wrote before its notes were held to 200 characters, never changed by the student, is
      // fitted
      () => refitLongNotes(u),
      // research briefs past their 90 days go, with the facts they wrote
      () => expireBriefs(u.id),
      // a merge can be undone for 30 days: what older ones kept for that goes
      () => dropOldMergeRecords(),
      // once: clear what older versions saved from guesses (chats from mail never answered, and so on)
      () => cleanUpGuesses(u),
      () => repairHeadlineCompanies(u.id),
    ]).then(() =>
      // from here on it is other people's servers that answer, so the waiting is shared
      Promise.all([
        quiet(autoSyncFathom(u)),
        quiet(autoSyncMeetingApps(u)),
        // Zoom and Google Meet as the server has them (connected on another device, or signed out by the app), so
        // the notes check knows which chats to watch; a no-op without an Orbit account
        ...CALL_APPS.map((app) => quiet(refreshCallApp(u, app))),
        inTurn([
          // a LinkedIn connected whose first sync never finished syncs now; then today's share of the enrichment
          // waterfall for people the student knows (engine/enrichment; a quiet no-op with nothing to look up with)
          () =>
            liveLinkedInAccount(u.id).then((row) =>
              row && row.status !== 'revoked' && row.externalAccountId && !row.lastSyncedAt
                ? syncLinkedInLive(u)
                : undefined,
            ),
          () => runEnrichment(u),
          // then drafts still waiting on a "Why them" line get one written from what Orbit now knows
          () => fillWhyThemGaps(u),
        ]),
      ]),
    ),
  ]).then(() => undefined);
}
