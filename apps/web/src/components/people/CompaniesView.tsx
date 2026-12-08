import type { ChatStage, Person } from '@orbit/core';
import {
  ACTIVE_STAGES,
  CLOSED_STAGES,
  companyDisplayName,
  normalizeCompany,
  STAGE_LABELS,
} from '@orbit/core';
import { Building2, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, Chip, cx, EmptyState, relDate } from '../../ui';
import { CompanyLogo, NoCompanyIcon } from '../CompanyLogo';
import type { ChatRow } from './PipelineBoard';
import { STAGE_COLOR } from './shared';

const STAGE_ORDER: ChatStage[] = [...ACTIVE_STAGES, ...CLOSED_STAGES];
const NO_COMPANY = 'No company';

interface Group {
  key: string;
  name: string;
  orgId?: string;
  rows: ChatRow[];
  byStage: Map<ChatStage, number>;
  last?: string;
}

/** What a company's count says it counts: the people with a chat here, not everyone the student knows there. */
/** "5 people": how many of them are on the board at a company (plain words, not "in your pipeline", PL-26/NU-16). */
export const companyCount = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

/** A number on the stage bar's legend, said as what it counts: "2 people", never a bare 2. */
/**
 * One company, one row: the company's name as every spelling of it reads ("Amazon | MBA Candidate At UC Berkeley" and
 * "Amazon | UC Berkeley" are both Amazon), whatever organisation record each person happens to point at.
 */
export function companyGroupKey(person: Person): string {
  const raw = person.currentOrganizationRaw;
  if (raw) return normalizeCompany(raw) || raw;
  return person.currentOrganizationId ?? NO_COMPANY;
}

export const stageCount = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

/** Where a company's name goes: its page when Orbit knows the company, else the map's reach for it by name. */
export const companyPath = (g: { name: string; orgId?: string }) =>
  g.orgId ? `/companies/${g.orgId}` : `/map?reach=1&company=${encodeURIComponent(g.name)}`;

/** The line under the page's title in this view: how many chats, at how many companies (audit PP-26). */
export function companiesSummary(rows: ChatRow[]): string {
  const keys = new Set<string>();
  for (const { person } of rows) {
    const key = companyGroupKey(person);
    if (key !== NO_COMPANY) keys.add(key);
  }
  const n = keys.size;
  return `${companyCount(rows.length)} at ${n} ${n === 1 ? 'company' : 'companies'}`;
}

/**
 * The chats grouped by company: who is there, how far each chat has got (one bar, a segment per stage), and when
 * anything last happened. A row opens to the people themselves. `closedHidden`: chats left out because Show closed is
 * off, so an empty view can say where they went.
 */
