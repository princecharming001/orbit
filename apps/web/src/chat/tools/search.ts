/**
 * Network search as chat tools (plan 32 §6.7): the model compiles the student's sentence into a QuerySpec (this file's
 * schema), the engine checks everyone, and the card lists the matches with the evidence behind each.
 *   search_network        one ask over the student's whole network (or a refinement of the last one)
 *   search_network_more   the next page of a result set, after the judge checks more people; why one person is (or is
 *                         not) in it; or who friends and groups can introduce for the same ask
 * A search that finds fewer than five people goes on by itself: the people friends share, then new people.
 */

import { CONTACT_FILTERS, type ContactFilter, type Person } from '@orbit/core';
import {
  COMPANY_KINDS,
  isGenericTitle,
  lintSpec,
  type QuerySpec,
  readQueryTitle,
  SENIORITIES,
  STAGES,
  TITLE_FAMILIES,
} from '@orbit/core/search';
import { db } from '../../db/schema';
import { resolveCompanyRef } from '../../engine/companyRef';
import { flagOn } from '../../engine/flags';
import { closenessPhrase } from '../../engine/friends';
import {
  bandOfSet,
  explainInSet,
  foundCount,
  getSet,
  moreOfSet,
  notAllRead,
  runNetworkSearch,
  type SearchOutcome,
  type SearchSet,
  THIN,
  worldOfSet,
} from '../../engine/networkSearch';
import { type GrowSuggestion, growFacts, markGrowSaid, pickGrow } from '../../engine/networkSearch/grow';
import { isNameRead } from '../../engine/networkSearch/judge';
import {
  climbLadder,
  explainMiss,
  type Ladder,
  nobodyKnown,
  placeGap,
  placeName,
  placesOf,
  unreadSaid,
  wantedOf,
  widenedLine,
} from '../../engine/networkSearch/ladder';
import { roleWords } from '../../engine/networkSearch/nouns';
import {
  keepThrough,
  searchThrough,
  type ThroughResult,
  type ThroughRow,
  type ThroughVia,
  throughCheck,
  throughOfSet,
} from '../../engine/networkSearch/through';
import { tableOfClosest, tableOfListed, tableOfSet } from '../../engine/peopleSearch';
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
    // what lint writes on a role: a spec that went through it once says the same when it comes back
    either: z.boolean().optional().describe('Set by Orbit: founder is one of several jobs listed.'),
    broad: z.boolean().optional().describe('Set by Orbit: everyone in families, beside the titles.'),
    software: z.boolean().optional().describe('Set by Orbit: software engineers only.'),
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
    lint: z.array(z.string()).optional().describe('Set by Orbit: notes on an ask it read before.'),
  })
  .strict();

/** `counts`: the set's own, without the people nobody has read, when there are any. */
type Outcome = SearchOutcome & { counts?: SearchSet['result']['counts'] };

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
  const list = bandOfSet(setId, band, Number.POSITIVE_INFINITY);
  if (!list) return undefined;
  const set = getSet(setId)!;
  const left = new Set(unreadOf(set).map((r) => r.id));
  const rows = await toTableRows(list.filter((r) => !left.has(r.personId)).slice(0, 50));
  const made = askedOfSet.get(setId);
  if (set.relaxed === 'any city' && made?.userId === set.userId) sayPlaces(rows, made.spec, set);
  return rows;
}

type SetRow = SearchSet['result']['rows'][number];

/**
 * The people a must-have criterion holds only because nobody has read them yet ("anyone hiring" over more people than
 * one search reads). They are not matches: never counted as found and never drawn. With no reader at all the filters
 * decide and the card says it was not checked, which takes a filter: with none, that would be the whole network.
 */
function unreadOf(set: SearchSet | undefined): SetRow[] {
  if (!set) return [];
  const reader = !(set.judgeUnavailable || set.noJudge);
  return set.result.rows.filter((r) => {
    const musts = r.checks.filter((c) => c.need === 'must');
    return (
      r.band !== 'no' &&
      musts.some((c) => c.unread) &&
      (reader || musts.every((c) => c.key.startsWith('criterion:')))
    );
  });
}

/** What a search found without the people nobody has read; the outcome itself when everyone was. */
function withoutUnread(o: Outcome, from = 0, size = 25, shown?: ReadonlySet<string>): Outcome {
  const unread = unreadOf(o.set);
  if (!unread.length && !shown) return o;
  const left = new Set(unread.map((r) => r.id));
  const counts = { ...o.set.result.counts };
  for (const r of unread) {
    if (r.band === 'strong' || r.band === 'likely') counts[r.band]--;
    else if (r.band === 'unchecked') counts.uncheckedListed--;
    counts.uncheckedSilent++;
  }
  const rows = o.set.result.rows
    .filter(
      (r) =>
        !left.has(r.id) &&
        // further on, only who fits: the card draws nobody else
        (!shown || (!shown.has(r.id) && (r.band === 'strong' || r.band === 'likely'))),
    )
    .slice(from, from + size)
    .flatMap((r) => explainInSet(o.set.id, r.id) ?? []);
  return { ...o, counts, rows };
}

/** Who each kept set has listed: when more people are read, those who fit can land anywhere in the order. */
const listedOfSet = new Map<string, Set<string>>();
function keepListed(setId: string, ids: Iterable<string>): void {
  const was = listedOfSet.get(setId);
  listedOfSet.delete(setId);
  listedOfSet.set(setId, new Set([...(was ?? []), ...ids]));
  if (listedOfSet.size > 30) listedOfSet.delete(listedOfSet.keys().next().value!);
}

/** The next rungs on the card (plan 36): who to show when nobody fits, each section labelled with its tier. */
export interface FallbackSection {
  tier: string;
  label: string;
  rows: TableRow[];
  /** the near tier in words: who they are, counted, and the one thing that does not fit */
  said?: { who: string; gap: string };
}

