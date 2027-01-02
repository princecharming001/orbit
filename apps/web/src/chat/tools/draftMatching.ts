/**
 * draft_to_matching: "draft LinkedIn messages to the bankers I know", "write emails to alumni at Stripe", "message the
 * 5 closest people in consulting". The student describes people instead of naming them, and wants the drafts.
 *
 * One call does all of it, so nothing in between is ever shown: the network search runs inside (no table of matches,
 * no "closest in your network" card), the best few are picked for the goal (people who fit, closest first), and each
 * gets a draft on the channel the student named, of the kind their history calls for (a first message, a follow-up to
 * a note that went unanswered, a reply to someone who wrote back). Someone written to in the last few days is left
 * out and named. The result is one drafts card, each draft in full with its own Send. Nothing is sent.
 *
 * When nobody fits, the drafts go to the people closest to it (a related field, used to work there, wherever they
 * live), said as that. The search itself never lets go of a city, and a criterion nobody was read against is never
 * taken as met: when only people past those are left, nothing is drafted, and the answer says who they are and asks.
 */
import type { MessageKind, OutboundMessage, Person } from '@orbit/core';
import { CHANNEL_LABELS, MESSAGE_KIND_LABELS } from '@orbit/core';
import type { QuerySpec, Row } from '@orbit/core/search';
import { allPeople } from '../../db/rows';
import { flagOn } from '../../engine/flags';
import { notAllRead, runNetworkSearch } from '../../engine/networkSearch';
import {
  climbLadder,
  exactlyOf,
  nearestToWrite,
  type Unread,
  unreadSaid,
  wantedOf,
  widerOf,
} from '../../engine/networkSearch/ladder';
import { withArticle } from '../../engine/networkSearch/nouns';
import { z } from '../../zod';
import { defineTool, err, ok, type PersonRef, personRef } from './_shared';
import { draftAskAnswered } from './draftAskGuard';
import { channelInput, draftFor, draftOut, storedChannel } from './drafts';
import {
  askedFor,
  type FlatSearch,
  resolveCompanyNames,
  specOfFlat,
  studentWordsInChat,
  widenedFor,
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

/** The kinds a batch can be asked for by name; anything else is picked per person from their history. */
const BATCH_KINDS = ['outreach', 'bump', 'nurture', 'thank_you'] as const satisfies readonly MessageKind[];

// short on purpose: this tool is loaded on every turn (the context budget), and search_network says the rest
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
      .describe('Only a number they said. Default: the best 3 to 5.'),
    kind: z
      .enum(BATCH_KINDS)
      .optional()
      .describe('Only when named ("follow-ups": bump). Default: per person.'),
    roles: strings('Jobs or fields as said ("bankers", "IB", "PMs").'),
    companies: strings('Companies as said.'),
    industries: strings('Industries as said ("fintech").'),
    schools: strings('Schools they named.'),
    places: strings('Places they named.'),
    alumOfMySchool: z.boolean().optional().describe('Only when they said alumni, classmates or my school.'),
    criteria: strings('At most 3 things no field can say.'),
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
  const named = (given.schools ?? []).filter((s) => s.trim());
  const alumni = named.length ? `alumni from ${named.join(' or ')}` : given.alumOfMySchool ? 'alumni' : '';
  if (!alumni) return `${noun}${where}`;
  return noun === 'people' ? `${alumni}${where}` : `${noun}${where} from your school`;
}

/** The people nobody fits, said only when the words cover the whole ask: "No bankers" is false when some were ruled out. */
function nobodyWords(given: Input, spec: QuerySpec, unread: Unread): { who: string; line: string } {
  const own = !!given.alumOfMySchool || !!given.schools?.some((s) => s.trim());
  const exact = exactlyOf(spec);
  const who = exact && own ? whoFor(given, spec) : (exact ?? wantedOf(spec));
  return {
    who,
    line: unread
      ? `${unreadSaid(unread).slice(0, -1)}, so I have not drafted anything.`
      : exact
        ? `No ${who} in your network yet, so there is nobody to draft to.`
        : 'Nobody you know clearly fits that, so there is nobody to draft to.',
  };
}

/** The people whose title has the job's words in it and may not be the job, and whom nobody has read. */
const onlyMentioned = (rows: readonly Row[]) =>
  new Set(
    rows
      .filter((r) => r.band !== 'no' && r.checks.some((c) => c.need === 'must' && c.mention))
      .map((r) => r.id),
  );

/**
 * People who fit, in the order to write to them: confirmed before likely, then the closest, alumni ahead on a tie.
 * Someone nobody has read against a must-have is only "likely" until then, and is never written to; nor is someone
 * whose title only mentions the job ("Helping every new CEO hire well" for CEOs).
 */
