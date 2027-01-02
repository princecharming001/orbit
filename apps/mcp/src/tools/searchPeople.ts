import { CONTACT_FILTERS, contactLine } from '@orbit/core';
import {
  COMPANY_KINDS,
  lintSpec,
  type PersonDoc,
  type QuerySpec,
  type Row,
  relaxSteps,
  runSpec,
  SENIORITIES,
  STAGES,
  shouldRelax,
  specIsEmpty,
  TITLE_FAMILIES,
} from '@orbit/core/search';
import MiniSearch from 'minisearch';
import { personCard } from '../cards/people.ts';
import { HttpError } from '../db.ts';
import { byName, nameOf, roleOf } from '../network/find.ts';
import { joinTouches, type World } from '../network/world.ts';
import { joined, line } from '../text.ts';
import { tool } from '../tool.ts';

const words = (description: string, max = 12) => ({
  type: 'array',
  items: { type: 'string', maxLength: 120 },
  maxItems: max,
  description,
});
const oneOf = (values: readonly string[], description: string) => ({
  type: 'array',
  items: { type: 'string', enum: values },
  description,
});

interface Args {
  name?: string;
  titles?: string[];
  fields?: string[];
  seniority?: string[];
  founder?: boolean;
  companies?: string[];
  company_kinds?: string[];
  company_stages?: string[];
  industries?: string[];
  yc?: boolean;
  yc_batches?: string[];
  when?: 'current' | 'past' | 'ever';
  schools?: string[];
  my_school?: boolean;
  study?: string[];
  grad_from?: number;
  grad_to?: number;
  places?: string[];
  keywords?: string[];
  contact?: string;
  closeness?: 'light' | 'warm' | 'strong' | 'close';
  talked_within_days?: number;
  quiet_for_days?: number;
  channel?: 'email' | 'meeting' | 'linkedin';
  tags?: string[];
  not_companies?: string[];
  sort?: 'match' | 'warmth' | 'recent' | 'name';
  page?: number;
}

/** The arguments without blank entries: an assistant sends [""] for a filter it has nothing to say in. */
const said = (args: Args): Args =>
  Object.fromEntries(
    Object.entries(args).map(([k, v]) => [
      k,
      Array.isArray(v)
        ? v.map((x) => String(x).trim()).filter(Boolean)
        : typeof v === 'string'
          ? v.trim()
          : v,
    ]),
  ) as Args;

export function specOf(args: Args): QuerySpec {
  const a = said(args);
  const role = {
    ...(a.titles?.length ? { titles: a.titles } : {}),
    ...(a.fields?.length ? { families: a.fields } : {}),
    ...(a.seniority?.length ? { seniority: a.seniority } : {}),
    ...(a.founder ? { founder: true } : {}),
  };
  const company = {
    ...(a.companies?.length ? { names: a.companies } : {}),
    ...(a.company_kinds?.length ? { kinds: a.company_kinds } : {}),
    ...(a.company_stages?.length ? { stages: a.company_stages } : {}),
    ...(a.industries?.length ? { industries: a.industries } : {}),
    ...(a.yc || a.yc_batches?.length
      ? { yc: a.yc_batches?.length ? { batches: a.yc_batches } : { any: true } }
      : {}),
  };
  const positions = [
    ...(Object.keys(role).length || Object.keys(company).length
      ? [
          {
            ...(Object.keys(role).length ? { role } : {}),
            ...(Object.keys(company).length ? { company } : {}),
            ...(a.when ? { when: a.when } : {}),
          },
        ]
      : []),
    ...(a.not_companies?.length ? [{ company: { names: a.not_companies }, negate: true }] : []),
  ];
  const relationship = {
    ...(a.contact ? { contact: a.contact } : {}),
    ...(a.closeness ? { warmthAtLeast: a.closeness } : {}),
    ...(a.talked_within_days && !a.channel ? { talkedWithinDays: a.talked_within_days } : {}),
    ...(a.quiet_for_days ? { quietForDays: a.quiet_for_days } : {}),
    ...(a.channel
      ? {
          touched: [
            { channel: a.channel, ...(a.talked_within_days ? { withinDays: a.talked_within_days } : {}) },
          ],
        }
      : {}),
    ...(a.tags?.length ? { tags: a.tags } : {}),
    ...(a.my_school ? { alumOfMySchool: true } : {}),
  };
  const school = {
    ...(a.study?.length ? { fields: a.study } : {}),
    ...(a.grad_from ? { gradFrom: a.grad_from } : {}),
    ...(a.grad_to ? { gradTo: a.grad_to } : {}),
  };
  return {
    ask: '',
    ...(positions.length ? { positions } : {}),
    ...(a.schools?.length || Object.keys(school).length
      ? { schools: [{ names: a.schools ?? [], ...school }] }
      : {}),
    ...(a.places?.length ? { places: [{ names: a.places }] } : {}),
    ...(a.keywords?.length ? { keywords: { terms: a.keywords } } : {}),
    ...(Object.keys(relationship).length ? { relationship } : {}),
    ...(a.sort ? { sort: a.sort } : {}),
  } as QuerySpec;
}

