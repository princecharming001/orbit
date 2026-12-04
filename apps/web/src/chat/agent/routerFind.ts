/**
 * The no-key router's reading of asks that find people and ways in (the finding half of the chat): a job at a company
 * ("anyone in product at Stripe", "any VPs at goldman", "how do I get to the VP at Ramp"), a field ("who do I know in
 * finance"), a company said short, typed with a slip or never heard of ("bain", "gooldman", "Zorptech"), a company-level
 * way in ("warm intro to jane street"), and the numbers about the student's own network and replies ("how many replies
 * have I got", "who should I ask for a referral at Stripe"). Each is read from the words alone and answered with a tool
 * the chat already has, or with one honest sentence. A sentence this does not recognise is left to the other phrases.
 */
import type { PositionSpec, QuerySpec, SearchSeniority, TitleFamily } from '@orbit/core/search';
import { INDUSTRY_WORDS, keysFor, kindOfOrg, orgKey, readTitle, SENIORITY_RANK } from '@orbit/core/search';
import { REPLY_RATE_MIN_SENT } from '../../engine/today';
import type { ChoiceOption } from '../types';
import type { MatchablePerson } from './people-match';
import { openTargets, routePick } from './routePick';
import type { RouterContext, RouterIntent } from './router';
import {
  aliasOfCompany,
  byName,
  cleanTarget,
  nearCompany,
  splitCompanies,
  usableCompany,
} from './routerAsks';
import { compileSearch } from './searchCompile';

export interface FindHelpers {
  viaTool: (tool: string, input: Record<string, unknown>, lead?: string, what?: string) => RouterIntent;
  choose: (statement: string, question: string, options: ChoiceOption[]) => RouterIntent;
  person: (name: string) => { person?: MatchablePerson; candidates: MatchablePerson[] };
}

const EMOJI = /\p{Extended_Pictographic}|\u{FE0F}|\u{200D}/gu;

/** The message as these phrases read it: no emoji, straight quotes, no trailing punctuation. */
export function tidy(raw: string): string {
  return raw
    .replace(EMOJI, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[?!.,;:]+$/, '')
    .trim();
}

/** "jane street" as the student typed it, said as a name: "Jane Street". A name typed with capitals is left alone. */
export function asName(typed: string): string {
  const t = typed.trim();
  return t === t.toLowerCase()
    ? t.replace(/(^|[\s-])([a-z])/g, (_m, a: string, c: string) => a + c.toUpperCase())
    : t;
}

// ---- the company a message names ------------------------------------------------------------------------------

export type Co =
  | { kind: 'known'; name: string }
  | { kind: 'near'; typed: string; name: string }
  | { kind: 'unknown'; typed: string };

/**
 * The company a typed name is: one the student's data has (said short or whole), a slip of one ("gooldman"), a company
 * Orbit knows of from the names it carries (Google, Netflix), or nothing it has heard of. A name in quotes is the
 * student insisting on it.
 */
