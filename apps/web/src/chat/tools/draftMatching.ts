/**
 * draft_to_matching: "draft LinkedIn messages to the bankers I know", "write emails to alumni at Stripe", "message the
 * 5 closest people in consulting". The student describes people instead of naming them, and wants the drafts.
 *
 * One call does all of it, so nothing in between is ever shown: the network search runs inside (no table of matches,
 * no "closest in your network" card), the best few are picked for the goal (people who fit, closest first), and each
 * gets a draft on the channel the student named, of the kind their history calls for (a first message, a follow-up to
 * a note that went unanswered, a reply to someone who wrote back). Someone written to in the last few days is left
 * out and named. The result is one drafts card, each draft in full with its own Send. Nothing is sent.
 */
import type { MessageKind, OutboundMessage, Person } from '@orbit/core';
import { CHANNEL_LABELS, MESSAGE_KIND_LABELS } from '@orbit/core';
import { COMPANY_KINDS, type QuerySpec } from '@orbit/core/search';
import { db } from '../../db/schema';
import { flagOn } from '../../engine/flags';
import { runNetworkSearch } from '../../engine/networkSearch';
import { climbLadder } from '../../engine/networkSearch/ladder';
import { z } from '../../zod';
import { defineTool, err, ok, type PersonRef, personRef } from './_shared';
import { channelInput, draftFor, draftOut, KINDS, storedChannel } from './drafts';
import {
  askedFor,
  type FlatSearch,
  resolveCompanyNames,
  specOfFlat,
  studentWordsInChat,
  withoutUnstatedSchool,
} from './search';

/** With no number named: everyone the student really knows among the matches, never fewer than 3 or more than 5. */
const FEWEST = 3;
const MOST = 5;
/** Above this a tie is someone the student has dealt with, not only a name on a list (the warm-up's line for cold). */
const KNOWN = 0.2;
/** How far down the ranking the picks may go when some are left out (written to days ago, no way to reach them). */
const LOOK_PAST = 8;
/** The most people left out that the card names. */
const SKIPPED_SHOWN = 4;

const strings = (what: string) => z.array(z.string()).optional().describe(what);

const input = z
  .object({
    ask: z.string().describe("The student's sentence, as they said it."),
    channel: channelInput,
    count: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional()
      .describe('How many people, only when the student said a number. Otherwise the best 3 to 5.'),
    kind: z
      .enum(KINDS)
      .optional()
      .describe(
        'One kind for all, only when they named it ("follow-ups", "thank-yous"). Otherwise picked per person.',
      ),
    roles: strings('Jobs or fields of work as said ("bankers", "IB", "PMs", "consulting"). OR.'),
    companies: strings('Companies as said ("Stripe"). OR; with roles, the same job.'),
    companyKinds: z.array(z.enum(COMPANY_KINDS)).optional().describe('Kinds of company.'),
    industries: strings('Industries as said ("fintech").'),
    yc: strings('YC batches as said ("W26"); [] for any YC company.'),
    schools: strings('Schools the student named ("Berkeley").'),
    places: strings('Places ("SF").'),
    topics: strings('Topics in what they wrote ("robotics").'),
    alumOfMySchool: z
      .boolean()
      .optional()
      .describe('true only when the student said alumni, classmates or my school.'),
    warmthAtLeast: z
      .enum(['light', 'warm', 'strong', 'close'])
      .optional()
      .describe('At least this close, only when they said so ("people I know well": strong).'),
    criteria: strings('At most 3 things no field can say, checked by reading each person.'),
  })
  .strict();

type Input = z.infer<typeof input>;

interface Candidate {
  personId: string;
  /** why they are here when nobody fits exactly ("Related field") */
  tier?: string;
}

const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

