/**
 * Send to many's one click on LinkedIn, in the app (core safety/linkedinPace.ts holds the rules): the plan the pop-up
 * shows, worked out around what already went or is planned today; the approvals the click makes, each for its own time,
 * through the same approval as a single send; where the messages stand afterwards; and the words for the pop-up and the
 * progress line. An account's messages wait on the server, so the student can close the tab; elsewhere they wait in
 * this browser's outbox (send.ts).
 */
import type { OutboundMessage, PacedSend, PaceTaken, Person, User } from '@orbit/core';
import { addDaysKey, LINKEDIN_PACE, paceDay, planLinkedInPace, SEND_CAPS, zonedParts } from '@orbit/core';
import { outboundIn, sentAround } from '../db/reads';
import { db } from '../db/schema';
import type { BatchOutcome } from './batch';
import { companyKey, seeded } from './batchTime';
import { messageableAmong } from './linkedinReach';
import { approveAndSend, connectionNoteFor } from './send';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** The zone the student's daytime and day are read in: theirs, as the server reads it. */
export function studentZone(user: Pick<User, 'timezone'>): string {
  return user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
}

/** The student's LinkedIn day: their own limit, never above the cap table's. */
export async function dailyLinkedInCap(userId: string): Promise<number> {
  const settings = await db.settings.get(userId);
  return Math.min(settings?.dailySendCapLinkedin ?? SEND_CAPS.linkedinPerDay, SEND_CAPS.linkedinPerDay);
}

/**
 * LinkedIn sends the plan counts: the ones that went today, and the ones waiting for a time (an earlier click still
 * going, a tap's few seconds), each a connection request when the person is not a connection.
 */
export async function linkedInTaken(
  userId: string,
  zone: string,
  now: Date,
  except: Set<string> = new Set(),
): Promise<PaceTaken[]> {
  const today = paceDay(now, zone);
  const [sent, planned] = await Promise.all([
    sentAround(userId, now, now),
    outboundIn(userId, 'queued', 'approved', 'sending'),
  ]);
  const rows = [...sent.filter((o) => o.status === 'sent'), ...planned].filter(
    (o) =>
      !except.has(o.id) &&
      o.channel === 'linkedin' &&
      ((o.status === 'sent' && !!o.sentAt && paceDay(new Date(o.sentAt), zone) === today) ||
        (['queued', 'approved', 'sending'].includes(o.status) &&
          !!o.sendAt &&
          Date.parse(o.sendAt) >= now.getTime() - 6 * HOUR)),
  );
  const people = new Map(
    (await db.people.bulkGet([...new Set(rows.map((o) => o.personId))]))
      .filter((p): p is Person => !!p)
      .map((p) => [p.id, p]),
  );
  // a message to someone the student can write to (a connection, or an open conversation) is no request
  const messageable = await messageableAmong([...people.values()]);
  return rows.map((o) => ({
    at: new Date(o.status === 'sent' ? o.sentAt! : o.status === 'sending' ? now : o.sendAt!),
    invite: !messageable.has(o.personId),
  }));
}

/** How many of today's LinkedIn messages are used: sent, or going out today. Ones planned for another day are not. */
export async function linkedInToday(userId: string, zone: string, now: Date): Promise<number> {
  const today = paceDay(now, zone);
  return (await linkedInTaken(userId, zone, now)).filter((t) => paceDay(t.at, zone) === today).length;
}

export interface PacedPlanItem extends PacedSend {
  personId: string;
}

/**
 * The paced plan for these LinkedIn drafts from `now`. Seeded by the hour, so the plan the pop-up shows is the plan the
 * click approves a moment later (only moved by the time the student took to read it).
 */
export async function planLinkedInFor(
  user: Pick<User, 'id' | 'timezone'>,
  drafts: OutboundMessage[],
  now = new Date(),
): Promise<PacedPlanItem[]> {
  if (!drafts.length) return [];
  const zone = studentZone(user);
  const people = new Map(
    (await db.people.bulkGet(drafts.map((d) => d.personId)))
      .filter((p): p is Person => !!p)
      .map((p) => [p.id, p]),
  );
  const items = [];
  for (const d of drafts) {
    const p = people.get(d.personId);
    items.push({
      id: d.id,
      invite: p ? await connectionNoteFor(d, p) : false,
      company: companyKey(p?.currentOrganizationRaw),
    });
  }
  const plan = planLinkedInPace({
    items,
    now,
    zone,
    cap: await dailyLinkedInCap(user.id),
    taken: await linkedInTaken(user.id, zone, now, new Set(drafts.map((d) => d.id))),
    random: seeded(drafts.length * 173 + Math.floor(now.getTime() / HOUR)),
  });
  const byId = new Map(drafts.map((d) => [d.id, d]));
  return plan.map((p) => ({ ...p, personId: byId.get(p.id)!.personId }));
}

/**
 * The one click: each message approved as written for its time, the student's own approval with the time of the click.
 * The first, due now, goes at once. One that cannot go stays a draft with the reason; the rest still go.
 */
