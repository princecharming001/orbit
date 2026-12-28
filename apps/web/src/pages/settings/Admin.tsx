/**
 * Settings, Admin (the owner's account only): how Orbit is doing and what needs doing. Three tabs, kept in the
 * address: Overview (what needs the owner, six numbers, and the one pressed drawn day by day with what is behind it),
 * Feedback (the "/fb" notes, ticked off as they are dealt with) and Controls (Launch.tsx: the stop buttons, the
 * features and the speed of this browser). The server answers nobody else (POST /admin/overview is a 404).
 */
import type { AdminOverview, AdminStudent, AppFeedbackRow } from '@orbit/core';
import { X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { TheirShots } from '../../components/feedback/Shots';
import { ago } from '../../components/friends/GroupForum';
import { StateLabel, TextAction } from '../../components/settings/Connector';
import { Segmented, SettingsHeader } from '../../components/settings/kit';
import { accountUser, callApi } from '../../integrations/orbitApi';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { cx, Skeleton, useToast } from '../../ui';
import {
  type Bar,
  dayIn,
  dayWords,
  funnelBars,
  METRICS,
  type Metric,
  moved,
  type Need,
  needs,
  onPace,
  pageWords,
  period,
  show,
  spendByTask,
  topOf,
  totals,
  usd,
} from './adminData';
import { ControlRows, STOPS } from './Launch';

type Days = 7 | 30 | 90;
type Tab = 'overview' | 'feedback' | 'controls';
/** the numbers are asked for again this often while the page is looked at */
const REFRESH_MS = 60_000;

export function AdminSection() {
  const [params, setParams] = useSearchParams();
  const at = params.get('tab');
  const tab: Tab = at === 'feedback' || at === 'controls' ? at : 'overview';
  const go = (t: Tab) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  const [days, setDays] = useState<Days>(30);
  const [others, setOthers] = useState(false);
  const { data, error, reload } = useOverview(days, others);
  return (
    <div className="pb-10" data-testid="settings-admin">
      <SettingsHeader
        title="Admin"
        aside={
          tab === 'overview' && (
            <div className="flex flex-wrap gap-2">
              <Segmented
                label="Whose use"
                value={others ? 'others' : 'all'}
                onChange={(v) => setOthers(v === 'others')}
                options={[
                  { value: 'all', label: 'Everyone', testId: 'admin-who-all' },
                  { value: 'others', label: 'Without me', testId: 'admin-who-others' },
                ]}
              />
              <Segmented
                label="Period"
                value={String(days)}
                onChange={(v) => setDays(Number(v) as Days)}
                options={['7', '30', '90'].map((d) => ({
                  value: d,
                  label: `${d} days`,
                  testId: `admin-days-${d}`,
                }))}
              />
            </div>
          )
        }
      />
      <div className="-mt-3 mb-7 flex gap-6 border-b border-line-2" role="tablist" aria-label="Admin">
        {(
          [
            ['overview', 'Overview'],
            ['feedback', 'Feedback'],
            ['controls', 'Controls'],
          ] as const
        ).map(([t, label]) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => go(t)}
            className={cx(
              '-mb-px border-b-2 pb-2.5 text-[14px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25',
              tab === t ? 'border-ink font-medium text-ink' : 'border-transparent text-ink-3 hover:text-ink',
            )}
            data-testid={`admin-tab-${t}`}
          >
            {label}
            {t === 'feedback' && !!data?.openFeedback && (
              <span className="ml-1.5 tabular-nums text-ink-3">{data.openFeedback}</span>
            )}
          </button>
        ))}
      </div>
      {tab === 'controls' ? (
        <ControlRows />
      ) : tab === 'feedback' ? (
        <Feedback onChange={reload} />
      ) : data ? (
        <Overview data={data} go={go} />
      ) : error ? (
        <p className="text-[13.5px] text-ink-3" role="alert">
          {error} <TextAction onClick={() => void reload()}>Try again</TextAction>
        </p>
      ) : (
        <div className="space-y-6" data-testid="admin-loading">
          <Skeleton className="h-40 w-full rounded" />
          <Skeleton className="h-52 w-full rounded" />
        </div>
      )}
    </div>
  );
}

