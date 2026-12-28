/**
 * Settings → Profile: who the student is and how their search is going, on one calm column. A header card (name,
 * school, tier, ELO, connections); the ELO with its level and four months of the score; the year's progress; a
 * six-point shape of how they network; a year of activity; who is in their network; personal records; and the medals.
 *
 * Every number comes from core profile/stats.ts and elo.ts over the student's own rows, read once when the page opens
 * (engine/profile.ts). The form that edits the profile opens in a sheet from the header. Private: nothing here is
 * shown to anyone else.
 */
import { dateText } from '@orbit/core';
import {
  type Attributes,
  type HeatDay,
  MEDAL_BY_ID,
  MEDALS,
  type MedalProgress,
  type PersonalElo,
  profileSummary,
} from '@orbit/core/profile';
import { useLiveQuery } from 'dexie-react-hooks';
import { type PointerEvent, useEffect, useMemo, useState } from 'react';
import { CompanyLogo } from '../../components/CompanyLogo';
import { Logo } from '../../components/Logo';
import {
  keptProfile,
  liveMarks,
  loadProfile,
  MOMENT_IDS,
  type MomentId,
  markAllSeen,
  momentsOf,
  type ProfileView,
  recordEarned,
  setMoment,
} from '../../engine/profile';
import { useSession } from '../../state/session';
import { Avatar, Button, cx, Drawer, Input, Label, Skeleton } from '../../ui';
import { Elo } from './Elo';
import { Growth } from './Growth';
import { MedalBadge } from './medals';
import { Section } from './Section';
import './profile.css';

