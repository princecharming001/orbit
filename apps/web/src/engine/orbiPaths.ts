/**
 * Why somebody is on Orbit, and what a day looks like for each reason. Not everyone is after a job: the questions
 * Orbi asks, who counts, the dates on offer and the things to do in a day all follow from the reasons picked. Several
 * reasons at once give a day with a piece for each.
 */

export const REASONS = [
  ['work', 'An internship or job'],
  ['explore', 'Working out what I want'],
  ['build', 'Building something'],
  ['research', 'Research or grad school'],
  ['people', 'Keeping up with people'],
  ['look', 'Just looking around'],
  ['other', 'Something else'],
] as const;
export type Reason = (typeof REASONS)[number][0];
export const REASON_KEYS: readonly Reason[] = REASONS.map(([k]) => k);

/** How a reason is named above its own choices, when there is more than one. */
export const ABOUT: Record<Reason, string> = {
  work: 'The internship or job',
  explore: 'Working out what you want',
  build: 'What you are building',
  research: 'Research or grad school',
  people: 'Keeping up',
  look: 'Looking around',
  other: 'Your own thing',
};

export const ONGOING = 'Ongoing';

/** Who they are after, where that is a short list. Work and exploring pick fields of work instead. */
export const WHO: Partial<Record<Reason, readonly (readonly [string, string])[]>> = {
  build: [
    ['customers', 'Possible customers'],
    ['cofounders', 'Cofounders'],
    ['investors', 'Investors'],
    ['sponsors', 'Sponsors'],
    ['advisors', 'Advisors'],
  ],
  research: [
    ['professors', 'Professors'],
    ['lab', 'Lab members'],
    ['grads', 'Grad students'],
    ['program', 'People in the program'],
  ],
  other: [
    ['students', 'Students'],
    ['alumni', 'Alumni'],
    ['pros', 'People who do it for work'],
    ['anyone', 'Anyone who fits'],
  ],
};
/** These two pick from the fields of work. */
export const PICKS_FIELDS: readonly Reason[] = ['work', 'explore'];
export const asksWho = (r: Reason): boolean => PICKS_FIELDS.includes(r) || !!WHO[r];
/** Keeping up and looking around have no date: they go on. */
export const asksWhen = (r: Reason): boolean => r !== 'people' && r !== 'look';

/** The dates to tap for a reason; the last one is always that it goes on. */
export function whenChoices(r: Reason, now: Date, cycles: string[]): string[] {
  const y = now.getFullYear();
  const fall = now.getMonth() >= 8 ? y + 1 : y;
  switch (r) {
    case 'work':
      return [...cycles, ONGOING];
    case 'research':
      return [`Fall ${fall + (now.getMonth() >= 8 ? 0 : 1)} entry`, 'This term', 'This summer', ONGOING];
    case 'build':
      return ['This month', 'This term', 'By summer', ONGOING];
    case 'explore':
      return ['This term', 'Before I pick a path', ONGOING];
    default:
      return ['This month', 'This term', 'This year', ONGOING];
  }
}

export type Per = 'day' | 'week';
/** One number to hit: something Orbit can count by itself, so nobody has to tick it off. */
export interface Act {
  k: string;
  /** as a thing to pick */
  label: string;
  /** as the name of its number */
  name: string;
  per: Per;
  /** what Orbi suggests */
  start: number;
  most: number;
}
const act = (k: string, label: string, name: string, per: Per, start: number, most: number): Act => ({
  k,
  label,
  name,
  per,
  start,
  most,
});

const CONNECT = act('connect', 'Send connection requests', 'Connection requests', 'day', 5, 10);
const CALLS = act('calls', 'Book calls', 'Calls booked', 'week', 2, 10);
const FOLLOW = act('followUp', 'Follow up with people', 'Follow ups sent', 'day', 2, 9);

const FROM_WHO: Record<string, Act> = {
  customers: act('customers', 'Message possible customers', 'Customers messaged', 'day', 3, 15),
  cofounders: act('cofounders', 'Message possible cofounders', 'Cofounders messaged', 'week', 3, 15),
  investors: act('investors', 'Message investors', 'Investors messaged', 'week', 5, 25),
  sponsors: act('sponsors', 'Message sponsors', 'Sponsors messaged', 'week', 5, 25),
  advisors: act('advisors', 'Message advisors', 'Advisors messaged', 'week', 2, 10),
  professors: act('professors', 'Email professors', 'Professors emailed', 'week', 3, 15),
  lab: act('lab', 'Message lab members', 'Lab members messaged', 'week', 3, 15),
  grads: act('grads', 'Message grad students', 'Grad students messaged', 'week', 3, 15),
  program: act('program', 'Message people in the program', 'Program people messaged', 'week', 3, 15),
};

