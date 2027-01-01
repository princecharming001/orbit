/**
 * Network search as chat tools (plan 32 §6.7): the model compiles the student's sentence into a QuerySpec (this file's
 * schema), the engine checks everyone, and the card lists the matches with the evidence behind each.
 *   search_network        one ask over the student's whole network (or a refinement of the last one)
 *   search_network_more   the next page of a result set, after the judge checks more people; or why one person is
 *                         (or is not) in it
 */

import { CONTACT_FILTERS, type ContactFilter, type Person } from '@orbit/core';
import { COMPANY_KINDS, type QuerySpec, SENIORITIES, STAGES, TITLE_FAMILIES } from '@orbit/core/search';
import { db } from '../../db/schema';
import { resolveCompanyRef } from '../../engine/companyRef';
import { flagOn } from '../../engine/flags';
import {
  bandOfSet,
  explainInSet,
  moreOfSet,
  runNetworkSearch,
  type SearchOutcome,
} from '../../engine/networkSearch';
import { isNameRead } from '../../engine/networkSearch/judge';
import { climbLadder, type Ladder } from '../../engine/networkSearch/ladder';
import { tableOfSet } from '../../engine/peopleSearch';
import { z } from '../../zod';
import { contactIn } from '../agent/contactAsk';
import { whoTraits, whoWord } from '../agent/searchCompile';
import { clarifyResult } from '../clarify';
import type { ResultEnvelope, ToolContext } from '../types';
import { defineTool, err, ok } from './_shared';
import { draftAskRedirect } from './draftAskGuard';
import { searchPeople } from './read';

/**
 * Who someone is (gender, where their name is from) is a criterion read from each person's name, like Discover's Find
 * people: answered likely at most, shown as "A guess from their name", never refused and never put in unsupported.
 */
export const WHO_RULE =
  "Who someone is too, read from names: 'Is a woman' (girls), 'Is a man' (guys), 'Has a South Asian name' (brown, Desi), 'Has a Korean name' and so on, 'Is Black'. Never unsupported.";

export const UNSUPPORTED_RULE =
  'Only age, salary, religion, sexuality, health, politics: said back, never guessed.';

/** The student's own contact with someone, worked out from email, LinkedIn, meetings and the pipeline (plan 48). */
const CONTACT_RULE = '"Haven\'t talked to" is not_talked: no message either way.';

const need = z
  .enum(['must', 'nice'])
  .optional()
  .describe(
    'must: only people who meet it (default). nice: ranks people who meet it higher, keeps the rest.',
  );
const negate = z.boolean().optional().describe('true: people who do NOT meet this block ("not at Google").');

const role = z
  .object({
    titles: z
      .array(z.string())
      .optional()
      .describe('Job titles as said ("product manager", "partner", "SWE"). OR between them.'),
    families: z
      .array(z.enum(TITLE_FAMILIES))
      .optional()
      .describe(
        'Kinds of work, when the student names a field rather than a title ("engineers", "investors").',
      ),
    seniority: z.array(z.enum(SENIORITIES)).optional().describe('Exact levels ("interns", "VPs").'),
    seniorityAtLeast: z
      .enum(SENIORITIES)
      .optional()
      .describe('This level or above ("senior people": senior).'),
    founder: z.boolean().optional().describe('true for founders and co-founders.'),
    exceptTitles: z.array(z.string()).optional().describe('Words that rule a title out ("manager").'),
  })
  .strict()
  .describe('What they do.');

const company = z
  .object({
    names: z
      .array(z.string())
      .optional()
      .describe('Company names as said ("Stripe", "McKinsey", "Google"). OR between them.'),
    withSubsidiaries: z
      .boolean()
      .optional()
      .describe('A named parent includes its brands (Google includes YouTube, DeepMind). Default true.'),
    kinds: z
      .array(z.enum(COMPANY_KINDS))
      .optional()
      .describe('Kinds of company ("big tech", "a bank", "a VC firm").'),
    yc: z
      .object({
        batches: z
          .array(z.string())
          .optional()
          .describe(
            'YC batches as said ("W26", "S25", "winter 2026", "spring 2025"). Empty means any batch.',
          ),
        any: z.boolean().optional().describe('true for any YC company.'),
      })
      .strict()
      .optional()
      .describe('Y Combinator companies. Use for "YC founders", "YC W26", "YC startups".'),
    stages: z.array(z.enum(STAGES)).optional().describe('Funding stage ("seed-stage", "Series A").'),
    sizeMin: z.number().int().optional().describe('At least this many employees.'),
    sizeMax: z.number().int().optional().describe('At most this many employees.'),
    industries: z
      .array(z.string())
      .optional()
      .describe('Industries as said ("fintech", "AI", "climate", "healthcare"). OR between them.'),
  })
  .strict()
  .describe('Where they work.');

const position = z
  .object({
    id: z.string().optional().describe('A short id ("p1") when anyOf refers to this block.'),
    role: role.optional(),
    company: company.optional(),
    when: z
      .enum(['current', 'past', 'ever'])
      .optional()
      .describe('current (default): their job now. past: "used to work at", "ex-Google". ever: either.'),
    startedWithinYears: z
      .number()
      .optional()
      .describe('Started this role within this many years ("joined recently": 1).'),
    endedWithinYears: z
      .number()
      .optional()
      .describe('Left within this many years ("recently left Meta": 2).'),
    need,
    negate,
  })
  .strict()
  .describe('One job: the role and the company must hold for the same job ("PMs at Stripe").');

