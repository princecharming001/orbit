/**
 * The roles as a list of cards, each read at a glance: the title, the company with its place and pay on one quiet
 * line, the fit as a ring (the number only; the words are its hover), the way in as the one other line in ink (who
 * the student knows there, alumni, or who could introduce them; nothing when there is none), and one time signal
 * (the deadline when the posting gives one, otherwise when it was posted). A status shows once the student has
 * acted. Save and a three-dot menu come up on hover; the arrows (or j and k) move through the list, Enter opens, S
 * saves, X says not for me.
 */
import type { DismissReason, JobPay, RoleMatch } from '@orbit/core';
import { Bookmark, BookmarkCheck, Check, ExternalLink } from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import {
  BAND_WORDS,
  DISMISS_REASONS,
  ESTIMATED_WORDS,
  introsOf,
  pathOf,
  type RoleIntro,
  type RolePath,
  timeSignal,
  type WayIn,
  wayInOf,
  whereWords,
} from '../../engine/roles';
import { Avatar, cx, Skeleton } from '../../ui';
import { RowMenu } from '../../ui/RowMenu';
import { CompanyLogo } from '../CompanyLogo';
import { STATUS_WORDS } from './parts';

/** The fit out of 100 as a ring, in its band's tone; a dashed ring with no number when not read closely. */
export function FitRing({
  match,
  size = 40,
  stretch,
}: {
  match: Pick<RoleMatch, 'fit'>;
  size?: number;
  stretch?: boolean;
}) {
  const f = match.fit;
  const r = size / 2 - 2.5;
  const c = 2 * Math.PI * r;
  if (!f)
    return (
      <span
        className="relative inline-flex shrink-0 items-center justify-center text-[11px] text-ink-3"
        style={{ width: size, height: size }}
        title="Not read closely yet. Ranked by the level, the place and the skills it names."
        role="img"
        aria-label="Not read closely yet"
        data-testid="role-fit-rough"
      >
        <svg width={size} height={size} className="absolute inset-0" aria-hidden>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--color-line)"
            strokeWidth={2}
            strokeDasharray="3 3"
          />
        </svg>
        <span aria-hidden>?</span>
      </span>
    );
  const tone =
    f.score >= 65 ? 'var(--color-accent)' : f.score >= 50 ? 'var(--color-warn)' : 'var(--color-ink-3)';
  const arc = (c * f.score) / 100;
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      title={
        f.estimated
          ? `About ${f.score} out of 100. ${ESTIMATED_WORDS}`
          : `${f.score} out of 100, ${(BAND_WORDS[f.band] ?? '').toLowerCase()}${stretch ? ', a stretch' : ''}. Fit on paper: how well what you wrote matches what the posting asks, not a chance of an offer.`
      }
      role="img"
      aria-label={
        f.estimated
          ? `Fit about ${f.score} out of 100, estimated from the listing`
          : `Fit ${f.score} out of 100, ${BAND_WORDS[f.band]}`
      }
      data-testid="role-fit"
      data-score={f.score}
      data-estimated={f.estimated ? 'true' : undefined}
    >
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-line-2)" strokeWidth={3} />
        {/* the arc draws once when the ring first shows (styles: .ring-draw) */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={tone}
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={`${arc} ${c}`}
          className="ring-draw"
          style={{ '--ring-arc': arc, '--ring-all': c } as CSSProperties}
        />
      </svg>
      <span
        className="relative font-semibold tabular-nums leading-none"
        style={{ fontSize: Math.round(size * (f.score >= 100 ? 0.3 : 0.36)) }}
      >
        {f.score}
      </span>
    </span>
  );
}

/** "$45/hr", "$120k to $150k". */
export function payWords(pay?: JobPay): string {
  if (!pay || (pay.min === undefined && pay.max === undefined)) return '';
  const cur = !pay.currency || pay.currency === 'USD' ? '$' : `${pay.currency} `;
  const n = (v: number) =>
    pay.per === 'hour'
      ? `${cur}${Math.round(v)}`
      : v >= 1000
        ? `${cur}${Math.round(v / 1000)}k`
        : `${cur}${v}`;
  const per = pay.per === 'hour' ? '/hr' : pay.per === 'month' ? '/mo' : '';
  if (pay.min !== undefined && pay.max !== undefined && pay.max !== pay.min)
    return `${n(pay.min)} to ${n(pay.max)}${per}`;
  return `${n((pay.min ?? pay.max)!)}${per}`;
}

