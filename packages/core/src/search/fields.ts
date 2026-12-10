/**
 * Fields of study: what a search says ("math majors", "CS grads", "studied econ") and what a person's school record
 * says ("Applied Mathematics", "EECS", "B.A. Economics"). One table serves the query reader (peopleQuery) and the
 * check against each school a person has (predicates `checkSchool`).
 *
 * `said` are the words a student types for the field; `on` the words a record names it with (matched as whole words).
 * A `loose` field shares its word with a kind of work or an industry ("finance at Goldman", "marketing at Meta"), so a
 * search reads it as a field only when the words around it say so ("finance majors", "studied finance").
 */

export interface FieldOfStudy {
  key: string;
  /** how it is said back: "math", "CS", "econ" */
  label: string;
  said: string[];
  on: string[];
  loose?: boolean;
}

export const FIELDS: readonly FieldOfStudy[] = [
  {
    key: 'math',
    label: 'math',
    said: [
      'math',
      'maths',
      'mathematics',
      'applied math',
      'applied maths',
      'applied mathematics',
      'pure math',
    ],
    on: [
      'math',
      'maths',
      'mathematics',
      'mathematical',
      'applied math',
      'applied mathematics',
      'mathematical sciences',
    ],
  },
  {
    key: 'statistics',
    label: 'stats',
    said: ['stats', 'statistics', 'statistical science'],
    on: ['statistics', 'stats', 'statistical', 'statistical science'],
  },
  {
    key: 'cs',
    label: 'CS',
    said: ['cs', 'compsci', 'comp sci', 'computer science', 'cse'],
    on: [
      'cs',
      'computer science',
      'comp sci',
      'compsci',
      'eecs',
      'cse',
      'computing',
      'software engineering',
      'electrical engineering and computer science',
      'electrical engineering & computer science',
    ],
  },
  {
    key: 'eecs',
    label: 'EECS',
    said: ['eecs'],
    on: [
      'eecs',
      'electrical engineering and computer science',
      'electrical engineering & computer science',
      'computer science',
      'electrical engineering',
    ],
  },
  {
    key: 'ee',
    label: 'EE',
    said: ['ee', 'ece', 'electrical engineering', 'electrical and computer engineering'],
    on: ['ee', 'ece', 'eecs', 'electrical engineering', 'electrical and computer engineering'],
  },
  {
    key: 'computer engineering',
    label: 'computer engineering',
    said: ['computer engineering', 'compe'],
    on: ['computer engineering', 'ece', 'electrical and computer engineering'],
  },
  {
    key: 'data science',
    label: 'data science',
    said: ['data science'],
    on: ['data science', 'data sciences', 'data analytics'],
  },
  {
    key: 'econ',
    label: 'econ',
    said: ['econ', 'economics'],
    on: ['econ', 'economics', 'economic', 'mathematical economics'],
  },
  {
    key: 'finance',
    label: 'finance',
    said: ['finance'],
    on: ['finance', 'financial engineering', 'financial economics'],
    loose: true,
  },
  {
    key: 'accounting',
    label: 'accounting',
    said: ['accounting'],
    on: ['accounting', 'accountancy'],
    loose: true,
  },
  {
    key: 'business',
    label: 'business',
    said: ['business', 'business administration', 'bba', 'commerce'],
    on: ['business', 'business administration', 'bba', 'commerce', 'management', 'haas', 'wharton'],
    loose: true,
  },
  {
    key: 'marketing',
    label: 'marketing',
    said: ['marketing'],
    on: ['marketing'],
    loose: true,
  },
  {
    key: 'physics',
    label: 'physics',
    said: ['physics', 'applied physics', 'astrophysics'],
    on: ['physics', 'astrophysics', 'applied physics'],
  },
  {
    key: 'chemistry',
    label: 'chemistry',
    said: ['chem', 'chemistry'],
    on: ['chemistry', 'chem', 'chemical biology'],
  },
  {
    key: 'biology',
    label: 'bio',
    said: ['bio', 'biology', 'mcb', 'molecular biology', 'biological sciences', 'integrative biology'],
    on: [
      'bio',
      'biology',
      'biological sciences',
      'biological',
      'mcb',
      'molecular biology',
      'cell biology',
      'integrative biology',
      'biochemistry',
    ],
  },
  {
    key: 'neuroscience',
    label: 'neuroscience',
    said: ['neuro', 'neuroscience'],
    on: ['neuroscience', 'neurobiology', 'neuro'],
  },
  {
    key: 'bioengineering',
    label: 'bioengineering',
    said: ['bioe', 'bioengineering', 'biomedical engineering', 'bme'],
    on: ['bioengineering', 'biomedical engineering', 'bme', 'bioe', 'biological engineering'],
  },
  {
    key: 'mechanical engineering',
    label: 'mechanical engineering',
    said: ['meche', 'mech e', 'mechanical engineering'],
    on: ['mechanical engineering', 'meche', 'mechanical'],
  },
  {
    key: 'civil engineering',
    label: 'civil engineering',
    said: ['civil engineering', 'cee'],
    on: ['civil engineering', 'civil and environmental engineering', 'cee'],
  },
  {
    key: 'chemical engineering',
    label: 'chemical engineering',
    said: ['cheme', 'chem e', 'chemical engineering'],
    on: ['chemical engineering', 'cheme', 'chemical and biomolecular engineering'],
  },
  {
    key: 'industrial engineering',
    label: 'IEOR',
    said: ['ieor', 'industrial engineering', 'operations research', 'orie'],
    on: [
      'ieor',
      'industrial engineering',
      'operations research',
      'orie',
      'industrial and systems engineering',
    ],
  },
  {
    key: 'aerospace engineering',
    label: 'aerospace',
    said: ['aero', 'aerospace', 'aerospace engineering', 'aero astro'],
    on: ['aerospace', 'aeronautics', 'astronautics', 'aeronautical'],
  },
  {
    key: 'materials science',
    label: 'materials science',
    said: ['materials science', 'mse'],
    on: ['materials science', 'materials engineering', 'mse'],
  },
  {
    key: 'engineering',
    label: 'engineering',
    said: ['engineering'],
    on: ['engineering', 'eecs', 'meche', 'ieor'],
    loose: true,
  },
  {
    key: 'cognitive science',
    label: 'cog sci',
    said: ['cogsci', 'cog sci', 'cognitive science'],
    on: ['cognitive science', 'cogsci', 'cog sci'],
  },
  {
    key: 'psychology',
    label: 'psych',
    said: ['psych', 'psychology'],
    on: ['psychology', 'psych'],
  },
  {
    key: 'political science',
    label: 'poli sci',
    said: ['poli sci', 'polisci', 'political science', 'politics', 'government'],
    on: ['political science', 'polisci', 'poli sci', 'politics', 'government', 'political economy'],
  },
  {
    key: 'international relations',
    label: 'international relations',
    said: ['international relations', 'international affairs'],
    on: ['international relations', 'international affairs', 'international studies'],
  },
  {
    key: 'public policy',
    label: 'public policy',
    said: ['public policy'],
    on: ['public policy', 'policy'],
  },
  {
    key: 'public health',
    label: 'public health',
    said: ['public health'],
    on: ['public health', 'global health'],
  },
  {
    key: 'history',
    label: 'history',
    said: ['history'],
    on: ['history'],
    loose: true,
  },
  {
    key: 'english',
    label: 'English',
    said: ['english', 'english literature', 'literature'],
    on: ['english', 'literature'],
    loose: true,
  },
  {
    key: 'philosophy',
    label: 'philosophy',
    said: ['philosophy'],
    on: ['philosophy'],
  },
  {
    key: 'sociology',
    label: 'sociology',
    said: ['sociology'],
    on: ['sociology'],
  },
  {
    key: 'anthropology',
    label: 'anthropology',
    said: ['anthropology'],
    on: ['anthropology'],
  },
  {
    key: 'linguistics',
    label: 'linguistics',
    said: ['linguistics'],
    on: ['linguistics'],
  },
  {
    key: 'environmental science',
    label: 'environmental science',
    said: ['environmental science', 'environmental studies'],
    on: ['environmental science', 'environmental studies', 'environmental'],
  },
  {
    key: 'architecture',
    label: 'architecture',
    said: ['architecture'],
    on: ['architecture'],
    loose: true,
  },
  {
    key: 'design',
    label: 'design',
    said: ['design'],
    on: ['design'],
    loose: true,
  },
  {
    key: 'art history',
    label: 'art history',
    said: ['art history'],
    on: ['art history', 'history of art'],
  },
  {
    key: 'music',
    label: 'music',
    said: ['music'],
    on: ['music'],
    loose: true,
  },
  {
    key: 'communications',
    label: 'communications',
    said: ['communications', 'comms', 'media studies'],
    on: ['communications', 'communication', 'media studies'],
    loose: true,
  },
  {
    key: 'journalism',
    label: 'journalism',
    said: ['journalism'],
    on: ['journalism'],
    loose: true,
  },
  {
    key: 'nursing',
    label: 'nursing',
    said: ['nursing'],
    on: ['nursing'],
    loose: true,
  },
];