async function fallbackSections(l: Ladder | undefined): Promise<FallbackSection[] | undefined> {
  if (!l?.rungs.length) return undefined;
  const ids = l.rungs.flatMap((r) => r.rows.map((x) => x.personId));
  const people = await db.people.bulkGet(ids);
  const byId = new Map(people.filter((p): p is Person => !!p).map((p) => [p.id, p]));
  return l.rungs.map((r) => ({
    tier: r.tier,
    label: r.label,
    ...(r.said ? { said: r.said } : {}),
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
  const c = o.counts ?? o.set.result.counts;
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
    /** the people it was after, as a sentence says them ("people in recruiting", "founders") */
    who: wantedOf(o.set.spec),
    /** the whole ask, when nobody fits it and nobody is close: never one part of it that people do fit */
    nobodyKnown: nobodyKnown(o.set.spec, notAllRead(o.set)),
    /** nobody was found and not everyone could be read: said in place of "nobody" */
    unread: c.strong + c.likely ? undefined : notAllRead(o.set),
    /** people were found, and there may be more: someone was not read against a must-have yet */
    soFar: !!(c.strong + c.likely && notAllRead(o.set)),
    /** widened past the city: who nobody is, then who is listed instead */
    widened: undefined as string | undefined,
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

/** Who the ask was for, said back: the kind of person and where ("founders", " at Berkeley"). */
export function askedFor(spec: QuerySpec): { noun: string; single: string; where: string } {
  const pos = (spec.positions ?? []).filter((p) => !p.negate);
  const role = pos.find((p) => p.role)?.role;
  const { one: single, many: noun } = roleWords(role);
  const companies = pos.flatMap((p) => p.company?.names ?? []);
  const industries = pos.flatMap((p) => p.company?.industries ?? []);
  const schools = (spec.schools ?? []).filter((s) => !s.negate).flatMap((s) => s.names);
  const places = (spec.places ?? []).filter((p) => !p.negate).flatMap((p) => p.names.map(placeName));
  const parts: string[] = [];
  if (companies.length) parts.push(`at ${companies.join(' or ')}`);
  if (schools.length) parts.push(`${companies.length ? 'from' : 'at'} ${schools.join(' or ')}`);
  if (industries.length) parts.push(`in ${industries.join(' or ')}`);
  else if (spec.keywords?.terms.length) parts.push(`in ${spec.keywords.terms[0]}`);
  if (places.length) parts.push(`in ${places.join(' or ')}`);
  return { noun, single, where: parts.length ? ` ${parts.join(' ')}` : '' };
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
  const { noun, single, where } = askedFor(spec);
  const black = read.some((w) => /^black$/i.test(w))
    ? ' A name rarely shows whether someone is Black, so most could not be read either way.'
    : '';
  if (!shown) {
    if (!passedFilters) return `Nobody${where} you know has a name that reads ${traits}.${black}`;
    const of = passedFilters === 1 ? `the 1 ${single}` : `the ${passedFilters} ${noun}`;
    return `From their names alone, none of ${of}${where} you know ${passedFilters === 1 ? 'reads' : 'read'} as ${traits}.${black}`;
  }
  const who = shown === 1 ? single : noun;
  const guess = `${shown === 1 ? 'This is a guess' : 'These are guesses'} from names.${black}`;
  // fewer than the student asked for ("give me 10"): said, so the list is not read as a sample
  if (spec.limit && shown < spec.limit)
    return `Only ${shown} ${who}${where} you know ${shown === 1 ? 'has a name that reads' : 'have names that read'} ${traits}. ${guess}`;
  return `${shown} ${who}${where} you know ${shown === 1 ? 'whose name reads' : 'whose names read'} ${traits}. ${guess}`;
}

type TableData = Awaited<ReturnType<typeof tableData>>;

/** "3 in a related field (Ana Ruiz, Ben Ode), 2 who could know someone" */
function fallbackLine(d: TableData): string {
  const [first, ...rest] = d.fallback ?? [];
  const near = first?.said && `${first.said.who} (${namesIn(first)})${first.said.gap}`;
  const others = (near ? rest : (d.fallback ?? []))
    .map((s) => {
      const what =
        s.tier === 'related'
          ? 'in a related field'
          : s.tier === 'former'
            ? 'who used to work there'
            : s.tier === 'intro'
              ? 'who can introduce you'
              : 'who could know someone';
      return `${s.rows.length} ${what} (${namesIn(s)})`;
    })
    .join(', ');
  return near ? [near, others && `Also ${others}`].filter(Boolean).join('. ') : others;
}

const namesIn = (s: FallbackSection) =>
  s.rows
    .slice(0, 2)
    .map((r) => r.person.displayName)
    .join(', ');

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
  if (d.relaxed && d.missed && (sure || likely)) {
    const n = sure + likely;
    return `${d.widened ?? widenedSaid(d.missed, d.relaxed, n)}${d.soFar ? ` That is who fits so far. ${NOT_EVERYONE}` : ''}`;
  }
  const parts: string[] = [];
  if (sure) parts.push(`${sure} ${sure === 1 ? 'person matches' : 'people match'}`);
  if (likely) parts.push(`${likely} likely`);
  if (!sure && !likely) parts.push(d.missed?.replace(/\.$/, '') ?? 'No exact match in your network yet');
  let s = parts.join(', ');
  // who could not be checked stays out of the answer when someone matched: the student asked who fits
  if (!sure && !likely && d.unknownBy[0])
    s += `. ${d.unknownBy[0].label} is not on file for most of your network`;
  return d.soFar ? `${s} so far. ${NOT_EVERYONE}` : `${s}.`;
}

/** Rows of a result set the model reads (plan 35 A3); the rest are on the card and a search_network_more away. */
export const SEARCH_MODEL_ROWS = 10;

/** What a thin search adds to what the model reads: the size of the network, the ways on, and what to do next. */
interface Further {
  network?: number;
  widen?: SearchSet['widen'];
  throughFriends?: ReturnType<typeof friendsForModel>;
  /** the people who really fit and are listed, when the search is thin: the count to say, and the only rows to name */
  fit?: ReadonlySet<string>;
  nextStep?: string;
  /** what the card lists, when that is not everyone who fits: the sentence the style opens with */
  listing?: string;
  /** the one way to grow who they can reach that fits this student now, when the search came up short */
  grow?: GrowSuggestion;
}

/** How the reply uses the one suggestion a short search comes with. */
const GROW_HOW =
  'The search came up short, so end on this one suggestion and no other: one short sentence in your own words, as a statement and never a question, placed just before your closing question or last when there is none. Keep its facts as given, and say where in Orbit it is done. Say it once; leave it out if the student has just turned it down.';

/** The most words an answer written without the AI may run to with its suggestion: past this it is left out. */
const GROW_LINE_WORDS = 45;
const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Where each suggestion is done, as the student knows the page. */
const GROW_PAGE: Record<GrowSuggestion['kind'], string> = {
  group: 'Friends',
  friends: 'Friends',
  goals: 'Goals',
};

/** What the model reads of a search: counts, guidance and the first SEARCH_MODEL_ROWS rows (the card shows all). */
export function forModel(d: TableData, more: Further = {}) {
  const found = d.counts.strong + d.counts.likely;
  const fit = more.fit?.size ? more.fit : undefined;
  // nobody fits: someone with nothing on file at all is no lead, and must not read as one of the people asked for
  const known = (r: TableRow) =>
    !!(r.person.headline || r.person.currentTitle || r.person.currentOrganizationRaw);
  const rows = fit ? d.rows.filter((r) => fit.has(r.person.id)) : found ? d.rows : d.rows.filter(known);
  return {
    setId: d.setId,
    // who could not be checked is only for explaining an empty answer
    counts: found ? { strong: d.counts.strong, likely: d.counts.likely } : d.counts,
    replyStyle:
      (d.nameRead
        ? `${more.listing ? `${more.listing} ` : ''}${NAME_READ_STYLE}${found ? '' : NAME_READ_NONE} Reply line: "${d.nameRead}"`
        : found
          ? `${more.listing ?? LISTS_EVERYONE} ${MATCH_STYLE}${d.soFar ? '' : MATCHED_ALL_READ}${d.relaxed ? `${relaxedLine(d.relaxed, d.widened)}${more.nextStep ? ' Then do nextStep.' : ''}` : fit ? thinLine(found, d.soFar) : ''}${d.soFar && (d.relaxed || !fit) ? SO_FAR : ''}`
          : `${NO_MATCH_STYLE}${d.unread ? NOT_ALL_READ : ''}`) +
      plainStyle(!!d.unread || d.soFar, !!more.listing),
    notes: d.notes,
    relaxed: d.relaxed,
    unsupported: d.unsupported,
    notOnFile: found ? undefined : d.unknownBy,
    network: more.network,
    widen: more.widen,
    throughFriends: more.throughFriends,
    nextStep: more.nextStep ?? todaysStep(d),
    ...(more.grow
      ? {
          thenSuggest: {
            kind: more.grow.kind,
            say: more.grow.say,
            page: GROW_PAGE[more.grow.kind],
            facts: more.grow.facts,
            how: GROW_HOW,
          },
        }
      : {}),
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
    rows: rows.slice(0, SEARCH_MODEL_ROWS).map((r) => ({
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
    shownToStudent: rows.length,
  };
}

/** What follows a search that does not go on by itself: the next rung when nobody fits, nothing when someone does. */
const todaysStep = (d: TableData) =>
  d.counts.strong + d.counts.likely || d.nameRead ? undefined : nextRung(d);

/** A headline as the model reads it: one line, never a paragraph. */
const clipLine = (s: string | undefined) => {
  const t = s?.replace(/\s+/g, ' ').trim();
  return t ? (t.length > 140 ? `${t.slice(0, 139)}…` : t) : undefined;
};

/**
 * How to word an answer with matches: who, by what sets each apart. Every row met the ask, so saying it again for
 * each ("went to Washington High School") tells the student nothing; their headline does.
 */
const LISTS_EVERYONE = 'The card already lists everyone, each with their headline.';
/** The card was cut short, by the student's own number or by its length: never passed off as everyone. */
const listsSome = (shown: number, of: number) =>
  `The card lists ${shown} of the ${of} who fit, each with their headline: say both numbers, and that they can ask for more to see the rest (search_network_more action more). Never say it lists everyone.`;
const MATCH_STYLE =
  "Answer in one or two short sentences: how many match, then name the two or three the student is closest to or talked with most recently, each with what their headline says they do (else their role and company). Never repeat for each person what every match shares (the school, company, place or trait the student asked for), and never read out a row's evidence. Write names exactly as given.";
const MATCHED_ALL_READ = ' Do not mention people who could not be checked.';

/** Nobody found, and not because everyone was read: the one thing that must not be said is that nobody fits. */
const NOT_ALL_READ =
  ' Not everyone could be checked for this: say that in one plain clause, never that nobody they know fits.';

/** Fewer than five: the count said once, then on with it. */
const thinLine = (n: number, soFar = false) =>
  soFar
    ? ` ${n} ${n === 1 ? 'fits' : 'fit'} so far, and not everyone could be checked yet: say both, plainly, never that only ${n} ${n === 1 ? 'does' : 'do'}, then do nextStep.`
    : ` Only ${n} fit: say that once, plainly, with no apology ("You know two recruiters."), then do nextStep.`;
/** The same for a longer or a widened list. */
const SO_FAR = ' That is who fits so far, and not everyone could be checked yet: say both, plainly.';
const NOT_EVERYONE = unreadSaid('some');

/** How a search that was widened reads in a sentence, by the engine's own label for the widening. */
const WIDENED: Record<string, { now: string; more: string }> = {
  'class year ±1': { now: 'Within a year of that class', more: 'within a year of that class' },
  'time window ×3': { now: 'Over a longer stretch of time', more: 'over a longer stretch of time' },
  'one level up or down': { now: 'One level up or down', more: 'one level up or down' },
  'past jobs too': { now: 'Counting past jobs', more: 'counting past jobs' },
  'any title in the same field': {
    now: 'With any title in that field',
    more: 'with any title in that field',
  },
  'any city': { now: 'In any city', more: 'without the city' },
};
Object.setPrototypeOf(WIDENED, null);
const widenedTo = (label: string) => WIDENED[label]?.now ?? `With ${label}`;

/** "Nobody you know is at Pellworth. Counting past jobs, 2 people fit." */
const widenedSaid = (missed: string, label: string, n: number) =>
  `${missed} ${widenedTo(label)}, ${n} ${n === 1 ? 'person fits' : 'people fit'}.`;

/** The same for a search made to write to people; undefined when nothing was widened. */
export const widenedFor = (
  set: SearchSet,
  input: QuerySpec,
  ctx: ToolContext,
  n: number,
): string | undefined =>
  set.relaxed ? widenedSaid(missedBefore(set, input, ctx).missed, set.relaxed, n) : undefined;

/** Nobody fit the whole ask and the search was widened: the people listed never pass for what was asked. */
const relaxedLine = (label: string, line?: string) =>
  ` Nobody fits all of the ask. ${widenedTo(label)}, these do: say both, never that they fit all of it.${line ? ` In words: "${line}"` : ''}`;

/** One person fits: a sentence, never a list of one. */
const ONE_STYLE =
  'Exactly one person the student knows fits, and no card is shown. Name them in one sentence with what their headline says they do, then do nextStep if there is one. Never present one person as a list or as the best of several.';

/** One was asked for and more fit. */
const ONE_OF_SEVERAL =
  'The student asked for one person, and more than one fits; no card is shown. Name this one in one sentence with what their headline says they do. Never call them the only one: counts says how many fit, and search_network_more action more has the rest.';

/** One named with people still unread, whether one fits so far or several: never "the one person who fits". */
const ONE_SO_FAR =
  ' That is only so far, and not everyone could be checked yet: say both, never that nobody else fits.';

/**
 * Every search answer, whatever it found: what was found in plain words, never how. The counts and flags below
 * (stillToCheck, notOnFile, relaxed, noAiCheck, notCheckedForWho) are for choosing what to say, never to read out.
 */
const PLAIN_STYLE =
  ' Talk like a friend, not a report: never give a count of people checked or not checked, never say checked, unchecked, loosened, filter, criteria, on file or how many rows the card shows. Something you could not tell is one short plain clause at most ("I can\'t tell where people grew up"). If the search was widened, say so in a few words only when it changes who is listed. Nothing matched: two short sentences, under 35 words.';

/** With people still unread, the one thing it must be free to say is that not everyone was checked. */
const plainStyle = (unread: boolean, cut = false) => {
  const s = unread
    ? PLAIN_STYLE.replace('never say checked, unchecked,', 'never say unchecked,')
    : PLAIN_STYLE;
  return cut ? s.replace(', on file or how many rows the card shows', ' or on file') : s;
};

/** How to word an answer about who someone is, read from names: the reply line, and nothing around it. */
const NAME_READ_STYLE =
  'Each such column on the card is marked as a guess from their name. Answer with the reply line below, as written or in the same words, and nothing else: no names, no caveat beyond it, no lecture, never "I can\'t".';

/** When no name read that way: the line, then one way on. */
const NAME_READ_NONE =
  ' Then one short offer: to list everyone who fits the rest of the ask, so the student can pick for themselves.';

/** How to word an answer whose exact search found nobody (plan 36): the tier in one clause, then people. */
const NO_MATCH_STYLE =
  'Nobody matched exactly, so never answer with nobody. The table lists the closest people (nextTier), each row with why it is there. Open with one honest clause on the tier ("Nobody you know works in climate itself; the closest are"), then name two or three people from nextTier with why each is there, in its words. Someone who fits all but one thing comes first, always with that one thing. A related-field or used-to-work-there person is someone the student knows, never a match; a could-know-someone person is a guess, never a fact about who they know. Then do nextStep.';

/** The paid rung that comes next, for the model to run without asking (plan 36 §2). `friends`: theirs came first. */
function nextRung(d: TableData, friends = false): string {
  const source = `call find_people with the same ask (purpose, query, and the organization, school or topic) to show ${d.who} the student could reach, labelled as new people they do not know yet`;
  if (d.nearFit)
    return `Present the closest people above. Then, if the student asked for people to reach or meet, ${source}, in this turn; if they only asked who they know, end with one short question offering to find ${d.who} beyond their network.`;
  return `${d.nobodyKnown} In this same turn, without asking, ${source}. If find_people cannot run or finds nobody, use web_search for ${d.who} (for a named person: how others have reached them, and who works with them) and list them as rows with the source in words. ${friends ? "Then answer: the friends' people first, then the new people." : 'Then answer with both tiers: the new people first, then who could introduce the student.'}`;
}

// ---- a thin search goes on: people friends and groups can introduce, then new people ----------------------------------

/** "through friends", "who can my friends introduce", "anyone my friends know". */
const FRIENDS_SAID =
  /\b(?:through|via|from|by|using) (?:(?:my|our|a|any|the) )?(?:friends?|classmates?|(?:school )?groups?)\b|\bfriends?(?:['’]s?)? (?:(?:can|could|might|would) )?(?:know|introduce|intro|connect|people|contacts|networks?)\b/i;

/** "Source" as something to do ("help me source engineers"), never the word in "open source". */
const SOURCE_SAID =
  /(?:^\s*|[.!?,;]\s*|\b(?:to|me|you|i|we|and|then|please|lets|let['’]s|can|could|should|must) )source\b(?! (?:code|of)\b)/i;

/** A plain look at the people they have, and words that ask for someone to reach all the same. */
const LOOKUP_SAID =
  /\bi(?:['’]m| am)? (?:already |actually )?(?:know|connected)\b|\b(?:do|did) i (?:already |actually |even |still )?have\b|\bhave i got\b|\bwho(?: are|['’]re) my\b|\b(?:my|in my) (?:own )?(?:network|contacts?|connections?|people)\b/i;
const REACH_SAID =
  /\b(?:reach|meet|talk to|speak (?:to|with)|chat with|intros?|introduce|introduction|message|write to|e-?mail|apply|cold|beyond|outside|new people)\b/i;

const wordsOf = (ctx: ToolContext, ask: string) => `${ctx.said ?? ''} ${ask}`;

/** Anything about the student's own history with people. Their school is not history. */
function aboutHistory(rel: QuerySpec['relationship']): boolean {
  const { alumOfMySchool: _a, mySchoolLevel: _l, withGroup: _g, ...history } = rel ?? {};
  return Object.values(history).some((v) => v !== undefined && !(Array.isArray(v) && !v.length));
}

/**
 * The ask's one word about history is "haven't talked to". Everyone new fits that, so a search for new people can
 * follow it. Any other word about history ("warm", "went quiet") is about people they know, and nobody new has any.
 */
function onlyNotTalked(rel: QuerySpec['relationship']): boolean {
  const { alumOfMySchool: _a, mySchoolLevel: _l, withGroup: _g, contact, everTalked, ...rest } = rel ?? {};
  const not =
    contact === 'not_talked' ||
    contact === 'not_contacted' ||
    (contact === undefined && everTalked === false);
  return not && !aboutHistory(rest);
}

/** How many people are enough: five, or as many as the student asked for when that is fewer. */
const wantedCount = (input: QuerySpec) => Math.min(THIN, input.limit ?? THIN);

/**
 * Whether a search that found few people goes on past them. Not when one person was asked for, a list already shown
 * was revised, the ask is about the student's own history with people (nobody new has any), or about what a name
 * reads as (nobody new is looked for by that).
 */
function canGoFurther(few: number, input: QuerySpec): boolean {
  return (
    few < wantedCount(input) &&
    input.limit !== 1 &&
    !input.refine &&
    !aboutHistory(input.relationship) &&
    !(input.criteria ?? []).some((c) => isNameRead(c.text))
  );
}

/** How long a search waits for the people friends share; they are kept for the follow-up when they come later. */
export const THROUGH_WAIT_MS = 6_000;

/**
 * The ask of each kept set as it was before any widening: a friend's people are held to what the student asked. Set
 * ids start again at "rs1" with every page load, so it is given back only to the student and the chat it was made in.
 */
const askedOfSet = new Map<string, { userId: string; conversationId: string; spec: QuerySpec }>();
function keepAsked(setId: string, spec: QuerySpec, ctx: ToolContext): void {
  askedOfSet.delete(setId);
  askedOfSet.set(setId, { userId: ctx.user.id, conversationId: ctx.conversationId, spec });
  if (askedOfSet.size > 30) askedOfSet.delete(askedOfSet.keys().next().value!);
}
function askedOf(setId: string, ctx: ToolContext): QuerySpec | undefined {
  const a = askedOfSet.get(setId);
  return a && a.userId === ctx.user.id && a.conversationId === ctx.conversationId ? a.spec : undefined;
}

/** Worth keeping for the follow-up: people to show, or a reason "nobody" would not be true. */
const saysMore = (r: ThroughResult) => r.rows.length > 0 || r.unsure > 0 || r.partial;

/** The company kind is its own line (`unsureLine`): it did rule out the companies Orbit knows. */
const KIND_LEFT = 'what kind of company it is';
const notApplied = (r: ThroughResult) => r.notChecked.filter((x) => x !== KIND_LEFT);

/** People who fit but for a company Orbit knows nothing about: counted, never shown. */
function unsureLine(r: ThroughResult): string {
  const one = r.unsure === 1;
  const n = `${r.partial ? 'At least ' : ''}${r.unsure}${r.rows.length ? ' more' : ''}`;
  return `${n} ${one ? 'person' : 'people'} your friends share might fit, but Orbit does not know what kind of company they work at.`;
}
const PARTIAL_LINE =
  'Your friends share more people than I could look through at once, and I have not found a fit among them yet.';

/** The way on from `unsureLine`: the same ask without the kind of company, which goes through friends again. */
const WITHOUT_KIND =
  'Looking without the kind of company can be a tap answer; if picked, call search_network again without companyKinds and industries, its ask ending in "through friends".';

/** The people friends and groups share who fit, looked for beside a thin search. Never fails it, never holds it up. */
async function lookThrough(
  setId: string,
  spec: QuerySpec,
  ctx: ToolContext,
): Promise<ThroughResult | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      searchThrough(ctx.user, spec, { signal: ctx.signal }).then((r) => {
        if (r && saysMore(r)) keepThrough(setId, r);
        return r;
      }),
      new Promise<undefined>((res) => {
        timer = setTimeout(() => res(undefined), THROUGH_WAIT_MS);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** Whom to ask for this person: a friend before a classmate, since only a friend can be asked from the chat. */
const askVia = (r: ThroughRow): ThroughVia => r.via.find((v) => v.label === 'friend') ?? r.via[0]!;

/** What the search says of friends' people; undefined when nobody shares with the student or it could not look. */
function friendsForModel(r: ThroughResult | undefined) {
  if (!r?.owners) return undefined;
  const open = { ...(r.unsure ? { unsure: r.unsure } : {}), ...(r.partial ? { partial: true } : {}) };
  if (!r.rows.length) return { count: 0, ...open };
  return {
    count: r.total,
    ...open,
    people: r.rows.slice(0, 5).map((p) => {
      const v = askVia(p);
      return {
        name: p.name,
        title: clipLine(p.title),
        company: p.company,
        via: firstName(v.name),
        viaKind: v.label,
      };
    }),
    ...(r.notChecked.length ? { notChecked: r.notChecked } : {}),
  };
}

/** What to do after a thin search, in order: friends' people, new people, then one question at most. */
function goOn(
  d: TableData,
  o: {
    /** people who fit the ask as it was made */
    fit: number;
    /** how many are enough */
    enough: number;
    through?: ThroughResult;
    askFriends: boolean;
    /** asked for friends' people with that part switched off: said, and never as if nobody shared with them */
    noFriends?: boolean;
    lookup: boolean;
    widen: SearchSet['widen'];
  },
): string {
  const nobody = d.counts.strong + d.counts.likely === 0;
  const t = o.through;
  const friends = !!t?.rows.length || o.askFriends;
  const out: string[] = [];
  if (o.noFriends) out.push(`Say "${FRIENDS_OFF_LINE}"`);
  if (nobody && d.nearFit) out.push('Present the closest people above.');
  if (friends) out.push(friendsStep(d.setId));
  // nobody of theirs to show, which is not the same as nobody: the friends action says it when it runs
  else if (t?.unsure) out.push(`Say "${unsureLine(t)}" ${WITHOUT_KIND}`);
  else if (t?.partial) out.push(`Say "${PARTIAL_LINE}" Never say friends know nobody.`);
  let offer = false;
  let fresh = false;
  if (o.fit + (t?.total ?? 0) < o.enough) {
    if (nobody && !d.nearFit && !o.askFriends) {
      out.push(nextRung(d, friends));
      fresh = true;
    } else if (o.lookup) {
      offer = true;
      out.push(
        'Offer once, in one short question at the end, to find new people beyond their network (find_people).',
      );
    } else {
      fresh = true;
      out.push(
        `${friends ? 'Then' : 'In this same turn'}, without asking, call find_people with the same ask (purpose, query, and the organization, school or topic).`,
      );
    }
  }
  if (friends || fresh)
    out.push(
      `Keep the groups apart in words: ${['who they know', friends && 'who a friend can introduce', fresh && 'who is new to them'].filter(Boolean).join(', ')}.`,
    );
  const top = o.widen?.[0];
  if (top)
    out.push(
      `"${top.adds} more ${WIDENED[top.label]?.more ?? `with ${top.label}`}" can be a tap answer to ${offer ? 'that same question' : 'your one closing question'}; if picked, call search_network with refine "${d.setId}" and only that filter changed.`,
    );
  return out.join(' ');
}

/** While looking through friends is switched off: true whoever shares with them, and nothing was looked up. */
const FRIENDS_OFF_LINE = "I can't look through your friends' people right now.";

/** To a student nobody shares with. */
const NO_FRIENDS_LINE =
  'Nobody shares their people with you yet. Friends on Orbit or a school group would add theirs to your searches.';

const friendsStep = (setId: string) =>
  `In this same turn, without asking, call search_network_more with setId "${setId}" and action "friends": it shows the people friends and groups can introduce.`;

const strings = (what: string) => z.array(z.string()).optional().describe(what);

/**
 * The model's form of a network search (plan 35 A1): the sentence plus a few flat filters, expanded into a QuerySpec
 * here. The full spec (blocks, anyOf, negation per block) stays for the router's compiled specs (search_network_spec).
 */
const flat = z
  .object({
    ask: z.string().describe("The student's sentence, as they said it."),
    roles: strings('Jobs or fields as said, one each ("founders and engineers" = 2). OR.'),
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
  // [] is any YC company; only blanks is nothing said
  const yc = f.yc && (!f.yc.length || some(f.yc).length) ? some(f.yc) : undefined;
  if (roles.length || companies.length || f.companyKinds?.length || yc || industries.length) {
    const company: NonNullable<NonNullable<QuerySpec['positions']>[number]['company']> = {};
    if (companies.length) company.names = companies;
    if (f.companyKinds?.length) company.kinds = f.companyKinds;
    if (yc) company.yc = yc.length ? { batches: yc } : { any: true };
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
  if (f.refine?.trim())
    spec.refine = { resultSetId: f.refine.trim(), mode: 'replace', onlyThese: f.onlyThese };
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
const NOT_ENGINEERS: [title: string, said: RegExp][] = [
  ['manager', /\bmanag/],
  ['director', /\bdirector/],
  ['analytics', /\banalytics/],
  ['sales', /\bsales/],
  ['solutions', /\bsolutions/],
  // whoever runs engineering. A founding engineer who is also the CTO still builds, so "chief" alone is not here
  ['vice president', /\b(?:[se]?vps?|vice presidents?)\b/],
  ['head of', /\bheads? of\b/],
  ['chief engineer', /\bchief/],
  ['chief engineering', /\bchief/],
  ['chief software', /\bchief/],
  ['chief architect', /\bchief/],
];

/** The spec with that default set on a position that asks for engineers and nothing narrower. */
export function withoutEngineeringNeighbours(spec: QuerySpec): QuerySpec {
  if (!spec.positions?.some((p) => p.role && !p.negate && !p.role.exceptTitles)) return spec;
  const said = `${spec.ask ?? ''}`.toLowerCase();
  let changed = false;
  const positions = spec.positions.map((p) => {
    if (!p.role || p.role.exceptTitles || p.negate) return p;
    // the job as the search will read it: the model writes its words ("swes") where the kind of work goes
    const r = lintSpec({ ask: spec.ask, positions: [p] }).spec.positions?.[0]?.role;
    if (!r) return p;
    // "software engineer", "developer" name the whole kind of work, so they narrow nothing
    const plain = (r.titles ?? []).every((t) => isGenericTitle(readQueryTitle(t).words, ['engineering']));
    if (!plain || !(r.titles?.length || r.families?.includes('engineering'))) return p;
    // only the kind of work was asked for: no other title, no level, no other kind beside it
    if (r.seniority?.length || r.seniorityAtLeast || r.founder) return p;
    if (r.families?.some((f) => f !== 'engineering' && f !== 'data_ml')) return p;
    const except = NOT_ENGINEERS.flatMap(([w, asked]) => (asked.test(said) ? [] : [w]));
    if (!except.length) return p;
    changed = true;
    return { ...p, role: { ...p.role, exceptTitles: except } };
  });
  return changed ? { ...spec, positions } : spec;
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
  let looking: ReturnType<typeof lookThrough> | undefined;
  const out = await runNetworkSearch(ctx.user, input, {
    caller: ctx.caller,
    signal: ctx.signal,
    shown: input.limit,
    ...(byName ? { screen: true } : {}),
    goFurther: true,
    // friends' people are looked up while the search reads on, never after it
    onThin: (set) => {
      if (canGoFurther(0, input)) looking = lookThrough(set.id, input, ctx);
    },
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
  const seen = withoutUnread(out, 0, input.limit);
  const counts = seen.counts ?? out.set.result.counts;
  const found = counts.strong + counts.likely;
  // the same turn already ran this search, or one this only narrows: its card stands, and no second one goes under it
  const turn = searchesOfTurn(ctx);
  const jobs = JSON.stringify(out.set.spec.positions ?? []);
  const recent = (turn ?? []).filter((t) => ctx.now.getTime() - t.at < TURN_MS);
  const before = recent.find((t) => t.hash === out.set.askHash);
  // (a narrower ask that was widened back lists the people already shown)
  const narrowed =
    (!found || out.set.relaxed) && recent.find((t) => t.found > 0 && t.jobs === jobs && t.jobs !== '[]');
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
  keepAsked(out.set.id, input, ctx);
  // people who fit: also as the table Discover's Find people draws, which the card shows (the same rows, the path to
  // each, the match, a column a criterion). The rungs of a search that found nobody keep their own card.
  const table = found ? tableOfSet(out.set) : undefined;
  // thin is what the student sees: the table also lists people whose job fits and whose city or school is unknown
  // widened, nobody fits what was asked, however many are listed in its place
  const few = out.set.relaxed ? 0 : table ? table.rows.length : foundCount(out.set.result);
  const further = canGoFurther(few, input);
  // a short search also ends on one way to have more people next time: its facts are read while the rest waits
  const growing =
    further && (await flagOn('growNudge'))
      ? growFacts(ctx.user, { now: ctx.now, signal: ctx.signal }).catch(() => undefined)
      : undefined;
  const [ladder, through] = await Promise.all([
    found || (byName && passed)
      ? undefined
      : climbLadder(ctx.user, out.set, { now: ctx.now, signal: ctx.signal }).catch(() => undefined),
    further ? (looking ?? lookThrough(out.set.id, input, ctx)) : undefined,
  ]);
  const d = await tableData(seen, ladder);
  // widened: the card and the sentence say first which part of the ask as it was made nobody fits
  sayWidened(d, out.set, input, ctx);
  // "my high school" when Orbit does not know it: that is the answer, not "no exact match"
  if (!found && !d.missed && out.set.say?.length) d.missed = out.set.say.join(' ');
  // nobody found and not everyone read, with no rung to say it
  if (d.unread) d.missed ??= unreadSaid(d.unread);
  const rows = table?.rows.slice(0, input.limit ?? 40) ?? [];
  // who the card draws, and nobody else: whoever a limit cut off is still to be shown
  const drawn = rows.flatMap((r) => r.personId ?? []);
  listedOfSet.delete(out.set.id);
  keepListed(out.set.id, drawn.length ? drawn : seen.rows.map((r) => r.personId));
  // with nobody to read names (no AI reachable), nothing was read: the counts line says what the filters found
  if (!out.set.judgeUnavailable && !out.set.noJudge && !d.unread)
    d.nameRead = nameReadLine(out.set.spec, table ? rows.length : Math.min(found, input.limit ?? 25), passed);
  if (d.nameRead && d.soFar) d.nameRead += ` ${NOT_EVERYONE}`;
  // one person is an answer, not a list: said in a sentence, with a way to more people, and no table of one row.
  // Asked for one ("who is my closest person at Stripe"), or narrowing a list already shown, one is what was wanted
  // (a table can list nobody when the one person was never read against the ask: still one person, said as a maybe)
  // (asked for one of several: the one shown is named, and never called the only one)
  const others = Math.max(found, table?.rows.length ?? 0) > 1;
  const only =
    found && (rows.length || found) === 1 ? onlyOne(d, rows[0]?.personId, !rows.length, others) : undefined;
  const said = wordsOf(ctx, out.set.ask);
  const viaFriends = FRIENDS_SAID.test(said);
  const askFriends = viaFriends && (await flagOn('friendsInSearch'));
  const noFriends = viaFriends && !askFriends;
  const fit = new Set(rows.flatMap((r) => r.personId ?? []));
  const unread = new Set(unreadOf(out.set).map((r) => r.id));
  const fits = out.set.result.rows.filter(
    (r) => (r.band === 'strong' || r.band === 'likely') && !unread.has(r.id),
  );
  // "who do I know": more people are offered, never fetched unasked
  const lookup = viaFriends || (LOOKUP_SAID.test(said) && !REACH_SAID.test(said) && !SOURCE_SAID.test(said));
  const onIt = rows.length ? fit : new Set(seen.rows.map((r) => r.personId));
  const shown = fits.filter((r) => onIt.has(r.id)).length;
  const more: Further = further
    ? {
        network: out.set.networkSize,
        widen: out.set.widen,
        throughFriends: friendsForModel(through),
        fit,
        nextStep: goOn(d, {
          fit: few,
          enough: wantedCount(input),
          through,
          askFriends,
          noFriends,
          lookup,
          widen: out.set.widen,
        }),
      }
    : askFriends
      ? { nextStep: [friendsStep(d.setId), todaysStep(d)].filter(Boolean).join(' ') }
      : noFriends
        ? { nextStep: [`Say "${FRIENDS_OFF_LINE}"`, todaysStep(d)].filter(Boolean).join(' ') }
        : {};
  if (!only && shown && shown < found) more.listing = listsSome(shown, found);
  // one suggestion at most, picked for this student and this search, and not again soon
  const facts = await growing;
  const grow =
    facts &&
    pickGrow(
      { ...facts, sharing: through?.owners },
      {
        fit: few,
        through: through?.total ?? 0,
        enough: wantedCount(input),
        school: !!out.set.spec.schools?.length,
        now: ctx.now,
        conversationId: ctx.conversationId,
      },
    );
  // with no AI writing the reply, only an answer in a sentence can carry it, and only while that stays short
  const line = only ? only.line : summaryOf(d);
  const room =
    ctx.caller !== 'router' || (!!only && !!grow && wordCount(line) + wordCount(grow.say) <= GROW_LINE_WORDS);
  if (grow && room) {
    more.grow = grow;
    await markGrowSaid(ctx.user.id, grow.kind, ctx.now, ctx.conversationId);
  }
  if (only) {
    // with no AI to take the next step, the chat takes it: new people who fit, in the table, so one person is never
    // the whole answer to "find me ..." (a model is told the same in nextStep)
    const beyond =
      further ||
      (onlyNotTalked(input.relationship) && canGoFurther(few, { ...input, relationship: undefined }));
    const newPeople =
      ctx.caller === 'router' && beyond && !lookup && few + (through?.total ?? 0) < wantedCount(input);
    return ok(
      'text',
      {
        onlyOne: {
          person: only.row.person,
          setId: d.setId,
          ask: out.set.ask,
          ...(newPeople ? { newPeople: true } : {}),
        },
      },
      forOne(d, only, more, !rows.length),
      more.grow && ctx.caller === 'router' ? `${line} ${more.grow.say}` : line,
    );
  }
  // always the one table: who fits, else the closest people with why each is listed. Never a list card of its own
  const listed = table?.rows.length
    ? { ...table, rows }
    : found
      ? tableOfListed(
          out.set,
          seen.rows.map((r) => ({ personId: r.personId, name: r.name })),
        )
      : closestTable(out.set, ladder, d.remaining);
  const ui = listed?.rows.length ? { ...d, table: { query: out.set.ask, result: listed } } : d;
  return ok('people_table', onCard(ui), forModel(d, more), line);
}

/**
 * The closest people of a search that found nobody, as the table every search draws: the rungs in their order, a
 * person once, and why each is listed on their row. People still to be read give the table its "Show more".
 */
function closestTable(set: SearchSet, ladder: Ladder | undefined, remaining: number) {
  const people = (ladder?.rungs ?? []).flatMap((r) =>
    r.rows.map((x) => ({
      personId: x.personId,
      name: x.name,
      title: x.title,
      company: x.company,
      why: x.why,
    })),
  );
  if (!people.length) return undefined;
  const t = tableOfClosest(set, people);
  return remaining > 0 ? { ...t, unread: remaining } : t;
}

/** The card says "this loosened ...", which takes the thing let go of: the city, not "any city". */
const onCard = <T extends { relaxed?: string }>(ui: T): T =>
  ui.relaxed === 'any city' ? { ...ui, relaxed: 'the city' } : ui;

/** Which part of the ask nobody fits, counted on the ask as it was made: the set itself holds the widened one. */
function missedBefore(
  set: SearchSet,
  input: QuerySpec,
  ctx: ToolContext,
): { spec: QuerySpec; missed: string } {
  const world = worldOfSet(set.id);
  const spec = lintSpec(input, { router: ctx.caller === 'router' }).spec;
  return {
    spec,
    missed: (world && explainMiss({ ...set, spec }, world)) ?? 'Nobody you know fits all of it.',
  };
}

/** A widened set, said as one: which part of the ask nobody fits, and for the city, where each person lives instead. */
function sayWidened(d: TableData, set: SearchSet, input: QuerySpec | undefined, ctx: ToolContext): void {
  if (!set.relaxed) return;
  if (!input) {
    d.missed = 'Nobody you know fits all of it.';
    return;
  }
  const was = missedBefore(set, input, ctx);
  d.missed = was.missed;
  if (set.relaxed === 'any city') withoutCity(d, was.spec, set);
}

/** On each row, where they live instead of the city asked for. */
function sayPlaces(rows: TableRow[], spec: QuerySpec, set: SearchSet): void {
  const world = worldOfSet(set.id);
  const place = placesOf(spec);
  if (world && place) for (const r of rows) r.missing = placeGap(world.people.get(r.person.id), place);
}

/** Listed without the city they were asked for: each row says where they live, and the sentence says it of them all. */
function withoutCity(d: TableData, spec: QuerySpec, set: SearchSet): void {
  const world = worldOfSet(set.id);
  const place = placesOf(spec);
  if (!world || !place) return;
  sayPlaces(d.rows, spec, set);
  const fit = set.result.rows.filter((r) => r.band === 'strong' || r.band === 'likely');
  const unplaced = fit.filter((r) => !world.people.get(r.id)?.location).length;
  d.widened = widenedLine(spec, d.missed ?? 'Nobody you know fits all of it.', fit.length, unplaced);
}

/** The one person a search found, and the sentence that names them. `maybe`: nobody read them against the ask. */
function onlyOne(
  d: TableData,
  personId?: string,
  maybe = false,
  others = false,
): { row: TableData['rows'][number]; line: string; others: boolean } | undefined {
  const row =
    d.rows.find((r) => r.person.id === personId) ??
    d.rows.find((r) => r.band === 'strong' || r.band === 'likely');
  if (!row) return undefined;
  const p = row.person;
  const org = p.currentOrganizationRaw;
  const what =
    clipLine(p.headline) ?? (p.currentTitle && org ? `${p.currentTitle} at ${org}` : (p.currentTitle ?? org));
  const found = d.counts.strong + d.counts.likely;
  const is = others
    ? maybe
      ? `${p.displayName} might fit`
      : d.soFar && found > 1
        ? `${p.displayName} is one of the ${found} people you know who fit so far`
        : `${p.displayName} fits${d.soFar ? ' so far' : ''}`
    : maybe
      ? `${p.displayName} is the one person you know who might fit`
      : `${p.displayName} is the one person you know who fits${d.soFar ? ' so far' : ''}`;
  const line = d.nameRead
    ? `${d.nameRead} ${p.displayName}${what ? `: ${what}` : ''}.`
    : // widened: what nobody fits comes first, so they are never passed off as all that was asked
      `${d.relaxed ? `${d.missed} ${widenedTo(d.relaxed)}, ` : ''}${is}${what ? `: ${what}` : ''}.${d.soFar && !maybe ? ` ${NOT_EVERYONE}` : ''}`;
  return { row, line, others };
}

/** What the model reads when one person fits: who, and where more people come from. No card is shown. */
function forOne(d: TableData, only: NonNullable<ReturnType<typeof onlyOne>>, more: Further, maybe: boolean) {
  const m = forModel(d, more);
  return {
    ...m,
    rows: m.rows.filter((r) => r.personId === only.row.person.id),
    shownToStudent: 0,
    replyStyle: `${d.relaxed && only.others ? `Nobody fits all of the ask. ${widenedTo(d.relaxed)}, more than one person the student knows does: say that first. ${ONE_OF_SEVERAL}` : d.relaxed ? `Nobody fits all of the ask. ${widenedTo(d.relaxed)}, one person the student knows does, and no card is shown. Say both in one sentence, with their name and what their headline says they do, then do nextStep if there is one. Never present one person as a list.` : only.others ? ONE_OF_SEVERAL : d.soFar ? ONE_STYLE.replace('Exactly one person the student knows fits,', 'One person the student knows fits so far,') : ONE_STYLE}${d.nameRead ? ' Say it is a guess from their name.' : maybe ? ' Say they might fit, never that they do.' : d.soFar ? ONE_SO_FAR : ''}${plainStyle(d.soFar)}`,
  };
}

export const searchNetwork = defineTool({
  name: 'search_network',
  kind: 'read',
  description:
    'Call this when the student asks who in their network fits a description: a role, company, kind of company (YC, big tech, a VC firm), school, place, industry, topic, who they are (brown girls, Latinas), or how they know them ("YC founders I know", "Berkeley alums at Stripe in SF", "PMs I have not talked to in a year"). Put each part of the sentence in its field; criteria only for what no field can say. Rows come with their evidence: strong rows are sure, likely rows rest on weaker evidence, people with nothing on file are counted, never guessed. Use search_people to find one person by name. "Through friends": this, then search_network_more action friends.',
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
/** A part that says nothing: blank words, or a list or block with only such parts in it. */
const saysNothing = (v: unknown): boolean =>
  v === undefined ||
  (typeof v === 'string'
    ? !v.trim()
    : Array.isArray(v)
      ? v.every(saysNothing)
      : !!v && typeof v === 'object' && Object.values(v).every(saysNothing));

/** The spec without its blank entries and what they leave empty: [""] asks for nobody in particular. */
function withoutBlanks(s: QuerySpec): QuerySpec {
  const clean = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.filter((x) => !saysNothing(x)).map(clean)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => !saysNothing(x))
              .map(([k, x]) => [k, clean(x)]),
          )
        : v;
  // a block left with only how it counts (when, need, negate) names nothing to look for
  const HOW = new Set(['when', 'need', 'negate']);
  const names = (b: object) => Object.keys(b).some((k) => !HOW.has(k));
  const out = { ...(clean(s) as QuerySpec), ask: s.ask };
  if (out.positions) out.positions = out.positions.filter(names);
  if (out.places) out.places = out.places.filter(names);
  return out;
}

export const searchNetworkSpec = defineTool({
  name: 'search_network_spec',
  kind: 'read',
  description:
    'Call this when the no-key router compiled a network search into a full QuerySpec; the model uses search_network instead.',
  input: spec,
  capabilities: ['network_search'],
  progress: 'Checking your network',
  // notes of an earlier reading are no part of the ask, which is read again here
  execute: ({ lint: _lint, ...ask }, ctx) => runSearch(withoutBlanks(ask as QuerySpec), ctx),
  toModel: (data: unknown) => (data as { forModel: unknown }).forModel,
});

/** People of friends and groups shown at once; the closest come first. */
const FRIENDS_SHOWN = 10;

/** How to word people only a friend can introduce. */
const FRIENDS_STYLE =
  'The student does NOT know these people yet: each is someone the person in via knows, and can be reached only through them. They are on the card, so say in one or two short sentences how many there are and name the best one or two with whose contact they are ("Ana knows a recruiter at Stripe"). Never say "you know". An intro ask goes to the friend (ask_friend_for_intro, with via as friendName), never to the person: never draft to them, never show or ask for their address. Then do what is left of the search\'s nextStep, if anything.';
const GROUP_STYLE =
  ' When viaKind is not "friend", via is a fellow member of that group, not a friend on Orbit: ask_friend_for_intro cannot ask them, and nothing in the chat can. For those rows say what howToAsk says, and never say you asked.';

/** The chat and the Friends page's ?ask= link know friends only: a fellow member is asked from the group's own list. */
const groupAsk = (v: ThroughVia) =>
  `On the Friends page, open the ${v.label} group and press Ask beside ${v.name}.`;

const andList = (xs: string[]) =>
  xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? '');

/** The people friends and groups share who fit a kept search, each with whom to ask. */
async function throughFriends(setId: string, ctx: ToolContext): Promise<ResultEnvelope> {
  const spec = askedOf(setId, ctx);
  if (!spec) return err('That search is no longer open here. Ask it again.');
  // switched off (engine/flags): said, and nothing is looked up or kept
  const on = await flagOn('friendsInSearch');
  const r = on
    ? (throughOfSet(setId, throughCheck(ctx.user, spec)) ??
      (await searchThrough(ctx.user, spec, { signal: ctx.signal }).catch(() => undefined)))
    : undefined;
  if (!r)
    return ok(
      'text',
      {},
      {
        setId,
        available: false,
        replyStyle:
          "Say the line in summary in your own words, once. Do not try it again. Then do what is left of the search's nextStep, if anything.",
      },
      on ? "I can't look through your friends' people for that one right now." : FRIENDS_OFF_LINE,
    );
  if (saysMore(r)) keepThrough(setId, r);
  if (!r.rows.length && saysMore(r))
    return ok(
      'text',
      {},
      {
        setId,
        count: 0,
        ...(r.unsure ? { unsure: r.unsure } : {}),
        ...(r.partial ? { partial: true } : {}),
        sharing: r.owners,
        replyStyle: `Say the line in summary, never that friends know nobody. ${r.unsure ? WITHOUT_KIND : 'A company or a more exact title would narrow it: offer that.'} Then do what is left of the search's nextStep, if anything.`,
      },
      r.unsure ? unsureLine(r) : PARTIAL_LINE,
    );
  // nobody shares with them: the line below says friends or a school group would, so a search does not say it again
  if (!r.rows.length && !r.owners) await markGrowSaid(ctx.user.id, 'friends', ctx.now, ctx.conversationId);
  if (!r.rows.length)
    return ok(
      'text',
      {},
      {
        setId,
        count: 0,
        sharing: r.owners,
        replyStyle: "One plain line, no apology, then do what is left of the search's nextStep, if anything.",
      },
      r.owners ? 'Nobody your friends and groups share fits that.' : NO_FRIENDS_LINE,
    );
  const shown = r.rows.slice(0, FRIENDS_SHOWN).map((p) => ({ p, v: askVia(p) }));
  const groups = shown.some(({ v }) => v.label !== 'friend');
  const title = `People your friends${groups ? ' and groups' : ''} can introduce`;
  const some = shown.slice(0, 3).map(({ p, v }) => `${p.name} (via ${firstName(v.name)})`);
  const cut = r.total > shown.length;
  const left = notApplied(r);
  const atLeast = r.partial ? 'at least ' : '';
  return ok(
    'list',
    {
      title,
      items: shown.map(({ p, v }) => ({
        text: p.name,
        sub: [
          p.title && p.company ? `${p.title} at ${p.company}` : (p.title ?? p.company),
          `${firstName(v.name)} ${closenessPhrase(v.closeness, firstName(p.name))}`,
        ]
          .filter(Boolean)
          .join(' · '),
        chip: v.label === 'friend' ? `via ${firstName(v.name)}` : `via ${firstName(v.name)} · ${v.label}`,
        href:
          v.label === 'friend'
            ? `/friends?ask=${encodeURIComponent(v.friendUserId)}&target=${encodeURIComponent(v.targetId)}`
            : '/friends',
        avatar: { name: p.name, src: p.photoUrl },
      })),
    },
    {
      setId,
      total: r.total,
      ...(r.unsure ? { unsure: r.unsure } : {}),
      ...(r.partial ? { partial: true } : {}),
      people: shown.map(({ p, v }) => ({
        name: p.name,
        title: clipLine(p.title),
        company: p.company,
        via: v.name,
        // the ids only serve an ask to a friend
        ...(v.label === 'friend'
          ? { friendUserId: v.friendUserId, targetId: v.targetId }
          : { viaKind: v.label, howToAsk: groupAsk(v) }),
      })),
      ...(left.length
        ? {
            notChecked: `Friends do not share this, so it was not applied: ${andList(left)}. Say so in a few words.`,
          }
        : {}),
      replyStyle: `${FRIENDS_STYLE}${groups ? GROUP_STYLE : ''}${r.partial ? ` There may be more: say "at least ${r.total}", never an exact count.` : ''}${r.unsure ? ` Also say "${unsureLine(r)}"` : ''}`,
    },
    `${title}: ${andList(some)}${r.total > some.length ? `, and ${atLeast}${r.total - some.length} more` : ''}.${cut ? ` These are the closest ${shown.length}.` : ''}${left.length ? ` I can't tell ${andList(left)}.` : ''}${r.unsure ? ` ${unsureLine(r)}` : ''}${r.partial && r.total <= some.length ? ' There may be more.' : ''}`,
  );
}

export const searchNetworkMore = defineTool({
  name: 'search_network_more',
  kind: 'read',
  description:
    'Call this after search_network when the student wants more of the same results ("show more", "check the rest"), or asks why someone is or is not in them ("why Maya?", "is Sam not a match?"). more: the judge checks the next people and the next page is shown. explain: every check for one person with its evidence. friends: the people friends and groups on Orbit can introduce for the same ask ("through friends", "who can my friends introduce").',
  input: z
    .object({
      setId: z.string().describe('The setId search_network returned.'),
      action: z
        .enum(['more', 'explain', 'friends'])
        .describe(
          'more: the next page. explain: why one person is or is not a match. friends: who friends can introduce.',
        ),
      personId: z
        .string()
        .optional()
        .describe('For explain: the person (an id from the rows or from search_people).'),
      page: z.number().int().min(1).optional().describe('Not needed: more always shows the next people.'),
    })
    .strict(),
  capabilities: ['network_search'],
  progress: 'Checking more people',
  async execute(input, ctx) {
    if (input.action === 'explain') {
      if (!input.personId) return err('Say which person to explain.');
      const set = getSet(input.setId);
      const v = explainInSet(input.setId, input.personId);
      if (!v) return err('That search is no longer open here, or that person is not in Orbit. Ask it again.');
      // on a widened list: the checks are of the ask as it was made, so the part they miss is there to read
      const fits =
        (v.band === 'strong' || v.band === 'likely') && !unreadOf(set).some((r) => r.id === v.personId);
      const was = fits ? set?.relaxed : undefined;
      const made = was && askedOf(input.setId, ctx);
      const checks =
        (made &&
          explainInSet(input.setId, input.personId, lintSpec(made, { router: ctx.caller === 'router' }).spec)
            ?.checks) ||
        v.checks;
      const verdict = was
        ? `${v.band === 'strong' ? 'fits' : 'likely fits'} ${WIDENED[was]?.more ?? `with ${was}`}, not all of what you asked`
        : v.band === 'strong'
          ? 'matches'
          : v.band === 'likely' && !unreadOf(getSet(input.setId)).some((r) => r.id === v.personId)
            ? 'likely matches'
            : v.band === 'no'
              ? 'does not match'
              : 'could not be checked';
      const lines = checks.map((c) => `${c.label}: ${c.answer}${c.evidence ? ` (${c.evidence})` : ''}`);
      return ok(
        'list',
        {
          title: `${v.name} ${verdict}`,
          items: checks.map((c) => ({ text: c.label, sub: c.evidence, chip: c.answer })),
        },
        { name: v.name, band: v.band, ...(was ? { verdict } : {}), checks },
        `${v.name} ${verdict}. ${lines.slice(0, 3).join('. ')}`,
        `/people/${v.personId}`,
      );
    }
    if (input.action === 'friends') return throughFriends(input.setId, ctx);
    const out = await moreOfSet(input.setId, { signal: ctx.signal });
    if (!out.ok) return err(out.message);
    // whoever fits and is not on a card yet: a limit may have cut the first one short, and reading reorders the rest
    const listed = listedOfSet.get(input.setId);
    const page = listed ? withoutUnread(out, 0, 25, listed) : out;
    const d = await tableData(page);
    sayWidened(d, out.set, askedOf(input.setId, ctx), ctx);
    keepListed(
      input.setId,
      page.rows.map((r) => r.personId),
    );
    const left = withoutUnread(out, 0, Number.POSITIVE_INFINITY, listedOfSet.get(input.setId)).rows.length;
    const listing = `${
      d.rows.length > 1
        ? `The card lists ${d.rows.length} more people who fit, beside the ones already shown`
        : d.rows.length
          ? 'One more person fits, and no card is shown'
          : 'Nobody new fits, and no card is shown: say that in one sentence and name nobody'
    }. ${left ? `${left} more are still to show: the same call has them.` : 'Everyone found so far has now been shown.'}`;
    // nothing more to show: a line, not a second table that says "No exact match" under the first
    if (!d.rows.length)
      return ok(
        'text',
        {},
        forModel(d, { listing }),
        page.remaining ? 'Nobody else fits so far.' : 'That is everyone this search found.',
      );
    // one more person is a line too, never a table of one
    const last = d.rows.length === 1 ? d.rows[0]!.person : undefined;
    if (last) {
      const what = clipLine(last.headline) ?? last.currentTitle ?? last.currentOrganizationRaw;
      const gap = d.relaxed && d.rows[0]!.missing;
      return ok(
        'text',
        {},
        forModel(d, { listing }),
        `${d.relaxed ? `${widenedTo(d.relaxed)}, one more` : 'One more'}: ${last.displayName}${what ? `, ${what}` : ''}.${gap ? ` ${gap}.` : ''}`,
      );
    }
    // the next people of the same search, in the same table
    const next = tableOfListed(
      out.set,
      page.rows.map((r) => ({ personId: r.personId, name: r.name })),
    );
    const ui = next.rows.length ? { ...d, table: { query: out.set.ask, result: next } } : d;
    return ok('people_table', onCard(ui), forModel(d, { listing }), summaryOf(d));
  },
  toModel: (data: unknown) => (data as { forModel: unknown }).forModel,
});

export const searchTools = [searchNetwork, searchNetworkMore, searchNetworkSpec];