const spec = z
  .object({
    ask: z.string().describe("The student's sentence, as they said it."),
    positions: z
      .array(position)
      .optional()
      .describe('Jobs. Several blocks are AND (all must hold); use anyOf for OR between blocks.'),
    anyOf: z
      .array(z.array(z.string()))
      .optional()
      .describe('Groups of position ids where one is enough ("founders or VCs": [["p1","p2"]]).'),
    schools: z
      .array(
        z
          .object({
            names: z
              .array(z.string())
              .describe('Schools as said ("Berkeley", "Stanford GSB"). OR between them.'),
            fields: z.array(z.string()).optional().describe('Fields of study ("CS", "EECS").'),
            degree: z
              .array(z.enum(['undergrad', 'masters', 'mba', 'phd', 'high_school']))
              .optional()
              .describe('Degrees.'),
            gradFrom: z.number().int().optional().describe('Class year from (inclusive).'),
            gradTo: z.number().int().optional().describe('Class year to (inclusive).'),
            need,
            negate,
          })
          .strict(),
      )
      .optional()
      .describe('Schools they went to or attend. Several blocks are AND.'),
    places: z
      .array(
        z
          .object({
            names: z
              .array(z.string())
              .describe('Places as said ("SF", "the Bay Area", "NYC", "London"). OR between them.'),
            need,
            negate,
          })
          .strict(),
      )
      .optional()
      .describe('Where they live or work.'),
    keywords: z
      .object({
        terms: z
          .array(z.string())
          .describe('Words or topics to find in what they wrote ("robotics", "LLM evals").'),
        need,
        negate,
      })
      .strict()
      .optional()
      .describe('Topics. Prefer positions or criteria when the ask says a role or a company.'),
    relationship: z
      .object({
        warmthAtLeast: z
          .enum(['light', 'warm', 'strong', 'close'])
          .optional()
          .describe('At least this close ("people I know well": strong).'),
        types: z
          .array(
            z.enum([
              'recruiter',
              'alumni',
              'peer',
              'mentor',
              'professor',
              'family_friend',
              'colleague',
              'other',
            ]),
          )
          .optional()
          .describe('How the student knows them.'),
        contact: z.enum(CONTACT_FILTERS).optional().describe(CONTACT_RULE),
        withGroup: z.boolean().optional().describe('not_talked: also those only in a group thread.'),
        talkedWithinDays: z.number().int().optional().describe('Talked within this many days.'),
        quietForDays: z
          .number()
          .int()
          .optional()
          .describe('Not talked for at least this many days ("haven\'t talked in a while": 90).'),
        touched: z
          .array(
            z
              .object({
                channel: z.enum(['email', 'meeting', 'text', 'linkedin']).describe('The channel.'),
                direction: z
                  .enum(['in', 'out', 'any'])
                  .optional()
                  .describe('in: they wrote. out: the student wrote.'),
                withinDays: z.number().int().optional().describe('Within this many days.'),
                beforeDays: z.number().int().optional().describe('Longer ago than this many days.'),
                negate: z.boolean().optional().describe('true: never on this channel in that window.'),
              })
              .strict(),
          )
          .optional()
          .describe('Contact on a channel ("people I emailed this month").'),
        connectedWithinDays: z
          .number()
          .int()
          .optional()
          .describe('Connected on LinkedIn within this many days.'),
        hasChat: z.boolean().optional().describe('true: there is a chat with them in Orbit.'),
        tags: z.array(z.string()).optional().describe("The student's own tags on people."),
        alumOfMySchool: z.boolean().optional().describe("true: went to the student's school."),
        mySchoolLevel: z
          .enum(['high_school', 'college', 'graduate'])
          .optional()
          .describe("With alumOfMySchool: only the student's high school, college or graduate school."),
      })
      .strict()
      .optional()
      .describe('The tie to the student, from their email, calendar and LinkedIn.'),
    criteria: z
      .array(
        z
          .object({
            text: z
              .string()
              .describe(
                'One thing a person must be, said plainly ("works on AI agents", "has raised a seed round").',
              ),
            need,
          })
          .strict(),
      )
      .optional()
      .describe(
        `At most 3 things no field above can say. Each is checked by reading each person, with a quote. ${WHO_RULE}`,
      ),
    unsupported: z.array(z.string()).optional().describe(UNSUPPORTED_RULE),
    sort: z
      .enum(['match', 'warmth', 'recent', 'name'])
      .optional()
      .describe('match (default): best evidence first. warmth: closest first. recent: last talked first.'),
    refine: z
      .object({
        resultSetId: z.string().describe('The setId of the earlier search.'),
        mode: z
          .enum(['narrow', 'widen', 'replace'])
          .describe('narrow: add a condition. widen: drop one. replace: change one.'),
        onlyThese: z
          .boolean()
          .optional()
          .describe(
            'true: only among the earlier results ("of those, who is in SF"). Default: the whole network again.',
          ),
      })
      .strict()
      .optional()
      .describe('A follow-up to an earlier search: send the WHOLE revised spec, plus this.'),
    limit: z.number().int().min(1).max(50).optional().describe('Rows to show (default 25).'),
  })
  .strict();

type Outcome = SearchOutcome;

export interface TableRow {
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
  band: string;
  evidence?: string;
  missing?: string;
  warmth: string;
  lastTalk?: string;
}

/** Result rows as the card shows them, with each person's photo and LinkedIn from this browser's records. */
async function toTableRows(list: Outcome['rows']): Promise<TableRow[]> {
  const people = await db.people.bulkGet(list.map((r) => r.personId));
  const byId = new Map(people.filter((p): p is Person => !!p).map((p) => [p.id, p]));
  return list.map((r) => {
    const p = byId.get(r.personId);
    return {
      person: {
        id: r.personId,
        displayName: r.name,
        currentTitle: r.title,
        currentOrganizationRaw: r.company,
        photoUrl: p?.photoUrl,
        linkedinUrl: p?.linkedinUrl,
        // the line under their name: who they say they are, not the match every row shares
        headline: p?.headline,
        school: p?.school,
      },
      band: r.band,
      evidence: r.evidence,
      missing: r.missing,
      warmth: r.warmth,
      lastTalk: r.lastTalk,
    };
  });
}

/** The card's Confirmed or Likely tab, read from the set kept in this tab; undefined once it is gone. */
export async function bandTableRows(
  setId: string,
  band: 'strong' | 'likely',
): Promise<TableRow[] | undefined> {
  const list = bandOfSet(setId, band);
  return list ? toTableRows(list) : undefined;
}

/** The next rungs on the card (plan 36): who to show when nobody fits, each section labelled with its tier. */
export interface FallbackSection {
  tier: string;
  label: string;
  rows: TableRow[];
}

async function fallbackSections(l: Ladder | undefined): Promise<FallbackSection[] | undefined> {
  if (!l?.rungs.length) return undefined;
  const ids = l.rungs.flatMap((r) => r.rows.map((x) => x.personId));
  const people = await db.people.bulkGet(ids);
  const byId = new Map(people.filter((p): p is Person => !!p).map((p) => [p.id, p]));
  return l.rungs.map((r) => ({
    tier: r.tier,
    label: r.label,
    rows: r.rows.map((x) => ({
      person: {
        id: x.personId,
        displayName: x.name,
        currentTitle: x.title,
        currentOrganizationRaw: x.company,
        photoUrl: byId.get(x.personId)?.photoUrl,
        linkedinUrl: byId.get(x.personId)?.linkedinUrl,
        headline: byId.get(x.personId)?.headline,
        school: byId.get(x.personId)?.school,
      },
      band: r.tier,
      evidence: x.why,
      warmth: x.warmth,
    })),
  }));
}

