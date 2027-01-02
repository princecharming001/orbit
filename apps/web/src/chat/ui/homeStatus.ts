import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { pendingSuggestions, sentAround } from '../../db/reads';
import { peopleNow } from '../../db/rows';
import { db } from '../../db/schema';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { startWithText } from '../../engine/firstStep';
import { broughtByExtension } from '../../engine/linkedinExtension';
import { firstsThisWeek } from '../../engine/today';
import { readWaiting, waitingCount } from '../../engine/waiting';
import { googleClientId } from '../../integrations/google';
import { isServerUser } from '../../integrations/orbitApi';
import { useSession } from '../../state/session';
import { useThreadPart } from './threadStore';

/**
 * What the home page needs to know about the account to go gentle: is anyone in it yet, and how many people are
 * waiting on a message. Read from the local database, cached per student so coming back to the home does not flash,
 * and refreshed on mount and whenever a turn ends (a turn can import people or write drafts).
 */
export interface HomeStatus {
  /** false until the first read of this student's data finished */
  ready: boolean;
  /** nobody in the account yet */
  empty: boolean;
  /** how many items wait on the student: the Drafts badge's number (engine/waiting.ts `count`) */
  waiting: number;
  /** the first message waiting to be written to, as one line: "Start with Chloe Muller, University Recruiter at Google." */
  first?: string;
  /** LinkedIn is in (an export uploaded, or connected live) */
  linkedin: boolean;
  /** Gmail (Google) is connected */
  gmail: boolean;
  /** Google sign-in is set up in this copy of Orbit, so Gmail can be connected at all */
  gmailAvailable?: boolean;
  /** the sample student: nothing to connect */
  demo: boolean;
}

/** Before the first read, and when the database is not there: nothing to nag about. */
const QUIET: Omit<HomeStatus, 'ready'> = {
  empty: false,
  waiting: 0,
  linkedin: true,
  gmail: true,
  gmailAvailable: true,
  demo: false,
};

const cache = new Map<string, HomeStatus>();

/** tests only */
export function resetHomeStatusCache(): void {
  cache.clear();
}

export async function readHomeStatus(userId: string, now: Date = new Date()): Promise<HomeStatus> {
  const [people, waiting, integrations] = await Promise.all([
    peopleNow(userId).then(({ list }) => list.some((p) => p.isHuman && !p.hiddenAt)),
    // the one definition of what is waiting (engine/waiting.ts): the Drafts badge counts the same messages
    readWaiting(userId, now),
    db.integrations.where('userId').equals(userId).toArray(),
  ]);
  // the first message Orbit picked by rules (engine/firstStep.ts), named on the home when it is the one thing waiting
  const card = (await pendingSuggestions(userId)).find(
    (s) => s.kind === 'new_outreach' && !!s.signals.firstStep && !!s.personId,
  );
  const who = card ? await db.people.get(card.personId!) : undefined;
  const sentFirsts = who
    ? firstsThisWeek(await sentAround(userId, new Date(now.getTime() - 7 * 86_400_000)), now)
    : [];
  // "connected" the way the snapshot's Setup line counts it
  const status: HomeStatus = {
    ready: true,
    empty: !people,
    waiting: waiting.count,
    ...(who ? { first: startWithText(who, sentFirsts.length > 0) } : {}),
    linkedin: integrations.some(
      (i) =>
        i.provider === 'linkedin_csv' ||
        broughtByExtension(i) ||
        (i.provider === 'linkedin_live' && i.status !== 'revoked' && !!i.externalAccountId),
    ),
    // an Orbit account connected Google at sign-in: the server reads the mail
    gmail:
      isServerUser(userId) || integrations.some((i) => i.provider === 'google' && i.status !== 'revoked'),
    gmailAvailable: !!googleClientId() || isServerUser(userId),
    demo: userId === DEMO_USER_ID || integrations.some((i) => i.provider === 'demo'),
  };
  cache.set(userId, status);
  return status;
}

/**
 * The one line under the greeting: who a new student's first message is to, when that is the one thing waiting. How
 * many are waiting is the Drafts badge's to say, not the home's.
 */
export function homeStatusLine(status: HomeStatus): string | undefined {
  return status.ready && !status.empty && status.waiting === 1 ? status.first : undefined;
}

export function useHomeStatus(): HomeStatus {
  const { userId } = useSession();
  const thread = useThreadPart((t) => ({ running: t.running, historyVersion: t.historyVersion }));
  const [status, setStatus] = useState<HomeStatus>(
    () => (userId ? cache.get(userId) : undefined) ?? { ready: false, ...QUIET },
  );
  // the Drafts badge's own number, live: today's cards are built after the home opens, and the line under the greeting
  // has to follow the badge, never stay on what the first read saw (audit V-3)
  const waitingNow = useLiveQuery(async () => (userId ? waitingCount(userId) : 0), [userId]);
  // whether anybody is in yet, live: a new student's people arrive after the home is already open
  const somebody = useLiveQuery(
    async () =>
      !!userId &&
      !!(await db.people
        .where('userId')
        .equals(userId)
        .filter((p) => p.isHuman && !p.hiddenAt)
        .first()),
    [userId],
  );
  // on mount, each time a turn ends or the history changes, whenever the number that is waiting changes, and when the
  // first person comes in
  useEffect(() => {
    if (!userId || thread.running) return;
    let live = true;
    readHomeStatus(userId)
      .then((s) => live && setStatus(s))
      .catch(() => {
        // the database is not there (private window, tests): the full chip set and no status line
        if (live) setStatus({ ready: true, ...QUIET });
      });
    return () => {
      live = false;
    };
  }, [userId, thread.running, thread.historyVersion, waitingNow, somebody]);
  return status;
}
