import { useEffect, useRef } from 'react';
import { autoSyncLinkedInActivity } from '../engine/linkedinActivity';
import { autoSyncLinkedInLive } from '../engine/linkedinLive';
import { readOwnProfile } from '../engine/selfProfile';
import { leaderKnown, someTabLeads } from '../engine/tabLeader';
import { useSession } from '../state/session';

/**
 * Re-syncs live LinkedIn when the app opens and the last sync is more than a day old (which reads the student's
 * LinkedIn messages and post engagement too), then carries on a message history read that was cut short. Replies
 * are read by the reply check (ReplyWatch), every few minutes. Keeps the photo queue going while the app is open
 * (engine/photoQueue: missing and expired LinkedIn photos, a few a minute) and the logo queue (engine/logoQueue:
 * company logos from LinkedIn). Mounted once in the app shell, next to
 * the outbox scheduler. Quiet: it never toasts, and a failure is recorded on the integration row, where Settings
 * and the chat show it.
 */
export function LinkedInAutoSync() {
  const { user } = useSession();
  const userRef = useRef(user);
  userRef.current = user;
  const userId = user?.id;
  useEffect(() => {
    const u = userRef.current;
    if (!userId || !u?.onboardingCompletedAt) return;
    // once per opening of Orbit, not once per tab: a tab opened beside the one that does the background work
    // (engine/tabLeader.ts) leaves these reads to it, so two tabs opened together never both read LinkedIn
    void (async () => {
      if (!(await leaderKnown()) && (await someTabLeads())) return;
      await autoSyncLinkedInLive(u).catch(() => undefined);
      // a LinkedIn message history read that was cut short carries on
      await autoSyncLinkedInActivity(u).catch(() => undefined);
      // the student's own profile, in full, so the chat knows them (every two weeks; one read)
      await readOwnProfile(u).catch(() => undefined);
    })();
    // photos and company logos from LinkedIn for the people and tiles without one: both start a few seconds in, so
    // their code is fetched after the page is up
    let stopped = false;
    const stops: (() => void)[] = [];
    const start = (load: Promise<(user: NonNullable<typeof u>) => () => void>) =>
      void load
        .then((begin) => {
          if (!stopped) stops.push(begin(u));
        })
        // offline, or a new version is out: the next opening starts it
        .catch(() => undefined);
    start(import('../engine/photoQueue').then((m) => m.startPhotoQueue));
    start(import('../engine/logoQueue').then((m) => m.startLogoQueue));
    return () => {
      stopped = true;
      for (const stop of stops) stop();
    };
  }, [userId]);
  return null;
}