async function tableData(o: Outcome, ladder?: Ladder) {
  const rows = await toTableRows(o.rows);
  const c = o.set.result.counts;
  const unknownBy = Object.entries(o.set.result.unknownBy)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([label, n]) => ({ label, n }));
  return {
    setId: o.set.id,
    ask: o.set.ask,
    askHash: o.set.askHash,
    counts: c,
    notes: o.set.notes,
    relaxed: o.set.relaxed,
    unknownBy,
    remaining: o.remaining,
    judgeFailed: o.set.judgeFailed,
    judgeUnavailable: o.set.judgeUnavailable,
    profilesRead: o.set.profilesRead,
    unsupported: o.set.spec.unsupported ?? [],
    /** who-someone-is criteria nobody could read (no AI): the list was not checked for them */
    skipped: o.set.skipped ?? [],
    rows,
    /** what the ask was about, for the next rungs' wording */
    topic: ladder?.topic,
    /** someone in a related field or who used to work there: close to a match, not only someone to ask */
    nearFit: ladder?.nearFit,
    fallback: await fallbackSections(ladder),
    /** which part of the ask nobody fits ("Nobody you know went to Berkeley. 11 are at Stripe."), when nobody fits */
    missed: ladder?.missed,
    /** a filter the list was cut by that nothing in it shows ("Only people you have not talked to in a year.") */
    applied: appliedLine(o.set.spec),
    /** the reply line of an ask about who someone is, read from names ("10 people at Berkeley you know whose ...") */
    nameRead: undefined as string | undefined,
  };
}

const nameWord = whoWord;

const CONTACT_APPLIED: Record<ContactFilter, string> = {
  not_talked: 'Only people with no message between you, either way.',
  not_contacted: 'Only people you have never messaged. Some may have written to you.',
  talked: 'Only people you have talked to.',
  contacted: 'Only people you have messaged.',
  no_reply: 'Only people you wrote to who have not answered.',
};

/** What a filter on the student's own contact did to the list, said once under the heading so it is never a guess. */
function appliedLine(spec: QuerySpec): string | undefined {
  const quiet = spec.relationship?.quietForDays;
  if (quiet) {
    const span = quiet >= 365 ? 'a year' : quiet >= 60 ? `${Math.round(quiet / 30)} months` : `${quiet} days`;
    return `Only people you have not talked to in ${span}.`;
  }
  const contact = spec.relationship?.contact;
  if (contact) return CONTACT_APPLIED[contact];
  return undefined;
}

const ROLE_NOUN: Partial<Record<string, string>> = {
  product: 'PMs',
  engineering: 'engineers',
  investing: 'investors',
  design: 'designers',
  banking: 'bankers',
  consulting: 'consultants',
  data_ml: 'people in data and ML',
  people_recruiting: 'recruiters',
};

/** Who the ask was for, said back: the kind of person and where ("founders", " at Berkeley"). */
export function askedFor(spec: QuerySpec): { noun: string; where: string } {
  const pos = (spec.positions ?? []).filter((p) => !p.negate);
  const role = pos.find((p) => p.role)?.role;
  const family = role?.families?.find((f) => ROLE_NOUN[f]);
  const noun = role?.founder ? 'founders' : family ? ROLE_NOUN[family]! : 'people';
  const companies = pos.flatMap((p) => p.company?.names ?? []);
  const industries = pos.flatMap((p) => p.company?.industries ?? []);
  const schools = (spec.schools ?? []).filter((s) => !s.negate).flatMap((s) => s.names);
  const places = (spec.places ?? []).filter((p) => !p.negate).flatMap((p) => p.names);
  const parts: string[] = [];
  if (companies.length) parts.push(`at ${companies.join(' or ')}`);
  if (schools.length) parts.push(`${companies.length ? 'from' : 'at'} ${schools.join(' or ')}`);
  if (industries.length) parts.push(`in ${industries.join(' or ')}`);
  else if (spec.keywords?.terms.length) parts.push(`in ${spec.keywords.terms[0]}`);
  if (places.length) parts.push(`in ${places.join(' or ')}`);
  return { noun, where: parts.length ? ` ${parts.join(' ')}` : '' };
}

/**
 * The reply line for an ask about who someone is (gender, where a name is from): how many, who and where, what their
 * names read as, and that it is a guess. "10 people at Berkeley you know whose names read South Asian and female.
 * These are guesses from names." Undefined when no criterion is read from a name.
 */
export function nameReadLine(spec: QuerySpec, shown: number, passedFilters = shown): string | undefined {
  const read = (spec.criteria ?? []).filter((c) => isNameRead(c.text)).map((c) => nameWord(c.text));
  if (!read.length) return undefined;
  const gender: string[] = read.filter((w) => w === 'female' || w === 'male');
  let order = [...read.filter((w) => !gender.includes(w)), ...gender];
  // the student's own word for it: Latina, Latino
  const latin = order.findIndex((w) => /hispanic|latin/i.test(w));
  if (latin >= 0 && gender.length === 1) {
    order = order.filter((w) => w !== gender[0]);
    order[latin] = gender[0] === 'female' ? 'Latina' : 'Latino';
  }
  const traits = order.length > 1 ? `${order.slice(0, -1).join(', ')} and ${order.at(-1)}` : order[0]!;
  const { noun, where } = askedFor(spec);
  const black = read.some((w) => /^black$/i.test(w))
    ? ' A name rarely shows whether someone is Black, so most could not be read either way.'
    : '';
  if (!shown) {
    if (!passedFilters) return `Nobody${where} you know has a name that reads ${traits}.${black}`;
    const of = passedFilters === 1 ? `the 1 ${one(noun)}` : `the ${passedFilters} ${noun}`;
    return `From their names alone, none of ${of}${where} you know ${passedFilters === 1 ? 'reads' : 'read'} as ${traits}.${black}`;
  }
  const who = shown === 1 ? one(noun) : noun;
  const guess = `${shown === 1 ? 'This is a guess' : 'These are guesses'} from names.${black}`;
  // fewer than the student asked for ("give me 10"): said, so the list is not read as a sample
  if (spec.limit && shown < spec.limit)
    return `Only ${shown} ${who}${where} you know ${shown === 1 ? 'has a name that reads' : 'have names that read'} ${traits}. ${guess}`;
  return `${shown} ${who}${where} you know ${shown === 1 ? 'whose name reads' : 'whose names read'} ${traits}. ${guess}`;
}