const fmt = new Intl.NumberFormat('en-US');
const shortDay = (iso?: string) =>
  iso ? dateText(new Date(iso), 'en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : undefined;

/** The page as it was last worked out in this visit: opening it again shows it at once. */
let shown: { userId: string; view: ProfileView } | undefined;

export function ProfilePage({ onEdit }: { onEdit: () => void }) {
  const user = useSession().user!;
  const [view, setView] = useState<ProfileView | undefined>(() =>
    shown?.userId === user.id ? shown.view : undefined,
  );
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const marks = useLiveQuery(() => liveMarks(user.id), [user.id]);
  useEffect(() => {
    let stale = false;
    let fresh = false;
    const show = (v: ProfileView) => {
      shown = { userId: user.id, view: v };
      setView(v);
    };
    // what the page said last time, while the server is asked for the rest
    if (shown?.userId !== user.id)
      void keptProfile(user.id)
        .then((v) => {
          if (v && !stale && !fresh) show(v);
        })
        .catch(() => undefined);
    void (async () => {
      const v = await loadProfile(user.id).catch(() => undefined);
      if (stale) return;
      setFailed(!v);
      if (!v) return;
      fresh = true;
      show(v);
      // opening the page records what is earned and counts it as seen: the dot on the nav goes out
      await recordEarned(user.id, v.medals);
      await markAllSeen(user.id);
    })();
    return () => {
      stale = true;
    };
  }, [user.id, attempt]);
  // a big moment marked here changes the medals at once, without reading every row again
  const summary = useMemo(
    () => (view && marks ? profileSummary(view.input, view.stats, momentsOf(marks)) : view),
    [view, marks],
  );

  if (failed && !view)
    return (
      <div className="mx-auto max-w-[712px] py-10 text-center" data-testid="profile-failed">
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
  const { stats, elo } = view;
  const active = stats.heatmap.filter((d) => d.count > 0).length;

  return (
    <div className="@container mx-auto max-w-[712px] pb-10" data-testid="profile-page">
      <Card people={stats.headline.people} elo={elo} onEdit={onEdit} />

      <Elo elo={elo} />

      <Section title="Your progress">
        <Growth progress={stats.progress} />
      </Section>

      <Section title="How you network">
        <div className="flex flex-wrap items-center justify-between gap-6">
          <Hexagon a={stats.attributes} />
          <div
            className="flex w-full gap-14 @[36rem]:w-[200px] @[36rem]:flex-col @[36rem]:gap-7"
            data-testid="funnel"
          >
            <Count value={stats.funnel.reachedOut} label="Reached out" />
            <Count value={stats.funnel.replied} label="Replied" />
          </div>
        </div>
      </Section>

      <Section
        title="Your year"
        aside={
          <span className="text-[15px] text-ink-3 tabular-nums" data-testid="active-days">
            {active} active {active === 1 ? 'day' : 'days'}
          </span>
        }
      >
        <Heatmap days={stats.heatmap} />
      </Section>

      <Network makeup={stats.makeup} />

      <Section title="Personal records">
        <Records stats={stats} />
      </Section>

      <Medals medals={summary.medals} userId={user.id} />
    </div>
  );
}

/** The header, with the calm of a good card: one surface, who they are on top, three facts along the bottom. */
function Card({ people, elo, onEdit }: { people: number; elo: PersonalElo; onEdit: () => void }) {
  const user = useSession().user!;
  // the card leans a little toward the mouse
  const lean = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const r = e.currentTarget.parentElement!.getBoundingClientRect();
    e.currentTarget.classList.add('on');
    e.currentTarget.style.setProperty('--ry', `${((e.clientX - r.left) / r.width - 0.5) * 5}deg`);
    e.currentTarget.style.setProperty('--rx', `${-((e.clientY - r.top) / r.height - 0.5) * 4}deg`);
  };
  const rest = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.classList.remove('on');
    e.currentTarget.style.removeProperty('--rx');
    e.currentTarget.style.removeProperty('--ry');
  };
  return (
    <div className="pf-card-box">
      <div className="pf-card" onPointerMove={lean} onPointerLeave={rest}>
        <Rings />
        <header className="pf-who">
          <span className="pf-photo">
            <Avatar name={user.fullName || 'You'} src={user.avatarUrl} id={user.id} size={72} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="pf-name truncate text-ink" data-testid="profile-name-heading">
              {user.fullName || 'Your name'}
            </h1>
            {user.school && (
              <div className="pf-school">
                <CompanyLogo name={user.school} domain={user.schoolDomain} size={20} decorative />
                <span className="truncate">{user.school}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onEdit}
            className="shrink-0 rounded-md p-2 text-[15px] font-medium text-ink hover:text-accent"
            data-testid="profile-edit"
          >
            Edit
          </button>
          <Logo size={34} />
        </header>
        <div className="pf-facts">
          <div data-testid="profile-level">
            <b>{elo.level.name}</b>
            <span>Tier</span>
          </div>
          <div>
            <b>{fmt.format(elo.elo)}</b>
            <span>ELO</span>
          </div>
          <div data-testid="stat-people">
            <b>{fmt.format(people)}</b>
            <span>Connections</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Five loose bands of thread behind the card's words, the same every time. */
const RINGS = (() => {
  let seed = 7;
  const near = (a: number) => {
    seed = (seed * 16807) % 2147483647;
    return ((seed / 2147483647) * 2 - 1) * a;
  };
  return [
    [120, 40, 5],
    [185, 64, 7],
    [262, 94, 8],
    [350, 130, 9],
    [450, 172, 9],
  ].flatMap(([rx, ry, n]) =>
    Array.from({ length: n! }, (_, j) => ({
      cx: 398 + near(1.5),
      cy: 150 + near(1.5),
      rx: rx! + j * 2.3 + near(1),
      ry: ry! + j * 2.1 + near(1),
      turn: -24 + near(1.6),
    })),
  );
})();

function Rings() {
  return (
    <svg
      className="pf-rings"
      viewBox="0 0 500 315"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      stroke="#0f3d2e"
      strokeWidth={0.7}
      aria-hidden
    >
      {RINGS.map((r) => (
        <ellipse
          key={`${r.rx}`}
          cx={r.cx}
          cy={r.cy}
          rx={r.rx}
          ry={r.ry}
          transform={`rotate(${r.turn} 398 150)`}
        />
      ))}
    </svg>
  );
}

function Count({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <div className="text-[34px] font-medium leading-none tracking-[-0.045em] tabular-nums text-ink">
        {fmt.format(value)}
      </div>
      <div className="mt-2.5 text-[15px] text-ink-2">{label}</div>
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
    <figure className="w-full max-w-[430px]" data-testid="hexagon">
      <svg
        viewBox="-42 6 344 226"
        className="block w-full overflow-visible"
        role="img"
        aria-label={AXES.map(([k, l]) => `${l} ${a[k]}`).join(', ')}
      >
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <polygon key={f} points={ring(f)} fill="none" stroke="#e7e4df" strokeWidth={0.8} />
        ))}
        {AXES.map((_, i) => {
          const [x, y] = pt(i, 1);
          return <line key={i} x1={cx0} y1={cy0} x2={x} y2={y} stroke="#eeebe6" strokeWidth={0.8} />;
        })}
        <polygon points={shape} fill="#0f3d2e14" stroke="#0f3d2e" strokeWidth={1.3} strokeLinejoin="round" />
        {AXES.map(([k], i) => {
          const [x, y] = pt(i, Math.max(0.04, a[k] / 100));
          return <circle key={k} cx={x} cy={y} r={2.4} fill="#0f3d2e" />;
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
              fontSize={11.5}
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

const HEAT = ['#f3f1ee', '#cfe0d7', '#8db5a2', '#3f7a62', '#0f3d2e'];

function Heatmap({ days }: { days: HeatDay[] }) {
  // columns are weeks starting Monday; the first column is padded so each row is one weekday
  const first = new Date(`${days[0]?.day ?? '2026-01-01'}T12:00:00`);
  const pad = (first.getDay() + 6) % 7;
  const weeks = Math.ceil((pad + days.length) / 7);
  const step = 712 / weeks;
  const top = 30;
  // a month is named over the first week that starts in it
  const months = days.flatMap((d, i) => {
    const at = pad + i;
    const date = new Date(`${d.day}T12:00:00`);
    // (not over the last two, where its name would run off the side)
    return at % 7 === 0 && date.getDate() <= 7 && at / 7 <= weeks - 2
      ? [{ week: at / 7, label: dateText(date, 'en-US', { month: 'short' }) }]
      : [];
  });
  return (
    <div
      // on a phone the year scrolls sideways: it opens on the latest weeks
      ref={(el) => {
        if (el) el.scrollLeft = el.scrollWidth;
      }}
      className="overflow-x-auto scroll-thin"
      data-testid="heatmap"
    >
      <svg
        viewBox={`0 0 712 ${(top + 7 * step).toFixed(0)}`}
        className="block w-full min-w-[640px]"
        role="img"
        aria-label={`Your year, ${days.filter((d) => d.count > 0).length} active days`}
      >
        {months.map((m) => (
          <text key={m.week} x={m.week * step} y={13} fontSize={13} className="fill-ink-3">
            {m.label}
          </text>
        ))}
        {days.map((d, i) => (
          <rect
            key={d.day}
            x={Math.floor((pad + i) / 7) * step + 1.2}
            y={top + ((pad + i) % 7) * step + 1.2}
            width={step - 2.4}
            height={step - 2.4}
            rx={4}
            fill={HEAT[d.level]}
          >
            <title>{`${d.count} sent or met on ${shortDay(`${d.day}T12:00:00`)}`}</title>
          </rect>
        ))}
      </svg>
    </div>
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
};
const SHADES = ['#0f3d2e', '#3f7a62', '#7fab98', '#a9c7ba', '#c6dad1', '#dde9e3'];

function Network({ makeup: m }: { makeup: ProfileView['stats']['makeup'] }) {
  const kinds = m.firmKinds.filter((k) => k.kind !== 'other');
  const total = kinds.reduce((n, k) => n + k.count, 0);
  return (
    <Section
      title="Your network"
      aside={
        <span className="text-[15px] text-ink-3 tabular-nums">
          {fmt.format(m.distinctCompanies)} {m.distinctCompanies === 1 ? 'company' : 'companies'}
        </span>
      }
    >
      <div data-testid="makeup">
        <div className="flex h-[22px] gap-[3px]">
          {kinds.length ? (
            kinds.map((k, i) => (
              <span
                key={k.kind}
                className="rounded-[5px]"
                style={{ flex: k.count, background: SHADES[i % SHADES.length] }}
              />
            ))
          ) : (
            <span className="flex-1 rounded-[5px] bg-canvas-2" />
          )}
        </div>
        {kinds.length > 0 && (
          <ul className="mt-[18px] grid grid-cols-2 gap-2.5 text-[15px] text-ink @[36rem]:flex @[36rem]:flex-wrap @[36rem]:justify-between">
            {kinds.map((k, i) => (
              <li key={k.kind} className="flex items-center gap-2">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: SHADES[i % SHADES.length] }}
                />
                {FIRM_LABEL[k.kind] ?? k.kind}
                <span className="text-ink-3 tabular-nums">{Math.round((100 * k.count) / total)}%</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

/** A length of time as one number and its unit. */
function inUnits(sec: number): [number, string] {
  if (sec < 90) return [sec, 'sec'];
  if (sec < 90 * 60) return [Math.round(sec / 60), 'min'];
  if (sec < 48 * 3600) return [Math.round(sec / 3600), 'hr'];
  return [Math.round(sec / 86_400), 'days'];
}

function Records({ stats }: { stats: ProfileView['stats'] }) {
  const r = stats.records;
  const days = (n: number) => (n === 1 ? 'day' : 'days');
  const long = r.longestRelationship;
  const fast = r.fastestReplySec === undefined ? undefined : inUnits(r.fastestReplySec);
  const tiles: [string, number, string, string][] = [
    [
      'long',
      long?.days ?? 0,
      days(long?.days ?? 0),
      long?.name ? `Longest relationship, ${long.name}` : 'Longest relationship',
    ],
    ['run', r.longestRun ?? 0, days(r.longestRun ?? 0), 'Active in a row'],
    ['fast', fast?.[0] ?? 0, fast?.[1] ?? '', fast ? 'Fastest reply' : 'Replies timed so far'],
    ['day', r.busiestDay?.count ?? 0, '', 'Sent in a day'],
  ];
  return (
    <div className="pf-records" data-testid="records">
      {tiles.map(([key, n, unit, label]) => (
        <div key={key} className="pf-record">
          <p>
            <b>{fmt.format(n)}</b>
            {unit && <i>{unit}</i>}
          </p>
          <span>{label}</span>
        </div>
      ))}
    </div>
  );
}

/** How many medals show before the rest are opened. */
const SHOWN = 15;

function Medals({ medals, userId }: { medals: MedalProgress[]; userId: string }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string>();
  const [moment, setOpenMoment] = useState<string>();
  const byId = new Map(medals.map((m) => [m.id, m]));
  const list = MEDALS.map((d) => byId.get(d.id)!).sort((a, b) => Number(b.earned) - Number(a.earned));
  const earned = medals.filter((m) => m.earned).length;
  return (
    <Section
      title="Medals"
      aside={
        <button
          type="button"
          onClick={() => setAll((x) => !x)}
          aria-expanded={all}
          className="rounded-md text-[15px] text-ink-3 tabular-nums hover:text-ink"
          data-testid="medal-count"
        >
          {earned} of {MEDALS.length}
        </button>
      }
    >
      <div className="grid grid-cols-3 gap-x-2 gap-y-[34px] @[36rem]:grid-cols-5" data-testid="medal-grid">
        {list.slice(0, all ? undefined : SHOWN).map((m, i) => {
          const def = MEDAL_BY_ID.get(m.id)!;
          const mystery = def.hidden && !m.earned;
          const marked = (MOMENT_IDS as readonly string[]).includes(m.id);
          const left = m.need !== undefined && (m.have ?? 0) < m.need;
          return (
            <button
              key={m.id}
              type="button"
              className={cx(
                'pf-medal flex flex-col items-center gap-2 rounded-xl text-center text-[14.5px] font-medium leading-[1.3]',
                m.earned ? 'text-ink' : 'text-ink-3',
                i >= SHOWN && 'pf-more',
              )}
              aria-expanded={marked ? undefined : open === m.id}
              aria-haspopup={marked ? 'dialog' : undefined}
              onClick={() => (marked ? setOpenMoment(m.id) : setOpen((o) => (o === m.id ? undefined : m.id)))}
              data-testid={`medal-${m.id}`}
            >
              <MedalBadge medal={m} className="w-[104px] max-w-[92%]" />
              <span>
                {mystery ? 'Hidden' : def.name}
                {!marked && (
                  <span className="pf-how">
                    {mystery ? 'It shows itself when you earn it' : def.how}
                    {!mystery && left && `, ${fmt.format(m.have ?? 0)} of ${fmt.format(m.need!)}`}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <MomentSheet
        medal={moment ? byId.get(moment) : undefined}
        onClose={() => setOpenMoment(undefined)}
        userId={userId}
      />
    </Section>
  );
}

/** A big moment (a referral, an interview, an offer) is the student's own to mark, with its day. */
function MomentSheet({
  medal,
  onClose,
  userId,
}: {
  medal?: MedalProgress;
  onClose: () => void;
  userId: string;
}) {
  const today = dateText(new Date(), 'en-CA', {});
  const [day, setDay] = useState('');
  useEffect(() => {
    setDay(medal?.earnedAt ? medal.earnedAt.slice(0, 10) : today);
  }, [medal?.id]);
  if (!medal) return null;
  const id = medal.id as MomentId;
  return (
    <Drawer open onClose={onClose} title={MEDAL_BY_ID.get(id)!.name} width={420} testId="medal-sheet">
      <div className="flex justify-center pt-2">
        <MedalBadge medal={medal} size={132} />
      </div>
      <div className="mt-8">
        <Label htmlFor="moment-day">When it happened</Label>
        <Input id="moment-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} max={today} />
        <div className="mt-4 flex gap-2">
          <Button
            variant="dark"
            size="sm"
            onClick={() => void setMoment(userId, id, day || undefined)}
            data-testid="moment-save"
          >
            {medal.earned ? 'Change the day' : 'Mark it'}
          </Button>
          {medal.earned && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void setMoment(userId, id, undefined)}
              data-testid="moment-clear"
            >
              Take it back
            </Button>
          )}
        </div>
      </div>
    </Drawer>
  );
}

function ProfileLoading() {
  return (
    <div className="mx-auto max-w-[712px]" data-testid="profile-loading">
      <Skeleton className="aspect-[712/272] w-full rounded-[23px]" />
      <Skeleton className="mt-[68px] h-6 w-24" />
      <Skeleton className="mt-6 h-[232px] w-full rounded-[14px]" />
    </div>
  );
}
