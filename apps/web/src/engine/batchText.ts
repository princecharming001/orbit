/**
 * The words of a batch (plan 38 §B2): the student's own message with `{first}`, `{company}`, `{title}`, `{school}`
 * filled in per person, and what is left unfilled (that message waits for a line). Pure.
 */

export const TEMPLATE_FIELDS = ['first', 'last', 'name', 'company', 'title', 'school'] as const;
export type TemplateField = (typeof TEMPLATE_FIELDS)[number];

export const FIELD_LABELS: Record<TemplateField, string> = {
  first: 'First name',
  last: 'Last name',
  name: 'Full name',
  company: 'Company',
  title: 'Title',
  school: 'School',
};

export interface FillPerson {
  firstName?: string;
  lastName?: string;
  displayName?: string;
  currentOrganizationRaw?: string;
  currentTitle?: string;
  school?: string;
}

const FIELD = /\{\{?\s*(first|last|name|company|title|school)\s*\}?\}/gi;

function fieldValue(f: TemplateField, p: FillPerson): string | undefined {
  const v =
    f === 'first'
      ? p.firstName || p.displayName?.split(/\s+/)[0]
      : f === 'last'
        ? p.lastName || p.displayName?.split(/\s+/).slice(1).join(' ')
        : f === 'name'
          ? p.displayName
          : f === 'company'
            ? p.currentOrganizationRaw
            : f === 'title'
              ? p.currentTitle
              : p.school;
  return v?.trim() || undefined;
}

/** The message for one person, and the fields Orbit could not fill for them (left in braces). */
export function fillTemplate(text: string, p: FillPerson): { text: string; missing: TemplateField[] } {
  const missing = new Set<TemplateField>();
  const out = text.replace(FIELD, (_whole, name: string) => {
    const f = name.toLowerCase() as TemplateField;
    const v = fieldValue(f, p);
    if (!v) {
      missing.add(f);
      return `{${f}}`;
    }
    return v;
  });
  return { text: out, missing: [...missing] };
}

/** The fields a message uses, in order, once each. */
export function fieldsIn(text: string): TemplateField[] {
  return [...new Set([...text.matchAll(FIELD)].map((m) => m[1]!.toLowerCase() as TemplateField))];
}