const one = (noun: string) => (noun === 'people' ? 'person' : noun.replace(/s$/, ''));

type TableData = Awaited<ReturnType<typeof tableData>>;

/** "3 in a related field (Ana Ruiz, Ben Ode), 2 who could know someone" */
function fallbackLine(d: TableData): string {
  return (d.fallback ?? [])
    .map((s) => {
      const names = s.rows
        .slice(0, 2)
        .map((r) => r.person.displayName)
        .join(', ');
      const what =
        s.tier === 'related'
          ? 'in a related field'
          : s.tier === 'former'
            ? 'who used to work there'
            : s.tier === 'intro'
              ? 'who can introduce you'
              : 'who could know someone';
      return `${s.rows.length} ${what} (${names})`;
    })
    .join(', ');
}

function summaryOf(d: TableData): string {
  if (d.nameRead) return d.nameRead;
  // a filter on the student's own contact is said in the answer too, so it is never a guess whether it was applied
  const s = [countsLine(d), d.applied].filter(Boolean).join(' ');
  // the search ran without a reader (the no-key router), so what it was to read was left out: said first, never refused
  return d.skipped?.length
    ? `Telling who is ${whoTraits(d.skipped)} from names needs the AI, which is off right now. This is everyone who fits the rest. ${s}`
    : s;
}

function countsLine(d: TableData): string {
  const c = d.counts;
  const sure = c.strong;
  const likely = c.likely;
  // plan 36: an empty answer is never the whole answer; the next tier comes first
  if (!sure && !likely && d.fallback?.length)
    return `${d.missed ?? `No exact match for ${d.topic ?? 'that'} yet.`} Closest: ${fallbackLine(d)}.`;
  const parts: string[] = [];
  if (sure) parts.push(`${sure} ${sure === 1 ? 'person matches' : 'people match'}`);
  if (likely) parts.push(`${likely} likely`);
  if (!sure && !likely) parts.push(d.missed?.replace(/\.$/, '') ?? 'No exact match in your network yet');
  let s = parts.join(', ');
  // who could not be checked stays out of the answer when someone matched: the student asked who fits
  if (!sure && !likely && d.unknownBy[0])
    s += `. ${d.unknownBy[0].label} is not on file for most of your network`;
  if (d.relaxed) s += `. Widened to ${d.relaxed}`;
  return `${s}.`;
}

/** Rows of a result set the model reads (plan 35 A3); the rest are on the card and a search_network_more away. */
export const SEARCH_MODEL_ROWS = 10;

/** What the model reads of a search: counts, guidance and the first SEARCH_MODEL_ROWS rows (the card shows all). */
export function forModel(d: TableData) {
  const found = d.counts.strong + d.counts.likely;
  return {
    setId: d.setId,
    // who could not be checked is only for explaining an empty answer
    counts: found ? { strong: d.counts.strong, likely: d.counts.likely } : d.counts,
    replyStyle:
      (d.nameRead
        ? `${NAME_READ_STYLE}${found ? '' : NAME_READ_NONE} Reply line: "${d.nameRead}"`
        : found
          ? MATCH_STYLE
          : NO_MATCH_STYLE) + PLAIN_STYLE,
    notes: d.notes,
    relaxed: d.relaxed,
    unsupported: d.unsupported,
    notOnFile: found ? undefined : d.unknownBy,
    nextStep: found || d.nameRead ? undefined : nextRung(d),
    nextTier: found
      ? undefined
      : d.fallback?.map((s) => ({
          tier: s.tier,
          label: s.label,
          rows: s.rows.slice(0, 5).map((r) => ({
            personId: r.person.id,
            name: r.person.displayName,
            title: r.person.currentTitle,
            company: r.person.currentOrganizationRaw,
            headline: clipLine(r.person.headline),
            why: r.evidence,
            warmth: r.warmth,
          })),
        })),
    stillToCheck: d.remaining,
    judgeFailed: d.judgeFailed || undefined,
    profilesReadNow: d.profilesRead || undefined,
    noAiCheck: d.judgeUnavailable || undefined,
    notCheckedForWho: d.skipped?.length ? d.skipped : undefined,
    rows: d.rows.slice(0, SEARCH_MODEL_ROWS).map((r) => ({
      personId: r.person.id,
      name: r.person.displayName,
      title: r.person.currentTitle,
      company: r.person.currentOrganizationRaw,
      headline: clipLine(r.person.headline),
      band: r.band,
      evidence: r.evidence,
      missing: r.missing,
      warmth: r.warmth,
      lastTalk: r.lastTalk,
    })),
    shownToStudent: d.rows.length,
  };
}

/** A headline as the model reads it: one line, never a paragraph. */
const clipLine = (s: string | undefined) => {
  const t = s?.replace(/\s+/g, ' ').trim();
  return t ? (t.length > 140 ? `${t.slice(0, 139)}…` : t) : undefined;
};

/**
 * How to word an answer with matches: who, by what sets each apart. Every row met the ask, so saying it again for
 * each ("went to Washington High School") tells the student nothing; their headline does.
 */
const MATCH_STYLE =
  "The card already lists everyone, each with their headline. Answer in one or two short sentences: how many match, then name the two or three the student is closest to or talked with most recently, each with what their headline says they do (else their role and company). Never repeat for each person what every match shares (the school, company, place or trait the student asked for), and never read out a row's evidence. Write names exactly as given. Do not mention people who could not be checked.";

/** One person fits: a sentence, never a list of one. */
const ONE_STYLE =
  'Exactly one person the student knows fits, and no card is shown. Name them in one sentence with what their headline says they do, then do nextStep if there is one. Never present one person as a list or as the best of several.';

/**
 * Every search answer, whatever it found: what was found in plain words, never how. The counts and flags below
 * (stillToCheck, notOnFile, relaxed, noAiCheck, notCheckedForWho) are for choosing what to say, never to read out.
 */