export function readCompany(typed: string, companies: readonly string[]): Co {
  const quoted = /^\s*["“'‘].+["”'’]\s*$/.test(typed);
  const t = cleanTarget(typed);
  const alias = aliasOfCompany(t, companies);
  if (alias) return { kind: 'known', name: alias };
  // two companies start with the word ("Juniper"): the company lookup asks which
  if (companies.some((c) => c.toLowerCase().startsWith(`${t.toLowerCase()} `)))
    return { kind: 'known', name: asName(t) };
  if (quoted) return { kind: 'known', name: t };
  const near = nearCompany(t, companies);
  if (near) return { kind: 'near', typed: t, name: near };
  // a company Orbit knows by name (a big firm, a bank, a parent with brands) is real even with nobody known there; a
  // student with no companies at all yet has nothing to compare with, so nothing is called unknown
  if (kindOfOrg(t) || keysFor(t).length > 1 || !companies.length) return { kind: 'known', name: asName(t) };
  return { kind: 'unknown', typed: t };
}

// ---- jobs ------------------------------------------------------------------------------------------------------

export interface RoleRead {
  role: NonNullable<PositionSpec['role']>;
  /** the title wording for a sentence ("a VP", "design") */
  said: string;
  /** a level named and no kind of work: the people at a company can be checked against their titles */
  rung?: SearchSeniority;
}

const RUNGS: [RegExp, SearchSeniority, string][] = [
  [/^(?:svps?|vps?|vice[- ]presidents?|senior vice[- ]presidents?)$/, 'vp', 'VP'],
  [/^(?:directors?|heads?)$/, 'director_head', 'director'],
  [/^(?:managers?)$/, 'manager', 'manager'],
  [/^(?:interns?)$/, 'intern', 'intern'],
  [/^(?:c-?level|c-?suite|executives?|cxos?|ceos?|ctos?|cfos?|coos?|chiefs?)$/, 'c_level', 'executive'],
];

const FIELDS: [RegExp, TitleFamily[]][] = [
  [/^(?:product|pms?|product managers?|product people)$/, ['product']],
  [/^(?:design|designers?|design people)$/, ['design']],
  [/^(?:engineering|engineers?|swes?|software|software engineers?|developers?|eng|tech)$/, ['engineering']],
  [/^(?:marketing|marketers?)$/, ['marketing']],
  [/^(?:sales|salespeople|sales people|account executives?)$/, ['sales']],
  [/^(?:finance)$/, ['finance']],
  [/^(?:recruiting|recruiters?|talent|hr|people ops)$/, ['people_recruiting']],
  [/^(?:data|data science|data scientists?|ml|machine learning|ai)$/, ['data_ml']],
  [/^(?:ops|operations)$/, ['operations']],
  [/^(?:legal|lawyers?|attorneys?|counsel)$/, ['legal']],
  [/^(?:growth)$/, ['growth']],
  [/^(?:research|researchers?)$/, ['research']],
  [/^(?:consulting|consultants?)$/, ['consulting']],
  [/^(?:banking|bankers?|investment banking)$/, ['banking']],
  [/^(?:investing|investors?|vcs?)$/, ['investing']],
  [/^(?:customer success|support|customer support)$/, ['customer']],
];

/** What follows a job in a sentence and is not part of it: "VPs there", "design people". */
const TAIL = /\s+(?:people|folks|roles?|jobs?|team|there|here)$/;

/** A job named in a few words: "VPs", "product", "design", "engineering manager", "VP of product". */
export function readRole(phrase: string): RoleRead | undefined {
  const w = phrase
    .toLowerCase()
    .replace(/^(?:the|a|an|any|some)\s+/, '')
    .replace(TAIL, '')
    .trim();
  if (!w || w.split(' ').length > 4) return undefined;
  const field = (s: string) => FIELDS.find(([re]) => re.test(s))?.[1];
  const rung = (s: string) => RUNGS.find(([re]) => re.test(s));
  const f = field(w);
  if (f) return { role: { families: f }, said: w };
  const r = rung(w);
  if (r) return { role: { seniority: [r[1]] }, said: `a ${r[2]}`, rung: r[1] };
  // "VP of product", "head of design", "director of engineering"
  const of = /^(\S+(?: \S+)?)\s+(?:of|for)\s+(.+)$/.exec(w);
  if (of) {
    const a = rung(of[1]!);
    const b = field(of[2]!);
    if (a && b) return { role: { families: b, seniority: [a[1]] }, said: `a ${a[2]} of ${of[2]}` };
  }
  // "engineering manager", "design director"
  const parts = w.split(' ');
  if (parts.length >= 2) {
    const a = rung(parts.at(-1)!);
    const b = field(parts.slice(0, -1).join(' '));
    if (a && b) return { role: { families: b, seniority: [a[1]] }, said: w };
  }
  return undefined;
}

/** The words before a job that say who is asked about ("anyone in", "who do I know in", "who is a"). */
const FILLER =
  /^(?:who'?s|who is|who are|who|whos|do i know|do i have|have i got|i know|i have|anyone|anybody|someone|somebody|any|is there|are there|got|show me|find me|list|tell me|give me|people|folks|everyone|everybody|that i know|works|working|work|in|is|are|a|an|the|some|my|of|called|named|do|know|ones|one)\b\s*/i;

function stripHead(s: string): string {
  let x = s.trim();
  for (let i = 0; i < 8; i++) {
    const n = x.replace(FILLER, '');
    if (n === x) break;
    x = n;
  }
  return x.trim();
}

const knownThere = (people: MatchablePerson[], company: string) => {
  const key = orgKey(company);
  return people.filter(
    (p) => p.isHuman && !p.hiddenAt && !!p.currentOrganizationRaw && orgKey(p.currentOrganizationRaw) === key,
  );
};

/** The people the student knows at a company, the most senior first, then the closest. */
function mostSenior(people: MatchablePerson[], company: string): MatchablePerson[] {
  return knownThere(people, company)
    .map((p) => ({
      p,
      rank: SENIORITY_RANK[readTitle(p.currentTitle, p.currentOrganizationRaw).seniority ?? 'mid'],
    }))
    .sort((a, b) => b.rank - a.rank || b.p.strength - a.p.strength)
    .map((x) => x.p);
}

const hasRung = (people: MatchablePerson[], company: string, rung: SearchSeniority) =>
  knownThere(people, company).some(
    (p) => readTitle(p.currentTitle, p.currentOrganizationRaw).seniority === rung,
  );

// ---- fields ----------------------------------------------------------------------------------------------------

/**
 * Fields of work that name the companies in them as well as the jobs: "finance" is the banks and the trading firms as
 * much as the people with a finance title. `industries` are the words a company's line of business is written in.
 */
interface WorkField {
  re: RegExp;
  label: string;
  families: TitleFamily[];
  industries: string[];
}
const WORK_FIELDS: WorkField[] = [
  {
    re: /^(?:finance|financial services)$/,
    label: 'finance',
    families: ['finance', 'banking', 'investing'],
    industries: [
      'finance',
      'banking',
      'investment banking',
      'trading',
      'asset management',
      'wealth management',
      'private equity',
      'venture capital',
      'hedge fund',
      'capital markets',
    ],
  },
  {
    re: /^(?:banking|investment banking|ib)$/,
    label: 'banking',
    families: ['banking'],
    industries: ['banking', 'investment banking'],
  },
  {
    re: /^(?:consulting|consultancy)$/,
    label: 'consulting',
    families: ['consulting'],
    industries: ['consulting'],
  },
  {
    re: /^(?:trading|markets|quant|quant trading)$/,
    label: 'trading',
    families: [],
    industries: ['trading', 'capital markets'],
  },
  {
    re: /^(?:venture capital|vc|venture)$/,
    label: 'venture capital',
    families: ['investing'],
    industries: ['venture capital'],
  },
  {
    re: /^(?:private equity|pe)$/,
    label: 'private equity',
    families: ['investing'],
    industries: ['private equity'],
  },
  { re: /^(?:fintech)$/, label: 'fintech', families: [], industries: ['fintech'] },
];

const hasWord = (text: string, w: string) =>
  new RegExp(`(?<![a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i').test(text);

/** The companies the student knows whose line of business says one of these words. */
function firmsIn(ctx: RouterContext, words: string[]): string[] {
  return (ctx.orgs ?? [])
    .filter((o) => !!o.industry && words.some((w) => hasWord(o.industry!, w)))
    .map((o) => o.name);
}

/** "who do I know in finance": the people with the job and the people at the companies in the field, as real matches. */
function fieldSpec(ask: string, field: WorkField, ctx: RouterContext): QuerySpec {
  const firms = firmsIn(ctx, field.industries);
  const positions: PositionSpec[] = [];
  const ids: string[] = [];
  if (field.families.length) {
    positions.push({ id: 'job', role: { families: field.families }, when: 'current' });
    ids.push('job');
  }
  if (firms.length) {
    positions.push({ id: 'firm', company: { names: firms }, when: 'current' });
    ids.push('firm');
  }
  if (!positions.length) return { ask, keywords: { terms: [field.label] } };
  return { ask, positions, ...(ids.length > 1 ? { anyOf: [ids] } : {}) };
}

// ---- the grammar of an ask ---------------------------------------------------------------------------------------

/** Asks for the people the student knows at a company (or in a field, or a job there). Group 1 says at or in. */
const KNOW: RegExp[] = [
  /^who (?:do|did) (?:i|we) (?:know|knw|kno) (at|in|from|over at|working at)\s+(.+)$/i,
  /^who (?:do|did) (?:i|we) (?:know|knw|kno) who (?:works?|is working) (at|for)\s+(.+)$/i,
  /^whos (at|working at|over at)\s+(.+)$/i,
  /^(?:friends|contacts|connections|people i know|anyone i know|anybody i know|someone i know|somebody i know)(?: (?:i have|that i know))? (at|from|in)\s+(.+)$/i,
  /^(?:do|did) (?:i|we) know (?:anyone|anybody|someone|somebody|people)(?: i know)? (at|in|from)\s+(.+)$/i,
  /^(?:anyone|anybody|someone|somebody|people)(?: i know)? (at|in|from)\s+(.+)$/i,
];

/** Asks for a way in. The company, a person, or a job at a company, comes last. */
const INTRO: RegExp[] = [
  /^who (?:can|could) (?:warmly )?(?:introduce|intro|connect) me (?:to|with|at)\s+(.+)$/i,
  /^who (?:can|could) get me (?:an? )?(?:warm )?(?:intro|introduction) (?:to|at|into)\s+(.+)$/i,
  /^(?:find |show |any |get |i need |i want )?(?:me )?(?:an? |the |some )?(?:warm )?(?:intros?|introductions?|paths?|routes?|ways? in|way in)(?: (?:to|into|at|for))\s+(.+)$/i,
  /^how (?:do|can|could|would) i (?:get to|get into|reach|get an intro to|get introduced to|get a warm intro to|connect with|get in touch with|get in with)\s+(.+)$/i,
];

const ANYONE_AT = /^(?:someone|somebody|anyone|anybody|a person|people)\s+(?:at|in|from)\s+(.+)$/i;
const ROLE_AT = /^(.+?)\s+(?:at|from|with)\s+(.+)$/i;

const ROUTE_TO_COMPANY =
  /^(?:find|get|show)(?: me)?(?: an?| the| some)? (?:warm )?(?:routes?|paths?|ways? in|intros?) to (?:a |any |some )?compan(?:y|ies)$/i;

// ---- the answers --------------------------------------------------------------------------------------------------

/** The ask again for another company: the student's own words with that name in the place of the first. */
const again = (ask: string, was: string, now: string, fallback: string) =>
  ask.includes(was) ? ask.replace(was, now) : fallback;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pct = (a: number, b: number) => `${Math.round((a / b) * 100)}%`;
const named = (p: MatchablePerson) =>
  p.currentTitle ? `${p.displayName} (${p.currentTitle})` : p.displayName;
const joined = (xs: string[]) =>
  xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? '');

/** Whether a word or two reads as a company's name: one word, two words, or a few that start with a capital. */
const plausibleName = (s: string) => s.split(' ').length <= 2 || /^[A-Z0-9"']/.test(s);

type Settle = (co: string, fallback: string) => { name: string } | RouterIntent;
const isIntent = (x: { name: string } | RouterIntent): x is RouterIntent => 'kind' in x;

export function routeFind(raw: string, ctx: RouterContext, h: FindHelpers): RouterIntent | undefined {
  const t = tidy(raw);
  if (!t) return undefined;
  const lower = t.toLowerCase();
  const companies = ctx.companies;
  const canSearch = ctx.registry.has('search_network_spec');

  // ---- numbers about the student's own work ----
  if (
    /^(?:how many (?:replies|responses|answers)(?: (?:have|did) i (?:got|get|received?))?|how many (?:people )?(?:have )?(?:replied|responded|answered|written back|got back to me)|(?:have|did) i (?:got|get|received?) (?:any )?(?:replies|responses|answers)|(?:any|got any) (?:replies|responses|answers)(?: yet)?|did (?:anyone|anybody) (?:reply|respond|answer|write back)|(?:what(?:'s| is)|whats) my (?:reply|response) rate|(?:reply|response) rate)$/.test(
      lower,
    )
  ) {
    // one count for all of these asks, the one the Home "Reply rate" and the Chats strip show (engine/callsWeek.ts)
    const f = ctx.funnel;
    const waiting = ctx.replyWaiting ?? [];
    const first = (w: { firstName?: string; name: string }) => w.firstName || w.name.split(' ')[0] || w.name;
    // people who wrote and wait on an answer, said apart from the count (they may or may not be among those who replied)
    const rest = (named: string[] = []) => {
      const others = waiting.filter((w) => !named.includes(first(w)));
      return others.length
        ? ` ${joined(others.slice(0, 3).map(first))} ${others.length === 1 ? 'is' : 'are'} waiting for your answer.`
        : '';
    };
    if (!f)
      return {
        kind: 'text',
        text: `The Conversations page counts your replies and your reply rate for the last 30 days.${rest()}`,
        href: '/chats',
      };
    if (!f.wrote)
      return {
        kind: 'text',
        text: `You have not written first to anyone in the last 30 days, so there is no reply rate yet.${rest()}`,
        href: '/chats',
      };
    const outOf = f.wrote === 1 ? 'the 1 person you wrote first to' : `the ${f.wrote} you wrote first to`;
    // the rate only from three first messages, the way Home says "Not yet" until then
    const rate = f.wrote >= REPLY_RATE_MIN_SENT ? `, ${pct(f.replied, f.wrote)}` : '';
    if (!f.replied)
      return {
        kind: 'text',
        text: `Nobody has replied yet, out of ${outOf} in the last 30 days.${rest()}`,
        href: '/chats',
      };
    const names = f.repliedNames ?? [];
    const shown = names.length
      ? ` (${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''})`
      : '';
    return {
      kind: 'text',
      text: `${plural(f.replied, 'person', 'people')} replied${shown} out of ${outOf} in the last 30 days${rate}.${rest(names)}`,
      href: '/chats',
    };
  }
  if (
    /^how many (?:people|contacts|connections) (?:do i know|do i have|are in (?:my )?orbit|are in my network|have i got)$/.test(
      lower,
    )
  ) {
    const all = ctx.people.filter((p) => p.isHuman && !p.hiddenAt);
    const atTargets = new Set(openTargets(ctx.targets ?? []).map(orgKey));
    const there = all.filter(
      (p) => !!p.currentOrganizationRaw && atTargets.has(orgKey(p.currentOrganizationRaw)),
    ).length;
    return {
      kind: 'text',
      text: `You know ${plural(all.length, 'person', 'people')} in Orbit${there ? `, ${there} of them at your target companies` : ''}.`,
      href: '/people',
    };
  }

  // a referral is asked of someone who works at the company: the closest of the people you know there
  {
    const m =
      /^(?:who(?:'s| is)? (?:the )?(?:best|right|closest) (?:person )?to ask for (?:a |an )?referral|who should i ask for (?:a |an )?referral|who (?:can|could) (?:refer|give) me(?: a referral)?|who (?:can|could) refer me)(?: (?:at|to|for|in|from)\s+(.+))?$/i.exec(
        t,
      );
    if (m) {
      const asked = (c: string) => `Who is the best person to ask for a referral at ${c}`;
      if (!m[1]) {
        const names = openTargets(ctx.targets ?? []).slice(0, 3);
        if (names.length > 1)
          return h.choose(
            'A referral is best asked of someone who works at the company.',
            'Which company?',
            names.map((c): ChoiceOption => ({ label: c.slice(0, 28), message: asked(c) })),
          );
        if (names.length === 1) return routeFind(asked(names[0]!), ctx, h);
        return {
          kind: 'text',
          text: 'A referral is best asked of someone who works at the company. Say which, like: who is the best person to ask for a referral at {company}.',
        };
      }
      const co = readCompany(m[1], companies);
      if (co.kind === 'near')
        return h.choose(`I don't have a company called ${co.typed}.`, `Did you mean ${co.name}?`, [
          { label: `Yes, ${co.name}`.slice(0, 28), message: asked(co.name) },
          { label: `No, ${co.typed}`.slice(0, 28), message: asked(`"${co.typed}"`) },
        ]);
      if (co.kind === 'unknown') return unknownCompany(co.typed, asked(`"${co.typed}"`), h);
      const there = knownThere(ctx.people, co.name).sort((a, b) => b.strength - a.strength);
      const first = there[0];
      return h.viaTool(
        'find_routes',
        { company: co.name },
        first
          ? `${first.displayName} is the one to ask: the closest of the ${plural(there.length, 'person', 'people')} you know at ${co.name}.`
          : `You don't know anyone at ${co.name} yet, so there is nobody to ask for a referral. These are the ways in.`,
        'find who to ask',
      );
    }
  }

  // who to follow up with: the people who went quiet with a follow-up waiting, and the people who wrote and wait
  if (
    /^(?:who (?:should|do|shall|must) i (?:follow up with|need to follow up with|have to follow up with|chase)(?: (?:today|this week|next))?|who needs (?:a )?follow-?ups?|who (?:is|are) due (?:a |for a )?follow-?ups?)$/.test(
      lower,
    )
  ) {
    const people = new Map(ctx.people.map((p) => [p.id, p]));
    const bumps = [
      ...new Set(
        (ctx.cards ?? []).filter((c) => c.kind === 'follow_up_bump' && c.personId).map((c) => c.personId!),
      ),
    ]
      .map((id) => people.get(id)?.displayName)
      .filter((n): n is string => !!n);
    const wrote = (ctx.replyWaiting ?? []).map((w) => w.name);
    const lines = [
      bumps.length
        ? `${joined(bumps.slice(0, 3))} ${bumps.length === 1 ? 'has' : 'have'} gone quiet and a follow-up is waiting.`
        : '',
      wrote.length
        ? `${joined(wrote.slice(0, 3))} wrote to you and ${wrote.length === 1 ? 'is' : 'are'} waiting for an answer.`
        : '',
    ].filter(Boolean);
    if (!lines.length)
      return h.choose('Nobody needs a follow-up right now.', 'Want to see where your chats stand?', [
        { label: 'Show my pipeline', message: 'Show my pipeline' },
        { label: 'Who went quiet', message: 'Who went quiet?' },
      ]);
    return h.viaTool(
      'list_pipeline',
      bumps.length || !wrote.length ? { quietOnly: true } : { stage: 'replied' },
      lines.join(' '),
      'list who to follow up with',
    );
  }

  // "Find a route to a company": the target companies to pick from, the same as the chip
  if (ROUTE_TO_COMPANY.test(t)) {
    const pick = routePick(ctx.targets ?? []);
    return h.viaTool(pick.tool, pick.input, pick.lead, 'ask which company');
  }

  // the field of work on its own ("banking", "consulting"): who the student knows in it
  {
    const bare = WORK_FIELDS.find((x) => x.re.test(lower));
    if (bare && canSearch)
      return h.viaTool(
        'search_network_spec',
        fieldSpec(`Who do I know in ${bare.label}`, bare, ctx) as unknown as Record<string, unknown>,
        undefined,
        'search your network',
      );
  }

  // a company said short ("bain" for Bain & Company): its card, when no person goes by that name
  if (lower.split(' ').length <= 3 && usableCompany(t)) {
    const alias = aliasOfCompany(t, companies);
    if (alias && alias.toLowerCase() !== lower) {
      const r = h.person(t);
      if (!r.person && !byName(t, r.candidates).length)
        return h.viaTool('find_routes', { company: alias }, undefined, 'open a company');
    }
  }

  /** The ask with the company put right, for the pills that answer a slip or an unknown name. */
  const asIf = (co: string, to: string, fallback: string) =>
    t.includes(co) ? t.replace(co, to) : fallback.replace('{c}', to);

  /** A company the ask names, settled: the name to use, or the intent that asks (a slip) or says it is not known. */
  const settle: Settle = (co, fallback) => {
    const c = readCompany(co, companies);
    if (c.kind === 'known') return { name: c.name };
    if (c.kind === 'near')
      return h.choose(`I don't have a company called ${c.typed}.`, `Did you mean ${c.name}?`, [
        { label: `Yes, ${c.name}`.slice(0, 28), message: asIf(co, c.name, fallback) },
        { label: `No, ${c.typed}`.slice(0, 28), message: asIf(co, `"${c.typed}"`, fallback) },
      ]);
    return unknownCompany(c.typed, asIf(co, `"${c.typed}"`, fallback), h);
  };

  // who do I know at X, in a field, or in a job at X (and who is a VP there)
  for (const re of KNOW) {
    const m = re.exec(t);
    if (!m) continue;
    const prep = m[1]!.toLowerCase();
    let rest = m[2]!;
    const also =
      /^(.+?)\s+and\s+(?:who(?:'s| is)|is there|are there|any)\s+(?:an? |the )?(.+?)(?:\s+there)?$/i.exec(
        rest,
      );
    if (also) rest = also[1]!;
    // "in product at Stripe": a job at a company
    const roleAt = ROLE_AT.exec(rest);
    const roleHead = roleAt ? readRole(stripHead(roleAt[1]!)) : undefined;
    if (roleAt && roleHead) return answerRole(t, roleAt[2]!, roleHead, false, ctx, h, settle);
    // "in finance", "in design": a field, unless it is a company's name
    if (/^(?:in|from)$/.test(prep) && !aliasOfCompany(rest, companies)) {
      const field = fieldAsked(rest, ctx, `Who do I know in ${rest}`);
      if (field && canSearch)
        return h.viaTool('search_network_spec', field, undefined, 'search your network');
    }
    // a search over the student's own people ("people at my college", "anyone from Berkeley") is not a company question
    if (compileSearch(t)) return undefined;
    const r = h.person(rest);
    const personish = (r.person || byName(rest, r.candidates).length) && !aliasOfCompany(rest, companies);
    if (personish || rest.split(' ').length > 4) return undefined;
    // a name Orbit has not heard of is said so only after "at", and only when it reads like a company's name
    if (
      readCompany(rest, companies).kind === 'unknown' &&
      (!/^(?:at|working at|over at|for)$/.test(prep) || !plausibleName(rest))
    )
      return undefined;
    const pair = also ? [rest] : splitCompanies(rest, companies);
    const first = settle(pair[0]!, 'Who do I know at {c}');
    if (isIntent(first)) return first;
    const intent = h.viaTool('find_routes', { company: first.name }, undefined, 'find routes to a company');
    if (intent.kind !== 'tool') return intent;
    if (also)
      return { ...intent, andThen: [`Who is a ${also[2]!.replace(/^(?:an? |the )/i, '')} at ${first.name}`] };
    // the next company is asked the way the first was: the student's own words with the other name in them
    return pair.length > 1
      ? { ...intent, andThen: pair.slice(1).map((c) => again(t, rest, c, `Who do I know at ${c}`)) }
      : intent;
  }

  // a way in: to a company, or to a job at one. A person goes the way it always did.
  for (const re of INTRO) {
    const m = re.exec(t);
    if (!m) continue;
    const target = cleanTarget(m[1]!);
    const at = ANYONE_AT.exec(target);
    const subject = at ? cleanTarget(at[1]!) : target;
    const roleAt = at ? undefined : ROLE_AT.exec(target);
    const roleHead = roleAt ? readRole(stripHead(roleAt[1]!)) : undefined;
    if (roleAt && roleHead) return answerRole(t, roleAt[2]!, roleHead, true, ctx, h, settle);
    const r = h.person(subject);
    if ((r.person || byName(subject, r.candidates).length) && !aliasOfCompany(subject, companies))
      return undefined;
    if (subject.split(' ').length > 4 || !usableCompany(subject)) return undefined;
    if (readCompany(subject, companies).kind === 'unknown' && !plausibleName(subject)) return undefined;
    const pair = splitCompanies(subject, companies);
    const chosen = settle(pair[0]!, 'Warm intro to {c}');
    if (isIntent(chosen)) return chosen;
    const intent = h.viaTool('find_routes', { company: chosen.name, intro: true }, undefined, 'find ways in');
    return pair.length > 1 && intent.kind === 'tool'
      ? { ...intent, andThen: pair.slice(1).map((c) => again(t, subject, c, `Warm intro to ${c}`)) }
      : intent;
  }

  // a job at a company: "anyone in product at Stripe", "any VPs at goldman", "who works in design at figma"
  {
    const m = ROLE_AT.exec(t);
    const role = m ? readRole(stripHead(m[1]!)) : undefined;
    if (m && role && !compileSearch(t)?.positions?.some((p) => !!p.company?.names?.length))
      return answerRole(t, m[2]!, role, false, ctx, h, settle);
  }

  // "a company that does climate": companies are not searched by what they do; the ones the student knows are matched
  // by what Orbit has on them, and the rest is said plainly
  {
    const about =
      /\bcompan(?:y|ies)\s+(?:that|which|who)\s+(?:does|do|works? (?:on|in|with)|is in|are in|makes?|builds?|focus(?:es)? on)\s+(.+)$/i.exec(
        t,
      )?.[1] ?? /\bcompan(?:y|ies)\s+in\s+(?:the\s+)?(.+?)(?:\s+(?:space|industry|sector))?$/i.exec(t)?.[1];
    if (about && canSearch && /^(?:find|get|show|who|anyone|people|any|i|help|list)/i.test(t)) {
      const topic = about.trim().toLowerCase();
      if (topic && topic.split(' ').length <= 3) {
        const words = [topic, ...(INDUSTRY_WORDS[topic] ?? [])];
        const firms = firmsIn(ctx, words);
        if (firms.length)
          return h.viaTool(
            'search_network_spec',
            { ask: t, positions: [{ company: { names: firms }, when: 'current' }] },
            `${joined(firms)} ${firms.length === 1 ? 'fits' : 'fit'} ${topic} in what Orbit has on them, so these are the people you know there.`,
            'search your network',
          );
        return h.viaTool(
          'search_network_spec',
          { ask: t, keywords: { terms: [topic] } },
          `I can't search companies by what they do, and none of your companies is listed under ${topic}. I can look for people whose profile or company mentions it.`,
          'search your network',
        );
      }
    }
  }

  // "anyone in consulting", "people in finance": a field, with the companies in it
  {
    const m =
      /^(?:who|anyone|anybody|someone|somebody|people|folks|friends|contacts)(?: do i know| i know| that i know| i have)?(?: who)?(?: (?:works?|working|is|are))? (?:in|into|from)\s+(?:the\s+)?(.+?)$/i.exec(
        t,
      );
    if (m && canSearch) {
      const field = fieldAsked(m[1]!, ctx, t);
      if (field) return h.viaTool('search_network_spec', field, undefined, 'search your network');
    }
  }
  return undefined;
}