/** Who the drafts are for, said back in the student's terms: "bankers", "alumni at Stripe", "PMs in SF". */
function whoFor(given: Input, spec: QuerySpec): string {
  const { noun, where } = askedFor({ ...spec, schools: undefined });
  const named = (given.schools ?? []).filter(Boolean);
  const alumni = named.length ? `alumni from ${named.join(' or ')}` : given.alumOfMySchool ? 'alumni' : '';
  if (!alumni) return `${noun}${where}`;
  return noun === 'people' ? `${alumni}${where}` : `${noun}${where} from your school`;
}

/** People who fit, in the order to write to them: confirmed before likely, then the closest, alumni ahead on a tie. */
function ranked(rows: { id: string; band: string; warmth: number }[], people: Map<string, Person>): string[] {
  const fit = rows.filter((r) => r.band === 'strong' || r.band === 'likely');
  const score = (r: { id: string; warmth: number }) =>
    Math.round(r.warmth * 20) / 20 + (people.get(r.id)?.isAlumni ? 0.02 : 0);
  return fit
    .map((r, i) => ({ r, i }))
    .sort(
      (a, b) =>
        (a.r.band === 'strong' ? 0 : 1) - (b.r.band === 'strong' ? 0 : 1) ||
        score(b.r) - score(a.r) ||
        a.i - b.i,
    )
    .map(({ r }) => r.id);
}