export async function paceLinkedIn(
  user: User,
  batchId: string | undefined,
  plan: PacedPlanItem[],
  clickedAt = new Date(),
): Promise<BatchOutcome[]> {
  const out: BatchOutcome[] = [];
  for (const p of [...plan].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const msg = await db.outbound.get(p.id);
    if (!msg) {
      out.push({ draftId: p.id, ok: false, error: 'That draft is gone.' });
      continue;
    }
    const r = await approveAndSend(user, msg.id, msg.bodyFinal ?? msg.bodyDraft, undefined, new Date(), {
      scheduleAt: p.at,
      paced: { clickedAt },
    });
    if (r.ok && r.status !== 'handed_off')
      out.push({
        draftId: p.id,
        ok: true,
        at: r.status === 'sent' ? new Date().toISOString() : r.sendAt,
      });
    else if (r.ok) out.push({ draftId: p.id, ok: false, error: 'It went another way. Check Drafts.' });
    else out.push({ draftId: p.id, ok: false, error: r.error });
  }
  if (batchId) {
    const b = await db.batches.get(batchId);
    if (b)
      await db.batches.update(batchId, {
        pacedIds: [...new Set([...(b.pacedIds ?? []), ...out.filter((o) => o.ok).map((o) => o.draftId)])],
        pacedAt: clickedAt.toISOString(),
        draftIds: [...new Set([...b.draftIds, ...plan.map((p) => p.id)])],
      });
  }
  return out;
}

export interface PacedProgress {
  total: number;
  sent: number;
  /** approved and waiting for their time, or going now */
  waiting: number;
  /** held back at their time (a reply, a cancel), or failed */
  stopped: number;
  nextAt?: string;
}

/** Where the paced messages stand now. */
export async function pacedProgress(ids: string[]): Promise<PacedProgress> {
  const rows = (await db.outbound.bulkGet(ids)).filter((o): o is OutboundMessage => !!o);
  const out: PacedProgress = { total: rows.length, sent: 0, waiting: 0, stopped: 0 };
  for (const o of rows) {
    if (o.status === 'sent') out.sent++;
    else if (['queued', 'approved', 'sending'].includes(o.status) && o.sendAt) {
      out.waiting++;
      if (!out.nextAt || o.sendAt < out.nextAt) out.nextAt = o.sendAt;
    } else out.stopped++;
  }
  return out;
}

// ---- words ------------------------------------------------------------------------------------------------------

/** "9:04 am" in the student's zone. */
export function timeIn(d: Date, zone: string, locale = 'en-US'): string {
  return d
    .toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone: zone })
    .replace(/\s?([AP])M$/i, (_, x: string) => ` ${x.toLowerCase()}m`);
}

/** "1 minute", "25 minutes", "2 hours". */
export function aboutTime(ms: number): string {
  const m = Math.max(1, Math.round(ms / MIN));
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'}`;
  const h = Math.max(1, Math.round(m / 60));
  return `${h} ${h === 1 ? 'hour' : 'hours'}`;
}

