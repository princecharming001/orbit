/**
 * The line under a person's name in a list of search results: who they say they are (their LinkedIn headline, "SWE
 * Intern at Stripe | CS at Cornell"), else their job and company, else their school.
 *
 * Never only what the search matched on: when every row met the same criterion ("went to Washington High School"),
 * saying it again under each name tells the student nothing. `avoid` is that match in words (a row's evidence): a
 * company or school it already names is left out of the fallback line.
 */
export interface TaglineSource {
  headline?: string;
  title?: string;
  company?: string;
  school?: string;
}

const tidy = (s: string | undefined) => s?.replace(/\s+/g, ' ').trim() || undefined;

/** A headline that says nothing about them: LinkedIn's placeholder for a hidden profile. */
const EMPTY_HEADLINE = /^(?:linkedin member|--+|n\/a|-)$/i;

export function taglineOf(p: TaglineSource, avoid?: string): string | undefined {
  const headline = tidy(p.headline);
  if (headline && !EMPTY_HEADLINE.test(headline)) return headline;
  const said = tidy(avoid)?.toLowerCase();
  const repeats = (x: string | undefined) => !!x && !!said && said.includes(x.toLowerCase());
  const title = tidy(p.title);
  const rawCompany = tidy(p.company);
  // "Engineer" alone beats "Engineer at Stripe" on a search for people at Stripe; a company alone still says something
  const company = title && repeats(rawCompany) ? undefined : rawCompany;
  const role = title && company ? `${title} at ${company}` : (title ?? company);
  if (role) return role;
  const school = tidy(p.school);
  return school && !repeats(school) ? school : undefined;
}

/** Every row says the same thing (two rows or more): a line the whole list shares, so it is not worth a line each. */
export function sharedByAll(values: readonly (string | undefined)[]): boolean {
  if (values.length < 2) return false;
  const first = tidy(values[0])?.toLowerCase();
  return !!first && values.every((v) => tidy(v)?.toLowerCase() === first);
}