const PLAIN_STYLE =
  ' Talk like a friend, not a report: never give a count of people checked or not checked, never say checked, unchecked, loosened, filter, criteria, on file or how many rows the card shows. Something you could not tell is one short plain clause at most ("I can\'t tell where people grew up"). If the search was widened, say so in a few words only when it changes who is listed. Nothing matched: two short sentences, under 35 words.';

/** How to word an answer about who someone is, read from names: the reply line, and nothing around it. */
const NAME_READ_STYLE =
  'The card lists everyone, each such column marked as a guess from their name. Answer with the reply line below, as written or in the same words, and nothing else: no names, no caveat beyond it, no lecture, never "I can\'t".';

/** When no name read that way: the line, then one way on. */
const NAME_READ_NONE =
  ' Then one short offer: to list everyone who fits the rest of the ask, so the student can pick for themselves.';

/** How to word an answer whose exact search found nobody (plan 36): the tier in one clause, then people. */
const NO_MATCH_STYLE =
  'Nobody matched exactly, so never answer with nobody. The card shows the next tier (nextTier). Open with one honest clause on the tier ("Nobody you know works in climate itself; the closest are"), then name two or three people from nextTier with why each is there, in its words. A related-field or used-to-work-there person is someone the student knows, never a match; a could-know-someone person is a guess, never a fact about who they know. Then do nextStep.';

/** The paid rung that comes next, for the model to run without asking (plan 36 §2). */
function nextRung(d: TableData): string {
  const topic = d.topic ?? 'that';
  const source = `call find_people with the same ask (purpose, query, and the organization, school or topic) to show people in ${topic} the student could reach, labelled as new people they do not know yet`;
  if (d.nearFit)
    return `Present the closest people above. Then, if the student asked for people to reach or meet, ${source}, in this turn; if they only asked who they know, end with one short question offering to find people in ${topic} beyond their network.`;
  return `Nobody the student knows is in ${topic} or near it. In this same turn, without asking, ${source}. If find_people cannot run or finds nobody, use web_search for people in ${topic} (for a named person: how others have reached them, and who works with them) and list them as rows with the source in words. Then answer with both tiers: the new people first, then who could introduce the student.`;
}

const strings = (what: string) => z.array(z.string()).optional().describe(what);

/**
 * The model's form of a network search (plan 35 A1): the sentence plus a few flat filters, expanded into a QuerySpec
 * here. The full spec (blocks, anyOf, negation per block) stays for the router's compiled specs (search_network_spec).
 */
const flat = z
  .object({
    ask: z.string().describe("The student's sentence, as they said it."),
    roles: strings('Jobs or kinds of work as said ("PM", "engineers", "founders"). OR.'),
    companies: strings('Companies as said ("Stripe"). OR; with roles, the same job.'),
    companyKinds: z.array(z.enum(COMPANY_KINDS)).optional().describe('Kinds of company.'),
    yc: strings('YC batches as said ("W26"); [] for any YC company.'),
    industries: strings('Industries as said ("fintech").'),
    when: z
      .enum(['current', 'past', 'ever'])
      .optional()
      .describe('current (default), past ("ex-Google") or ever.'),
    notAt: strings('Companies to leave out ("not at Google").'),
    schools: strings('Schools as said ("Berkeley").'),
    places: strings('Places ("SF").'),
    topics: strings('Topics in what they wrote ("robotics").'),
    warmthAtLeast: z
      .enum(['light', 'warm', 'strong', 'close'])
      .optional()
      .describe('At least this close ("know well": strong).'),
    talkedWithinDays: z.number().int().optional().describe('Talked within this many days.'),
    quietForDays: z.number().int().optional().describe('Not talked for this many days or more.'),
    contact: z.enum(CONTACT_FILTERS).optional().describe(CONTACT_RULE),
    alumOfMySchool: z
      .boolean()
      .optional()
      .describe(
        "true: went to one of the student's own schools (their LinkedIn profile lists them, the high school too). Use it for 'my school', 'my high school', 'my college': never ask which school.",
      ),
    mySchoolLevel: z
      .enum(['high_school', 'college', 'graduate'])
      .optional()
      .describe(
        "With alumOfMySchool: 'my high school' is high_school, 'my college' or 'my university' is college.",
      ),
    criteria: strings(
      `At most 3 things no field can say ("works on AI agents"), checked by reading each person. ${WHO_RULE}`,
    ),
    unsupported: strings(UNSUPPORTED_RULE),
    refine: z
      .string()
      .optional()
      .describe('For a follow-up: the earlier setId; send every filter again, revised.'),
    onlyThese: z.boolean().optional().describe('With refine: only among the earlier results.'),
    sort: z
      .enum(['match', 'warmth', 'recent', 'name'])
      .optional()
      .describe('match (default), warmth (closest first) or recent (last talked first).'),
    limit: z.number().int().min(1).max(50).optional().describe('Rows to show (default 25).'),
  })
  .strict();

export type FlatSearch = z.infer<typeof flat>;

const some = (xs: string[] | undefined) => (xs ?? []).map((x) => x.trim()).filter(Boolean);