/** A field or a job asked for by itself ("finance", "design people"), as a search; undefined for anything else. */
function fieldAsked(rest: string, ctx: RouterContext, ask: string): Record<string, unknown> | undefined {
  const w = rest
    .toLowerCase()
    .replace(/\s+(?:space|industry|field|world|sector)$/, '')
    .trim();
  const work = WORK_FIELDS.find((x) => x.re.test(w));
  if (work) return fieldSpec(ask, work, ctx) as unknown as Record<string, unknown>;
  const role = readRole(w);
  if (role && !role.rung) return { ask, positions: [{ role: role.role, when: 'current' }] };
  return undefined;
}

/** A name Orbit has not heard of: said so, and a way to look it up anyway. */
function unknownCompany(typed: string, anyway: string, h: FindHelpers): RouterIntent {
  return h.choose(
    `I don't know a company called ${typed}. Nobody you know works there and it is not one of your targets.`,
    'Check the spelling, or look it up anyway.',
    [
      { label: 'Look it up anyway', message: anyway },
      { label: 'Not now', message: 'Not now' },
    ],
  );
}

/** A job at a company: the search, or when that level is missing there, who is closest to it and the ways in. */
function answerRole(
  ask: string,
  company: string,
  role: RoleRead,
  intro: boolean,
  ctx: RouterContext,
  h: FindHelpers,
  settle: Settle,
): RouterIntent {
  const co = settle(cleanTarget(company), ask.replace(company, '{c}'));
  if (isIntent(co)) return co;
  // a level with nobody on it ("VP at Ramp"): said plainly, with the people nearest to it and the ways in
  if (role.rung && !hasRung(ctx.people, co.name, role.rung)) {
    const top = mostSenior(ctx.people, co.name).slice(0, 2);
    const closest = top.length
      ? ` The closest in level ${top.length === 1 ? 'is' : 'are'} ${joined(top.map(named))}.`
      : ' Nobody you know works there.';
    return h.viaTool(
      'find_routes',
      { company: co.name, intro: true },
      `You don't know ${role.said} at ${co.name}.${closest} These are the ways in.`,
      'find ways in',
    );
  }
  if (!ctx.registry.has('search_network_spec'))
    return h.viaTool(
      'find_routes',
      { company: co.name, ...(intro ? { intro: true } : {}) },
      undefined,
      'find routes',
    );
  const spec: QuerySpec = {
    ask,
    positions: [{ role: role.role, company: { names: [co.name] }, when: 'current' }],
  };
  return h.viaTool(
    'search_network_spec',
    spec as unknown as Record<string, unknown>,
    undefined,
    'search your network',
  );
}