export interface Path {
  reasons?: Reason[];
  who?: Partial<Record<Reason, string[]>>;
}

/** Every number on offer for these reasons, the ones of each reason first and what they share after. */
export function actsFor(g: Path): Act[] {
  const reasons = REASON_KEYS.filter((r) => g.reasons?.includes(r));
  const acts: Act[] = [];
  const add = (a: Act) => {
    if (!acts.some((x) => x.k === a.k)) acts.push(a);
  };
  for (const r of reasons) {
    if (r === 'work') {
      add(CONNECT);
      add(act('write', 'Message new people', 'Messages to new people', 'day', 3, 9));
      add(act('alumni', 'Reach alumni where you want to work', 'Alumni reached', 'week', 5, 25));
      add(CALLS);
    }
    if (r === 'explore') {
      add(act('ask', 'Ask people about their jobs', 'People asked about their job', 'week', 5, 25));
      add(act('chats', 'Book coffee chats', 'Coffee chats booked', 'week', 2, 10));
      add(act('save', 'Save people worth knowing', 'People saved', 'day', 2, 9));
    }
    if (r === 'build' || r === 'research') {
      const picked = (WHO[r] ?? []).map(([k]) => k).filter((k) => g.who?.[r]?.includes(k));
      const of = picked.length ? picked : [r === 'build' ? 'customers' : 'professors'];
      for (const k of of) add(FROM_WHO[k]!);
      if (r === 'build' && of.includes('customers'))
        add(act('demos', 'Book customer calls', 'Customer calls booked', 'week', 3, 15));
      else add(CALLS);
    }
    if (r === 'people') {
      add(act('catch', 'Catch up with people you know', 'People caught up with', 'week', 3, 15));
      add(act('replies', 'Reply to people', 'Replies sent', 'week', 5, 25));
    }
    if (r === 'look') {
      add(act('save', 'Save people worth knowing', 'People saved', 'day', 1, 9));
      add(act('connect', 'Send connection requests', 'Connection requests', 'week', 3, 25));
    }
    if (r === 'other') {
      add(act('reach', 'Message new people', 'Messages to new people', 'day', 2, 9));
      add(CONNECT);
      add(CALLS);
    }
  }
  if (reasons.some((r) => r !== 'look')) add(FOLLOW);
  return acts;
}

/** It stays doable: this many numbers at most. */
export const MOST_GOALS = 4;

export interface Picked {
  k: string;
  n: number;
  /** when this number was picked: what they did before it does not count */
  since?: string;
  /** when it, or the days, last changed: that week asks for what the days left can hold */
  asked?: string;
}
/** What is still on offer after the reasons changed, in the order it is shown. */
export function keepActs(picked: Picked[] | undefined, g: Path): Picked[] {
  return actsFor(g).flatMap((a) => {
    const p = picked?.find((x) => x.k === a.k);
    return p ? [{ k: a.k, n: Math.min(Math.max(Math.round(p.n) || 1, 1), a.most) }] : [];
  });
}
export function toggleAct(picked: Picked[] | undefined, k: string, g: Path): Picked[] {
  const had = picked ?? [];
  if (had.some((p) => p.k === k)) return had.filter((p) => p.k !== k);
  if (had.length >= MOST_GOALS) return had;
  const a = actsFor(g).find((x) => x.k === k);
  return a ? keepActs([...had, { k, n: a.start }], g) : had;
}

/**
 * First messages a week, the number the rest of Orbit plans by. A message to an alum is one to a new person too, so
 * the wide numbers and the ones about a kind of person are not added up: the larger of the two is what it takes.
 */
const WIDE = new Set(['write', 'ask', 'reach']);
export const KINDS: readonly string[] = Object.keys(FROM_WHO);
export function firstsAWeek(g: Path & { acts?: Picked[]; days: number[] }): number {
  const all = actsFor(g);
  const week = (on: (k: string) => boolean) =>
    (g.acts ?? [])
      .filter((p) => on(p.k))
      .reduce((n, p) => n + (all.find((a) => a.k === p.k)?.per === 'day' ? p.n * g.days.length : p.n), 0);
  return Math.max(
    week((k) => WIDE.has(k)),
    week((k) => k === 'alumni' || KINDS.includes(k)),
  );
}
