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

export type ActIcon = 'write' | 'talk' | 'answer' | 'due' | 'call' | 'save' | 'catch' | 'ask' | 'reach';
export interface Act {
  k: string;
  label: string;
  icon: ActIcon;
  /** has a number a day; the others are done whenever there is one to do */
  counted: boolean;
  /** what stands in place of a number */
  whenever?: string;
}

const FROM_WHO: Record<string, Omit<Act, 'k'>> = {
  customers: { label: 'Talk to possible customers', icon: 'talk', counted: true },
  cofounders: { label: 'Reach out to cofounders', icon: 'reach', counted: true },
  investors: { label: 'Reach out to investors', icon: 'reach', counted: true },
  sponsors: { label: 'Reach out to sponsors', icon: 'reach', counted: true },
  advisors: { label: 'Ask advisors for help', icon: 'ask', counted: true },
  professors: { label: 'Write to professors', icon: 'write', counted: true },
  lab: { label: 'Write to lab members', icon: 'write', counted: true },
  grads: { label: 'Write to grad students', icon: 'write', counted: true },
  program: { label: 'Write to people in the program', icon: 'write', counted: true },
};

export interface Path {
  reasons?: Reason[];
  who?: Partial<Record<Reason, string[]>>;
}

/** Everything a day could hold for these reasons, the pieces of each reason first and what they share after. */
export function actsFor(g: Path): Act[] {
  const reasons = REASON_KEYS.filter((r) => g.reasons?.includes(r));
  const acts: Act[] = [];
  for (const r of reasons) {
    if (r === 'work') acts.push({ k: 'write', label: 'Write to new people', icon: 'write', counted: true });
    if (r === 'explore')
      acts.push({ k: 'ask', label: 'Ask people about their jobs', icon: 'ask', counted: true });
    if (r === 'build' || r === 'research') {
      const picked = (WHO[r] ?? []).map(([k]) => k).filter((k) => g.who?.[r]?.includes(k));
      const of = picked.length ? picked : [r === 'build' ? 'customers' : 'professors'];
      for (const k of of) acts.push({ k, ...FROM_WHO[k]! });
    }
    if (r === 'people')
      acts.push({ k: 'catch', label: 'Catch up with people you know', icon: 'catch', counted: true });
    if (r === 'look')
      acts.push({ k: 'save', label: 'Save people worth knowing', icon: 'save', counted: true });
    if (r === 'other')
      acts.push({ k: 'reach', label: 'Reach out to new people', icon: 'reach', counted: true });
  }
  const writes = reasons.some((r) => r !== 'look');
  const meets = reasons.some((r) => r !== 'look' && r !== 'people');
  if (writes) {
    acts.push({
      k: 'answer',
      label: 'Answer everyone who wrote back',
      icon: 'answer',
      counted: false,
      whenever: 'All of them',
    });
    acts.push({
      k: 'followUp',
      label: 'Send follow ups that are due',
      icon: 'due',
      counted: false,
      whenever: 'All of them',
    });
  }
  if (meets)
    acts.push({ k: 'prep', label: 'Prep for a call', icon: 'call', counted: false, whenever: 'Every call' });
  return acts;
}

/** A day stays doable: this many pieces with a number at most. */
export const MOST_COUNTED = 3;
export const MOST_A_DAY = 9;

export interface Picked {
  k: string;
  n: number;
}
/** What is still on offer after the reasons changed, in the order it is shown. */
export function keepActs(picked: Picked[] | undefined, g: Path): Picked[] {
  const all = actsFor(g);
  return all.flatMap((a) => {
    const p = picked?.find((x) => x.k === a.k);
    return p ? [{ k: a.k, n: a.counted ? Math.min(Math.max(Math.round(p.n) || 1, 1), MOST_A_DAY) : 1 }] : [];
  });
}
export function toggleAct(picked: Picked[] | undefined, k: string, g: Path): Picked[] {
  const had = picked ?? [];
  if (had.some((p) => p.k === k)) return had.filter((p) => p.k !== k);
  const all = actsFor(g);
  const counted = had.filter((p) => all.find((a) => a.k === p.k)?.counted).length;
  if (all.find((a) => a.k === k)?.counted && counted >= MOST_COUNTED) return had;
  return keepActs([...had, { k, n: 1 }], g);
}

/** First messages to people they have not written to, a day: what the rest of Orbit already counts. */
const NEW_PEOPLE = new Set(['write', 'ask', 'reach', ...Object.keys(FROM_WHO)]);
export const newPeopleIn = (picked: Picked[] | undefined): number =>
  (picked ?? []).filter((p) => NEW_PEOPLE.has(p.k)).reduce((n, p) => n + p.n, 0);
