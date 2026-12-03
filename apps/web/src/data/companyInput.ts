/**
 * What the target-company box does with what is typed: a name is at most COMPANY_NAME_MAX characters (a pasted
 * paragraph is not a company), and a name Orbit has never heard of is added all the same but with a gentle word to
 * check the spelling. Shared by setup's Goals step and Settings, Goals.
 */
import { splitCompanyList } from '../engine/targets';
import { suggestCompanies } from './companies';

export const COMPANY_NAME_MAX = 60;

/** The companies in a typed list that are short enough to add, and those that are too long. */
export function splitCompanyInput(raw: string): { ok: string[]; tooLong: string[] } {
  const names = splitCompanyList(raw);
  return {
    ok: names.filter((n) => Array.from(n).length <= COMPANY_NAME_MAX),
    tooLong: names.filter((n) => Array.from(n).length > COMPANY_NAME_MAX),
  };
}

/** The names Orbit does not know: nothing in its company list, the student's network or the suggestions matches. */
export async function unknownCompanies(names: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const name of names) {
    // "Stripe, Inc." is looked up as "Stripe"
    const base = name.replace(/,?\s+(inc|llc|ltd|co|corp|plc|lp|llp|gmbh)\.?$/i, '').trim();
    const found = await suggestCompanies(base, []).catch(() => undefined);
    // a failed lookup says nothing against the name
    if (found && !found.length) out.push(name);
  }
  return out;
}

/** The first characters of a name that is too long to show, so a pasted paragraph never fills the note. */
const preview = (s: string) => {
  const chars = Array.from(s);
  return chars.length > 24 ? `${chars.slice(0, 24).join('')}…` : s;
};

/** One short note about what the box did not take as typed, or '' when all went in cleanly. */
export function companyNote(r: { duplicates: string[]; tooLong: string[]; unknown: string[] }): string {
  const parts: string[] = [];
  if (r.duplicates.length)
    parts.push(
      `${r.duplicates.join(', ')} ${r.duplicates.length === 1 ? 'is' : 'are'} already on your list.`,
    );
  if (r.tooLong.length)
    parts.push(
      `${r.tooLong.length === 1 ? `"${preview(r.tooLong[0]!)}" is` : `${r.tooLong.length} names are`} too long for a company name (${COMPANY_NAME_MAX} characters at most), so ${r.tooLong.length === 1 ? 'it was' : 'they were'} not added.`,
    );
  if (r.unknown.length)
    parts.push(
      `Orbit does not know ${r.unknown.map(preview).join(', ')}. Check the spelling; ${r.unknown.length === 1 ? 'it is' : 'they are'} added as typed.`,
    );
  return parts.join(' ');
}
