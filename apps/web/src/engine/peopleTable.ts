/**
 * The People list as a table: what each person's row says (stage, closeness, when they last talked, what is next), the
 * five filters over it, and the order. Everything a filter or a sort reads is worked out once per person
 * (`tableFacts`), so a press on a filter or a heading only compares what is already there.
 */
import type { ChatStage, CoffeeChat, Person, Suggestion } from '@orbit/core';
import {
  ACTIVE_STAGES,
  CLOSED_STAGES,
  companyDisplayName,
  dateText,
  normalizeCompany,
  STAGE_LABELS,
} from '@orbit/core';
import { wentQuiet } from './pipeline';
import { lastTouch } from './search';

export const NO_COMPANY = 'No company';
const STAGE_ORDER: ChatStage[] = [...ACTIVE_STAGES, ...CLOSED_STAGES];

/**
 * One company, one name: as every spelling of it reads ("Amazon | MBA Candidate At UC Berkeley" and "Amazon | UC
 * Berkeley" are both Amazon), whatever organisation record each person happens to point at.
 */
export function companyGroupKey(person: Person): string {
  const raw = person.currentOrganizationRaw;
  if (raw) return normalizeCompany(raw) || raw;
  return person.currentOrganizationId ?? NO_COMPANY;
}

/** `turn`: they wrote last, or a step waits on the student. `checkin`: a note now and then, no hurry. */
export type NextState = 'turn' | 'quiet' | 'meeting' | 'checkin' | 'none';
export type CloseState = 'close' | 'getting' | 'not';
export type LastState = 'week' | 'month' | 'older' | 'never';

export type TableDim = 'next' | 'stage' | 'company' | 'close' | 'last';
export const TABLE_DIMS: TableDim[] = ['next', 'stage', 'company', 'close', 'last'];
export const DIM_LABELS: Record<TableDim, string> = {
  next: 'Next',
  stage: 'Stage',
  company: 'Company',
  close: 'Close',
  last: 'Last talked',
};
export type TableFilters = Partial<Record<TableDim, string[]>>;

export interface TableFacts {
  next: NextState;
  /** they wrote last and nothing went back: above every other thing to do */
  waiting: boolean;
  stage: ChatStage | 'none';
  company: string;
  companyName: string;
  close: CloseState;
  last: LastState;
  lastAt: string;
  /** a booked chat still ahead */
  meetingAt?: string;
}

/** Notes with no hurry: a hello now and then, not something the other person waits for. */
const NO_HURRY = new Set<Suggestion['kind']>(['nurture_checkin', 'reconnect', 'congratulate']);

/** The newest thing between them either way: the chat's own dates, or anything else Orbit read. */
export function lastTalkedAt(p: Person, chat?: CoffeeChat): string {
  let at = lastTouch(p) ?? '';
  if (chat?.lastInboundAt && chat.lastInboundAt > at) at = chat.lastInboundAt;
  if (chat?.lastOutboundAt && chat.lastOutboundAt > at) at = chat.lastOutboundAt;
  return at;
}

export function tableFacts(
  p: Person,
  o: { chat?: CoffeeChat; next?: Suggestion; meetingAt?: string; waiting?: boolean; now?: Date },
): TableFacts {
  const now = o.now ?? new Date();
  const lastAt = lastTalkedAt(p, o.chat);
  const days = lastAt ? (now.getTime() - Date.parse(lastAt)) / 86_400_000 : Infinity;
  const waiting = !!o.waiting && !p.hiddenAt;
  return {
    next: p.hiddenAt
      ? 'none'
      : waiting
        ? 'turn'
        : o.meetingAt
          ? 'meeting'
          : o.chat && wentQuiet(o.chat, now)
            ? 'quiet'
            : o.next
              ? NO_HURRY.has(o.next.kind)
                ? 'checkin'
                : 'turn'
              : 'none',
    waiting,
    stage: o.chat?.stage ?? 'none',
    company: companyGroupKey(p),
    companyName: p.currentOrganizationRaw ? companyDisplayName(p.currentOrganizationRaw) : '',
    // the four steps of closeness (people/shared strengthSteps): all four is what "Close ties" means everywhere
    close: p.strength >= 0.6 ? 'close' : p.strength >= 0.2 ? 'getting' : 'not',
    last: days < 7 ? 'week' : days < 30 ? 'month' : lastAt ? 'older' : 'never',
    lastAt,
    ...(o.meetingAt ? { meetingAt: o.meetingAt } : {}),
  };
}