/** "2d", "3w", "Today": when it was posted, short enough for a table's corner. */
export function agoWords(iso?: string, now = new Date()): string {
  const at = Date.parse(iso ?? '');
  if (!at) return '';
  const days = Math.floor((now.getTime() - at) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days < 7) return `${days}d`;
  if (days < 60) return `${Math.round(days / 7)}w`;
  return `${Math.round(days / 30)}mo`;
}

/**
 * Where the role is and what it pays, the two facts beside the company: the place (how remote it is said with it),
 * and the pay only when the posting gives it. The level and the kind of job are left out: the search already kept
 * to the ones the student asked for.
 */
export function factsOf(m: RoleMatch): string[] {
  return [placeWords(m.job), payWords(m.job.pay)].filter(Boolean);
}

/** "New York", "New York +1", "San Francisco, hybrid", "Remote": the place in as few words as say it. */
export function placeWords(j: RoleMatch['job']): string {
  const place = whereWords(j).place.replace(/ and (\d+) more$/, ' +$1');
  return j.remote === 'hybrid' && place && place !== 'Hybrid' ? `${place}, hybrid` : place;
}

/**
 * The company with the place and the pay, on one quiet line. Where there is no room for all three (a narrow phone)
 * the line wraps between facts instead of cutting one off.
 */
export function FactsLine({
  match: m,
  company,
  className,
  testId = 'role-facts',
}: {
  match: RoleMatch;
  /** the company as the line shows it: its name, or a link to its page */
  company: ReactNode;
  className?: string;
  testId?: string;
}) {
  const place = placeWords(m.job);
  const pay = payWords(m.job.pay);
  // each fact after the company carries its dot in its own left padding: when a fact wraps to the next line the
  // dot falls outside the line's clipped edge, so a line never starts with one
  const dot = (
    <span className="absolute left-[5px]" aria-hidden>
      ·
    </span>
  );
  return (
    <span className={cx('block overflow-hidden', className)}>
      <span className="-ml-3.5 flex flex-wrap items-baseline">
        <span className="max-w-full truncate pl-3.5">{company}</span>
        {(place || pay) && (
          <span className="contents" data-testid={testId}>
            {place && (
              <span className="relative max-w-full truncate pl-3.5">
                {dot}
                {place}
              </span>
            )}
            {pay && (
              <span className="relative max-w-full truncate pl-3.5">
                {dot}
                {pay}
              </span>
            )}
          </span>
        )}
      </span>
    </span>
  );
}

/** Faces, overlapping a little. */
function Faces({ people }: { people: { id: string; name: string; photoUrl?: string }[] }) {
  return (
    <span className="flex shrink-0 -space-x-1.5">
      {people.slice(0, 3).map((p) => (
        <span key={p.id} className="rounded-full ring-2 ring-[var(--row,var(--color-canvas))]">
          <Avatar name={p.name} src={p.photoUrl} id={p.id} size={18} />
        </span>
      ))}
    </span>
  );
}

const first = (name: string) => name.split(' ')[0] ?? name;

/** The way in, in a few words: who they know there, alumni, or who could introduce them. Nothing when there is none. */
export function wayInWords(
  path: RolePath,
  intros?: RoleIntro[],
):
  | {
      words: string;
      kind: 'known' | 'alumni' | 'intro';
      faces: { id: string; name: string; photoUrl?: string }[];
    }
  | undefined {
  if (path.known.length) {
    const more = path.known.length - 1;
    return {
      words: more
        ? `You know ${first(path.known[0]!.name)} +${more}`
        : `You know ${first(path.known[0]!.name)} there`,
      kind: 'known',
      faces: path.known,
    };
  }
  if (path.alumni.length)
    return {
      words: path.alumni.length === 1 ? `${path.alumni[0]!.name}, an alum` : `${path.alumni.length} alumni`,
      kind: 'alumni',
      faces: path.alumni,
    };
  const best = intros?.[0];
  if (!best) return undefined;
  return {
    words: `Intro through ${first(best.via.name)}`,
    kind: 'intro',
    faces: [...new Map(intros!.map((i) => [i.via.id, i.via])).values()],
  };
}

/** The way in on a card: faces and a few words in ink, the line after the title that says how to get in. */
export function WayInLine({ path, intros }: { path: RolePath; intros?: RoleIntro[] }) {
  const way: WayIn = wayInOf(path, intros);
  const w = wayInWords(path, intros);
  if (way === 'none' || !w) return null;
  return (
    <span
      className="flex min-w-0 max-w-full items-center gap-2 text-[13px] font-medium leading-[18px] text-ink"
      data-testid="role-path"
      data-kind={w.kind}
      data-way={way}
    >
      <Faces people={w.faces} />
      <span className="truncate">{w.words}</span>
    </span>
  );
}

