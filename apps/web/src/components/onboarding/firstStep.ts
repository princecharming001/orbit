/**
 * The one thing the first screen after setup offers to do first, built from what the student typed in setup: the
 * company they named, else the plainest first step (add a person they met). The chat home shows it as the one filled
 * chip; the other chips stay as the second step.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import type { ChipSpec } from '../../chat/types';
import { db } from '../../db/schema';

/** A company the student named in setup (the highest priority one), or undefined when they named none. */
export function useFirstTarget(userId: string | undefined): string | undefined {
  return useLiveQuery(async () => {
    if (!userId) return undefined;
    const all = await db.targetCompanies.where('userId').equals(userId).toArray();
    // the rows keep no order of entry, so among equals the first by name: the same company every time
    all.sort((a, b) => a.priority - b.priority || a.nameRaw.localeCompare(b.nameRaw));
    return all[0]?.nameRaw.trim() || undefined;
  }, [userId]);
}

/** The words that ask the assistant who to reach at a company (the no-key router reads them the same way). */
export const findPeopleMessage = (company: string) => `Who should I reach out to at ${company}?`;

/** The chip for a company the student named: one tap to see who they could reach there. */
export function findPeopleChip(company: string): ChipSpec {
  const message = findPeopleMessage(company);
  return {
    id: 'find-people',
    // a long name is cut so the chip stays one line; the message keeps the whole name
    label: `Find people at ${Array.from(company).length > 28 ? `${Array.from(company).slice(0, 28).join('').trim()}…` : company}`,
    tool: '',
    input: {},
    asUser: message,
    message,
  };
}

/**
 * The chips the home shows for an account with nobody in it, with the first step put first: the company chip when they
 * named one. With more people in the account the everyday chips are shown as they are.
 */
export function withFirstStep(chips: ChipSpec[], empty: boolean, company: string | undefined): ChipSpec[] {
  return empty && company ? [findPeopleChip(company), ...chips] : chips;
}

/** The line under the greeting while nobody is in the account yet: what to do first, said once. */
export const EMPTY_HOME_LINE = 'Nobody is here yet. Start with one of these.';

/**
 * On an account with nobody in it the two ways in say what they do: "Add your first person" and "Import your
 * LinkedIn connections". Once there are people the chips are left as they are.
 */
export function firstRunChips(chips: ChipSpec[], empty: boolean): ChipSpec[] {
  if (!empty) return chips;
  const label: Record<string, string> = {
    'add-person': 'Add your first person',
    linkedin: 'Import your LinkedIn connections',
  };
  return chips.map((c) => (label[c.id] ? { ...c, label: label[c.id]! } : c));
}

/** Which chip is the first step, drawn filled: the company one, else the plain "Add your first person". */
export function firstStepId(chips: ChipSpec[], empty: boolean): string | undefined {
  if (!empty) return undefined;
  return chips.find((c) => c.id === 'find-people')?.id ?? chips.find((c) => c.id === 'add-person')?.id;
}
