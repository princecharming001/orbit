import type { ChatStage, Person } from '@orbit/core';
import {
  ACTIVE_STAGES,
  CLOSED_STAGES,
  companyDisplayName,
  normalizeCompany,
  STAGE_LABELS,
} from '@orbit/core';
import { Building2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { companyGroupKey, NO_COMPANY } from '../../engine/peopleTable';
import { Avatar, EmptyState } from '../../ui';
import { CompanyLogo, NoCompanyIcon } from '../CompanyLogo';
import type { ChatRow } from './PipelineBoard';
import { STAGE_COLOR } from './shared';

export { companyGroupKey };

const STAGE_ORDER: ChatStage[] = [...ACTIVE_STAGES, ...CLOSED_STAGES];
/** How many of a company's people its card draws before "Show more". */
export const CARD_PEOPLE = 5;

export type CompanySort = 'people' | 'recent' | 'name';

interface Group {
  key: string;
  name: string;
  orgId?: string;
  rows: ChatRow[];
  last: string;
}

/** Where a company's name goes: its page when Orbit knows the company, else the map's reach for it by name. */
export const companyPath = (g: { name: string; orgId?: string }) =>
  g.orgId ? `/companies/${g.orgId}` : `/map?reach=1&company=${encodeURIComponent(g.name)}`;

/** Beside the page's title in this view: how many companies there are ("9 companies"). */
export function companiesSummary(rows: ChatRow[]): string {
  const keys = new Set<string>();
  for (const { person } of rows) {
    const key = companyGroupKey(person);
    if (key !== NO_COMPANY) keys.add(key);
  }
  return `${keys.size} ${keys.size === 1 ? 'company' : 'companies'}`;
}

/** The chats by company, in the order asked for; the people with no company are always the last card. */
function groupsOf(rows: ChatRow[], sort: CompanySort): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const { chat, person } = row;
    const key = companyGroupKey(person);
    const g: Group = groups.get(key) ?? {
      key,
      name: person.currentOrganizationRaw ? companyDisplayName(person.currentOrganizationRaw) : NO_COMPANY,
      orgId: person.currentOrganizationId,
      rows: [],
      last: '',
    };
    g.rows.push(row);
    if (chat.updatedAt > g.last) g.last = chat.updatedAt;
    groups.set(key, g);
  }
  // who is furthest along comes first on the card
  for (const g of groups.values())
    g.rows.sort((a, b) => STAGE_ORDER.indexOf(b.chat.stage) - STAGE_ORDER.indexOf(a.chat.stage));
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.key === NO_COMPANY) - Number(b.key === NO_COMPANY) ||
      (sort === 'name' ? a.name.localeCompare(b.name) : 0) ||
      (sort === 'people' ? b.rows.length - a.rows.length : 0) ||
      b.last.localeCompare(a.last),
  );
}

/** How many columns of cards fit the box the page sits in. */
function useColumns(): [number, React.RefObject<HTMLDivElement | null>] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [n, setN] = useState(1);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      setN(w >= 940 ? 3 : w >= 620 ? 2 : 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [n, ref];
}

/**
 * The chats by company: a card each, with the company's logo and name, and under it everyone there with how far their
 * chat has got. Each card goes to the shortest column, so the first companies run along the top. `closedHidden`: chats
 * left out because Show closed is off, so an empty view can say where they went, and bring them back.
 */