const WORDS: Record<Exclude<TableDim, 'company'>, [string, string][]> = {
  next: [
    ['turn', 'Your turn'],
    ['quiet', 'Gone quiet'],
    ['meeting', 'Meeting coming up'],
    ['checkin', 'Check in'],
    ['none', 'Nothing planned'],
  ],
  stage: [...STAGE_ORDER.map((s): [string, string] => [s, STAGE_LABELS[s]]), ['none', 'No chat yet']],
  close: [
    ['close', 'Close'],
    ['getting', 'Getting there'],
    ['not', 'Not close yet'],
  ],
  last: [
    ['week', 'This week'],
    ['month', 'This month'],
    ['older', 'Longer ago'],
    ['never', 'Not yet'],
  ],
};

export interface DimOption {
  value: string;
  label: string;
  /** how many people picking it would show, with the other filters as they are */
  count: number;
}

/**
 * The people every filter keeps, in the order given, and what each filter offers. A filter's own numbers leave its own
 * picks out (with Google picked, Company still says how many are at Stripe). One go through the people.
 */
export function applyTableFilters(
  people: Person[],
  facts: ReadonlyMap<string, TableFacts>,
  filters: TableFilters,
): { rows: Person[]; options: Record<TableDim, DimOption[]> } {
  const picked = TABLE_DIMS.map((d) => (filters[d]?.length ? new Set(filters[d]) : undefined));
  const counts = TABLE_DIMS.map(() => new Map<string, number>());
  const names = new Map<string, string>();
  const rows: Person[] = [];
  for (const p of people) {
    const f = facts.get(p.id);
    if (!f) continue;
    let missed = -1;
    let misses = 0;
    for (let i = 0; i < TABLE_DIMS.length && misses < 2; i++)
      if (picked[i] && !picked[i]!.has(f[TABLE_DIMS[i]!])) {
        misses++;
        missed = i;
      }
    if (f.companyName && !names.has(f.company)) names.set(f.company, f.companyName);
    if (misses > 1) continue;
    if (!misses) rows.push(p);
    for (let i = 0; i < TABLE_DIMS.length; i++) {
      if (misses && i !== missed) continue;
      const v = f[TABLE_DIMS[i]!];
      counts[i]!.set(v, (counts[i]!.get(v) ?? 0) + 1);
    }
  }
  const options = {} as Record<TableDim, DimOption[]>;
  TABLE_DIMS.forEach((d, i) => {
    const n = (v: string) => counts[i]!.get(v) ?? 0;
    const keep = (o: DimOption) => o.count > 0 || !!picked[i]?.has(o.value);
    if (d !== 'company') {
      options[d] = WORDS[d].map(([value, label]) => ({ value, label, count: n(value) })).filter(keep);
      return;
    }
    const keys = new Set([...counts[i]!.keys(), ...(picked[i] ?? [])]);
    options[d] = [...keys]
      .map((value) => ({ value, label: names.get(value) ?? NO_COMPANY, count: n(value) }))
      .sort(
        (a, b) =>
          Number(a.label === NO_COMPANY) - Number(b.label === NO_COMPANY) ||
          b.count - a.count ||
          a.label.localeCompare(b.label),
      );
  });
  return { rows, options };
}