export function CompaniesView({
  rows,
  targetNames,
  closedHidden = 0,
}: {
  rows: ChatRow[];
  targetNames: Set<string>;
  closedHidden?: number;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const { chat, person } = row;
    const key = companyGroupKey(person);
    const g: Group = groups.get(key) ?? {
      key,
      name: person.currentOrganizationRaw ? companyDisplayName(person.currentOrganizationRaw) : NO_COMPANY,
      orgId: person.currentOrganizationId,
      rows: [],
      byStage: new Map(),
      last: undefined,
    };
    g.rows.push(row);
    g.byStage.set(chat.stage, (g.byStage.get(chat.stage) ?? 0) + 1);
    if (!g.last || chat.updatedAt > g.last) g.last = chat.updatedAt;
    groups.set(key, g);
  }
  // the most people first; the people with no company last
  const list = [...groups.values()].sort(
    (a, b) =>
      Number(a.key === NO_COMPANY) - Number(b.key === NO_COMPANY) ||
      b.rows.length - a.rows.length ||
      (b.last ?? '').localeCompare(a.last ?? ''),
  );
  if (!list.length)
    return (
      <EmptyState
        icon={Building2}
        title="No companies yet"
        body={closedHidden ? 'Closed chats are hidden. Turn on Show closed to see them.' : undefined}
      />
    );
  const toggle = (key: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <ul
      className="border border-line rounded-[var(--radius-card)] divide-y divide-line bg-canvas"
      data-testid="companies-view"
    >
      {list.map((g) => {
        const expanded = open.has(g.key);
        const stages = STAGE_ORDER.filter((st) => g.byStage.has(st));
        const target = g.key !== NO_COMPANY && targetNames.has(normalizeCompany(g.name));
        return (
          <li key={g.key} data-testid="company-row">
            {/* the row opens its people; the company's name is a link to the company's page, so the row is not one button */}
            <div
              className="w-full px-4 py-3 flex items-center gap-3 hover:bg-canvas-2/60 transition-colors cursor-pointer"
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('a,button')) return;
                toggle(g.key);
              }}
            >
              <button
                type="button"
                onClick={() => toggle(g.key)}
                aria-expanded={expanded}
                aria-label={`${expanded ? 'Hide' : 'Show'} the people at ${g.name}`}
                className="shrink-0 -m-2 p-2 text-ink-3 hover:text-ink rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                data-testid="company-toggle"
              >
                <ChevronRight
                  size={14}
                  aria-hidden
                  className={cx('transition-transform', expanded && 'rotate-90')}
                />
              </button>
              {g.key === NO_COMPANY ? (
                <NoCompanyIcon size={22} />
              ) : (
                <CompanyLogo name={g.name} orgId={g.orgId} size={22} decorative />
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 min-w-0">
                  {g.key === NO_COMPANY ? (
                    <span className="font-medium truncate text-ink-2">{g.name}</span>
                  ) : (
                    <Link
                      to={companyPath(g)}
                      className="font-medium truncate hover:underline underline-offset-2"
                      title={`${g.name}: open the company`}
                      data-testid="company-link"
                    >
                      {g.name}
                    </Link>
                  )}
                  {target && (
                    <Chip tone="accent" className="h-5 shrink-0" data-testid="company-target">
                      Target
                    </Chip>
                  )}
                </span>
                <span className="block text-[12px] text-ink-3">
                  {companyCount(g.rows.length)} · last activity {relDate(g.last)}
                </span>
              </span>
              {/* how far the chats here have got: one segment per stage, sized by how many, and each number says what it counts */}
              <span
                className="hidden @2xl:flex w-56 shrink-0 flex-col gap-1.5"
                title="People at each step"
                data-testid="company-stages"
              >
                <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-canvas-2" aria-hidden>
                  {stages.map((st) => (
                    <span
                      key={st}
                      style={{ flexGrow: g.byStage.get(st), background: STAGE_COLOR[st] }}
                      title={`${STAGE_LABELS[st]}: ${stageCount(g.byStage.get(st)!)}`}
                    />
                  ))}
                </span>
                <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11.5px] text-ink-3">
                  {stages.map((st) => (
                    <span key={st} className="inline-flex items-center gap-1 whitespace-nowrap">
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ background: STAGE_COLOR[st] }}
                        aria-hidden
                      />
                      {STAGE_LABELS[st]}: <span className="tabular">{stageCount(g.byStage.get(st)!)}</span>
                    </span>
                  ))}
                </span>
              </span>
            </div>
            {expanded && (
              <ul className="pb-2 pl-[52px] pr-4" data-testid="company-people">
                {g.rows
                  .slice()
                  .sort((a, b) => STAGE_ORDER.indexOf(b.chat.stage) - STAGE_ORDER.indexOf(a.chat.stage))
                  .map(({ chat, person }) => (
                    <PersonLine key={chat.id} person={person} stage={chat.stage} />
                  ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function PersonLine({ person, stage }: { person: Person; stage: ChatStage }) {
  return (
    <li className="flex items-center gap-2.5 py-1.5 min-w-0">
      <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={26} />
      <span className="min-w-0 flex-1">
        <Link
          to={`/people/${person.id}`}
          className="block text-[13.5px] font-medium truncate hover:underline"
          title={person.displayName}
        >
          {person.displayName}
        </Link>
        {(person.currentTitle || person.headline) && (
          <span
            className="block text-[12px] text-ink-3 truncate"
            title={person.currentTitle ?? person.headline}
          >
            {person.currentTitle ?? person.headline}
          </span>
        )}
      </span>
      <span className="shrink-0 inline-flex items-center gap-1.5 text-[12px] text-ink-2">
        <span className="w-1.5 h-1.5 rounded-full" style={{ background: STAGE_COLOR[stage] }} />
        {STAGE_LABELS[stage]}
      </span>
    </li>
  );
}
