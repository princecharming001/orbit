/**
 * Pieces every Discover card shares: the "Why them" block, the Match, Closeness and Reply odds meters, the "not a fit"
 * menu, the LinkedIn degree, and the skeleton shown while a page of people loads.
 */
import { type WhyPerson, type WhyReason, whyCard } from '@orbit/core';
import { ThumbsDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PersonPoint } from '../../engine/personPoints';
import { POINT_LABELS } from '../../engine/personPoints';
import { RECOMMENDATION_DISMISS_REASONS, type RecommendationDismissReason } from '../../engine/recommend';
import { cx } from '../../ui';

/** What each meter on a card means, in one line: the meters' hover text. */
export const SCORE_MEANING = {
  match: 'Match: how well they fit your goals (role, company, school).',
  reach: 'Closeness: how warm your path to them is (people you both know, an introducer, your history).',
  odds: 'Reply odds: how likely they are to answer you (seniority, what you share, a warm path, who replied before).',
} as const;

const BAND_WORDS = ['Very low', 'Low', 'Fair', 'Good', 'Strong'] as const;

/** The fifth a score out of 100 falls in, 0 for nothing: the word a screen reader hears with the number. */
const scoreBand = (pct: number): number => (pct <= 0 ? 0 : Math.max(1, Math.min(5, Math.ceil(pct / 20))));

/**
 * A score out of 100 as one thin bar under its name, so a row of cards compares at a glance. The number is in the
 * hover text and read out by screen readers.
 */
