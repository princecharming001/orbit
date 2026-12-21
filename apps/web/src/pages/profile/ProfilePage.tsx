/**
 * Settings → Profile: who the student is and how their search is going, read at a glance. The avatar in a level ring,
 * four numbers, the medals won and the three nearest, a year of activity, the shape of how they network with their
 * records, and where their people are, as logos. What a number means is on hover, not on the page.
 *
 * Every number comes from core profile/stats.ts (one pure function) over the student's own rows, read once when the
 * page opens (engine/profile.ts). The form that edits the profile is unchanged; it opens in a sheet from the header.
 * Private: nothing here is shown to anyone else.
 */

import {
  type Attributes,
  type HeatDay,
  MEDAL_BY_ID,
  MEDALS,
  type MedalProgress,
  profileSummary,
  REPLY_RATE_MIN_SENT,
} from '@orbit/core/profile';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, Pencil, Pin, PinOff } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { CompanyLogo } from '../../components/CompanyLogo';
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
const shortDay = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : undefined;

export function ProfilePage({ onEdit }: { onEdit: () => void }) {
  const user = useSession().user!;
  const [view, setView] = useState<ProfileView>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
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
  const [all, setAll] = useState(false);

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
  // the shelf: pinned medals first, then the best metal, then the newest
  const metal = (m: MedalProgress) => ['bronze', 'silver', 'gold'].indexOf(m.tier ?? 'bronze');
  const wonAt = (m: MedalProgress) => firstSeen.get(m.id) ?? m.earnedAt ?? '';
  const shelf = [
    ...pins.flatMap((id) => byId.get(id) ?? []),
    ...medals
      .filter((m) => m.earned && !pins.includes(m.id))
      .sort((a, b) => metal(b) - metal(a) || wonAt(b).localeCompare(wonAt(a))),
  ].slice(0, 5);
  // won first, then still to win, then the hidden ones
  const place = (d: (typeof MEDALS)[number]) => (byId.get(d.id)?.earned ? 0 : d.hidden ? 2 : 1);
  const inOrder = [...MEDALS].sort((a, b) => place(a) - place(b));
  const { headline } = stats;

  return (
    <div className="mx-auto max-w-[720px]" data-testid="profile-page">
      <header className="flex items-center gap-5">
        <LevelAvatar
          name={user.fullName}
          src={user.avatarUrl}
          id={user.id}
          share={level.into / level.span}
          level={level.level}
        />
        <div className="min-w-0 flex-1">
          <h1
            className="truncate text-[26px] font-semibold leading-tight tracking-[-0.025em] text-ink"
            data-testid="profile-name-heading"
          >
            {user.fullName || 'Your name'}
          </h1>
          <p className="mt-0.5 truncate text-[14px] text-ink-2">
            {[user.school, user.graduationYear ? `’${String(user.graduationYear).slice(-2)}` : undefined]
              .filter(Boolean)
              .join(' ') || 'Add your school'}
          </p>
          <p
            className="mt-1 text-[13px] text-ink-3"
            data-testid="profile-level"
            title={level.level >= 50 ? 'Top level' : `${fmt.format(toNext)} XP to level ${level.level + 1}`}
          >
            <span className="sr-only">Level {level.level} · </span>
            {level.tier}
          </p>
        </div>
        <Button size="sm" onClick={onEdit} data-testid="profile-edit" className="self-start">
          <Pencil size={13} aria-hidden /> Edit
        </Button>
      </header>

      <section aria-label="Your numbers" className="mt-9 grid grid-cols-2 @[30rem]:grid-cols-4 gap-y-6">
        <BigStat label="People" value={fmt.format(headline.people)} testId="stat-people" />
        <BigStat label="Close ties" value={fmt.format(headline.closeTies)} testId="stat-close" />
        <BigStat
          label="Meetings"
          value={fmt.format(headline.meetings)}
          about="Meetings and calls in the past year, from your calendar and notes"
          testId="stat-meetings"
        />
        <BigStat
          label="Reply rate"
          value={headline.replyRate === undefined ? '–' : `${headline.replyRate}%`}
          about={
            headline.replyRate === undefined
              ? `Shows after ${REPLY_RATE_MIN_SENT} first messages`
              : `Of ${fmt.format(headline.firstMessages)} first messages in the past year`
          }
          testId="stat-reply"
        />
      </section>

      <Section
        title="Medals"
        aside={
          <span className="text-[13px] text-ink-3 tabular-nums" data-testid="medal-count">
            {earnedCount} / {MEDALS.length}
          </span>
        }
      >
        {shelf.length > 0 && (
          <div className="grid grid-cols-3 @[30rem]:grid-cols-5 gap-2" data-testid="shelf">
            {shelf.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setOpen(m.id)}
                title={MEDAL_BY_ID.get(m.id)?.how}
                className="group flex flex-col items-center gap-2.5 rounded-[14px] px-1 py-3 text-center"
                data-testid={pins.includes(m.id) ? `pinned-${m.id}` : `shelf-${m.id}`}
              >
                <span className="transition-transform duration-200 group-hover:-translate-y-1 motion-reduce:transform-none">
                  <MedalBadge medal={m} size={88} />
                </span>
                <span className="text-[13px] font-medium leading-tight text-ink">
                  {MEDAL_BY_ID.get(m.id)?.name}
                </span>
              </button>
            ))}
          </div>
        )}
        {next.length > 0 && (
          <ul
            className="mt-4 grid grid-cols-1 @[30rem]:grid-cols-3 gap-2"
            data-testid="next-up"
            aria-label="Next medals"
          >
            {next.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => setOpen(m.id)}
                  title={MEDAL_BY_ID.get(m.id)?.how}
                  className="flex w-full items-center gap-3 rounded-[14px] bg-canvas-2 px-3 py-2.5 text-left hover:bg-line-2"
                >
                  <NearMedal medal={m} />
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-medium text-ink">
                      {MEDAL_BY_ID.get(m.id)?.name}
                      {MEDAL_BY_ID.get(m.id)?.tiers && m.earned
                        ? ` · ${TIER_LABEL[m.tier === 'bronze' ? 'silver' : 'gold']}`
                        : ''}
                    </span>
                    <span className="block text-[12px] text-ink-3 tabular-nums">
                      {m.need !== undefined
                        ? `${fmt.format(Math.min(m.have ?? 0, m.need))} / ${fmt.format(m.need)}`
                        : `${Math.round(m.progress * 100)}%`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
          className="mx-auto mt-4 flex items-center gap-1 rounded-full px-3 py-1.5 text-[13px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
          data-testid="all-medals"
        >
          {all ? 'Show fewer' : 'All medals'}
          <ChevronDown size={14} aria-hidden className={cx('transition-transform', all && 'rotate-180')} />
        </button>
        {all && (
          <div
            className="mt-3 grid grid-cols-3 @[30rem]:grid-cols-5 @[38rem]:grid-cols-6 gap-x-2 gap-y-5"
            data-testid="medal-grid"
          >
            {inOrder.map((d) => {
              const m = byId.get(d.id)!;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setOpen(d.id)}
                  className="group flex flex-col items-center gap-2 text-center"
                  data-testid={`medal-${d.id}`}
                >
                  <span className="transition-transform duration-200 group-hover:-translate-y-0.5 motion-reduce:transform-none">
                    <MedalBadge medal={m} size={68} />
                  </span>
                  <span className={cx('text-[12px] leading-tight', m.earned ? 'text-ink' : 'text-ink-3')}>
                    {d.hidden && !m.earned ? 'Hidden' : d.name}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </Section>

      <Year days={stats.heatmap} />

      <Section title="How you network">
        <div className="grid grid-cols-1 @[34rem]:grid-cols-2 items-center gap-x-10 gap-y-6">
          <Hexagon a={stats.attributes} />
          <div className="flex flex-col gap-7">
            <FunnelBars f={stats.funnel} />
            <Records stats={stats} />
          </div>
        </div>
      </Section>

      <Makeup stats={stats} />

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

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-12">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function BigStat({
  label,
  value,
  about,
  testId,
}: {
  label: string;
  value: string;
  /** what it counts, on hover */
  about?: string;
  testId?: string;
}) {
  return (
    <div data-testid={testId} title={about}>
      <div className="text-[34px] font-semibold leading-none tracking-[-0.035em] text-ink tabular-nums">
        {value}
      </div>
      <div className="mt-2 text-[13px] text-ink-3">{label}</div>
    </div>
  );
}

/** A medal not won yet, with a ring around it for how near it is. */
function NearMedal({ medal }: { medal: MedalProgress }) {
  const size = 48;
  const r = size / 2 - 1.5;
  const c = 2 * Math.PI * r;
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#dcd8d2" strokeWidth={2.5} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="#0f3d2e"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeDasharray={`${c * Math.max(0.01, Math.min(1, medal.progress))} ${c}`}
        />
      </svg>
      <MedalBadge medal={{ ...medal, earned: false }} size={size - 9} />
    </span>
  );
}

/** The avatar in a ring that fills as the level does, with the level on it. */
function LevelAvatar({
  name,
  src,
  id,
  share,
  level,
}: {
  name: string;
  src?: string;
  id: string;
  share: number;
  level: number;
}) {
  const size = 96;
  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  const filled = Math.max(0.02, Math.min(1, share));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} data-testid="level-ring">
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e7e4df" strokeWidth={3} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="#0f3d2e"
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={`${c * filled} ${c}`}
        />
      </svg>
      <div className="absolute inset-[8px]">
        <Avatar name={name || 'You'} src={src} id={id} size={size - 16} />
      </div>
      <span
        className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full border-2 border-canvas bg-accent px-2 py-px text-[12px] font-semibold text-white tabular-nums"
        aria-hidden
      >
        {level}
      </span>
    </div>
  );
}

const AXES: [keyof Attributes, string, string][] = [
  ['reach', 'Reach', 'How many people and companies you know'],
  ['warmth', 'Closeness', 'How close your closest ties are'],
  ['hustle', 'Outreach', 'First messages in the last 4 weeks, up to your weekly target'],
  ['charm', 'Replies', 'Your reply rate'],
  ['followThrough', 'Follow-ups', 'Thank-yous after calls, and follow-ups to people who had not answered'],
  ['consistency', 'Consistency', 'Weeks you hit your target in the last 12'],
];

function Hexagon({ a }: { a: Attributes }) {
  const W = 260;
  const cx0 = W / 2;
  const cy0 = 120;
  const R = 92;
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
    <figure className="mx-auto w-full max-w-[400px]" data-testid="hexagon">
      <svg
        viewBox={`-52 0 ${W + 104} 240`}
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
        <polygon points={shape} fill="#3f7a6238" stroke="#0f3d2e" strokeWidth={1.75} strokeLinejoin="round" />
        {AXES.map(([k], i) => {
          const [x, y] = pt(i, Math.max(0.04, a[k] / 100));
          return <circle key={k} cx={x} cy={y} r={2.75} fill="#0f3d2e" />;
        })}
        {AXES.map(([k, label], i) => {
          const [x, y] = pt(i, 1.17);
          const anchor = Math.abs(x - cx0) < 4 ? 'middle' : x > cx0 ? 'start' : 'end';
          return (
            <text
              key={k}
              x={x}
              y={y}
              textAnchor={anchor}
              dominantBaseline="middle"
              className="fill-[#6b655e]"
              fontSize={12}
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
  // a step nobody has reached yet says nothing: the path shows as far as it goes
  const path: [string, number][] = [
    ['Reached out', f.reachedOut],
    ['Replied', f.replied],
    ['Met', f.met],
    ['Kept in touch', f.keptInTouch],
  ];
  const steps = path.filter(([, n], i) => i < 2 || n > 0);
  const top = Math.max(1, f.reachedOut, f.replied, f.met, f.keptInTouch);
  return (
    <ol className="flex flex-col gap-3" data-testid="funnel">
      {steps.map(([label, n], i) => {
        return (
          <li key={label}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-ink-2">{label}</span>
              <span className="tabular-nums">
                <span className="font-semibold text-ink">{fmt.format(n)}</span>
              </span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-canvas-2">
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

const HEAT = ['#f1efeb', '#cfe0d7', '#8db5a2', '#3f7a62', '#0f3d2e'];
const COL = 100 / 53;

/** A year of days, a column a week from Monday. The line above it says what the day under the pointer held. */
function Year({ days }: { days: HeatDay[] }) {
  const [on, setOn] = useState<HeatDay>();
  // on a phone the year is wider than the screen: it opens on the latest weeks
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth;
  }, []);
  const first = new Date(`${days[0]?.day ?? '2026-01-01'}T12:00:00`);
  const pad = (first.getDay() + 6) % 7;
  const cells: (HeatDay | undefined)[] = [...Array(pad).fill(undefined), ...days];
  const weeks: (typeof cells)[] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const months: { at: number; label: string }[] = [];
  weeks.forEach((w, i) => {
    const d = w.find(Boolean);
    if (!d) return;
    const dt = new Date(`${d.day}T12:00:00`);
    // a month that starts in the last weeks has no room for its name
    if (dt.getDate() <= 7 && i < weeks.length - 1)
      months.push({ at: i, label: dt.toLocaleDateString('en-US', { month: 'short' }) });
  });
  const active = days.filter((d) => d.count > 0).length;
  return (
    <Section
      title="Your year"
      aside={
        <span className="text-[13px] text-ink-3 tabular-nums" data-testid="active-days">
          {on ? dayLine(on) : `${active} active ${active === 1 ? 'day' : 'days'}`}
        </span>
      }
    >
      <div ref={scroller} className="overflow-x-auto scroll-thin" data-testid="heatmap">
        <div className="min-w-[560px]" onMouseLeave={() => setOn(undefined)}>
          <div className="relative mb-1.5 h-4 text-[11px] text-ink-3">
            {months.map((m) => (
              <span key={`${m.at}-${m.label}`} className="absolute" style={{ left: `${m.at * COL}%` }}>
                {m.label}
              </span>
            ))}
          </div>
          <div className="flex">
            {weeks.map((w, i) => (
              <div key={i} className="shrink-0" style={{ width: `${COL}%` }}>
                {w.map((d, j) => (
                  <span
                    key={d?.day ?? `pad-${i}-${j}`}
                    className="block aspect-square p-[1.5px]"
                    onMouseEnter={() => setOn(d)}
                    onClick={() => setOn(d)}
                    title={d ? dayLine(d) : undefined}
                    data-day={d?.day}
                    data-level={d?.level}
                  >
                    <span
                      className="block h-full w-full rounded-[3px]"
                      style={{ background: d ? HEAT[d.level] : 'transparent' }}
                    />
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </Section>
  );
}

function dayLine(d: HeatDay): string {
  const day = new Date(`${d.day}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const n = (k: number, one: string) => (k ? `${fmt.format(k)} ${one}${k === 1 ? '' : 's'}` : undefined);
  const did = [n(d.messages, 'message'), n(d.meetings, 'meeting')].filter(Boolean).join(', ');
  return `${day} · ${did || 'nothing'}`;
}

function duration(min: number): string {
  if (min < 1) return '< 1 min';
  if (min < 60) return `${min} min`;
  if (min < 60 * 48) return `${Math.round(min / 60)} hr`;
  return `${Math.round(min / 1440)} days`;
}

/** Up to three bests, one line each; one not set yet is not listed. */
function Records({ stats }: { stats: ProfileView['stats'] }) {
  const r = stats.records;
  const rows: [string, string, string][] = [];
  if (r.fastestReplyMin !== undefined)
    rows.push(['Fastest reply', duration(r.fastestReplyMin), 'From your message to their answer']);
  if (r.busiestWeek)
    rows.push([
      'Busiest week',
      fmt.format(r.busiestWeek.count),
      `Messages and meetings, week of ${shortDay(`${r.busiestWeek.start}T12:00:00`)}`,
    ]);
  if (r.longestRelationship)
    rows.push([
      'Longest tie',
      `${fmt.format(r.longestRelationship.days)} days`,
      `${r.longestRelationship.name ?? 'Someone'}, first message to latest`,
    ]);
  if (!rows.length) return null;
  return (
    <dl className="grid grid-cols-3 gap-3" data-testid="records">
      {rows.map(([label, value, about]) => (
        <div key={label} title={about}>
          <dd className="text-[17px] font-semibold tracking-[-0.02em] text-ink tabular-nums">{value}</dd>
          <dt className="mt-0.5 text-[12px] text-ink-3">{label}</dt>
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

/** Where the student's people are: the companies and schools most of them share, as logos, and the kinds of firms. */
function Makeup({ stats }: { stats: ProfileView['stats'] }) {
  const m = stats.makeup;
  const kinds = m.firmKinds.filter((k) => k.kind !== 'other');
  const kindTotal = Math.max(
    1,
    kinds.reduce((n, k) => n + k.count, 0),
  );
  if (!m.companies.length && !m.schools.length) return null;
  return (
    <Section
      title="Where your people are"
      aside={
        <span className="text-[13px] text-ink-3 tabular-nums">
          {fmt.format(m.distinctCompanies)} {m.distinctCompanies === 1 ? 'company' : 'companies'}
        </span>
      }
    >
      <div className="flex flex-col gap-6" data-testid="makeup">
        <div className="grid grid-cols-4 @[34rem]:grid-cols-8 gap-x-2 gap-y-5">
          {[...m.companies, ...m.schools.slice(0, 3)].map((c) => (
            <div
              key={c.name}
              className="flex min-w-0 flex-col items-center text-center"
              title={`${c.name}: ${fmt.format(c.count)}`}
            >
              <CompanyLogo name={c.name} size={44} decorative className="rounded-[11px]" />
              <span className="mt-2 text-[14px] font-semibold text-ink tabular-nums">
                {fmt.format(c.count)}
              </span>
              <span className="w-full truncate text-[11.5px] text-ink-3">{shortSchool(c.name)}</span>
            </div>
          ))}
        </div>
        {kinds.length > 0 && (
          <div>
            <div className="flex h-2.5 gap-[2px] overflow-hidden rounded-full">
              {kinds.map((k, i) => (
                <span
                  key={k.kind}
                  style={{
                    width: `${(100 * k.count) / kindTotal}%`,
                    background: KIND_TONES[i % KIND_TONES.length],
                  }}
                  title={`${FIRM_LABEL[k.kind]}: ${fmt.format(k.count)}`}
                />
              ))}
            </div>
            <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3">
              {kinds.slice(0, 5).map((k, i) => (
                <li key={k.kind} className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: KIND_TONES[i % KIND_TONES.length] }}
                  />
                  {FIRM_LABEL[k.kind] ?? k.kind}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}

/** "University of California, Berkeley" is "Berkeley" under its logo; the hover has the whole name. */
const shortSchool = (name: string) =>
  name
    .replace(/^University of California,?\s*(at\s+)?/i, 'UC ')
    .replace(/^University of /i, '')
    .replace(/ (University|College)$/i, '');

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
        <MedalBadge medal={medal} size={132} />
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