export const draftToMatching = defineTool({
  name: 'draft_to_matching',
  kind: 'write',
  description:
    'Call this when the student asks for messages to people they describe instead of name ("draft LinkedIn messages to the bankers I know", "write emails to alumni at Stripe", "message the 5 closest people in consulting", "draft notes to whoever is best to talk to for an IB internship"). It is the whole answer in one call: it searches their network, picks the best few (closest first) and writes each a draft on the channel they named, of the kind their history calls for. Never call search_network, search_people or create_draft first for such an ask, and never list the people: the answer is the drafts card and one short line. Put each part of the description in its field, and add nothing the student did not say. Who was written to in the last few days is skipped and named. Nothing is sent.',
  input,
  capabilities: ['draft_to_matching'],
  progress: 'Writing the drafts',
  async execute(given, ctx) {
    if (!(await flagOn('networkSearch')))
      return err('Searching your network is switched off right now. Name the people and I can draft to each.');
    const channel = storedChannel(given.channel);
    const { channel: _c, count: _n, kind: _k, ...filters } = given;
    // closest first, and never a criterion the student did not state (their own school is not part of "bankers")
    const flat: FlatSearch = withoutUnstatedSchool(
      { ...filters, sort: 'warmth' },
      ctx.caller === 'llm' ? await studentWordsInChat(ctx) : undefined,
    );
    const stated: Input = { ...given, schools: flat.schools, alumOfMySchool: flat.alumOfMySchool };
    const resolved = await resolveCompanyNames(specOfFlat(flat), ctx);
    if ('clarify' in resolved) return resolved.clarify;
    const out = await runNetworkSearch(ctx.user, resolved.spec, {
      caller: ctx.caller,
      signal: ctx.signal,
      shown: 0,
    });
    if (!out.ok) return err(out.message);
    const everyone = await db.people.where('userId').equals(ctx.user.id).toArray();
    const people = new Map(everyone.map((p) => [p.id, p]));
    const who = whoFor(stated, out.set.spec);
    let candidates: Candidate[] = ranked(out.set.result.rows, people).map((personId) => ({ personId }));
    // nobody fits exactly: the people nearest to it (a related field, used to work there), said as that
    let near = false;
    if (!candidates.length) {
      const ladder = await climbLadder(ctx.user, out.set, { now: ctx.now, signal: ctx.signal }).catch(
        () => undefined,
      );
      candidates = (ladder?.rungs ?? [])
        .filter((r) => r.tier === 'related' || r.tier === 'former')
        .flatMap((r) => r.rows.map((x) => ({ personId: x.personId, tier: r.label })));
      near = candidates.length > 0;
    }
    if (!candidates.length) {
      const none = { drafts: [], skipped: [], nobody: true, who };
      return ok(
        'text',
        none,
        {
          ...none,
          nextStep: `Say in one line that nobody they know fits, and offer to find ${who} beyond their network (find_people). Draft nothing.`,
        },
        `Nobody in your network fits ${who} yet, so there is nobody to draft to.`,
      );
    }
    const known = candidates.filter((c) => (people.get(c.personId)?.strength ?? 0) >= KNOWN).length;
    const want = given.count ?? Math.max(FEWEST, Math.min(MOST, known));
    const drafted: { draft: OutboundMessage; reopened: boolean; note?: string; tier?: string }[] = [];
    const skipped: { person: PersonRef; why: string }[] = [];
    for (const c of candidates.slice(0, want + LOOK_PAST)) {
      if (drafted.length >= want) break;
      const person = people.get(c.personId);
      // hidden, or asked not to be contacted: never written to, and not worth a line
      if (!person || person.hiddenAt || person.doNotContact) continue;
      const one = await draftFor(ctx, person, {
        kind: given.kind as MessageKind | undefined,
        ...(channel ? { channel } : {}),
        writeNow: true,
      });
      if ('skipped' in one) skipped.push({ person: personRef(person), why: one.skipped });
      else drafted.push({ ...one, tier: c.tier });
    }
    const rows = await Promise.all(
      drafted.map(async ({ draft, reopened, note, tier }) => ({
        ...(await draftOut(ctx, draft)),
        reopened,
        ...(note ? { note } : {}),
        ...(tier ? { tier } : {}),
      })),
    );
    const said = skipped.slice(0, SKIPPED_SHOWN);
    const n = rows.length;
    // the channel the drafts are on, said once: the one asked for, or the one they all share
    const shared = channel ?? (rows.every((r) => r.channel === rows[0]?.channel) ? rows[0]?.channel : undefined);
    const label = shared ? `${CHANNEL_LABELS[shared]} ` : '';
    // a draft that could not go on the channel asked for says so by name; a connection note says so on the draft
    const offChannel = rows.filter((r) => channel && r.channel !== channel && r.note);
    const line = [
      near ? `No ${who} in your network yet.` : '',
      n
        ? near
          ? `${n} ${label}${n === 1 ? 'draft' : 'drafts'} for the people closest to that.`
          : `${n} ${label}${n === 1 ? 'draft' : 'drafts'} for the ${who} you know${n > 1 ? ', closest first' : ''}.`
        : `No drafts: ${list(said.map((s) => `${s.person.name} (${s.why})`))}.`,
      ...offChannel.map((r) => `${r.person ?? 'One'} is ${r.note}.`),
    ]
      .filter(Boolean)
      .join(' ');
    const summary = [
      n
        ? `Drafted ${n === 1 ? `a ${label}message` : `${n} ${label}messages`} to ${list(
            rows.map(
              (r) =>
                `${r.person ?? 'someone'} (${MESSAGE_KIND_LABELS[r.kind].toLowerCase()}${r.note ? `, ${r.note}` : ''})`,
            ),
          )}.`
        : 'No drafts written.',
      said.length ? `Skipped ${list(said.map((s) => `${s.person.name} (${s.why})`))}.` : '',
      n ? 'Nothing is sent until the student presses Send.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const ui = { drafts: rows, skipped: said, open: true, line, who };
    return ok(
      'drafts',
      ui,
      {
        drafts: rows.map((r) => ({
          draftId: r.id,
          personId: r.personId,
          person: r.person,
          kind: r.kindLabel,
          channel: r.channelLabel,
          firstLine: r.firstLine,
          note: r.note,
          needsInput: r.needsInput,
        })),
        skipped: said,
        replyStyle: `The card shows every draft in full. Answer with this one line, or the same in your words, and nothing else: "${line}" No list of names, no word about searching.`,
      },
      summary,
      '/inbox',
    );
  },
  toModel: (data: unknown) => (data as { forModel: unknown }).forModel,
});

export const draftMatchingTools = [draftToMatching];