const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));

/** The field a word or phrase names, as a key ("Mathematics" is math), when the table knows it. */
export function fieldKeyOf(words: string): string | undefined {
  const w = words.trim().toLowerCase();
  if (BY_KEY.has(w)) return w;
  return FIELDS.find((f) => f.said.includes(w))?.key;
}

/** The field as said back ("CS", "math"); an unknown key as it came. */
export function fieldLabel(key: string): string {
  return BY_KEY.get(key)?.label ?? key;
}

/** The words a school record names a field with: the table's, or the word itself for a field it does not know. */
export function fieldRecordWords(keyOrWords: string): string[] {
  const k = fieldKeyOf(keyOrWords);
  const f = k ? BY_KEY.get(k) : undefined;
  return f ? f.on : [keyOrWords.trim().toLowerCase()];
}

/**
 * Words on a school record that say nothing of the field: "Student", "Class of 2027", "Incoming Freshman". A headline
 * "Student at UC Berkeley" leaves the major unknown, never "not math".
 */
const NO_FIELD =
  /^(?:(?:current|incoming|rising|graduating|former|prospective|admitted|visiting|exchange|transfer|undergrad(?:uate)?|grad(?:uate)?|phd|mba|ms|bs|ba|ma|master'?s|bachelor'?s|doctoral|first[- ]year|second[- ]year|third[- ]year|fourth[- ]year|freshman|sophomore|junior|senior|student|candidate|alum(?:nus|na|ni)?|class of|c\/o|'?\d{2,4}|[-–,.&/|@ ]+)\s*)+$/i;

function hasWord(text: string, w: string): boolean {
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, 'i').test(text);
}

/**
 * Whether a school record's field is one of `wanted` (keys or words): yes, no, or unknown when the record names no
 * field ("Student", nothing at all).
 */
export function fieldOnRecord(
  field: string | undefined,
  wanted: readonly string[],
): 'yes' | 'no' | 'unknown' {
  const f = field?.trim().toLowerCase();
  if (!f || NO_FIELD.test(f)) return 'unknown';
  for (const w of wanted) if (fieldRecordWords(w).some((s) => hasWord(f, s))) return 'yes';
  return 'no';
}