function weekday(key: string, locale: string): string {
  return new Date(`${key}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'long', timeZone: 'UTC' });
}

/** A day of the plan, for the pop-up's timeline. */
export interface PaceDayRow {
  key: string;
  /** "Today", "Tomorrow", "Thursday" */
  label: string;
  count: number;
  /** "10:00 am to 10:24 am" */
  range: string;
}

/**
 * The pop-up's words for a plan (pure): the title, the calm lines (why one at a time, when the first and the last go,
 * what rolls to the next morning, the connection requests, where they wait), and the days for the timeline.
 */
export function paceWords(
  plan: { at: Date; invite?: boolean }[],
  opts: { now: Date; zone: string; server: boolean; locale?: string },
): { title: string; lines: string[]; days: PaceDayRow[] } {
  const { now, zone } = opts;
  const locale = opts.locale ?? 'en-US';
  const sorted = [...plan].sort((a, b) => a.at.getTime() - b.at.getTime());
  const n = sorted.length;
  const title = `Sending ${n} LinkedIn ${n === 1 ? 'message' : 'messages'}`;
  if (!n) return { title, lines: [], days: [] };
  const today = paceDay(now, zone);
  const tomorrow = addDaysKey(today, 1);
  const byDay = new Map<string, Date[]>();
  for (const p of sorted) {
    const k = paceDay(p.at, zone);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k)!.push(p.at);
  }
  const days = [...byDay.entries()].map(([key, ts]) => ({ key, ts }));
  const time = (d: Date) => timeIn(d, zone, locale);
  const dayName = (key: string) =>
    key === today
      ? 'today'
      : key === tomorrow
        ? 'tomorrow'
        : Date.parse(`${key}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`) <= 6 * 86_400_000
          ? `on ${weekday(key, locale)}`
          : `on ${new Date(`${key}T12:00:00Z`).toLocaleDateString(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
  const at = (d: Date) => {
    const key = paceDay(d, zone);
    return key === today ? `at ${time(d)}` : `${dayName(key)} at ${time(d)}`;
  };

  const lines: string[] = [
    n === 1
      ? 'Orbit sends it from your LinkedIn, the way you would.'
      : 'Orbit sends them one at a time, a minute or two apart, so they read like you wrote each one. Sending them all at once can look automated to LinkedIn.',
  ];
  const first = sorted[0]!.at;
  const last = sorted[n - 1]!.at;
  const firstNow = first.getTime() - now.getTime() < MIN;
  const firstDay = days[0]!;
  const nowHour = zonedParts(now, zone).hour;
  const inDay = nowHour >= LINKEDIN_PACE.day.start.hour && nowHour < LINKEDIN_PACE.day.end.hour;
  // when the first goes, and why it is not now when it is not
  let firstLine: string;
  if (firstNow) firstLine = 'The first goes now';
  else if (!inDay && firstDay.key === today) firstLine = `The first goes ${at(first)}, when your day starts`;
  else if (!inDay) firstLine = `It is evening where you are, so the first goes ${at(first)}`;
  else if (firstDay.key !== today)
    firstLine = `Today's LinkedIn limit is used up, so the first goes ${at(first)}`;
  else firstLine = `The first goes ${at(first)}, after the ones already on their way`;
  if (n === 1) lines.push(`${firstLine.replace(/^The first goes/, 'It goes')}.`);
  else if (days.length === 1)
    lines.push(
      firstNow
        ? `${firstLine}; the last about ${aboutTime(last.getTime() - now.getTime())} from now.`
        : `${firstLine}; the last ${at(last).replace(/^tomorrow at /, 'at ')}.`,
    );
  else {
    const lastOfFirst = firstDay.ts[firstDay.ts.length - 1]!;
    lines.push(
      firstNow && firstDay.ts.length > 1 && firstDay.key === today
        ? `${firstLine}; today's last about ${aboutTime(lastOfFirst.getTime() - now.getTime())} from now.`
        : `${firstLine}.`,
    );
    const parts = days.map(
      (d, i) =>
        `${d.ts.length}${i === 0 ? ' go' : ''} ${d.key === today ? 'today' : `${dayName(d.key)} morning`}`,
    );
    lines.push(`${parts.join(', ')}, to stay inside LinkedIn's daily limit.`);
  }
  const invites = sorted.filter((p) => p.invite).length;
  if (invites)
    lines.push(
      invites === n
        ? `${n === 1 ? 'It goes as a connection request' : 'They go as connection requests'} with your note, since you are not connected yet. LinkedIn allows fewer of those, so at most ${LINKEDIN_PACE.invitesPerDay} go a day.`
        : `${invites === 1 ? 'One goes as a connection request' : `${invites} go as connection requests`} with your note, at most ${LINKEDIN_PACE.invitesPerDay} a day.`,
    );
  lines.push(
    opts.server
      ? `You can close this tab. ${n === 1 ? 'It waits' : 'They wait'} under Drafts, Scheduled, where you can cancel any of them.`
      : `Orbit sends ${n === 1 ? 'it' : 'them'} from this browser, so keep a tab open until ${n === 1 ? 'it goes' : 'they go'}. ${n === 1 ? 'It waits' : 'They wait'} under Drafts, Scheduled.`,
  );
  return {
    title,
    lines,
    days: days.map((d) => ({
      key: d.key,
      label:
        d.key === today
          ? 'Today'
          : d.key === tomorrow
            ? 'Tomorrow'
            : weekday(d.key, locale).replace(/^./, (c) => c.toUpperCase()),
      count: d.ts.length,
      range: d.ts.length > 1 ? `${time(d.ts[0]!)} to ${time(d.ts[d.ts.length - 1]!)}` : time(d.ts[0]!),
    })),
  };
}

/** When the next one goes, in a few words: "in about 1 minute", "at 3:05 pm", "tomorrow at 9:04 am". */
export function nextWords(at: Date, now: Date, zone: string, locale = 'en-US'): string {
  const ms = at.getTime() - now.getTime();
  if (ms < 55 * MIN) return `in about ${aboutTime(Math.max(ms, MIN))}`;
  const key = paceDay(at, zone);
  const today = paceDay(now, zone);
  if (key === today) return `at ${timeIn(at, zone, locale)}`;
  if (key === addDaysKey(today, 1)) return `tomorrow at ${timeIn(at, zone, locale)}`;
  return `on ${weekday(key, locale)} at ${timeIn(at, zone, locale)}`;
}

/** The progress line under the page: "3 of 12 sent. Next in about 1 minute." */
export function progressWords(p: PacedProgress, now: Date, zone: string, locale = 'en-US'): string {
  if (!p.total) return '';
  if (!p.waiting && !p.stopped) return p.total === 1 ? 'Sent.' : `All ${p.total} sent.`;
  const parts = [`${p.sent} of ${p.total} sent.`];
  if (p.waiting && p.nextAt) parts.push(`Next ${nextWords(new Date(p.nextAt), now, zone, locale)}.`);
  if (p.stopped) parts.push(`${p.stopped} ${p.stopped === 1 ? 'was' : 'were'} held back.`);
  return parts.join(' ');
}