export function RoleCard({
  match: m,
  path,
  intros,
  active,
  stretch,
  busy,
  onOpen,
  onSave,
  onDismiss,
}: {
  match: RoleMatch;
  path: RolePath;
  intros?: RoleIntro[];
  active?: boolean;
  stretch?: boolean;
  busy?: boolean;
  onOpen: () => void;
  onSave: () => void;
  onDismiss: (r: DismissReason) => void;
}) {
  const j = m.job;
  const saved = m.status !== 'new' && m.status !== 'dismissed';
  // only once the student has acted on it
  const status = saved ? STATUS_WORDS[m.status] : undefined;
  const way = wayInOf(path, intros) !== 'none';
  const closed = !!j.closedAt || m.state === 'gone';
  const time = closed ? undefined : timeSignal(j);
  return (
    <li
      className={cx(
        'group relative grid cursor-pointer grid-cols-[36px_minmax(0,1fr)_auto] gap-x-3 px-4 py-3.5 transition-colors',
        // the open card: a soft fill and a short ink bar on its edge
        active
          ? 'bg-canvas-2 [--row:var(--color-canvas-2)] before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-ink'
          : 'hover:bg-canvas-2/60 hover:[--row:color-mix(in_srgb,var(--color-canvas-2)_60%,var(--color-canvas))]',
      )}
      onClick={onOpen}
      data-testid="role-row"
      data-id={m.id}
      data-active={active ? 'true' : undefined}
      aria-current={active ? 'true' : undefined}
    >
      <span className="row-span-2 mt-0.5 flex h-9 w-9 items-center self-start justify-center overflow-hidden rounded-[8px] bg-canvas-2">
        <CompanyLogo name={j.companyName} domain={j.companyDomain} size={36} decorative />
      </span>
      <span className="min-w-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
          className="line-clamp-2 max-w-full text-left text-[15px] font-medium leading-[20px] text-ink focus-visible:underline focus-visible:outline-none"
          title={j.title}
          data-testid="role-title"
        >
          {j.title}
        </button>
        <FactsLine
          match={m}
          company={<span data-testid="role-company">{j.companyName}</span>}
          className="mt-0.5 text-[13px] leading-[18px] text-ink-3"
        />
      </span>
      <span className="row-span-1 flex items-start">
        <FitRing match={m} stretch={stretch} />
      </span>
      {/* the last line runs under the ring: the way in on the left, the time (and what they did) on the right */}
      {(way || status || closed || time) && (
        <span className="col-span-2 col-start-2 mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @[44rem]:flex-nowrap">
          <WayInLine path={path} intros={intros} />
          <span className="ml-auto flex shrink-0 basis-full items-center justify-end gap-2 text-[12px] leading-[18px] text-ink-3 @[44rem]:basis-auto">
            {status && (
              <span className="inline-flex items-center gap-1 font-medium text-ink" data-testid="role-status">
                {m.status === 'saved' ? (
                  <BookmarkCheck size={12} aria-hidden />
                ) : (
                  <Check size={12} strokeWidth={2.5} aria-hidden />
                )}
                {status}
              </span>
            )}
            {closed ? (
              <span data-testid="role-closed">No longer listed</span>
            ) : (
              time && (
                <span
                  className={cx(time.soon && 'font-medium text-ink')}
                  data-testid="role-time"
                  data-kind={time.kind}
                >
                  {time.text}
                </span>
              )
            )}
          </span>
        </span>
      )}
      {/* Save and the menu come up over the card's corner on hover or focus; a phone has them in the open role */}
      <span
        className={cx(
          'absolute right-[60px] top-2.5 hidden items-center bg-[var(--row,var(--color-canvas))] pl-1 transition-opacity @[44rem]:flex',
          // a soft edge on the left, so a long title under them reads as covered and not cut
          'before:pointer-events-none before:absolute before:inset-y-0 before:-left-6 before:w-6 before:bg-[linear-gradient(to_right,transparent,var(--row,var(--color-canvas)))]',
          'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
        )}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSave();
          }}
          disabled={busy}
          aria-pressed={saved}
          aria-label={saved ? `Saved ${j.title}` : `Save ${j.title}`}
          title={saved ? 'Saved' : 'Save'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-ink-3 hover:bg-canvas hover:text-ink"
          data-testid="role-save"
        >
          {saved ? <BookmarkCheck size={16} className="text-ink" /> : <Bookmark size={16} />}
        </button>
        <RowMenu
          label={`More for ${j.title}`}
          items={[
            ...DISMISS_REASONS.map((r) => ({
              label: r.label,
              onSelect: () => onDismiss(r.value),
              testId: `role-card-dismiss-${r.value}`,
            })),
            ...(j.url
              ? [
                  {
                    label: 'Open posting',
                    icon: <ExternalLink size={13} className="text-ink-3" aria-hidden />,
                    onSelect: () => window.open(j.url, '_blank', 'noopener,noreferrer'),
                  },
                ]
              : []),
          ]}
          testId="role-card-menu"
        />
      </span>
    </li>
  );
}

