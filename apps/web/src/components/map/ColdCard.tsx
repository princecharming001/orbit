/**
 * Someone nobody connects the student to yet, in the same card a route has (RouteCardView): a dashed line where the
 * route would be, and how far out they are on LinkedIn where the route's number would be. Open, it is the same
 * timeline with the one action; closed, it is the same two lines.
 */
import type { ReactNode } from 'react';
import { Avatar, cx } from '../../ui';
import { TimelineRow, YouDot } from './RouteCardView';

const DEGREE: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd' };
export const degreeOf = (distance: number | undefined) => (distance ? DEGREE[distance] : undefined);

/** Where a route's number would be: how far out they are, in a dashed circle. */
function DegreeRing({ degree }: { degree?: string }) {
  return (
    <span
      className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center text-[11.5px] text-ink-2"
      data-testid="cold-degree"
    >
      <svg width={36} height={36} viewBox="0 0 36 36" className="absolute inset-0" aria-hidden>
        <circle
          cx="18"
          cy="18"
          r="15"
          fill="none"
          stroke="var(--color-ink-3)"
          strokeOpacity="0.5"
          strokeWidth="1.5"
          strokeDasharray="3 3.28"
        />
      </svg>
      {degree}
    </span>
  );
}

export function ColdCard({
  personId,
  name,
  photoUrl,
  nameLink,
  lines,
  closedLine,
  degree,
  selected,
  onSelect,
  action,
  testId = 'cold-card',
}: {
  personId?: string;
  name: string;
  photoUrl?: string;
  /** the name as a link, drawn with the class it is given */
  nameLink: (className: string) => ReactNode;
  /** under the name when open: what they do, then anything they share with the student */
  lines: (string | undefined)[];
  /** under the name when closed */
  closedLine?: string;
  /** "2nd", "3rd"; empty when LinkedIn has not said */
  degree?: string;
  selected: boolean;
  onSelect: () => void;
  action: ReactNode;
  testId?: string;
}) {
  const ring = (
    <button
      type="button"
      data-route-pick
      onClick={onSelect}
      aria-pressed={selected}
      aria-expanded={selected}
      aria-label={`${name}${degree ? `, ${degree} on LinkedIn` : ''}. No one connects you yet`}
      className={cx(
        'shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
        selected ? 'absolute top-3 right-3' : 'self-start',
      )}
    >
      <DegreeRing degree={degree} />
    </button>
  );
  return (
    <div
      className={cx(
        'relative border rounded-[12px] transition-colors',
        selected
          ? 'border-accent/55 bg-accent-soft/35 p-3'
          : 'border-line px-3 py-2.5 cursor-pointer hover:bg-canvas-2',
      )}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a,button')) return;
        onSelect();
      }}
      data-testid={testId}
      data-selected={selected ? 'true' : undefined}
    >
      {selected ? (
        <>
          {ring}
          <ol className="-mt-1.5 pr-12">
            <TimelineRow first last={false} dashed avatar={<YouDot />} />
            <TimelineRow
              first={false}
              last
              dashed
              avatar={<Avatar name={name} src={photoUrl} id={personId} size={28} />}
            >
              {nameLink('block truncate text-[13px] leading-[18px] font-medium text-ink')}
              {lines
                .filter((l): l is string => !!l)
                .map((l) => (
                  <span key={l} className="block truncate text-[12px] leading-[16px] text-ink-3" title={l}>
                    {l}
                  </span>
                ))}
            </TimelineRow>
          </ol>
          <div className="mt-2 pl-[38px] flex flex-wrap items-center gap-x-3 gap-y-1.5">{action}</div>
        </>
      ) : (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[12.5px]">
              <span className="inline-flex shrink-0 items-center h-[22px] px-2 rounded-full bg-ink text-white text-[11px] font-medium">
                You
              </span>
              <svg width="18" height="2" className="shrink-0" aria-hidden>
                <line
                  x1="1"
                  y1="1"
                  x2="17"
                  y2="1"
                  stroke="var(--color-ink-3)"
                  strokeOpacity="0.6"
                  strokeWidth="1.5"
                  strokeDasharray="3 3"
                />
              </svg>
              <Avatar name={name} src={photoUrl} id={personId} size={22} />
              {nameLink('min-w-0 truncate font-medium text-ink')}
            </div>
            {closedLine && (
              <div className="mt-1 truncate text-[12px] leading-[16px] text-ink-3" title={closedLine}>
                {closedLine}
              </div>
            )}
          </div>
          {ring}
        </div>
      )}
    </div>
  );
}