/** The words of each network, indexed once for as long as nothing in it changes. */
const indexes = new WeakMap<PersonDoc[], MiniSearch>();

function lexical(w: World, terms: string[]): Map<string, number> {
  let ms = indexes.get(w.docs);
  if (!ms) indexes.set(w.docs, (ms = indexOf(w.docs)));
  return new Map(ms.search(terms.join(' ')).map((r) => [String(r.id), r.score]));
}

function indexOf(docs: PersonDoc[]): MiniSearch {
  const ms = new MiniSearch<{ id: string; headline: string; title: string; org: string; rest: string }>({
    fields: ['headline', 'title', 'org', 'rest'],
    searchOptions: {
      boost: { headline: 2, title: 2, org: 1.5 },
      prefix: true,
      fuzzy: 0.1,
      combineWith: 'OR',
    },
  });
  ms.addAll(
    docs.map(({ id, text: t }) => ({
      id,
      headline: t.headline,
      title: t.title,
      org: t.org,
      rest: `${t.summary} ${t.topics} ${t.tags} ${t.notes}`,
    })),
  );
  return ms;
}

const PAGE = 20;

/** Why someone is on the list, or what is not known, in a line. */
function why(r: Row, now: Date): string {
  const musts = r.checks.filter((c) => c.need === 'must');
  const evidence = musts.find((c) => c.answer === 'yes' && c.evidence) ?? musts.find((c) => c.evidence);
  const missing = musts.filter((c) => c.answer === 'unknown').map((c) => c.missing ?? c.label);
  const contact = contactLine(r.contact, now);
  return [
    r.band === 'unchecked' ? '' : line(evidence?.evidence, 140),
    missing.length ? `not on file: ${missing.map((m) => line(m, 40)).join(', ')}` : '',
    contact,
  ]
    .filter(Boolean)
    .join('. ');
}