export function ScoreBar({ label, value, title }: { label: string; value: number; title: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  const word = BAND_WORDS[Math.max(0, scoreBand(pct) - 1)]!;
  return (
    <div
      title={`${title} ${pct} out of 100.`}
      role="meter"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={`${pct} out of 100, ${word.toLowerCase()}`}
      className="min-w-0"
    >
      <div className="text-[12px] leading-[1.3] text-ink-3 whitespace-nowrap">{label}</div>
      <div className="mt-1.5 h-[3px] rounded-full bg-[#e6e3de]" aria-hidden>
        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Match, Closeness and Reply odds side by side, the same on every card, so a row of cards compares at a glance. */
export function ScoreBars({
  fit,
  reach,
  odds,
  testId,
}: {
  fit: number;
  reach: number;
  odds: number;
  testId: string;
}) {
  return (
    <div className="grid grid-cols-3 gap-2" data-testid={testId}>
      <ScoreBar label="Match" value={fit} title={SCORE_MEANING.match} />
      <ScoreBar label="Closeness" value={reach} title={SCORE_MEANING.reach} />
      <ScoreBar label="Reply odds" value={odds} title={SCORE_MEANING.odds} />
    </div>
  );
}

/** What the feed is sorted by: the overall score, or one of the three scores. */
export type FeedSort = 'best' | 'match' | 'reach' | 'odds';

const SORTS: { id: FeedSort; label: string; title: string }[] = [
  { id: 'best', label: 'Best first', title: 'Match, Closeness and Reply odds together.' },
  { id: 'match', label: 'Match', title: SCORE_MEANING.match },
  { id: 'reach', label: 'Closeness', title: SCORE_MEANING.reach },
  { id: 'odds', label: 'Reply odds', title: SCORE_MEANING.odds },
];

/**
 * The sort above the feed: the overall score or one meter, as a light segmented control (the chosen one a white pill
 * on a soft track). Each option is its name alone; what it means is its tooltip, never a grey word beside it.
 */
export function FeedFilters({ sort, onSort }: { sort: FeedSort; onSort: (s: FeedSort) => void }) {
  return (
    <div className="mb-3" data-testid="discover-filters">
      <div
        role="radiogroup"
        aria-label="Sort people by"
        className="inline-flex flex-wrap items-center gap-1 rounded-full border border-line-2 bg-canvas-2 p-1"
      >
        {SORTS.map((s) => {
          const on = s.id === sort;
          return (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={on}
              title={s.title}
              onClick={() => onSort(s.id)}
              className={cx(
                'h-8 px-3 rounded-full text-[13px] inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                on ? 'bg-canvas text-ink shadow-[var(--shadow-pill)]' : 'text-ink-2 hover:text-ink',
              )}
              data-testid={`discover-sort-${s.id}`}
            >
              <span className="font-medium">{s.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Not a fit? The reasons, folded behind a thumbs-down until the student says so. */
export function DismissMenu({
  onPick,
  testId,
  className,
}: {
  onPick: (reason: RecommendationDismissReason, label: string) => void;
  testId?: string;
  className?: string;
}) {
  return (
    <details className={cx('group ml-auto', className)} data-testid={testId}>
      <summary
        className="list-none cursor-pointer w-8 h-8 rounded-full inline-flex items-center justify-center text-ink-3 hover:text-ink hover:bg-canvas-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 [&::-webkit-details-marker]:hidden"
        aria-label="Not a fit?"
        title="Not a fit? Tell Orbit why"
      >
        <ThumbsDown size={15} />
      </summary>
      <div
        className="pop-in absolute z-20 right-3 bottom-14 w-[min(280px,calc(100%-24px))] rounded-[14px] border border-line bg-canvas p-2 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.18)]"
        role="group"
        aria-label="Not a fit? Tell Orbit why"
      >
        <div className="flex flex-wrap gap-1">
          {(Object.entries(RECOMMENDATION_DISMISS_REASONS) as [RecommendationDismissReason, string][]).map(
            ([k, l]) => (
              <button
                key={k}
                type="button"
                className="px-2.5 h-7 rounded-full border border-line bg-canvas text-[12px] text-ink-2 hover:text-ink hover:border-[#d4d2ce] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
                onClick={() => onPick(k, l)}
                data-testid={`dismiss-${k}`}
              >
                {l}
              </button>
            ),
          )}
        </div>
      </div>
    </details>
  );
}

/** How many lines a card shows before Show more: the summary and three reasons (the Discover card: two). */
const WHY_SHOWN = 4;
const WHY_SHOWN_COMPACT = 3;

/**
 * A reason's text with the people it names linked to their pages. Each name is linked once, where it first appears.
 */
export function LinkedText({ text, people = [] }: { text: string; people?: WhyPerson[] }) {
  const named = people.filter((p) => p.name && text.includes(p.name));
  if (!named.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest) {
    // the name that comes first in what is left
    let hit: { at: number; p: WhyPerson } | undefined;
    for (const p of named) {
      const at = rest.indexOf(p.name);
      if (at >= 0 && (!hit || at < hit.at)) hit = { at, p };
    }
    if (!hit) {
      parts.push(rest);
      break;
    }
    if (hit.at) parts.push(rest.slice(0, hit.at));
    parts.push(
      <Link key={key++} to={`/people/${hit.p.id}`} className="text-ink underline-offset-2 hover:underline">
        {hit.p.name}
      </Link>,
    );
    rest = rest.slice(hit.at + hit.p.name.length);
    named.splice(named.indexOf(hit.p), 1);
    if (!named.length) {
      if (rest) parts.push(rest);
      break;
    }
  }
  return <>{parts}</>;
}

/**
 * Why them: one sentence on why this person is worth writing to (core whyCard), then the reasons behind it as full
 * sentences with the specifics, each from a signal in the account (core whyThem). The summary and three reasons show;
 * Show more opens the rest in place, with what else is worth knowing about them (the points). Discover shows nobody
 * without a specific reason, so no card fills the space with how little is known. The folded lines stay in the page
 * (hidden), so search and screen readers find them.
 *
 * `compact` (Discover): the sentence starts with the person and names the people it mentions as links, no line says
 * it again, and the summary and two lines show, so a card stays short and no two cards open the same way.
 */
export function WhyThem({
  reasons,
  points = [],
  firstName,
  testId,
  compact,
}: {
  reasons: WhyReason[];
  points?: PersonPoint[];
  /** their first name, for the summary sentence */
  firstName?: string;
  testId: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { summary, bullets, summaryPeople } = whyCard(reasons, firstName, { compact });
  const room = (compact ? WHY_SHOWN_COMPACT : WHY_SHOWN) - (summary ? 1 : 0);
  const lead = bullets.slice(0, room);
  const rest = bullets.slice(room);
  // a point that says what a reason already says is left out: the same words, or a new role the reasons name
  const changed = reasons.some((r) => r.kind === 'role_change');
  const extra = points.filter(
    (pt) =>
      !reasons.some((r) => r.text.replace(/\.$/, '').toLowerCase() === pt.text.toLowerCase()) &&
      !(changed && pt.kind === 'timing'),
  );
  const hidden = rest.length + extra.length;
  const line = (r: WhyReason, i: number, folded: boolean) => (
    <li
      key={`${r.kind}-${i}`}
      className={cx(
        'flex items-baseline gap-2 min-w-0',
        folded && !open && 'hidden',
        r.kind === 'thin' ? 'text-ink-3' : 'text-ink-2',
      )}
      data-testid="why-reason"
      data-kind={r.kind}
    >
      <span aria-hidden className="shrink-0 text-ink-3">
        {r.kind === 'thin' ? '–' : '•'}
      </span>
      <span className="min-w-0">
        <LinkedText text={r.text} people={r.people} />
      </span>
    </li>
  );
  return (
    <div data-testid={testId} className="min-w-0">
      {!compact && (
        <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3 mb-1">Why them</p>
      )}
      {summary && (
        <p className="text-[13.5px] leading-snug text-ink mb-1.5" data-testid="why-summary">
          {compact ? <LinkedText text={summary} people={summaryPeople} /> : summary}
        </p>
      )}
      <ul className="space-y-1 text-[13px] leading-snug">
        {lead.map((r, i) => line(r, i, false))}
        {rest.map((r, i) => line(r, i + room, true))}
      </ul>
      {extra.length > 0 && (
        <ul className={cx('mt-1.5 space-y-1.5 text-[13px]', !open && 'hidden')} data-testid="rec-points">
          {extra.map((pt, i) => (
            <li key={`${pt.kind}-${i}`} className="flex items-baseline gap-2.5 min-w-0">
              <span className="w-[74px] shrink-0 whitespace-nowrap text-[11.5px] text-ink-3">
                {POINT_LABELS[pt.kind]}
              </span>
              <span className="text-ink-2 min-w-0">{pt.text}</span>
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="mt-1 text-[12px] text-ink-3 hover:text-ink"
          aria-expanded={open}
          data-testid="rec-points-more"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

/** A card-shaped placeholder while a page of people loads. */
export function CardSkeleton() {
  return (
    <div
      className="bg-canvas border border-line rounded-[16px] overflow-hidden flex min-h-[236px] animate-pulse"
      aria-hidden
      data-testid="discover-skeleton"
    >
      <div className="w-[34%] max-w-[138px] shrink-0 bg-line-2" />
      <div className="flex-1 p-4 flex flex-col gap-2.5">
        <div className="h-3 w-3/5 rounded bg-line-2" />
        <div className="h-3 w-2/5 rounded bg-line-2" />
        <div className="h-3 w-11/12 rounded bg-line-2 mt-2" />
        <div className="h-9 w-32 rounded-full bg-line-2 mt-auto" />
      </div>
    </div>
  );
}
