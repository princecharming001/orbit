/**
 * What is going on that a friend would mention: a limit reached, a connection that dropped, someone who accepted.
 * Read from the same places Settings and Drafts read it. A few of these are worth waking up for; the rest it brings
 * up when it is next pressed, one at a time and once each.
 */
import type { User } from '@orbit/core';
import { outboundIn } from '../../db/reads';
import { db } from '../../db/schema';
import { activityProblems } from '../../engine/activity';
import { linkedInPaused, readBudget } from '../../engine/enrichment/store';
import { dailyLinkedInCap, linkedInToday, studentZone } from '../../engine/linkedinPace';
import { dayOf } from '../../engine/orbiMind';
import { conversationHref } from '../ConversationPeek';
import { says } from './voice';

export interface Status {
  /** once for each time it happens */
  id: string;
  /** said one time ever, not once a day */
  once?: boolean;
  /** worth waking up for: something stops until the student does something, or it is time to stop */
  wakes: boolean;
  text: () => string;
  act?: { label: string; href: string; personId?: string };
}

const HOUR = 3_600_000;
/** Close enough to the limit that the ones left are worth choosing. */
const FEW = 3;

export async function readStatus(user: User, now = new Date()): Promise<Status[]> {
  const zone = studentZone(user);
  const today = dayOf(now);
  const [problems, cap, taken, budget, sent, notes, linkedIn] = await Promise.all([
    activityProblems(user, now).catch(() => []),
    dailyLinkedInCap(user.id),
    linkedInToday(user.id, zone, now),
    readBudget(user.id, now),
    outboundIn(user.id, 'sent'),
    import('../../engine/blankRequest').then((m) => m.noteLimitKnown(user.id, now)).catch(() => false),
    db.integrations.where('userId').equals(user.id).count(),
  ]);
  const out: Status[] = [];
  for (const p of problems) {
    const google = p.id === 'reauth-google';
    out.push({
      // the same day's trouble is said once
      id: `lost-${p.id}-${today}`,
      wakes: google || p.id === 'linkedin-signed-out',
      text: () => (google ? says('lostGmail') : says('lostOther', { what: p.text })),
      act: { label: 'Fix it', href: p.link },
    });
  }
  const left = cap - taken;
  if (left <= 0) out.push({ id: `limit-${today}`, wakes: true, text: () => says('limitHit') });
  // a low limit of their own is not "nearly out" from the first message on
  else if (left <= FEW && taken >= FEW)
    out.push({
      id: `few-${today}`,
      wakes: false,
      text: () => says(left === 1 ? 'limitOne' : 'limitClose', { n: left }),
    });
  if (linkedIn && linkedInPaused(budget, now))
    out.push({
      once: true,
      id: `paused-${budget.pausedUntil}`,
      wakes: false,
      text: () => says('linkedInPaused'),
    });
  if (notes)
    out.push({
      once: true,
      id: `notes-${now.getFullYear()}-${now.getMonth()}`,
      wakes: false,
      text: () => says('notesOut'),
    });
  const accepted = sent
    .filter(
      (o) =>
        o.acceptedAt &&
        now.getTime() - Date.parse(o.acceptedAt) < 48 * HOUR &&
        // written to since: there is nothing left to say
        !sent.some((x) => x.personId === o.personId && (x.sentAt ?? '') > o.acceptedAt!),
    )
    .sort((a, b) => b.acceptedAt!.localeCompare(a.acceptedAt!))[0];
  if (accepted) {
    const who = await db.people.get(accepted.personId);
    if (who && !who.hiddenAt)
      out.push({
        once: true,
        id: `accepted-${accepted.id}`,
        wakes: false,
        text: () => says('accepted', { who: who.firstName || who.displayName }),
        act: { label: 'Write to them', href: conversationHref(who.id), personId: who.id },
      });
  }
  return out;
}

/** "how many do I got left": what may still go out today. */
export async function leftToday(user: User, now = new Date()): Promise<number> {
  const [cap, taken] = await Promise.all([
    dailyLinkedInCap(user.id),
    linkedInToday(user.id, studentZone(user), now),
  ]);
  return Math.max(0, cap - taken);
}