export function CompaniesView({
  rows,
  targetNames,
  sort = 'people',
  closedHidden = 0,
  onShowClosed,
}: {
  rows: ChatRow[];
  targetNames: Set<string>;
  sort?: CompanySort;
  closedHidden?: number;
  onShowClosed?: () => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [n, box] = useColumns();
  const groups = groupsOf(rows, sort);
  if (!groups.length)
    return (
      <div ref={box}>
        <EmptyState
          icon={Building2}
          title="No companies yet"
          body={closedHidden ? 'Your closed chats are hidden.' : undefined}
          action={
            closedHidden && onShowClosed ? (
              <button
                type="button"
                onClick={onShowClosed}
                className="h-10 font-medium text-accent underline-offset-4 hover:underline"
                data-testid="companies-show-closed"
              >
                Show closed chats
              </button>
            ) : undefined
          }
        />
      </div>
    );
  const columns: { height: number; groups: Group[] }[] = Array.from({ length: n }, () => ({
    height: 0,
    groups: [],
  }));
  for (const g of groups) {
    const shortest = columns.reduce((a, b) => (b.height < a.height ? b : a));
    shortest.groups.push(g);
    // the card's head and margins, then a line for each person drawn (an opened card keeps its column)
    shortest.height += 100 + 60 * Math.min(g.rows.length, CARD_PEOPLE);
  }
  return (
    <div
      ref={box}
      className="grid items-start gap-4"
      style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
      data-testid="companies-view"
    >
      {columns.map((c, i) => (
        <div key={i} className="grid min-w-0 gap-4">
          {c.groups.map((g) => (
            <CompanyCard
              key={g.key}
              g={g}
              target={g.key !== NO_COMPANY && targetNames.has(normalizeCompany(g.name))}
              expanded={open.has(g.key)}
              expand={() => setOpen((cur) => new Set(cur).add(g.key))}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function CompanyCard({
  g,
  target,
  expanded,
  expand,
}: {
  g: Group;
  target: boolean;
  expanded: boolean;
  expand: () => void;
}) {
  const drawn = expanded || g.rows.length <= CARD_PEOPLE + 1 ? g.rows : g.rows.slice(0, CARD_PEOPLE);
  const more = g.rows.length - drawn.length;
  return (
    <section
      className="min-w-0 rounded-[16px] bg-canvas px-[18px] pb-2.5 pt-[18px] text-[15px] shadow-[0_0_0_1px_rgba(0,0,0,0.06),0_4px_14px_rgba(0,0,0,0.04)]"
      aria-label={g.name}
      data-testid="company-row"
    >
      <h2 className="flex items-center gap-3 border-b border-line-2 pb-3 text-[17px] font-medium leading-snug">
        {g.key === NO_COMPANY ? (
          <NoCompanyIcon size={40} className="rounded-[9px]!" />
        ) : (
          <CompanyLogo name={g.name} orgId={g.orgId} size={40} decorative className="rounded-[9px]!" />
        )}
        {g.key === NO_COMPANY ? (
          <span className="min-w-0 flex-1 truncate">{g.name}</span>
        ) : (
          <span className="flex min-w-0 flex-1">
            <Link
              to={companyPath(g)}
              className="truncate underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              title={g.name}
              data-testid="company-link"
            >
              {g.name}
            </Link>
          </span>
        )}
        {target && (
          <span className="shrink-0 text-[15px] font-normal text-accent" data-testid="company-target">
            Target
          </span>
        )}
      </h2>
      <ul data-testid="company-people">
        {drawn.map(({ chat, person }) => (
          <PersonLine key={chat.id} person={person} stage={chat.stage} />
        ))}
      </ul>
      {more > 0 && (
        <button
          type="button"
          onClick={expand}
          className="h-11 font-medium text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="company-more-people"
        >
          Show {more} more
        </button>
      )}
    </section>
  );
}

function PersonLine({ person, stage }: { person: Person; stage: ChatStage }) {
  const role = person.currentTitle ?? person.headline;
  return (
    <li>
      <Link
        to={`/people/${person.id}`}
        className="group/line flex min-h-[60px] min-w-0 items-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      >
        <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={40} lazy />
        <span className="min-w-0 flex-1">
          <span
            className="block truncate font-medium underline-offset-4 group-hover/line:underline"
            title={person.displayName}
          >
            {person.displayName}
          </span>
          {role && (
            <span className="block truncate text-ink-2" title={role}>
              {role}
            </span>
          )}
        </span>
        <span
          className="inline-flex shrink-0 items-center gap-2 text-ink-2"
          title={STAGE_LABELS[stage]}
          data-testid="company-person-stage"
        >
          <span
            className="h-[7px] w-[7px] rounded-full"
            style={{ background: STAGE_COLOR[stage] }}
            aria-hidden
          />
          {stage === 'outreach_sent' ? 'Sent' : STAGE_LABELS[stage]}
        </span>
      </Link>
    </li>
  );
}