function useOverview(days: Days, others: boolean) {
  // names and emails of students: kept for this visit only, never written to the browser's storage
  const [data, setData, , forget] = useLastAnswer<AdminOverview>(
    `admin:${accountUser()?.id ?? ''}:${days}:${others ? 'others' : 'all'}`,
    { visitOnly: true, within: 'admin' },
  );
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState(0);
  const reload = useCallback(() => setAsked((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    void callApi('/admin/overview', { days, ...(others ? { others } : {}) }).then((r) => {
      if (!live) return;
      if (r.ok) setData(r.value);
      // no longer the owner's to see
      else if (r.status === 404 || r.status === 403) forget();
      setError(r.ok ? undefined : r.message);
    });
    return () => {
      live = false;
    };
  }, [days, others, asked, setData, forget]);
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && reload();
    const t = setInterval(again, REFRESH_MS);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', again);
    };
  }, [reload]);
  return { data, error, reload };
}

function Overview({ data, go }: { data: AdminOverview; go: (t: Tab) => void }) {
  const [metric, setMetric] = useState<Metric>('usd');
  const [day, setDay] = useState<string>();
  const [open, setOpen] = useState<Need['id']>();
  const [stops, setStops] = useState<{ name: string; label: string; on: boolean; held: number }[]>([]);
  useEffect(() => {
    let live = true;
    void callApi('/admin/switches', {}).then((r) => {
      if (live && r.ok)
        setStops(
          r.value.switches.flatMap((s) => (STOPS[s.name] ? [{ ...s, label: STOPS[s.name]!.name }] : [])),
        );
    });
    return () => {
      live = false;
    };
  }, [data]);
  const todo = needs(data, stops);
  const shown = period(data);
  // a day picked in a longer period is not in a shorter one
  const picked = shown.some((d) => d.day === day) ? day : undefined;
  const pick = (m: Metric) => {
    setMetric(m);
    setDay(undefined);
  };
  const act = (n: Need) => {
    if (n.id === 'stop') go('controls');
    else if (n.id === 'feedback') go('feedback');
    else if (n.id === 'spend') {
      setMetric('usd');
      setDay(n.day);
    } else setOpen((o) => (o === n.id ? undefined : n.id));
  };
  return (
    <div className="space-y-8">
      {todo.length > 0 && (
        <ul className="-mt-7 divide-y divide-line-2 border-b border-line-2" data-testid="admin-needs">
          {todo.map((n) => (
            <li key={n.id === 'stop' ? n.name : n.id} className="py-1.5" data-testid={`admin-need-${n.id}`}>
              <div className="flex items-center justify-between gap-4">
                <span className="flex min-w-0 items-center gap-2.5 text-[13.5px] text-ink">
                  <span
                    className={cx(
                      'h-1.5 w-1.5 shrink-0 rounded-full',
                      n.id === 'stop' || n.id === 'jobs' ? 'bg-bad' : 'bg-warn',
                    )}
                    aria-hidden
                  />
                  {n.text}
                </span>
                <TextAction onClick={() => act(n)}>
                  {n.id === 'feedback' ? 'Read' : n.id === 'stop' ? 'Open' : open === n.id ? 'Close' : 'See'}
                </TextAction>
              </div>
              {open === n.id && <Behind need={n.id} data={data} />}
            </li>
          ))}
        </ul>
      )}

      <div>
        <div className="grid grid-cols-2 gap-x-6 @lg:grid-cols-3" role="group" aria-label="Numbers">
          {METRICS.map(({ id, label }) => {
            const t = totals(data, id);
            const on = id === metric;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                onClick={() => pick(id)}
                className={cx(
                  'group border-t-2 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25',
                  on ? 'border-accent' : 'border-line-2 hover:border-ink-3',
                )}
                data-testid={`admin-metric-${id}`}
              >
                <span
                  className={cx('block text-[13px]', on ? 'text-ink' : 'text-ink-3 group-hover:text-ink')}
                >
                  {label}
                </span>
                <span className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-[24px] font-semibold tracking-[-0.02em] tabular-nums text-ink">
                    {show(id, t.now)}
                  </span>
                  <span
                    className="text-[13px] tabular-nums text-ink-3"
                    title={`${show(id, t.before)} before that`}
                  >
                    {moved(t)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <DayChart data={data} metric={metric} picked={picked} onPick={setDay} />
      </div>

      <section data-testid="admin-behind">
        {picked && (
          <div className="mb-3 flex items-center gap-2 text-[14px] font-medium text-ink">
            {dayIn(data, picked)}
            <button
              type="button"
              onClick={() => setDay(undefined)}
              className="rounded p-0.5 text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
              aria-label="Show every day"
              data-testid="admin-day-clear"
            >
              <X size={14} aria-hidden />
            </button>
          </div>
        )}
        <Detail data={data} metric={metric} day={picked} go={go} />
      </section>
    </div>
  );
}

/** What is behind a line that needs the owner. */
function Behind({ need, data }: { need: Need['id']; data: AdminOverview }) {
  const rows: { key: string; name: ReactNode; side: ReactNode }[] =
    need === 'jobs'
      ? data.jobs.failing.map((j) => ({
          key: j.kind,
          name: (
            <>
              {j.kind} <span className="text-ink-3">{j.last}</span>
            </>
          ),
          side: j.errors,
        }))
      : data.reconnect.map((r) => ({
          key: `${r.email}:${r.provider}`,
          name: (
            <>
              {r.name} <span className="text-ink-3">{r.provider}</span>
            </>
          ),
          side: <EmailLink email={r.email} />,
        }));
  return (
    <ul className="space-y-1 pb-2 pl-4 text-[13px] text-ink">
      {rows.map((r) => (
        <li key={r.key} className="flex justify-between gap-4">
          <span className="min-w-0 truncate">{r.name}</span>
          <span className="shrink-0 tabular-nums">{r.side}</span>
        </li>
      ))}
    </ul>
  );
}

const EmailLink = ({ email }: { email: string }) => (
  <a href={`mailto:${email}`} className="text-ink underline-offset-4 hover:underline">
    Email
  </a>
);

/**
 * One number, a bar a day. Each day is a button as tall as the chart, so a short bar is as easy to point at as a tall
 * one: pointing or tabbing to it says its number, pressing it shows what was behind that day.
 */
function DayChart({
  data,
  metric,
  picked,
  onPick,
}: {
  data: AdminOverview;
  metric: Metric;
  picked?: string;
  onPick: (day?: string) => void;
}) {
  const days = period(data);
  const [over, setOver] = useState<number>();
  const top = topOf(Math.max(...days.map((d) => d[metric])), metric !== 'usd');
  const at = over !== undefined ? days[over] : undefined;
  const label = METRICS.find((m) => m.id === metric)!.label;
  const tick = (n: number) =>
    metric === 'usd' && top < 4 ? `$${n.toFixed(2)}` : metric === 'usd' ? `$${n}` : n;
  return (
    <figure className="mt-5" data-testid="admin-chart">
      <figcaption className="sr-only">{label} by day</figcaption>
      <div className="flex gap-3">
        <div className="relative h-44 min-w-0 flex-1" onPointerLeave={() => setOver(undefined)}>
          {[0, 0.5, 1].map((g) => (
            <span
              key={g}
              className={cx('absolute inset-x-0 h-px', g ? 'bg-line-2' : 'bg-line')}
              style={{ bottom: `${g * 100}%` }}
              aria-hidden
            />
          ))}
          <div className="absolute inset-0 flex">
            {days.map((d, i) => (
              <button
                key={d.day}
                type="button"
                className="group relative flex min-w-0 flex-1 items-end justify-center px-px focus-visible:outline-none"
                aria-label={`${dayIn(data, d.day)}: ${show(metric, d[metric])}`}
                aria-pressed={picked === d.day}
                onPointerEnter={() => setOver(i)}
                onFocus={() => setOver(i)}
                onBlur={() => setOver(undefined)}
                onClick={() => onPick(picked === d.day ? undefined : d.day)}
                data-testid="admin-day"
              >
                <span
                  className={cx(
                    'w-full max-w-6 rounded-t-[4px] bg-accent transition-opacity group-focus-visible:ring-2 group-focus-visible:ring-ink/40',
                    (picked ? picked !== d.day : over !== undefined && over !== i) && 'opacity-35',
                  )}
                  style={{ height: d[metric] ? `max(2px, ${(d[metric] / top) * 100}%)` : 0 }}
                />
              </button>
            ))}
          </div>
          {at && (
            <div
              className="pointer-events-none absolute -top-2 z-10 whitespace-nowrap rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[13px] shadow-[0_4px_14px_rgba(0,0,0,0.08)]"
              style={{
                left: `${((over! + 0.5) / days.length) * 100}%`,
                // the first and last days' words stay inside the chart
                transform: `translateX(-${((over! + 0.5) / days.length) * 100}%)`,
              }}
              data-testid="admin-chart-tip"
            >
              <span className="font-medium tabular-nums text-ink">{show(metric, at[metric])}</span>{' '}
              <span className="text-ink-3">{dayIn(data, at.day)}</span>
            </div>
          )}
        </div>
        <div className="relative h-44 w-10 shrink-0 text-[12px] tabular-nums text-ink-3" aria-hidden>
          {[0, 0.5, 1].map((g) => (
            <span key={g} className="absolute left-0 translate-y-1/2" style={{ bottom: `${g * 100}%` }}>
              {tick(top * g)}
            </span>
          ))}
        </div>
      </div>
      <div className="mt-2 mr-13 flex justify-between text-[12px] text-ink-3" aria-hidden>
        <span>{dayWords(days[0]!.day)}</span>
        <span>{dayWords(days[Math.floor(days.length / 2)]!.day)}</span>
        <span>{dayIn(data, days.at(-1)!.day)}</span>
      </div>
    </figure>
  );
}

/** Names with a bar behind each, longest first. */
function Bars({
  rows,
  words,
  of,
  side,
}: {
  rows: Bar[];
  words: (n: number) => string;
  /** what a full bar is; the largest row without it */
  of?: number;
  side?: (b: Bar) => ReactNode;
}) {
  const full = of ?? Math.max(...rows.map((r) => r.value), 0);
  return (
    <ul className="space-y-1" data-testid="admin-bars">
      {rows.map((r) => (
        <li key={r.key} className="relative flex h-9 items-center justify-between gap-4 px-2.5 text-[13.5px]">
          <span
            className="absolute inset-y-0 left-0 rounded-[4px] bg-accent-soft"
            style={{ width: `${full ? (r.value / full) * 100 : 0}%` }}
            aria-hidden
          />
          <span className="relative min-w-0 truncate text-ink">{r.label}</span>
          <span className="relative flex shrink-0 gap-3 tabular-nums text-ink">
            {side?.(r)}
            {words(r.value)}
          </span>
        </li>
      ))}
    </ul>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="text-[13.5px] text-ink-3">{children}</p>
);

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div>
    <dt className="text-[13px] text-ink-3">{label}</dt>
    <dd className="text-[15px] font-medium tabular-nums text-ink">{value}</dd>
  </div>
);

function Detail({
  data,
  metric,
  day,
  go,
}: {
  data: AdminOverview;
  metric: Metric;
  day?: string;
  go: (t: Tab) => void;
}) {
  const [by, setBy] = useState<'task' | 'student'>('task');
  const d = day ? data.daily.find((x) => x.day === day)! : undefined;
  const per = (pick: (s: AdminStudent) => number): Bar[] =>
    data.students
      .map((s) => ({ key: s.id, label: s.name, value: pick(s) }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);

  if (metric === 'usd') {
    // a student's spend is known for the whole period, not for one day
    const rows = by === 'student' && !day ? per((s) => s.usd) : spendByTask(data, day);
    const today = data.daily.at(-1)!.day;
    return (
      <div className="space-y-5">
        {!day && (
          <div className="flex flex-wrap items-end justify-between gap-4">
            <dl className="flex gap-8" data-testid="admin-money">
              <Stat label="This month" value={usd(data.monthUsd)} />
              <Stat label="On pace for" value={usd(onPace(data.monthUsd, today))} />
              <Stat label="Members pay" value={`${usd(data.monthlyCents / 100)} a month`} />
            </dl>
            <Segmented
              label="Spend by"
              value={by}
              onChange={setBy}
              options={[
                { value: 'task', label: 'By task', testId: 'admin-by-task' },
                { value: 'student', label: 'By student', testId: 'admin-by-student' },
              ]}
            />
          </div>
        )}
        {rows.length ? <Bars rows={rows} words={usd} /> : <Nothing>Nothing spent.</Nothing>}
      </div>
    );
  }
  if (d)
    return (
      <dl className="flex flex-wrap gap-x-8 gap-y-4">
        {METRICS.map((m) => (
          <Stat key={m.id} label={m.label} value={show(m.id, d[m.id])} />
        ))}
      </dl>
    );
  if (metric === 'signups') {
    const all = data.funnel.signedUp;
    return (
      <Bars
        rows={funnelBars(data)}
        of={all}
        words={(n) => n.toLocaleString('en-US')}
        side={(b) => all > 0 && <span className="text-ink-3">{Math.round((b.value / all) * 100)}%</span>}
      />
    );
  }
  if (metric === 'active') return <Students students={data.students} />;
  if (metric === 'feedback') return <Feedback brief onAll={() => go('feedback')} />;
  const rows = per((s) => (metric === 'sent' ? s.sent : s.asked));
  if (!rows.length) return <Nothing>{metric === 'sent' ? 'Nothing sent yet.' : 'No questions yet.'}</Nothing>;
  const replied = period(data).reduce((n, x) => n + x.replied, 0);
  return (
    <div className="space-y-5">
      {metric === 'sent' && (
        <dl className="flex gap-8">
          <Stat label="Replies" value={String(replied)} />
        </dl>
      )}
      <Bars rows={rows} words={(n) => n.toLocaleString('en-US')} />
    </div>
  );
}

function Students({ students }: { students: AdminStudent[] }) {
  if (!students.length) return <Nothing>No students yet.</Nothing>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13.5px]" data-testid="admin-students">
        <thead>
          <tr className="text-left text-[13px] text-ink-3">
            <th className="pb-2 font-normal">Student</th>
            <th className="pb-2 pl-4 font-normal">Seen</th>
            <th className="pb-2 pl-4 text-right font-normal">Questions</th>
            <th className="pb-2 pl-4 text-right font-normal">Sent</th>
            <th className="pb-2 pl-4 text-right font-normal">Spend</th>
            <th className="pb-2 pl-4 font-normal">
              <span className="sr-only">Email</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {students.map((s) => (
            <tr key={s.id} className="border-t border-line-2 text-ink">
              <td className="max-w-52 py-2.5">
                <span className="block truncate" title={s.email}>
                  {s.name}
                </span>
                {!s.linkedin && !s.google && (
                  <StateLabel state={{ tone: 'warn', label: 'Nothing connected' }} />
                )}
              </td>
              <td className="py-2.5 pl-4 whitespace-nowrap text-ink-2">{s.seen ? ago(s.seen) : 'Never'}</td>
              <td className="py-2.5 pl-4 text-right tabular-nums">{s.asked}</td>
              <td className="py-2.5 pl-4 text-right tabular-nums">{s.sent}</td>
              <td className="py-2.5 pl-4 text-right tabular-nums">{usd(s.usd)}</td>
              <td className="py-2.5 pl-4 text-right">
                <EmailLink email={s.email} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** the notes shown under the chart before the rest is a tab away */
const BRIEF = 5;

/** What students said with "/fb": read it, answer it, tick it off. */
function Feedback({
  brief,
  onAll,
  onChange,
}: {
  brief?: boolean;
  onAll?: () => void;
  onChange?: () => void;
}) {
  const toast = useToast();
  const [rows, setRows] = useState<AppFeedbackRow[]>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  const load = useCallback(async () => {
    const r = await callApi('/admin/feedback', {});
    if (r.ok) setRows(r.value.rows);
    setError(r.ok ? undefined : r.message);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const pages = useMemo(() => {
    const by = new Map<string, number>();
    for (const r of rows ?? []) {
      const page = r.doneAt ? undefined : pageWords(r.page);
      if (page) by.set(page, (by.get(page) ?? 0) + 1);
    }
    return [...by].map(([label, value]) => ({ key: label, label, value })).sort((a, b) => b.value - a.value);
  }, [rows]);
  if (!rows) return error ? <Nothing>{error}</Nothing> : <Skeleton className="h-24 w-full rounded" />;
  if (!rows.length) return <Nothing>No feedback yet.</Nothing>;
  const tick = async (r: AppFeedbackRow) => {
    const next = !r.doneAt;
    // shown at once, and put back if the server says no
    const put = (doneAt?: string) =>
      setRows((all) => all?.map((x) => (x.id === r.id ? { ...x, doneAt } : x)));
    put(next ? new Date().toISOString() : undefined);
    const a = await callApi('/admin/feedback/done', { id: r.id, done: next });
    if (!a.ok) {
      put(r.doneAt);
      toast.push({ text: a.message });
    } else onChange?.();
  };
  const listed = brief ? rows.slice(0, BRIEF) : rows.filter((r) => !!r.doneAt === done);
  return (
    <div className="space-y-6" data-testid="admin-feedback">
      {!brief && (
        <Segmented
          label="Which notes"
          value={done ? 'done' : 'open'}
          onChange={(v) => setDone(v === 'done')}
          options={[
            { value: 'open', label: 'Open', testId: 'admin-fb-open' },
            { value: 'done', label: 'Done', testId: 'admin-fb-done' },
          ]}
        />
      )}
      {!brief && !done && pages.length > 1 && pages[0]!.value > 1 && <Bars rows={pages} words={String} />}
      {listed.length ? (
        <ul className="divide-y divide-line-2">
          {listed.map((r) => (
            <li key={r.id} className="py-4 first:pt-0" data-testid="admin-note">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className="text-[13px] text-ink-3">
                  <span className="font-medium text-ink">{r.name}</span> {ago(r.at)}
                  {r.page && ` · ${pageWords(r.page)}`}
                </span>
                <span className="flex gap-4">
                  {r.email && (
                    <a
                      href={`mailto:${r.email}?subject=${encodeURIComponent('Your note about Orbit')}`}
                      className="inline-flex h-8 items-center text-[13.5px] font-medium text-ink underline-offset-4 hover:underline"
                    >
                      Reply
                    </a>
                  )}
                  <TextAction
                    onClick={() => void tick(r)}
                    tone={r.doneAt ? 'quiet' : undefined}
                    testId="admin-note-tick"
                  >
                    {r.doneAt ? 'Open again' : 'Done'}
                  </TextAction>
                </span>
              </div>
              <p className="mt-1 text-[14px] leading-[1.55] whitespace-pre-wrap text-ink">{r.text}</p>
              {r.shots && (
                <div className="mt-2">
                  <TheirShots shots={r.shots} />
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Nothing>{done ? 'Nothing ticked off yet.' : 'Nothing left to read.'}</Nothing>
      )}
      {brief && rows.length > BRIEF && <TextAction onClick={() => onAll?.()}>All feedback</TextAction>}
    </div>
  );
}