function ranked(rows: readonly Row[], people: Map<string, Person>): string[] {
  const fit = rows.filter(
    (r) =>
      (r.band === 'strong' || r.band === 'likely') &&
      !r.checks.some((c) => c.need === 'must' && (c.unread || c.mention)),
  );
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
    'Call this when the student asks for messages to people they describe instead of name ("draft LinkedIn messages to the bankers I know", "email alumni at Stripe", "message the 5 closest people in consulting"). One call is the whole answer: it searches their network, picks the best few (closest first) and writes each a draft on the channel named, of the kind their history calls for; who was written to days ago is skipped and named. Never search or list people first. Add no filter they did not say. Nothing is sent.',
  input,
  capabilities: ['draft_to_matching'],
  progress: 'Writing the drafts',
  async execute(given, ctx) {
    if (!(await flagOn('networkSearch')))
      return err(
        'Searching your network is switched off right now. Name the people and I can draft to each.',
      );
    // this turn's draft ask is answered here: a follow-up call (a draft for someone left out) may run after it
    if (ctx.caller === 'llm') draftAskAnswered(ctx);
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
    const everyone = await allPeople(ctx.user.id);
    const people = new Map(everyone.map((p) => [p.id, p]));
    const who = whoFor(stated, out.set.spec);
    const fit = ranked(out.set.result.rows, people);
    const mentioned = onlyMentioned(out.set.result.rows);
    let candidates: Candidate[] = fit.map((personId) => ({ personId }));
    // nobody fits exactly: the people nearest to it (a related field, used to work there), said as that
    let near = false;
    if (!candidates.length) {
      candidates = (await nearestToWrite(out.set).catch(() => [])).flatMap((r) =>
        r.rows
          .filter((x) => !mentioned.has(x.personId))
          .map((x) => ({ personId: x.personId, tier: r.label })),
      );
      near = candidates.length > 0;
    }
    // nobody found, and not because everyone was read: then "nobody" is not what is said
    // (a title nobody has read that may or may not be the job counts as not read)
    const unread = fit.length
      ? undefined
      : (notAllRead(out.set) ??
        (mentioned.size ? (out.set.judgeUnavailable || out.set.noJudge ? 'down' : 'some') : undefined));
    // what was widened to find them, said before the drafts
    const widened = near ? undefined : widenedFor(out.set, resolved.spec, ctx, fit.length);
    if (!candidates.length) {
      const ladder = await climbLadder(ctx.user, out.set, { now: ctx.now, signal: ctx.signal }).catch(
        () => undefined,
      );
      const wider = widerOf(ladder);
      const { who, line } = nobodyWords(stated, out.set.spec, unread);
      const say = unread
        ? `${unread === 'down' ? 'that this cannot be checked right now' : 'that not everyone could be checked for that yet'}, never that nobody fits`
        : 'that nobody they know fits';
      const none = { drafts: [], skipped: [], nobody: true, who, ...(wider ? { wider } : {}) };
      return ok(
        'text',
        none,
        {
          ...none,
          nextStep: wider
            ? `Say in one line ${say}${unread ? '' : ' what they asked'}, then ask one short question: write to the nearest people instead (${wider}), or find ${who} beyond their network (find_people). Draft nothing now. Only when they choose the nearest people, call draft_to_matching again with an ask that says so and without the part that does not fit.`
            : `Say in one line ${say}, and offer to find ${who} beyond their network (find_people). Draft nothing.`,
        },
        wider ? `${line} The closest: ${wider}.` : line,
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
        kind: given.kind,
        ...(channel ? { channel } : {}),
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
    const shared =
      channel ?? (rows.every((r) => r.channel === rows[0]?.channel) ? rows[0]?.channel : undefined);
    // "3 LinkedIn drafts", "3 email drafts": a name keeps its capital, a common word does not
    const label = shared ? `${shared === 'gmail' ? 'email' : CHANNEL_LABELS[shared]} ` : '';
    // a draft that could not go on the channel asked for says so by name; a connection note says so on the draft
    const offChannel = rows.filter((r) => channel && r.channel !== channel && r.note);
    const line = [
      near ? (unread ? unreadSaid(unread) : `No ${who} in your network yet.`) : widened,
      n
        ? near
          ? `${n} ${label}${n === 1 ? 'draft' : 'drafts'} for the people closest to that.`
          : `${n} ${label}${n === 1 ? 'draft' : 'drafts'}${widened ? '' : ` for the ${who} you know`}${n > 1 ? ', closest first' : ''}.`
        : `No drafts: ${list(said.map((s) => `${s.person.name} (${s.why})`))}.`,
      ...offChannel.map((r) => `${r.person ?? 'One'} is ${r.note}.`),
    ]
      .filter(Boolean)
      .join(' ');
    const summary = [
      widened,
      n
        ? `Drafted ${n === 1 ? withArticle(`${label}message`) : `${n} ${label}messages`} to ${list(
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
          why: r.why,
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
