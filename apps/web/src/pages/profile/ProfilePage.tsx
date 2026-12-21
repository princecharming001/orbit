/**
 * Settings → Profile: who the student is and how their search is going, on one quiet column. A header with a thin
 * level ring on the avatar; six headline numbers; a six-axis shape of how they network; a year of activity; the path
 * from a first message to keeping in touch; personal records; who is in their network; and a trophy case of medals.
 *
 * Every number comes from core profile/stats.ts (one pure function) over the student's own rows, read once when the
 * page opens (engine/profile.ts). The form that edits the profile is unchanged; it opens in a sheet from the header.
 * Private: nothing here is shown to anyone else.
 */

import { ownWordsOf } from '@orbit/core';
import {
  type Attributes,
  MEDAL_BY_ID,
  MEDALS,
  type MedalGroup,
  type MedalProgress,
  profileSummary,
  REPLY_RATE_MIN_SENT,
} from '@orbit/core/profile';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUpRight, Pencil, Pin, PinOff } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import {
  liveMarks,
  loadProfile,
  MOMENT_IDS,
  type MomentId,
  markAllSeen,
  momentsOf,
  type ProfileView,
  recordEarned,
  setMoment,
  togglePin,
} from '../../engine/profile';
import { useSession } from '../../state/session';
import { Avatar, Button, cx, Drawer, Input, Label, Skeleton } from '../../ui';
import { MedalBadge, medalTitle, TIER_COLOR, TIER_LABEL } from './medals';

const fmt = new Intl.NumberFormat('en-US');
const monthYear = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : undefined;
const shortDay = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : undefined;

