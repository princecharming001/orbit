/** The sums and words behind Settings, Admin: what each number is, how it moved, and what needs the owner. */
import type { AdminDay, AdminOverview } from '@orbit/core';

export const METRICS = [
  { id: 'usd', label: 'API spend' },
  { id: 'active', label: 'Active students' },
  { id: 'signups', label: 'Sign-ups' },
  { id: 'sent', label: 'Messages sent' },
  { id: 'asked', label: 'Chat questions' },
  { id: 'feedback', label: 'Feedback' },
] as const;
export type Metric = (typeof METRICS)[number]['id'];

export const usd = (n: number) =>
  n >= 1000 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`;
export const show = (m: Metric, n: number) => (m === 'usd' ? usd(n) : n.toLocaleString('en-US'));

/** "Dec 24": the days are the server's (UTC), so they are never moved into the browser's zone. */
export const dayWords = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

/** The last day is still going, and ends at midnight UTC: "Today", so an evening in California is not tomorrow. */
export const dayIn = (o: AdminOverview, day: string) =>
  day === o.daily.at(-1)!.day ? 'Today' : dayWords(day);

/** The page a note was left on, by its name: "/people/abc" is People, "/" is Chat. */
export function pageWords(page?: string): string | undefined {
  if (!page) return undefined;
  const first = page.replace(/^\/+/, '').split(/[/?#]/)[0]!.replace(/-/g, ' ');
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : 'Chat';
}

export const period = (o: AdminOverview): AdminDay[] => o.daily.slice(-o.days);

/** A number for the period, and for the one before. Students active on two days are one student. */
export function totals(o: AdminOverview, m: Metric): { now: number; before: number } {
  if (m === 'active') return o.active;
  const sum = (days: AdminDay[]) => days.reduce((n, d) => n + d[m], 0);
  return { now: sum(period(o)), before: sum(o.daily.slice(0, -o.days)) };
}

/** "+24%" against the period before; nothing to say when there was nothing then, or nothing moved. */
export function moved({ now, before }: { now: number; before: number }): string | undefined {
  if (!before) return undefined;
  const pct = Math.round((now / before - 1) * 100);
  return pct ? `${pct > 0 ? '+' : '−'}${Math.abs(pct).toLocaleString('en-US')}%` : undefined;
}

/** What the month comes to if the rest of it goes like its days so far. */
export function onPace(monthUsd: number, today: string): number {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  return (monthUsd / d) * new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The task a paid call was for, in plain words. Anything new keeps its own name until it is given one. */
const TASKS: [RegExp, string][] = [
  [/^chat/, 'Chat'],
  [/^comment/, 'Comments'],
  [/^(compose|outreach|voice|reply)/, 'Drafts'],
  [/^(dossier|research|investigate|contents)/, 'Research'],
  [/^(search|sourcing|fit|find)/, 'Finding people'],
  [/^role/, 'Roles'],
  [/^(classify|reading|memory|rapport)/, 'Reading messages'],
];
export function taskOf(operation: string): string {
  const known = TASKS.find(([re]) => re.test(operation))?.[1];
  if (known) return known;
  const words = operation.replace(/[_:.]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface Bar {
  key: string;
  label: string;
  value: number;
}

export function spendByTask(o: AdminOverview, day?: string): Bar[] {
  const by = new Map<string, number>();
  for (const s of o.spend)
    if (!day || s.day === day) by.set(taskOf(s.operation), (by.get(taskOf(s.operation)) ?? 0) + s.usd);
  return [...by].map(([label, value]) => ({ key: label, label, value })).sort((a, b) => b.value - a.value);
}

/** How far students get. Each step is out of everyone who signed up. */
export const funnelBars = ({ funnel: f }: AdminOverview): Bar[] => [
  { key: 'signedUp', label: 'Signed up', value: f.signedUp },
  { key: 'connected', label: 'Connected an account', value: f.connected },
  { key: 'sent', label: 'Sent a message', value: f.sent },
  { key: 'replied', label: 'Got a reply', value: f.replied },
  { key: 'paying', label: 'Paying', value: f.paying },
];

/** Round steps up the side of the chart: 0, half and the top. */
export function topOf(max: number, whole: boolean): number {
  if (max <= 0) return whole ? 2 : 1;
  const unit = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 4, 5, 10].map((k) => k * unit).find((t) => t >= max) ?? max;
  return whole ? Math.max(2, top) : top;
}

export type Need =
  | { id: 'stop'; name: string; text: string }
  | { id: 'feedback'; text: string }
  | { id: 'jobs'; text: string }
  | { id: 'reconnect'; text: string }
  | { id: 'spend'; text: string; day: string };

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** a few failures a day retry and pass by themselves */
const FAILED_JOBS = 5;
/** a day is worth a look at twice the usual, once it is real money */
const SPIKE = 2;
const SPIKE_USD = 2;

/** What needs the owner now, most urgent first. Empty when nothing does. */
export function needs(
  o: AdminOverview,
  stops: { name: string; label: string; on: boolean; held: number }[],
): Need[] {
  const out: Need[] = [];
  for (const s of stops)
    if (!s.on)
      out.push({
        id: 'stop',
        name: s.name,
        text: `${s.label} is off${s.held ? `, ${plural(s.held, 'message')} waiting` : ''}`,
      });
  const failed = o.jobs.failing.reduce((n, j) => n + j.errors, 0);
  if (failed >= FAILED_JOBS)
    out.push({ id: 'jobs', text: `${plural(failed, 'background job')} failed in the last day` });
  if (o.reconnect.length)
    out.push({
      id: 'reconnect',
      text: `${plural(o.reconnect.length, 'account')} stopped working and ${o.reconnect.length === 1 ? 'needs' : 'need'} connecting again`,
    });
  if (o.openFeedback)
    out.push({ id: 'feedback', text: `${plural(o.openFeedback, 'note')} from students to read` });
  // the last full day against the days before it that cost anything
  const days = o.daily.slice(0, -1);
  const last = days.at(-1);
  const past = days.slice(-15, -1).filter((d) => d.usd > 0);
  const usual = past.length ? past.reduce((n, d) => n + d.usd, 0) / past.length : 0;
  if (last && past.length >= 3 && last.usd >= SPIKE_USD && last.usd >= usual * SPIKE)
    out.push({
      id: 'spend',
      day: last.day,
      text: `${dayWords(last.day)} cost ${usd(last.usd)}, against ${usd(usual)} on a usual day`,
    });
  return out;
}