export type SortKey = 'name' | 'title' | 'company' | 'stage' | 'close' | 'last' | 'next';
export interface TableSort {
  key: SortKey;
  /** the other way round from what the column starts with */
  flip: boolean;
}
export const FIRST_SORT: TableSort = { key: 'next', flip: false };
/** The columns, left to right: what each is called, and its order in words, as it starts and turned round. */
export const COLUMNS: { key: SortKey; label: string; words: [string, string] }[] = [
  { key: 'name', label: 'Name', words: ['A to Z', 'Z to A'] },
  { key: 'title', label: 'Title', words: ['Title A to Z', 'Title Z to A'] },
  { key: 'company', label: 'Company', words: ['Company A to Z', 'Company Z to A'] },
  { key: 'stage', label: 'Stage', words: ['Furthest along', 'Just starting'] },
  { key: 'close', label: 'Close', words: ['Closest first', 'Least close first'] },
  { key: 'last', label: 'Last talked', words: ['Most recent', 'Longest ago'] },
  { key: 'next', label: 'Next', words: ['Needs you first', 'Needs you last'] },
];
/** Columns that start small and go up (A to Z, what needs you first); the others start with the most. */
const UP = new Set<SortKey>(['name', 'title', 'company', 'next']);
export const sortGoesUp = (s: TableSort) => UP.has(s.key) !== s.flip;

/** Compares two people for the chosen column; a blank cell is always last, and a tie is the most recent first. */
export function tableOrder(
  facts: ReadonlyMap<string, TableFacts>,
  sort: TableSort,
): (a: Person, b: Person) => number {
  const dir = sortGoesUp(sort) ? 1 : -1;
  const recent = (a: Person, b: Person) => {
    const x = facts.get(a.id)?.lastAt ?? '';
    const y = facts.get(b.id)?.lastAt ?? '';
    return x < y ? 1 : x > y ? -1 : a.displayName.localeCompare(b.displayName);
  };
  const text = (of: (p: Person) => string) => (a: Person, b: Person) => {
    const x = of(a);
    const y = of(b);
    return (x ? 0 : 1) - (y ? 0 : 1) || x.localeCompare(y) * dir || recent(a, b);
  };
  /** `undefined`: a blank cell */
  const number = (of: (p: Person) => number | undefined) => (a: Person, b: Person) => {
    const x = of(a);
    const y = of(b);
    return (
      (x === undefined ? 1 : 0) - (y === undefined ? 1 : 0) || ((x ?? 0) - (y ?? 0)) * dir || recent(a, b)
    );
  };
  switch (sort.key) {
    case 'name':
      return text((p) => p.displayName);
    case 'title':
      return text((p) => p.currentTitle ?? '');
    case 'company':
      return text((p) => facts.get(p.id)?.companyName ?? '');
    case 'stage':
      return number((p) => {
        const s = facts.get(p.id)?.stage;
        // a chat that ended is no longer along the way: below every open one
        return !s || s === 'none' ? undefined : CLOSED_STAGES.includes(s) ? -1 : ACTIVE_STAGES.indexOf(s);
      });
    case 'close':
      return number((p) => p.strength);
    case 'last':
      return number((p) => Date.parse(facts.get(p.id)?.lastAt ?? '') || undefined);
    case 'next':
      return number((p) => {
        const f = facts.get(p.id);
        return !f || f.next === 'none' ? 3 : f.waiting ? 0 : f.next === 'turn' ? 1 : 2;
      });
  }
}

/** "Today", "Yesterday", "Dec 18", and the year when it is not this one. */
export function dayWords(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((day(now) - day(d)) / 86_400_000);
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  return dateText(d, 'en-US', {
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
}

/** When a booked chat is: "Today, 3 PM", "Friday, 3 PM" within the week, else "Jan 6, 11 AM". */
export function meetingWords(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ahead = Math.round((day(d) - day(now)) / 86_400_000);
  const time = dateText(d, 'en-US', {
    hour: 'numeric',
    minute: d.getMinutes() ? '2-digit' : undefined,
  });
  const date =
    ahead === 0
      ? 'Today'
      : ahead === 1
        ? 'Tomorrow'
        : ahead > 1 && ahead < 7
          ? dateText(d, 'en-US', { weekday: 'long' })
          : dateText(d, 'en-US', { month: 'short', day: 'numeric' });
  return `${date}, ${time}`;
}