export function ProfilePage({ onEdit }: { onEdit: () => void }) {
  const user = useSession().user!;
  const [view, setView] = useState<ProfileView>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const goals = useLiveQuery(() => db.goals.get(user.id), [user.id]);
  const marks = useLiveQuery(() => liveMarks(user.id), [user.id]);
  useEffect(() => {
    let stale = false;
    void (async () => {
      const v = await loadProfile(user.id).catch(() => undefined);
      if (stale) return;
      setFailed(!v);
      if (!v) return;
      setView(v);
      // opening the page records what is earned and counts it as seen: the dot on the nav goes out
      await recordEarned(user.id, v.medals);
      await markAllSeen(user.id);
    })();
    return () => {
      stale = true;
    };
  }, [user.id, attempt]);
  // a big moment marked here changes the medals and XP at once, without reading every row again
  const summary = useMemo(
    () => (view && marks ? profileSummary(view.input, view.stats, momentsOf(marks)) : view),
    [view, marks],
  );
  const firstSeen = useMemo(
    () => new Map((marks ?? []).filter((m) => m.kind === 'earned').map((m) => [m.markKey, m.at])),
    [marks],
  );
  const pins = useMemo(
    () =>
      (marks ?? [])
        .filter((m) => m.kind === 'pinned')
        .sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9))
        .map((m) => m.markKey),
    [marks],
  );
  const [open, setOpen] = useState<string>();
  const aim = goals ? ownWordsOf(goals).aim?.trim() : undefined;

  if (failed && !view)
    return (
      <div className="mx-auto max-w-[720px] py-10 text-center" data-testid="profile-failed">
        <p className="text-[14px] text-ink-2">
          Your full history did not load, and numbers from part of it would be wrong.
        </p>
        <div className="mt-4 flex justify-center gap-2">
          <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
          <Button size="sm" variant="ghost" onClick={onEdit} data-testid="profile-edit">
            Edit profile
          </Button>
        </div>
      </div>
    );
  if (!view || !summary) return <ProfileLoading />;
  const { stats } = view;
  const { level, medals, next } = summary;
  const byId = new Map(medals.map((m) => [m.id, m]));
  const earnedCount = medals.filter((m) => m.earned).length;
  const openMedal = open ? byId.get(open) : undefined;
  const toNext = level.span - level.into;

  return (
    <div className="mx-auto max-w-[720px]" data-testid="profile-page">
      {/* ---- header ---- */}
      <header className="flex items-start gap-5 pb-8">
        <LevelAvatar name={user.fullName} src={user.avatarUrl} id={user.id} share={level.into / level.span} />
        <div className="min-w-0 flex-1 pt-1">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h1
                className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-ink"
                data-testid="profile-name-heading"
              >
                {user.fullName || 'Your name'}
              </h1>
              <p className="mt-0.5 text-[14px] text-ink-2">
                {[user.school, user.graduationYear ? `Class of ${user.graduationYear}` : undefined]
                  .filter(Boolean)
                  .join(' · ') || 'Add your school'}
              </p>
            </div>
            <Button size="sm" onClick={onEdit} data-testid="profile-edit">
              <Pencil size={13} aria-hidden /> Edit profile
            </Button>
          </div>
          <p className="mt-3 text-[13.5px] text-ink" data-testid="profile-level">
            <span className="font-medium">
              Level {level.level} · {level.tier}
            </span>
            <span className="text-ink-3 tabular-nums">
              {' '}
              · {level.level >= 50 ? 'top level' : `${fmt.format(toNext)} XP to level ${level.level + 1}`}
            </span>
          </p>
          {aim && <p className="mt-1.5 line-clamp-2 text-[13.5px] text-ink-2">{aim}</p>}
          <p className="mt-1.5 text-[12.5px] text-ink-3">
            Member since {monthYear(user.createdAt) ?? 'today'}
          </p>
        </div>
      </header>

      {/* ---- headline numbers ---- */}
      <section
        aria-label="Your numbers"
        className="grid grid-cols-2 @[34rem]:grid-cols-3 gap-px overflow-hidden rounded-[14px] border border-line bg-line"
      >
        <BigStat
          label="People in your orbit"
          value={fmt.format(stats.headline.people)}
          testId="stat-people"
        />
        <BigStat label="Close ties" value={fmt.format(stats.headline.closeTies)} testId="stat-close" />
        <BigStat
          label="Coffee chats done"
          value={fmt.format(stats.headline.chatsDone)}
          hint="Logged in Orbit"
          testId="stat-chats"
        />
        <BigStat
          label="Reply rate"
          value={stats.headline.replyRate === undefined ? 'Not yet' : `${stats.headline.replyRate}%`}
          hint={
            stats.headline.replyRate === undefined
              ? `After ${REPLY_RATE_MIN_SENT} first messages`
              : `${fmt.format(stats.headline.firstMessages)} first messages, past year`
          }
          muted={stats.headline.replyRate === undefined}
          testId="stat-reply"
        />
        <BigStat
          label="Weekly streak"
          value={`${stats.headline.weeklyStreak} ${stats.headline.weeklyStreak === 1 ? 'week' : 'weeks'}`}
          hint={`${view.input.weeklyTarget} first messages a week`}
          testId="stat-streak"
        />
        <BigStat label="Warm intros" value={fmt.format(stats.headline.warmIntros)} testId="stat-intros" />
      </section>

      {/* ---- shape and funnel ---- */}
      <Section title="How you network">
        <div className="grid grid-cols-1 @[34rem]:grid-cols-2 items-center gap-8">
          <Hexagon a={stats.attributes} />
          <FunnelBars f={stats.funnel} />
        </div>
      </Section>

      <Section title="Your year" aside={<YearTotal days={stats.heatmap} />}>
        <Heatmap days={stats.heatmap} />
      </Section>

      <Section title="Personal records">
        <Records stats={stats} />
      </Section>

      <Section title="Your network">
        <Makeup stats={stats} />
      </Section>

      {/* ---- trophy case ---- */}
      <Section
        title="Trophy case"
        aside={
          <span className="text-[12.5px] text-ink-3 tabular-nums" data-testid="medal-count">
            {earnedCount} of {MEDALS.length} earned
          </span>
        }
      >
        <div className="grid grid-cols-3 gap-3" data-testid="pinned">
          {[0, 1, 2].map((i) => {
            const m = pins[i] ? byId.get(pins[i]!) : undefined;
            return m ? (
              <button
                key={m.id}
                type="button"
                onClick={() => setOpen(m.id)}
                className="flex flex-col items-center gap-2 rounded-[14px] border border-line px-2 py-4 text-center hover:bg-canvas-2"
                data-testid={`pinned-${m.id}`}
              >
                <MedalBadge medal={m} size={64} />
                <span className="text-[13px] font-medium text-ink">{medalTitle(m)}</span>
                <span className="text-[11.5px] text-ink-3">
                  {shortDay(firstSeen.get(m.id) ?? m.earnedAt)}
                </span>
              </button>
            ) : (
              <div
                key={`empty-${i}`}
                className="flex flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line px-2 py-4 text-center"
              >
                <span className="h-16 w-16 rounded-full border border-dashed border-[#dcd8d2]" aria-hidden />
                <span className="text-[12px] text-ink-3">Pin a medal</span>
              </div>
            );
          })}
        </div>

        {next.length > 0 && (
          <div className="mt-6">
            <h3 className="mb-2 text-[13px] font-medium text-ink">Next up</h3>
            <ul className="divide-y divide-line-2 rounded-[14px] border border-line" data-testid="next-up">
              {next.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(m.id)}
                    className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-canvas-2"
                  >
                    <MedalBadge medal={{ ...m, earned: false }} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] text-ink">
                        {MEDAL_BY_ID.get(m.id)?.name}
                        {MEDAL_BY_ID.get(m.id)?.tiers && m.earned && (
                          <span className="text-ink-3">
                            {' '}
                            · {TIER_LABEL[m.tier === 'bronze' ? 'silver' : 'gold']}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-[12px] text-ink-3">
                        {MEDAL_BY_ID.get(m.id)?.how}
                      </span>
                    </span>
                    <span className="flex w-28 shrink-0 flex-col items-end gap-1">
                      <span className="text-[11.5px] text-ink-3 tabular-nums">
                        {m.need !== undefined
                          ? `${Math.min(m.have ?? 0, m.need)} of ${m.need}`
                          : `${Math.round(m.progress * 100)}%`}
                      </span>
                      <span className="h-1 w-full overflow-hidden rounded-full bg-canvas-2">
                        <span
                          className="block h-full rounded-full bg-accent"
                          style={{ width: `${Math.round(m.progress * 100)}%` }}
                        />
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-6 flex flex-col gap-5" data-testid="medal-grid">
          {GROUPS.map(([g, label]) => (
            <div key={g}>
              <h3 className="mb-2 text-[13px] font-medium text-ink">{label}</h3>
              <div className="grid grid-cols-3 @[30rem]:grid-cols-5 gap-x-2 gap-y-4">
                {MEDALS.filter((d) => d.group === g).map((d) => {
                  const m = byId.get(d.id)!;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setOpen(d.id)}
                      className="flex flex-col items-center gap-1.5 rounded-[10px] px-1 py-2 text-center hover:bg-canvas-2"
                      data-testid={`medal-${d.id}`}
                    >
                      <MedalBadge medal={m} size={52} />
                      <span className={cx('text-[12px] leading-tight', m.earned ? 'text-ink' : 'text-ink-3')}>
                        {d.hidden && !m.earned ? 'Hidden' : d.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Section>

      <MedalSheet
        medal={openMedal}
        onClose={() => setOpen(undefined)}
        firstSeen={openMedal ? firstSeen.get(openMedal.id) : undefined}
        pinned={!!openMedal && pins.includes(openMedal.id)}
        userId={user.id}
      />
    </div>
  );
}

const GROUPS: [MedalGroup, string][] = [
  ['start', 'Getting started'],
  ['outreach', 'Outreach'],
  ['chats', 'Coffee chats'],
  ['relationships', 'Relationships'],
  ['consistency', 'Consistency'],
  ['moments', 'Big moments'],
  ['hidden', 'Hidden'],
];

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-10">
      <div className="mb-4 flex items-baseline justify-between gap-3 border-b border-line-2 pb-2">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function BigStat({
  label,
  value,
  hint,
  muted,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  muted?: boolean;
  testId?: string;
}) {
  return (
    <div className="bg-canvas px-4 py-4" data-testid={testId}>
      <div
        className={cx(
          'flex h-[30px] items-end tabular-nums font-semibold tracking-[-0.03em] leading-none',
          muted ? 'text-[20px] text-ink-3' : 'text-[30px] text-ink',
        )}
      >
        {value}
      </div>
      <div className="mt-2 text-[12.5px] text-ink-2">{label}</div>
      {hint && <div className="mt-0.5 text-[11.5px] text-ink-3">{hint}</div>}
    </div>
  );
}

/** The avatar with a thin ring that fills as the level does. */
function LevelAvatar({ name, src, id, share }: { name: string; src?: string; id: string; share: number }) {
  const size = 84;
  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  const filled = Math.max(0.02, Math.min(1, share));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} data-testid="level-ring">
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--color-line, #e5e5e5)"
          strokeWidth={2}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="#0f3d2e"
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={`${c * filled} ${c}`}
        />
      </svg>
      <div className="absolute inset-[7px]">
        <Avatar name={name || 'You'} src={src} id={id} size={size - 14} />
      </div>
    </div>
  );
}

const AXES: [keyof Attributes, string, string][] = [
  ['reach', 'Reach', 'How many people and companies you know'],
  ['warmth', 'Warmth', 'How close your closest ties are'],
  ['hustle', 'Hustle', 'First messages in the last 4 weeks, up to your weekly target'],
  ['charm', 'Charm', 'Your reply rate'],
  [
    'followThrough',
    'Follow-through',
    'Thank-yous after calls, and follow-ups to people who had not answered',
  ],
  ['consistency', 'Consistency', 'Weeks you hit your target in the last 12'],
];

function Hexagon({ a }: { a: Attributes }) {
  const W = 260;
  const cx0 = W / 2;
  const cy0 = 120;
  const R = 78;
  const pt = (i: number, f: number) => {
    const ang = -Math.PI / 2 + (i * Math.PI) / 3;
    return [cx0 + Math.cos(ang) * R * f, cy0 + Math.sin(ang) * R * f] as const;
  };
  const ring = (f: number) =>
    AXES.map((_, i) =>
      pt(i, f)
        .map((n) => n.toFixed(1))
        .join(','),
    ).join(' ');
  const shape = AXES.map(([k], i) =>
    pt(i, Math.max(0.04, a[k] / 100))
      .map((n) => n.toFixed(1))
      .join(','),
  ).join(' ');
  return (
    <figure className="mx-auto w-full max-w-[380px]" data-testid="hexagon">
      <svg
        viewBox={`-70 0 ${W + 140} 240`}
        className="w-full"
        role="img"
        aria-label={AXES.map(([k, l]) => `${l} ${a[k]}`).join(', ')}
      >
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <polygon key={f} points={ring(f)} fill="none" stroke="#e7e4df" strokeWidth={f === 1 ? 1 : 0.75} />
        ))}
        {AXES.map((_, i) => {
          const [x, y] = pt(i, 1);
          return <line key={i} x1={cx0} y1={cy0} x2={x} y2={y} stroke="#eeebe6" strokeWidth={0.75} />;
        })}
        <polygon points={shape} fill="#0f3d2e14" stroke="#0f3d2e" strokeWidth={1.25} strokeLinejoin="round" />
        {AXES.map(([k], i) => {
          const [x, y] = pt(i, Math.max(0.04, a[k] / 100));
          return <circle key={k} cx={x} cy={y} r={2} fill="#0f3d2e" />;
        })}
        {AXES.map(([k, label], i) => {
          const [x, y] = pt(i, 1.22);
          const anchor = Math.abs(x - cx0) < 4 ? 'middle' : x > cx0 ? 'start' : 'end';
          return (
            <text
              key={k}
              x={x}
              y={y}
              textAnchor={anchor}
              dominantBaseline="middle"
              className="fill-[#6b655e]"
              fontSize={11}
            >
              <title>{AXES[i]![2]}</title>
              {label}
              <tspan className="fill-[#0a0a0a]" fontWeight={600} dx={4}>
                {a[k]}
              </tspan>
            </text>
          );
        })}
      </svg>
    </figure>
  );
}

function FunnelBars({ f }: { f: ProfileView['stats']['funnel'] }) {
  const steps: [string, number][] = [
    ['Reached out', f.reachedOut],
    ['Replied', f.replied],
    ['Met', f.met],
    ['Kept in touch', f.keptInTouch],
  ];
  const top = Math.max(1, f.reachedOut, f.replied, f.met, f.keptInTouch);
  return (
    <ol className="flex flex-col gap-3" data-testid="funnel">
      {steps.map(([label, n], i) => {
        // each step is a part of the people reached out to, so each share is of them
        const rate = i > 0 && f.reachedOut ? Math.round((100 * n) / f.reachedOut) : undefined;
        return (
          <li key={label}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-ink-2">{label}</span>
              <span className="tabular-nums">
                <span className="font-semibold text-ink">{fmt.format(n)}</span>
                {rate !== undefined && <span className="ml-1.5 text-[11.5px] text-ink-3">{rate}%</span>}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-canvas-2">
              <div
                className="h-full rounded-full bg-accent"
                style={{ width: `${(100 * n) / top}%`, opacity: 1 - i * 0.18 }}
              />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function YearTotal({ days }: { days: { count: number }[] }) {
  const active = days.filter((d) => d.count > 0).length;
  return (
    <span className="text-[12.5px] text-ink-3 tabular-nums" data-testid="active-days">
      {active} active {active === 1 ? 'day' : 'days'}
    </span>
  );
}

const HEAT = ['#f3f1ee', '#cfe0d7', '#8db5a2', '#3f7a62', '#0f3d2e'];

function Heatmap({ days }: { days: { day: string; count: number }[] }) {
  // columns are weeks starting Monday; the first column is padded so each row is one weekday
  const first = new Date(`${days[0]?.day ?? '2026-01-01'}T12:00:00`);
  const pad = (first.getDay() + 6) % 7;
  const cells: ({ day: string; count: number } | undefined)[] = [...Array(pad).fill(undefined), ...days];
  const weeks: (typeof cells)[] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const top = Math.max(1, ...days.map((d) => d.count));
  const level = (n: number) => (n <= 0 ? 0 : Math.min(4, Math.ceil((4 * n) / top)));
  const months: { at: number; label: string }[] = [];
  weeks.forEach((w, i) => {
    const d = w.find(Boolean);
    if (!d) return;
    const dt = new Date(`${d.day}T12:00:00`);
    if (dt.getDate() <= 7) months.push({ at: i, label: dt.toLocaleDateString('en-US', { month: 'short' }) });
  });
  return (
    <div className="overflow-x-auto scroll-thin" data-testid="heatmap">
      <div className="inline-flex flex-col gap-1.5">
        <div className="relative h-3 text-[10.5px] text-ink-3">
          {months.map((m) => (
            <span key={`${m.at}-${m.label}`} className="absolute" style={{ left: m.at * 13 }}>
              {m.label}
            </span>
          ))}
        </div>
        <div className="flex gap-[3px]">
          {weeks.map((w, i) => (
            <div key={i} className="flex flex-col gap-[3px]">
              {w.map((d, j) => (
                <span
                  key={d?.day ?? `pad-${i}-${j}`}
                  className="h-[10px] w-[10px] rounded-[2px]"
                  style={{ background: d ? HEAT[level(d.count)] : 'transparent' }}
                  title={d ? `${d.count} sent or met on ${shortDay(`${d.day}T12:00:00`)}` : undefined}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-end gap-1 text-[10.5px] text-ink-3">
          Less
          {HEAT.map((c) => (
            <span key={c} className="h-[10px] w-[10px] rounded-[2px]" style={{ background: c }} />
          ))}
          More
        </div>
      </div>
    </div>
  );
}

function duration(min: number): string {
  if (min < 60) return `${min} min`;
  if (min < 60 * 48) return `${Math.round(min / 60)} hr`;
  return `${Math.round(min / 1440)} days`;
}

function Records({ stats }: { stats: ProfileView['stats'] }) {
  const r = stats.records;
  const rows: [string, string | undefined, string | undefined][] = [
    [
      'Fastest reply',
      r.fastestReplyMin === undefined
        ? undefined
        : r.fastestReplyMin <= 1
          ? 'About a minute'
          : duration(r.fastestReplyMin),
      'from your message to their answer',
    ],
    [
      'Busiest week',
      r.busiestWeek ? `${fmt.format(r.busiestWeek.count)} sent messages and calls` : undefined,
      r.busiestWeek ? `week of ${shortDay(`${r.busiestWeek.start}T12:00:00`)}` : undefined,
    ],
    [
      'Longest relationship',
      r.longestRelationship ? `${fmt.format(r.longestRelationship.days)} days` : undefined,
      r.longestRelationship?.name ? `${r.longestRelationship.name}, first message to latest` : undefined,
    ],
    [
      'Most coffee chats in a month',
      r.mostChatsInMonth ? `${r.mostChatsInMonth.count}` : undefined,
      r.mostChatsInMonth ? monthYear(`${r.mostChatsInMonth.month}-15T12:00:00`) : undefined,
    ],
  ];
  return (
    <dl
      className="grid grid-cols-1 @[34rem]:grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-line bg-line"
      data-testid="records"
    >
      {rows.map(([label, value, sub]) => (
        <div key={label} className="bg-canvas px-4 py-3.5">
          <dt className="text-[12.5px] text-ink-3">{label}</dt>
          <dd
            className={cx(
              'mt-1 tabular-nums',
              value ? 'text-[17px] font-semibold text-ink' : 'text-[14px] text-ink-3',
            )}
          >
            {value ?? 'Not set yet'}
          </dd>
          {value && sub && <dd className="mt-0.5 truncate text-[12px] text-ink-3">{sub}</dd>}
        </div>
      ))}
    </dl>
  );
}

const FIRM_LABEL: Record<string, string> = {
  bank: 'Banks',
  pe: 'Private equity',
  trading: 'Trading',
  vc: 'Venture',
  consulting: 'Consulting',
  big_tech: 'Big tech',
  startup: 'Startups',
  tech: 'Tech',
  academic: 'Academia',
  other: 'Other',
};

function Makeup({ stats }: { stats: ProfileView['stats'] }) {
  const m = stats.makeup;
  const topCo = Math.max(1, ...m.companies.map((c) => c.count));
  const kinds = m.firmKinds.filter((k) => k.kind !== 'other');
  const kindTotal = Math.max(
    1,
    kinds.reduce((n, k) => n + k.count, 0),
  );
  return (
    <div className="grid grid-cols-1 @[34rem]:grid-cols-[minmax(0,1fr)_200px] gap-6" data-testid="makeup">
      <div className="flex min-w-0 flex-col gap-6">
        <div>
          <h3 className="mb-2 text-[13px] font-medium text-ink">
            Top companies{' '}
            <span className="font-normal text-ink-3 tabular-nums">
              · {fmt.format(m.distinctCompanies)} in all
            </span>
          </h3>
          {m.companies.length ? (
            <ul className="flex flex-col gap-2">
              {m.companies.map((c) => (
                <li
                  key={c.name}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-[13px]"
                >
                  <span className="truncate text-ink">{c.name}</span>
                  <span className="tabular-nums text-ink-3">{fmt.format(c.count)}</span>
                  <span className="col-span-2 h-1 overflow-hidden rounded-full bg-canvas-2">
                    <span
                      className="block h-full rounded-full bg-ink/70"
                      style={{ width: `${(100 * c.count) / topCo}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-ink-3">Connect LinkedIn to see where your people work.</p>
          )}
        </div>
        {kinds.length > 0 && (
          <div>
            <h3 className="mb-2 text-[13px] font-medium text-ink">Kinds of firms</h3>
            <div className="flex h-2 overflow-hidden rounded-full bg-canvas-2">
              {kinds.map((k, i) => (
                <span
                  key={k.kind}
                  style={{
                    width: `${(100 * k.count) / kindTotal}%`,
                    background: KIND_TONES[i % KIND_TONES.length],
                  }}
                  title={`${FIRM_LABEL[k.kind]}: ${k.count}`}
                />
              ))}
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2">
              {kinds.map((k, i) => (
                <li key={k.kind} className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: KIND_TONES[i % KIND_TONES.length] }}
                  />
                  {FIRM_LABEL[k.kind] ?? k.kind}
                  <span className="tabular-nums text-ink-3">{Math.round((100 * k.count) / kindTotal)}%</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {m.schools.length > 0 && (
          <div>
            <h3 className="mb-2 text-[13px] font-medium text-ink">Schools</h3>
            <ul className="flex flex-col gap-1 text-[13px]">
              {m.schools.map((s) => (
                <li key={s.name} className="flex justify-between gap-3">
                  <span className="truncate text-ink">{s.name}</span>
                  <span className="tabular-nums text-ink-3">{fmt.format(s.count)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <Link
        to="/map"
        className="group flex flex-col overflow-hidden rounded-[14px] border border-line hover:border-ink/20 self-start"
        data-testid="profile-map-link"
      >
        <MapThumb people={stats.headline.people} />
        <span className="flex items-center justify-between px-3 py-2.5 text-[13px] text-ink">
          Open your map <ArrowUpRight size={14} className="text-ink-3 group-hover:text-ink" aria-hidden />
        </span>
      </Link>
    </div>
  );
}

const KIND_TONES = [
  '#0f3d2e',
  '#3f7a62',
  '#8db5a2',
  '#b48a5a',
  '#9aa0a8',
  '#d8c9a8',
  '#6b655e',
  '#cfe0d7',
  '#e5e5e5',
];

/** A small orbit drawing: you at the middle, rings, and dots for people (more dots for a bigger network). */
function MapThumb({ people }: { people: number }) {
  const dots = Math.min(42, Math.max(6, Math.round(Math.sqrt(people) * 1.4)));
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const pts = Array.from({ length: dots }, (_, i) => {
    const ring = [26, 44, 62][i % 3]!;
    const a = rand() * Math.PI * 2;
    return {
      x: 100 + Math.cos(a) * ring,
      y: 70 + Math.sin(a) * ring * 0.62,
      r: i % 3 === 0 ? 2.4 : 1.8,
      near: i % 3 === 0,
    };
  });
  return (
    <svg viewBox="0 0 200 140" className="block w-full bg-canvas-2" aria-hidden>
      {[26, 44, 62].map((r) => (
        <ellipse
          key={r}
          cx={100}
          cy={70}
          rx={r}
          ry={r * 0.62}
          fill="none"
          stroke="#dedad4"
          strokeWidth={0.75}
        />
      ))}
      {pts.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={p.r} fill={p.near ? '#0f3d2e' : '#9aa59f'} />
      ))}
      <circle cx={100} cy={70} r={5} fill="#0a0a0a" />
    </svg>
  );
}

function MedalSheet({
  medal,
  onClose,
  firstSeen,
  pinned,
  userId,
}: {
  medal?: MedalProgress;
  onClose: () => void;
  firstSeen?: string;
  pinned: boolean;
  userId: string;
}) {
  const def = medal ? MEDAL_BY_ID.get(medal.id) : undefined;
  const [day, setDay] = useState('');
  useEffect(() => {
    setDay(
      medal?.earnedAt && def?.selfReported
        ? medal.earnedAt.slice(0, 10)
        : new Date().toLocaleDateString('en-CA'),
    );
  }, [medal?.id]);
  if (!medal || !def) return null;
  const mystery = def.hidden && !medal.earned;
  const isMoment = (MOMENT_IDS as readonly string[]).includes(def.id);
  return (
    <Drawer
      open
      onClose={onClose}
      title={mystery ? 'Hidden medal' : def.name}
      width={420}
      testId="medal-sheet"
    >
      <div className="flex flex-col items-center gap-3 pt-2 text-center">
        <MedalBadge medal={medal} size={96} />
        <div>
          <p className="text-[17px] font-semibold text-ink">{medalTitle(medal)}</p>
          <p className="mt-1 text-[13.5px] text-ink-2">
            {mystery ? 'Keep going. This one shows itself when you earn it.' : def.how}
          </p>
          {def.selfReported && (
            <p className="mt-1 text-[12px] text-ink-3" data-testid="self-reported">
              Self-reported
            </p>
          )}
          {medal.earned && (
            <p className="mt-2 text-[12.5px] text-ink-3">
              Earned {shortDay(def.selfReported ? medal.earnedAt : (firstSeen ?? medal.earnedAt))}
            </p>
          )}
        </div>
      </div>
      {def.tiers && (
        <ol className="mt-6 grid grid-cols-3 gap-2">
          {(['bronze', 'silver', 'gold'] as const).map((t, i) => {
            const reached = medal.earned && ['bronze', 'silver', 'gold'].indexOf(medal.tier ?? 'bronze') >= i;
            return (
              <li
                key={t}
                className="flex flex-col items-center gap-1 rounded-[10px] border border-line py-2.5"
                style={
                  reached ? { background: TIER_COLOR[t].wash, borderColor: TIER_COLOR[t].ring } : undefined
                }
              >
                <span className="text-[12px] text-ink-2">{TIER_LABEL[t]}</span>
                <span className="text-[15px] font-semibold tabular-nums text-ink">{def.tiers![i]}</span>
              </li>
            );
          })}
        </ol>
      )}
      {!medal.earned && !mystery && medal.need !== undefined && (
        <p className="mt-4 text-center text-[13px] text-ink-2 tabular-nums">
          {Math.min(medal.have ?? 0, medal.need)} of {medal.need} so far
        </p>
      )}
      {isMoment && (
        <div className="mt-6 rounded-[12px] border border-line p-4">
          <Label htmlFor="moment-day">When it happened</Label>
          <Input
            id="moment-day"
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
            max={new Date().toLocaleDateString('en-CA')}
          />
          <div className="mt-3 flex gap-2">
            <Button
              variant="dark"
              size="sm"
              onClick={() => void setMoment(userId, def.id as MomentId, day || undefined)}
              data-testid="moment-save"
            >
              {medal.earned ? 'Change the day' : 'Mark it'}
            </Button>
            {medal.earned && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void setMoment(userId, def.id as MomentId, undefined)}
                data-testid="moment-clear"
              >
                Take it back
              </Button>
            )}
          </div>
        </div>
      )}
      {medal.earned && (
        <div className="mt-6 flex justify-center">
          <Button size="sm" onClick={() => void togglePin(userId, medal.id)} data-testid="medal-pin">
            {pinned ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
            {pinned ? 'Unpin' : 'Pin to trophy case'}
          </Button>
        </div>
      )}
    </Drawer>
  );
}

function ProfileLoading() {
  return (
    <div className="mx-auto max-w-[720px]" data-testid="profile-loading">
      <div className="flex items-center gap-5 pb-8">
        <Skeleton className="h-[84px] w-[84px] rounded-full" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-4 w-40" />
        </div>
      </div>
      <Skeleton className="h-[190px] w-full rounded-[14px]" />
    </div>
  );
}
