/**
 * A network search's result (plan 32 §6.8): who matches, closest first, in bands that never mix (sure, then likely).
 * Each row opens the map on the warm path to that person. Rows can be picked for routes or a draft together, and
 * marked "not a match" (kept, so the next search learns from it).
 */
import type { Person } from '@orbit/core';
import { useEffect, useState } from 'react';
import { taglineOf } from '../../../engine/tagline';
import { isAccountMode as accountMode, callApi } from '../../../integrations/orbitApi';
import { cx } from '../../../ui';
import type { ResultEnvelope } from '../../types';
import { routesToEach, writeToEach } from './next';
import type { NextStep } from './parts';
import { BatchTag, Dot, NameTag, PeopleFooter, PeopleShell, PersonLine, splitBatch } from './people';

interface TableRow {
  person: Pick<
    Person,
    | 'id'
    | 'displayName'
    | 'currentTitle'
    | 'currentOrganizationRaw'
    | 'photoUrl'
    | 'linkedinUrl'
    | 'headline'
    | 'school'
  >;
  /** a match band, or for a fallback section its tier (related, former, intro, connector) */
  band: string;
  evidence?: string;
  missing?: string;
  warmth: string;
  lastTalk?: string;
}

interface TableData {
  setId: string;
  ask: string;
  askHash: string;
  counts: { strong: number; likely: number; uncheckedListed: number; uncheckedSilent: number };
  notes: string[];
  relaxed?: string;
  unknownBy: { label: string; n: number }[];
  remaining: number;
  judgeFailed: number;
  judgeUnavailable: boolean;
  /** LinkedIn profiles read for this search while the student waited */
  profilesRead?: number;
  unsupported: string[];
  rows: TableRow[];
  /** what the ask was about ("climate") */
  topic?: string;
  /** plan 36: when nobody fits, the next tiers, each a labelled section of people the student knows */
  fallback?: { tier: string; label: string; rows: TableRow[] }[];
  /** which part of the ask nobody fits ("Nobody you know went to Berkeley. 11 are at Stripe."), when nobody does */
  missed?: string;
  /** a filter the list was cut by that no row shows ("Only people you have not talked to in a year.") */
  applied?: string;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

export function readTable(d: unknown): TableData | undefined {
  const o = obj(d);
  const ui = obj('ui' in o ? o.ui : o);
  if (!Array.isArray(ui.rows) || typeof ui.setId !== 'string') return undefined;
  return ui as unknown as TableData;
}

const WARM_WORD: Record<string, string | undefined> = {
  close: 'Close',
  strong: 'Know well',
  warm: 'Warm',
  light: undefined,
  faint: undefined,
};

const FOLD = 8;
type Filter = 'all' | 'strong' | 'likely';

export { splitBatch };

/**
 * The line under a match's name: their headline, else their job and company, else their school. Never the evidence
 * alone: every match met the same ask, so "LinkedIn: went to Washington High School" on each row says nothing. A
 * fallback row (`why`: not a match, a related field or someone to ask) says why it is there instead.
 */
export function rowLine(r: TableRow, why = false): { text?: string; batch?: string; hover?: string } {
  const p = r.person;
  const tagline = taglineOf(
    { headline: p.headline, title: p.currentTitle, company: p.currentOrganizationRaw, school: p.school },
    r.evidence,
  );
  const line = splitBatch(why ? (r.evidence ?? tagline) : tagline);
  // a YC batch read in the evidence ("Founder at Acme (YC W24)") stays a tag beside the headline
  const batch = line.batch ?? splitBatch(r.evidence).batch;
  return { text: line.text, batch, hover: why ? undefined : r.evidence };
}

function Row({
  r,
  why,
  picking,
  picked,
  onPick,
  onNotAMatch,
}: {
  r: TableRow;
  /** a fallback row: the line says why they are listed */
  why?: boolean;
  picking: boolean;
  picked: boolean;
  onPick?: (on: boolean) => void;
  onNotAMatch: () => void;
}) {
  const p = r.person;
  const { text, batch, hover } = rowLine(r, why);
  const warm = WARM_WORD[r.warmth];
  const confirmedByYc = /\(\s*YC lists /i.test(r.evidence ?? '');
  return (
    <PersonLine
      name={p.displayName}
      avatar={{ id: p.id, src: p.photoUrl }}
      linkedinUrl={p.linkedinUrl}
      tag={warm && <NameTag tone="good">{warm}</NameTag>}
      line={
        <>
          {batch && (
            <BatchTag batch={batch} title={confirmedByYc ? "Listed as a founder on YC's page" : undefined} />
          )}
          {text && (
            <span className="truncate" title={hover} data-testid="people-table-line">
              {text}
            </span>
          )}
          {r.lastTalk && (
            <span className="hidden shrink-0 @md:inline">
              <Dot />
              talked {r.lastTalk}
            </span>
          )}
        </>
      }
      to={`/map?reach=${encodeURIComponent(p.id)}`}
      profileTo={`/people/${p.id}`}
      goLabel="Warm path"
      linkLabel={`Warm path to ${p.displayName}`}
      pick={onPick ? { picking, picked, onPick } : undefined}
      onDismiss={{ label: `${p.displayName} is not a match`, run: onNotAMatch }}
      testId="people-table-item"
      linkTestId="people-table-path"
      data={{ band: r.band }}
    />
  );
}

export function PeopleTableCard({
  env,
  send,
}: {
  env: ResultEnvelope;
  send: (text: string) => Promise<void> | void;
}) {
  const t = readTable(env.data);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState(false);
  // a tab's own rows: the first page lists confirmed matches first, so the likely ones may not be on it at all
  const [byBand, setByBand] = useState<Partial<Record<'strong' | 'likely', TableRow[] | 'gone'>>>({});
  const setId = t?.setId;
  const onPage = t && filter !== 'all' ? t.rows.filter((r) => r.band === filter).length : 0;
  const wanted = t && filter !== 'all' ? t.counts[filter] : 0;
  const need = filter !== 'all' && !byBand[filter] && onPage < wanted;
  useEffect(() => {
    if (!need || !setId) return;
    let live = true;
    void import('../../tools/search')
      .then((m) => m.bandTableRows(setId, filter))
      .catch(() => undefined)
      .then((list) => {
        if (live) setByBand((b) => ({ ...b, [filter]: list ?? 'gone' }));
      });
    return () => {
      live = false;
    };
  }, [need, setId, filter]);
  if (!t) return null;
  const listed = t.rows.filter((r) => !hidden.has(r.person.id) && r.band !== 'unchecked' && r.band !== 'no');
  const bandList = filter === 'all' ? undefined : byBand[filter];
  const rows =
    filter === 'all'
      ? listed
      : Array.isArray(bandList)
        ? bandList.filter((r) => !hidden.has(r.person.id))
        : listed.filter((r) => r.band === filter);
  const shown = open || rows.length <= FOLD + 1 ? rows : rows.slice(0, FOLD);
  const notAMatch = (r: TableRow) => {
    setHidden((h) => new Set(h).add(r.person.id));
    // kept on the server for an account; a local student's label lives only in this card
    if (accountMode())
      void callApi('/search/labels', {
        personId: r.person.id,
        askHash: t.askHash,
        ask: t.ask,
        verdict: 'no',
      }).catch(() => undefined);
  };
  const c = t.counts;
  const total = c.strong + c.likely;
  const chosen = listed.filter((r) => picked.has(r.person.id));
  const names = chosen.map((r) => r.person.displayName);
  const ids = chosen.map((r) => r.person.id);
  const pickedSteps = [routesToEach(names, ids), writeToEach(names, undefined, ids)].filter(
    (s): s is NextStep => !!s,
  );
  const steps: NextStep[] = [];
  if (t.remaining > 0)
    steps.push({
      label: `Check ${Math.min(40, t.remaining)} more`,
      message: 'Check more people in that search',
    });
  if (listed.length >= 25) steps.push({ label: 'Load more', message: 'Show more of those results' });
  const canPick = listed.length > 1;
  // plan 36: nobody fits, so the card shows the next tiers instead of an empty list
  const fallback = total
    ? []
    : (t.fallback ?? [])
        .map((f) => ({ ...f, rows: f.rows.filter((r) => !hidden.has(r.person.id)) }))
        .filter((f) => f.rows.length);
  const tabs: { id: Filter; label: string; n: number }[] = [
    { id: 'all', label: 'All', n: total },
    { id: 'strong', label: 'Confirmed', n: c.strong },
    { id: 'likely', label: 'Likely', n: c.likely },
  ];
  let lastBand: string | undefined;
  return (
    <PeopleShell
      testId="result-people_table"
      title={
        total
          ? `${total} ${total === 1 ? 'match' : 'matches'}`
          : fallback.length
            ? 'Closest in your network'
            : 'No exact match yet'
      }
      sub={
        t.relaxed
          ? `Nobody matched exactly, so this loosened ${t.relaxed}.`
          : !total && fallback.length
            ? t.missed
              ? `${t.missed} These are the closest. Each line says why.`
              : `No exact match${t.topic ? ` for ${t.topic}` : ''}, so these are the next best. Each line says why.`
            : [t.applied, t.judgeUnavailable ? 'Checked from headlines only.' : undefined]
                .filter(Boolean)
                .join(' ') || undefined
      }
      aside={
        c.strong > 0 &&
        c.likely > 0 && (
          <div className="flex rounded-[6px] bg-canvas-2 p-0.5" role="tablist" aria-label="Show">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={filter === tab.id}
                className={cx(
                  'h-7 rounded-[5px] px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                  filter === tab.id
                    ? 'bg-canvas text-ink shadow-[0_1px_2px_rgba(10,10,10,0.08)]'
                    : 'text-ink-3 hover:text-ink',
                )}
                onClick={() => setFilter(tab.id)}
                data-testid={`people-filter-${tab.id}`}
              >
                {tab.label} <span className="tabular-nums text-ink-3">{tab.n}</span>
              </button>
            ))}
          </div>
        )
      }
    >
      {shown.length === 0 && fallback.length ? (
        <ul className="px-1.5 pb-1.5" data-testid="people-fallback">
          {fallback.map((f) => (
            <li key={f.tier} className="list-none" data-tier={f.tier}>
              <div
                className="mx-2.5 mt-2 mb-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.08em] text-ink-3"
                role="heading"
                aria-level={4}
              >
                {f.label}
                <span className="h-px flex-1 bg-line-2" aria-hidden />
              </div>
              <ul>
                {f.rows.map((r) => (
                  <li key={r.person.id} className="list-none">
                    <Row
                      r={r}
                      why
                      picking={false}
                      picked={false}
                      onNotAMatch={() => setHidden((h) => new Set(h).add(r.person.id))}
                    />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : shown.length === 0 ? (
        <div className="px-4 pb-4 text-ink-2" data-testid="people-empty">
          {need
            ? 'Loading…'
            : filter !== 'all' && wanted > 0
              ? `The ${wanted} ${filter === 'likely' ? 'likely' : 'confirmed'} matches are past this page. Ask again to see them.`
              : (t.missed ?? 'No exact match in your network. The next step looks beyond it.')}
        </div>
      ) : (
        <ul className="px-1.5 pb-1.5">
          {shown.map((r) => {
            const head = filter === 'all' && r.band !== lastBand && r.band === 'likely' && lastBand;
            lastBand = r.band;
            return (
              <li key={r.person.id} className="list-none">
                {head && (
                  <div
                    className="mx-2.5 mt-2 mb-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.08em] text-ink-3"
                    role="heading"
                    aria-level={4}
                  >
                    Likely
                    <span className="h-px flex-1 bg-line-2" aria-hidden />
                  </div>
                )}
                <Row
                  r={r}
                  picking={picked.size > 0}
                  picked={picked.has(r.person.id)}
                  onPick={
                    canPick
                      ? (on) =>
                          setPicked((cur) => {
                            const next = new Set(cur);
                            if (on) next.add(r.person.id);
                            else next.delete(r.person.id);
                            return next;
                          })
                      : undefined
                  }
                  onNotAMatch={() => notAMatch(r)}
                />
              </li>
            );
          })}
        </ul>
      )}
      <PeopleFooter
        fold={{ folds: rows.length > FOLD + 1, open, toggle: () => setOpen((v) => !v) }}
        total={rows.length}
        picked={names.length}
        onClear={() => setPicked(new Set())}
        pickedSteps={pickedSteps}
        steps={steps}
        send={send}
      />
    </PeopleShell>
  );
}