/** The flat filters as the engine's QuerySpec: one job block for roles, companies and YC, then the rest. */
export function specOfFlat(f: FlatSearch): QuerySpec {
  const spec: QuerySpec = { ask: f.ask };
  const roles = some(f.roles);
  const companies = some(f.companies);
  const industries = some(f.industries);
  const positions: NonNullable<QuerySpec['positions']> = [];
  if (roles.length || companies.length || f.companyKinds?.length || f.yc || industries.length) {
    const company: NonNullable<NonNullable<QuerySpec['positions']>[number]['company']> = {};
    if (companies.length) company.names = companies;
    if (f.companyKinds?.length) company.kinds = f.companyKinds;
    if (f.yc) company.yc = some(f.yc).length ? { batches: some(f.yc) } : { any: true };
    if (industries.length) company.industries = industries;
    positions.push({
      ...(roles.length ? { role: { families: roles as never } } : {}),
      ...(Object.keys(company).length ? { company } : {}),
      ...(f.when ? { when: f.when } : {}),
    });
  }
  if (some(f.notAt).length) positions.push({ company: { names: some(f.notAt) }, negate: true });
  if (positions.length) spec.positions = positions;
  if (some(f.schools).length) spec.schools = [{ names: some(f.schools) }];
  if (some(f.places).length) spec.places = [{ names: some(f.places) }];
  if (some(f.topics).length) spec.keywords = { terms: some(f.topics) };
  const rel: NonNullable<QuerySpec['relationship']> = {};
  if (f.warmthAtLeast) rel.warmthAtLeast = f.warmthAtLeast;
  if (f.talkedWithinDays) rel.talkedWithinDays = f.talkedWithinDays;
  if (f.quietForDays) rel.quietForDays = f.quietForDays;
  // the model names the filter; when it only left the words in the sentence, the same rules as the search box read it
  const contact = f.contact ?? contactIn(f.ask)?.rel.contact;
  if (contact) rel.contact = contact;
  if (f.alumOfMySchool || f.mySchoolLevel) rel.alumOfMySchool = true;
  if (f.mySchoolLevel) rel.mySchoolLevel = f.mySchoolLevel;
  if (Object.keys(rel).length) spec.relationship = rel;
  if (some(f.criteria).length)
    spec.criteria = some(f.criteria)
      .slice(0, 3)
      .map((text) => ({ text }));
  if (some(f.unsupported).length) spec.unsupported = some(f.unsupported);
  if (f.refine) spec.refine = { resultSetId: f.refine, mode: 'replace', onlyThese: f.onlyThese };
  if (f.sort) spec.sort = f.sort;
  if (f.limit) spec.limit = f.limit;
  return spec;
}

/** Each company the spec names, settled: the one the student meant, or a question when it fits several. */
export async function resolveCompanyNames(
  spec: QuerySpec,
  ctx: ToolContext,
): Promise<{ spec: QuerySpec } | { clarify: ResultEnvelope }> {
  if (!spec.positions?.some((p) => !p.negate && p.company?.names?.length)) return { spec };
  const positions: NonNullable<QuerySpec['positions']> = [];
  for (const p of spec.positions) {
    if (p.negate || !p.company?.names?.length) {
      positions.push(p);
      continue;
    }
    const names: string[] = [];
    for (const n of p.company.names) {
      const ref = await resolveCompanyRef(ctx.user.id, n, ctx.conversationId);
      if (ref.kind === 'many')
        return {
          clarify: clarifyResult(
            'company',
            ref.term,
            ref.options.map((o) => ({ id: o.id, label: o.label, sub: o.sub })),
          ),
        };
      names.push(ref.kind === 'one' ? ref.label : n);
    }
    positions.push({ ...p, company: { ...p.company, names } });
  }
  return { spec: { ...spec, positions } };
}

/**
 * "Engineers at Figma" are the people who build: an Engineering Manager or an Analytics Engineer is another job, listed
 * only when the student asks for it. Titles with these words are ruled out of a plain ask for engineers.
 */
const NOT_ENGINEERS = ['manager', 'director', 'analytics', 'sales', 'solutions'];

/** The spec with that default set on a position that asks for engineers and nothing narrower. */
export function withoutEngineeringNeighbours(spec: QuerySpec): QuerySpec {
  const said = `${spec.ask ?? ''}`.toLowerCase();
  if (!spec.positions?.some((p) => p.role?.families?.includes('engineering') && !p.role.exceptTitles))
    return spec;
  const positions = spec.positions.map((p) => {
    const r = p.role;
    if (!r?.families?.includes('engineering') || r.exceptTitles || p.negate) return p;
    // only the kind of work was asked for: no title, no level, no other kind beside it
    if (r.titles?.length || r.seniority?.length || r.seniorityAtLeast || r.founder) return p;
    if (r.families.some((f) => f !== 'engineering' && f !== 'data_ml')) return p;
    const except = NOT_ENGINEERS.filter((w) => !new RegExp(`\\b${w}`).test(said));
    return except.length ? { ...p, role: { ...r, exceptTitles: except } } : p;
  });
  return { ...spec, positions };
}

/** Words that say the student asked about a school or the people who went to one. */
const SCHOOL_SAID =
  /\b(alum(?:s|ni|na|nus)?|grads?|graduates?|classmates?|schools?|college|university|uni|campus|went to|studied at|class of|alma mater)\b/i;

const SCHOOL_FILLER = new Set(['university', 'college', 'school', 'institute', 'state', 'the', 'and', 'for']);

/** Whether the student's words name this school: any word of its name that is not filler ("Berkeley", "Cornell"). */
function namesSchool(said: string, school: string): boolean {
  const lower = said.toLowerCase();
  return school
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !SCHOOL_FILLER.has(w))
    .some((w) => new RegExp(`\\b${w}\\b`).test(lower));
}

/**
 * The model's filters without a school the student never asked for. The model knows where the student studies (the
 * context says it) and tends to add it to a search for anyone ("bankers I know" became bankers from their school, and
 * then nobody matched). A school stays only when the student's own words, in this message or earlier in the chat,
 * mention alumni or a school, or name it.
 */
export function withoutUnstatedSchool(f: FlatSearch, said: string | undefined): FlatSearch {
  if (!said?.trim() || f.refine) return f;
  const about = SCHOOL_SAID.test(said);
  const schools = (f.schools ?? []).filter((s) => about || namesSchool(said, s));
  const own = !!(f.alumOfMySchool || f.mySchoolLevel);
  if (schools.length === (f.schools ?? []).length && (!own || about)) return f;
  const { schools: _s, alumOfMySchool: _a, mySchoolLevel: _l, ...rest } = f;
  return {
    ...rest,
    ...(schools.length ? { schools } : {}),
    ...(own && about
      ? {
          ...(f.alumOfMySchool ? { alumOfMySchool: true } : {}),
          ...(f.mySchoolLevel ? { mySchoolLevel: f.mySchoolLevel } : {}),
        }
      : {}),
  };
}

/** What the student typed in this chat, this message and the ones before it (saved chats only), newest last. */
export async function studentWordsInChat(
  ctx: Pick<ToolContext, 'conversationId' | 'said'>,
): Promise<string | undefined> {
  const rows = await db.chatMessages
    .where('conversationId')
    .equals(ctx.conversationId)
    .toArray()
    .catch(() => []);
  const asked = rows.filter((r) => r.role === 'user' && !r.meta && Array.isArray(r.content)).slice(-8);
  // a picture says things too, and only the model has read it: what was stated cannot be told from the words
  if (asked.some((r) => (r.content as { type?: string }[]).some((b) => b.type === 'image'))) return undefined;
  const earlier = asked
    .flatMap((r) => r.content as { type?: string; text?: unknown }[])
    .map((b) =>
      b.type === 'text' && typeof b.text === 'string' && !b.text.startsWith('[Orbit]') ? b.text : '',
    );
  return [...earlier, ctx.said ?? ''].filter(Boolean).join(' ');
}