/** The cards, with the keyboard: arrows or j and k move, Enter opens, S saves, X says not for me (other reason). */
export function RoleCards({
  rows,
  paths,
  intros,
  active,
  stretch,
  busy,
  onActive,
  onOpen,
  onSave,
  onDismiss,
}: {
  rows: RoleMatch[];
  paths?: Map<string, RolePath>;
  intros?: Map<string, RoleIntro[]>;
  active?: string;
  stretch?: Set<string>;
  busy?: string;
  onActive: (id: string) => void;
  onOpen: (m: RoleMatch) => void;
  onSave: (m: RoleMatch) => void;
  onDismiss: (m: RoleMatch, r: DismissReason) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const at = Math.max(
    0,
    rows.findIndex((r) => r.id === active),
  );
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest('[role="menu"]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = rows[at];
    const step = e.key === 'ArrowDown' || e.key === 'j' ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0;
    if (step) {
      e.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, (active ? at : -1) + step))];
      if (next) onActive(next.id);
      return;
    }
    if (!cur) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpen(cur);
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      onSave(cur);
    } else if (e.key === 'x' || e.key === 'X') {
      e.preventDefault();
      onDismiss(cur, 'other');
    }
  };
  return (
    <ul
      ref={list}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the list takes the keyboard (arrows, Enter, S, X)
      tabIndex={0}
      aria-label="Roles"
      onKeyDown={onKey}
      className="divide-y divide-line-2 focus-visible:outline-none"
      data-testid="roles-list"
    >
      {rows.map((m) => (
        <RoleCard
          key={m.id}
          match={m}
          path={pathOf(paths, m.job.companyName)}
          intros={introsOf(intros, m.job.companyName)}
          active={m.id === active}
          stretch={stretch?.has(m.id)}
          busy={busy === m.id}
          onOpen={() => onOpen(m)}
          onSave={() => onSave(m)}
          onDismiss={(r) => onDismiss(m, r)}
        />
      ))}
    </ul>
  );
}

/** The list while the first roles are read: the card's own shape (logo, two lines, a ring, the last line). */
export function RoleCardsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <ul className="loading-in divide-y divide-line-2" data-testid="roles-skeleton" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="grid grid-cols-[36px_minmax(0,1fr)_auto] gap-x-3 px-4 py-3.5">
          <Skeleton className="row-span-2 mt-0.5 h-9 w-9 !rounded-[8px]" />
          <span className="space-y-2 py-0.5">
            <Skeleton className="h-3.5" style={{ width: `${58 + ((i * 17) % 30)}%` }} />
            <Skeleton className="h-3" style={{ width: `${40 + ((i * 11) % 25)}%` }} />
          </span>
          <Skeleton className="h-10 w-10 !rounded-full" />
          <span className="col-span-2 col-start-2 mt-2.5 flex justify-between">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-3 w-20" />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A list with nothing in it (nothing saved, nothing applied to, no role past the filters): the list's own frame, a
 * small mark, what is so, and the one way on.
 */
export function RolesEmpty({
  icon,
  title,
  body,
  action,
  testId,
}: {
  icon: ReactNode;
  title: string;
  body?: string;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      className="flex flex-col items-center rounded-[14px] border border-line bg-canvas px-6 py-16 text-center"
      data-testid={testId}
    >
      <span className="mb-4 flex h-10 w-10 items-center justify-center rounded-[10px] bg-canvas-2 text-ink-2">
        {icon}
      </span>
      <p className="text-[15px] font-medium">{title}</p>
      {body && <p className="mt-1 max-w-[38ch] text-[13px] text-ink-3">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
