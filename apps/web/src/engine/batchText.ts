/**
 * The words of a batch (plan 38 §B2): the student's own message with `{first}`, `{company}`, `{title}`, `{school}`
 * filled in per person, and what Orbit did not know about them (the message then says it in plain words, never in
 * braces: every message is ready to send). Pure.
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

/** What a message says where Orbit does not know the field. `{school}` is the student's own. */
export const PLAIN_WORDS: Record<TemplateField, string> = {
  first: 'there',
  last: '',
  name: 'there',
  company: 'your company',
  title: 'your role',
  school: 'my school',
};

/** The message for one person, and the fields Orbit did not know for them (said in plain words). */
export function fillTemplate(text: string, p: FillPerson): { text: string; missing: TemplateField[] } {
  const missing = new Set<TemplateField>();
  const out = text.replace(FIELD, (_whole, name: string) => {
    const f = name.toLowerCase() as TemplateField;
    const v = fieldValue(f, p);
    if (!v) {
      missing.add(f);
      return `\uE000${PLAIN_WORDS[f]}\uE000`;
    }
    return v;
  });
  return { text: missing.size ? readsWell(out) : out, missing: [...missing] };
}

/** "as a {title}" is "in your role", "the {company} team" is "your company's team", and an empty field leaves no gap. */
function readsWell(marked: string): string {
  return marked
    .replace(/\bas (?:an?|the) \uE000your role\uE000/gi, 'in your role')
    .replace(/\b(?:an?|the) \uE000(your|my) (company|school)\uE000 (?=[a-z])/gi, "$1 $2's ")
    .replace(/\b(?:an?|the) \uE000(your|my) /gi, '$1 ')
    .replace(/ ?\uE000\uE000/g, '')
    .replace(/(^|[.!?]\s+|\n)\uE000([a-z])/g, (_m, before: string, ch: string) => before + ch.toUpperCase())
    .replace(/\uE000/g, '');
}

/** The fields a message uses, in order, once each. */
export function fieldsIn(text: string): TemplateField[] {
  return [...new Set([...text.matchAll(FIELD)].map((m) => m[1]!.toLowerCase() as TemplateField))];
}