/**
 * The searches of the turn under way, by conversation and the student's message: a second search that only repeats
 * the first, or narrows it to nobody, adds no card under the matches the first one showed.
 */
interface TurnSearch {
  hash: string;
  jobs: string;
  found: number;
  at: number;
}
const turnSearches = new Map<string, TurnSearch[]>();
/** A turn is over in minutes: the same words typed again later are a new ask. */
const TURN_MS = 120_000;
const TURNS_KEPT = 30;

function searchesOfTurn(ctx: ToolContext): TurnSearch[] | undefined {
  if (ctx.caller !== 'llm' || !ctx.said) return undefined;
  const key = `${ctx.conversationId}|${ctx.said}`;
  let list = turnSearches.get(key);
  if (!list) {
    list = [];
    turnSearches.set(key, list);
    if (turnSearches.size > TURNS_KEPT) turnSearches.delete(turnSearches.keys().next().value as string);
  }
  return list;
}

/** Test hook. */
export function resetTurnSearchesForTests(): void {
  turnSearches.clear();
}

async function runSearch(input: QuerySpec, ctx: ToolContext): Promise<ResultEnvelope> {
  // switched off (engine/flags): the plain name, company and title search, on the words the spec names
  if (!(await flagOn('networkSearch'))) {
    const query =
      input.positions?.flatMap((p) => p.company?.names ?? [])[0] ??
      input.schools?.[0]?.names[0] ??
      input.keywords?.terms[0];
    return searchPeople.execute({ query }, ctx);
  }
  // plan 37: a company name that fits several companies the student knows people at is asked about first; one that
  // fits a single company is searched under that company's own name
  const resolved = await resolveCompanyNames(input, ctx);
  if ('clarify' in resolved) return resolved.clarify;
  input = withoutEngineeringNeighbours(resolved.spec);
  // who someone is, read from names: a first pass reads everyone who passes the filters in a line each (a hundred or
  // so names to one call), and the close read goes to the ones it picks. No call per person.
  const byName = (input.criteria ?? []).some((c) => (c.need ?? 'must') === 'must' && isNameRead(c.text));
  const out = await runNetworkSearch(ctx.user, input, {
    caller: ctx.caller,
    signal: ctx.signal,
    shown: input.limit,
    ...(byName ? { screen: true } : {}),
  });
  if (!out.ok) {
    // an ask that is only about who someone is ("Indian women"), with nothing able to read names: said plainly, with
    // what to say instead, never the bare "say who to look for"
    const wanted = (input.criteria ?? []).filter((c) => (c.need ?? 'must') === 'must').map((c) => c.text);
    if (out.reason === 'empty' && wanted.length && ctx.caller === 'router')
      return ok(
        'text',
        {},
        {},
        `I can't tell who is ${whoTraits(wanted)} from names right now. Name a company, school or place and I'll list who you know there.`,
      );
    return err(out.message);
  }
  const found = out.set.result.counts.strong + out.set.result.counts.likely;
  // the same turn already ran this search, or one this only narrows: its card stands, and no second one goes under it
  const turn = searchesOfTurn(ctx);
  const jobs = JSON.stringify(out.set.spec.positions ?? []);
  const recent = (turn ?? []).filter((t) => ctx.now.getTime() - t.at < TURN_MS);
  const before = recent.find((t) => t.hash === out.set.askHash);
  const narrowed = !found && recent.find((t) => t.found > 0 && t.jobs === jobs && t.jobs !== '[]');
  turn?.push({ hash: out.set.askHash, jobs, found, at: ctx.now.getTime() });
  if (before)
    return err(
      before.found
        ? 'That is the search already shown above. Do not search again: answer from it.'
        : 'That search already ran this turn and found nobody. Do not run it again.',
    );
  if (narrowed)
    return err(
      'Nobody fits that narrower ask. The people above already answer the question: answer from them, and show no second list.',
    );
  // the people who pass every filter (the job, the school), whatever their names read as
  const passed = out.set.result.rows.filter((r) =>
    r.checks
      .filter((c) => c.need === 'must' && !c.key.startsWith('criterion:'))
      .every((c) => c.answer === 'yes' || c.answer === 'likely'),
  ).length;
  // plan 36: nobody who fits, so the free rungs run now (related field, past jobs, intro paths, people to ask). An ask
  // about who someone is that people passed the filters for has its answer already: none of their names read that way
  const ladder =
    found || (byName && passed)
      ? undefined
      : await climbLadder(ctx.user, out.set, { now: ctx.now, signal: ctx.signal }).catch(() => undefined);
  const d = await tableData(out, ladder);
  // "my high school" when Orbit does not know it: that is the answer, not "no exact match"
  if (!found && !d.missed && out.set.say?.length) d.missed = out.set.say.join(' ');
  // people who fit: also as the table Discover's Find people draws, which the card shows (the same rows, the path to
  // each, the match, a column a criterion). The rungs of a search that found nobody keep their own card.
  const table = found && !ladder ? tableOfSet(out.set) : undefined;
  const rows = table?.rows.slice(0, input.limit ?? 40) ?? [];
  // with nobody to read names (no AI reachable), nothing was read: the counts line says what the filters found
  if (!out.set.judgeUnavailable && !out.set.noJudge)
    d.nameRead = nameReadLine(out.set.spec, table ? rows.length : Math.min(found, input.limit ?? 25), passed);
  // one person is an answer, not a list: said in a sentence, with a way to more people, and no table of one row.
  // Asked for one ("who is my closest person at Stripe"), or narrowing a list already shown, one is what was wanted
  const only = found && !ladder && (table ? rows.length : found) === 1 ? onlyOne(d) : undefined;
  if (only)
    return ok(
      'text',
      { onlyOne: { person: only.row.person, setId: d.setId, ask: out.set.ask } },
      forOne(d, only, input),
      only.line,
    );
  const ui = table?.rows.length ? { ...d, table: { query: out.set.ask, result: { ...table, rows } } } : d;
  return ok('people_table', ui, forModel(d), summaryOf(d));
}