export const searchPeople = tool<Args>({
  name: 'search_people',
  title: 'Search my network',
  description:
    'Search the people the student already knows (email contacts, LinkedIn connections, saved people). Use it for "who do I know at Stripe", "alumni in finance in NYC", "founders I haven\'t talked to in 3 months". Filters are AND; values inside one filter are OR. Give at least one. For people outside their network use search_linkedin.',
  input: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        maxLength: 120,
        description: "A person's name, alone. Do not put a company or role here.",
      },
      titles: words('Job titles as said ("product manager", "partner").'),
      fields: oneOf(
        TITLE_FAMILIES,
        'Kinds of work, when a field is named and not a title ("engineers": engineering).',
      ),
      seniority: oneOf(SENIORITIES, 'Exact levels.'),
      founder: { type: 'boolean', description: 'true: founders and co-founders.' },
      companies: words('Company names. Subsidiaries are included.'),
      company_kinds: oneOf(COMPANY_KINDS, 'Kinds of company.'),
      company_stages: oneOf(STAGES, 'Funding stages.'),
      industries: words('Industries ("fintech", "climate").'),
      yc: { type: 'boolean', description: 'true: Y Combinator companies.' },
      yc_batches: words('YC batches ("W26", "S25").'),
      when: {
        type: 'string',
        enum: ['current', 'past', 'ever'],
        description: 'The job above: current (default), past ("used to work at"), or ever.',
      },
      schools: words('Schools they went to.'),
      my_school: { type: 'boolean', description: "true: went to the student's own school." },
      study: words('Fields of study ("CS", "economics").'),
      grad_from: { type: 'integer', description: 'Class year from.' },
      grad_to: { type: 'integer', description: 'Class year to.' },
      places: words('Cities, regions or countries.'),
      keywords: words('Topics in what they wrote about themselves ("robotics").'),
      contact: {
        type: 'string',
        enum: CONTACT_FILTERS,
        description: 'Whether the student has talked with them. not_talked: no message either way.',
      },
      closeness: {
        type: 'string',
        enum: ['light', 'warm', 'strong', 'close'],
        description: 'At least this close.',
      },
      talked_within_days: { type: 'integer', minimum: 1, description: 'Talked within this many days.' },
      quiet_for_days: { type: 'integer', minimum: 1, description: 'Not talked for at least this many days.' },
      channel: {
        type: 'string',
        enum: ['email', 'meeting', 'linkedin'],
        description: 'Talked on this channel.',
      },
      tags: words("The student's own tags."),
      not_companies: words('Leave out people at these companies.'),
      sort: {
        type: 'string',
        enum: ['match', 'warmth', 'recent', 'name'],
        description: 'match (default), warmth (closest first), recent (last talked first), name.',
      },
      page: { type: 'integer', minimum: 1, maximum: 50, description: `${PAGE} people a page. Default 1.` },
    },
    additionalProperties: false,
  },
  scope: 'read',
  hints: { readOnly: true },
  card: 'people',
  async run(c, a) {
    const page = a.page ?? 1;
    const w = await c.world();
    const name = a.name?.trim();
    // an assistant often sends the other filters empty or false: those ask for nothing
    if (name && specIsEmpty(specOf(a))) {
      const shown = new Set(w.docs.map((d) => d.id));
      const found = byName(w, name).filter((p) => shown.has(p.id));
      if (!found.length)
        return {
          text: `Nobody called "${line(name, 60)}" is in the student's network. search_linkedin looks outside it.`,
        };
      const rows = found.slice((page - 1) * PAGE, page * PAGE);
      const say = (id: string) => contactLine(w.ctx.rel(id)?.contact, c.now());
      return {
        text: joined(
          `${found.length} ${found.length === 1 ? 'person' : 'people'}:`,
          ...rows.map(
            (p) => `- ${nameOf(p)}, ${roleOf(p, w) || 'no job on file'}. ${say(p.id)} (id ${p.id})`,
          ),
        ),
        card: { people: rows.map((p) => personCard(p, w, say(p.id))) },
      };
    }
    const { spec, error } = lintSpec({ ...specOf(a), ask: '' }, { router: true });
    if (error || specIsEmpty(spec))
      throw new HttpError(
        400,
        'bad_request',
        'Give at least one filter: a name, title, company, school, place, topic or closeness.',
      );
    const ctx = spec.relationship?.touched?.length ? await joinTouches(c.db, c.userId, w) : w.ctx;
    const onlyIds = name ? new Set(byName(w, name).map((p) => p.id)) : undefined;
    const lex = spec.keywords?.terms.length ? lexical(w, spec.keywords.terms) : undefined;
    let result = runSpec(spec, w.docs, ctx, { lexical: lex, onlyIds });
    let relaxed: string | undefined;
    if (shouldRelax(result) && !result.contactOut?.length)
      for (const step of relaxSteps(spec)) {
        const r = runSpec(step.spec, w.docs, ctx, { lexical: lex, onlyIds });
        if (r.counts.strong + r.counts.likely > 0) {
          result = r;
          relaxed = step.label;
          break;
        }
      }
    const sure = result.rows.filter((r) => r.band !== 'unchecked');
    const maybe = result.rows.filter((r) => r.band === 'unchecked');
    const rows = [...sure, ...maybe].slice((page - 1) * PAGE, page * PAGE);
    if (!rows.length)
      return {
        text: joined(
          page > 1 ? 'No more people.' : `Nobody among the student's ${w.docs.length} people fits.`,
          !!result.contactOut?.length &&
            `${result.contactOut.length} fit everything except the contact filter (the student has been in touch with them).`,
          a.my_school &&
            !w.ctx.mySchools.length &&
            "Orbit does not know the student's school. Ask for its name and use schools.",
          page === 1 &&
            'search_linkedin looks outside their network; find_intro finds who could introduce them to a company.',
        ),
      };
    const total = sure.length + maybe.length;
    const item = (r: Row) => {
      const p = w.people.get(r.id)!;
      return `- ${nameOf(p)}, ${roleOf(p, w) || 'no job on file'}. ${why(r, c.now())} (id ${r.id})`;
    };
    const shownSure = rows.filter((r) => r.band !== 'unchecked');
    const shownMaybe = rows.filter((r) => r.band === 'unchecked');
    return {
      text: joined(
        relaxed && `Nobody fits everything asked. These fit without this part: ${line(relaxed, 120)}.`,
        `${sure.length} fit${maybe.length ? `, ${maybe.length} might (something is not on file)` : ''}. Showing ${(page - 1) * PAGE + 1} to ${(page - 1) * PAGE + rows.length} of ${total}.`,
        ...shownSure.map(item),
        shownMaybe.length > 0 && 'Might fit:',
        ...shownMaybe.map(item),
        total > page * PAGE && `More with page ${page + 1}.`,
      ),
      card: {
        people: rows.map((r) =>
          personCard(w.people.get(r.id)!, w, contactLine(r.contact, c.now()) || why(r, c.now())),
        ),
        total,
      },
    };
  },
});