/** The one person a search found, and the sentence that names them. */
function onlyOne(d: TableData): { row: TableData['rows'][number]; line: string } | undefined {
  const row = d.rows.find((r) => r.band === 'strong' || r.band === 'likely');
  if (!row) return undefined;
  const p = row.person;
  const org = p.currentOrganizationRaw;
  const what =
    clipLine(p.headline) ?? (p.currentTitle && org ? `${p.currentTitle} at ${org}` : (p.currentTitle ?? org));
  const line = d.nameRead
    ? `${d.nameRead} ${p.displayName}${what ? `: ${what}` : ''}.`
    : `${p.displayName} is the one person you know who fits${what ? `: ${what}` : ''}.`;
  return { row, line };
}

/** What the model reads when one person fits: who, and where more people come from. No card is shown. */
function forOne(d: TableData, only: NonNullable<ReturnType<typeof onlyOne>>, input: QuerySpec) {
  const m = forModel(d);
  // asked for one, or cut to the people already shown or already talked to: nobody new would fit that ask
  const enough =
    input.limit === 1 || !!input.refine || !!input.relationship || !!d.nameRead || !!input.criteria?.length;
  return {
    ...m,
    rows: m.rows.filter((r) => r.personId === only.row.person.id),
    shownToStudent: 0,
    replyStyle: `${ONE_STYLE}${d.nameRead ? ` Say it is a guess from their name.` : ''}${PLAIN_STYLE}`,
    nextStep: enough
      ? undefined
      : 'If the student wants people to reach, meet or apply through, call find_people with the same ask in this same turn, without asking, so they get people to choose from. If they only asked who they know, end with one short question offering to look beyond their network.',
  };
}

export const searchNetwork = defineTool({
  name: 'search_network',
  kind: 'read',
  description:
    'Call this when the student asks who in their network fits a description: a role, company, kind of company (YC, big tech, a VC firm), school, place, industry, topic, who they are (brown girls, Latinas), or how they know them ("YC founders I know", "Berkeley alums at Stripe in SF", "PMs I have not talked to in a year"). Put each part of the sentence in its field; criteria only for what no field can say. Rows come with their evidence: strong rows are sure, likely rows rest on weaker evidence, people with nothing on file are counted, never guessed. Use search_people to find one person by name.',
  input: flat,
  capabilities: ['network_search'],
  progress: 'Checking your network',
  async execute(input, ctx) {
    if (ctx.caller !== 'llm') return runSearch(specOfFlat(input), ctx);
    // a request for drafts ("draft messages to the bankers I know") is one draft_to_matching call: no list is shown
    const elsewhere = draftAskRedirect(ctx);
    if (elsewhere) return elsewhere;
    // never a criterion the student did not state: their own school is not part of "bankers I know"
    return runSearch(specOfFlat(withoutUnstatedSchool(input, await studentWordsInChat(ctx))), ctx);
  },
  toModel: (data: unknown) => (data as { forModel: unknown }).forModel,
});

/** The router's form: a QuerySpec compiled without a model (agent/searchCompile.ts). Never offered to the model. */
export const searchNetworkSpec = defineTool({
  name: 'search_network_spec',
  kind: 'read',
  description:
    'Call this when the no-key router compiled a network search into a full QuerySpec; the model uses search_network instead.',
  input: spec,
  capabilities: ['network_search'],
  progress: 'Checking your network',
  execute: (input, ctx) => runSearch(input as QuerySpec, ctx),
  toModel: (data: unknown) => (data as { forModel: unknown }).forModel,
});

export const searchNetworkMore = defineTool({
  name: 'search_network_more',
  kind: 'read',
  description:
    'Call this after search_network when the student wants more of the same results ("show more", "check the rest"), or asks why someone is or is not in them ("why Maya?", "is Sam not a match?"). more: the judge checks the next people and the next page is shown. explain: every check for one person with its evidence.',
  input: z
    .object({
      setId: z.string().describe('The setId search_network returned.'),
      action: z
        .enum(['more', 'explain'])
        .describe('more: the next page. explain: why one person is or is not a match.'),
      personId: z
        .string()
        .optional()
        .describe('For explain: the person (an id from the rows or from search_people).'),
      page: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('For more: which page (1 is the second page, default 1).'),
    })
    .strict(),
  capabilities: ['network_search'],
  progress: 'Checking more people',
  async execute(input, ctx) {
    if (input.action === 'explain') {
      if (!input.personId) return err('Say which person to explain.');
      const v = explainInSet(input.setId, input.personId);
      if (!v) return err('That search is no longer open here, or that person is not in Orbit. Ask it again.');
      const verdict =
        v.band === 'strong'
          ? 'matches'
          : v.band === 'likely'
            ? 'likely matches'
            : v.band === 'no'
              ? 'does not match'
              : 'could not be checked';
      const lines = v.checks.map((c) => `${c.label}: ${c.answer}${c.evidence ? ` (${c.evidence})` : ''}`);
      return ok(
        'list',
        {
          title: `${v.name} ${verdict}`,
          items: v.checks.map((c) => ({ text: c.label, sub: c.evidence, chip: c.answer })),
        },
        { name: v.name, band: v.band, checks: v.checks },
        `${v.name} ${verdict}. ${lines.slice(0, 3).join('. ')}`,
        `/people/${v.personId}`,
      );
    }
    const out = await moreOfSet(input.setId, { page: input.page, signal: ctx.signal });
    if (!out.ok) return err(out.message);
    const d = await tableData(out);
    // nothing more to show: a line, not a second table that says "No exact match" under the first
    if (!d.rows.length) return ok('text', {}, forModel(d), 'That is everyone this search found.');
    // one more person is a line too, never a table of one
    const last = d.rows.length === 1 ? d.rows[0]!.person : undefined;
    if (last) {
      const what = clipLine(last.headline) ?? last.currentTitle ?? last.currentOrganizationRaw;
      return ok('text', {}, forModel(d), `One more: ${last.displayName}${what ? `, ${what}` : ''}.`);
    }
    return ok('people_table', d, forModel(d), summaryOf(d));
  },
  toModel: (data: unknown) => (data as { forModel: unknown }).forModel,
});

export const searchTools = [searchNetwork, searchNetworkMore, searchNetworkSpec];
