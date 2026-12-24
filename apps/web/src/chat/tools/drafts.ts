/** Drafts: create, edit, redraft, discard, send (through the same approval as the editor), undo, confirm. */
import type { MessageKind, OutboundMessage, Person } from '@orbit/core';
import {
  afterAcceptState,
  CHANNEL_LABELS,
  MESSAGE_KIND_LABELS,
  PACING_ENABLED,
  relTime,
  WHY_THEM_GAP,
} from '@orbit/core';
import { runApproval } from '../../components/approve';
import { db } from '../../db/schema';
import { type DraftInputs, regenerateDraft } from '../../engine/brief';
import { chatWords, keepFullForAfterAccept } from '../../engine/connectionNote';
import { settledDraft } from '../../engine/draftLater';
import {
  chatHeld,
  composeDraft,
  discardDraft,
  liveChatOf,
  moveDraftToChannel,
  nextMessageKind,
  requestIntro,
  resetDraftToSuggested,
  restoreDraft,
  setDraftText,
  thankedOn,
  theyHaveWritten,
} from '../../engine/drafts';
import { saysAttached } from '../../engine/files';
import { linkedInSendWay } from '../../engine/linkedinLive';
import { linkedinReachFor } from '../../engine/linkedinReach';
import { requestTrouble } from '../../engine/linkedinSendWords';
import { ASK_SEND_TIME } from '../../engine/pickTime';
import { cancelSend, isScheduled } from '../../engine/queue';
import {
  canPlanSend,
  LINKEDIN_WAITS,
  planSchedule,
  type SchedulePlanItem,
  scheduleSends,
} from '../../engine/scheduledSends';
import {
  approveAndSend,
  checkSendAllowed,
  confirmHandoff,
  draftEnvelope,
  emailSendsFromOrbit,
  googleSendActive,
  handoffLink,
  type PersonSnapshot,
  restorePerson,
  revertHandoff,
  reviewDraft,
  serverEmailId,
  snapshotPerson,
  undoQueued,
} from '../../engine/send';
import { newestCardsBrief, waitingFrom } from '../../engine/waiting';
import { orbitRunsWarmUp } from '../../engine/warmupAuto';
import { startWarmUpOneClick } from '../../engine/warmupOneClick';
import { isServerUser } from '../../integrations/orbitApi';
import { z } from '../../zod';
import type { ToolContext } from '../types';
import {
  type AnyTool,
  autoOpen,
  defineTool,
  draftRef,
  firstLine,
  fmtDay,
  fmtWhen,
  ok,
  personRef,
  requireDraft,
  requirePerson,
  sendsByDay,
  toModel,
  wrapped,
} from './_shared';
import { draftAskRedirect } from './draftAskGuard';

export const KINDS = Object.keys(MESSAGE_KIND_LABELS) as [MessageKind, ...MessageKind[]];

const inputsSchema = {
  connection: z
    .string()
    .optional()
    .describe(
      'The "why them" line: one thing only true of the recipient (how the student found them, what they share, what of theirs they read).',
    ),
  update: z.string().optional().describe('One real update since the last conversation (check-in).'),
  news: z.string().optional().describe('What the student is congratulating them on.'),
  target: z
    .string()
    .optional()
    .describe('Who the student wants an intro to: "Lucas Fischer, Engineering Manager at Ramp".'),
  answer: z.string().optional().describe("The student's answer to a question in the thread (reply)."),
  role: z.string().optional().describe('The role and company for a referral ask: "PM Intern at Notion".'),
  takeaway: z.string().optional().describe('One thing they said that stuck with the student (thank-you).'),
  posting: z.string().optional().describe('The link to the posting, for a referral ask.'),
  mutual: z.string().optional().describe('The name of the mutual tie a connection line mentions.'),
};

function pickInputs(input: Record<string, unknown>): DraftInputs {
  const out: DraftInputs = {};
  for (const k of Object.keys(inputsSchema) as (keyof DraftInputs)[]) {
    const v = input[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return out;
}

/** The channel the student named ("LinkedIn messages", "emails"): every drafting tool takes it and keeps to it. */
export const channelInput = z
  .enum(['linkedin', 'email'])
  .optional()
  .describe('The channel they named ("LinkedIn message", "DM": linkedin). Leave out when none.');
export type AskedChannel = 'linkedin' | 'email';

/** The asked channel as a draft stores it. */
export const storedChannel = (c: AskedChannel | undefined): 'gmail' | 'linkedin' | undefined =>
  c === 'email' ? 'gmail' : c;

/** Why someone cannot be written to on a channel, in a few words; undefined when they can. */
export function unreachableOn(
  person: Pick<Person, 'primaryEmail' | 'linkedinUrl' | 'linkedinSlug'>,
  channel: 'gmail' | 'linkedin',
): string | undefined {
  if (channel === 'gmail') return person.primaryEmail ? undefined : 'no email on file';
  return person.linkedinUrl || person.linkedinSlug ? undefined : 'no LinkedIn profile on file';
}

/**
 * The draft on the channel the student asked for. One already started elsewhere moves there when it is still Orbit's
 * own text; one the student edited, or one whose thread is by email, stays, and `note` says so in a few words. A
 * LinkedIn message to someone who is not a connection yet goes as a connection note, which `note` says too: the
 * channel is never switched without a word.
 */
export async function onAskedChannel(
  ctx: Pick<ToolContext, 'user'>,
  person: Person,
  draft: OutboundMessage,
  asked: 'gmail' | 'linkedin' | undefined,
): Promise<{ draft: OutboundMessage; note?: string }> {
  let d = draft;
  if (asked && d.channel !== asked) d = (await moveDraftToChannel(ctx.user, d.id, asked)) ?? d;
  if (asked && d.channel !== asked)
    return {
      draft: d,
      note: `${CHANNEL_LABELS[d.channel].toLowerCase()}, not ${CHANNEL_LABELS[asked]}: ${
        d.bodyFinal ? 'a draft you edited was already started there' : 'the thread with them is there'
      }`,
    };
  if (d.channel === 'linkedin') {
    // the one LinkedIn rule (core linkedin/reach.ts): a message to someone the student can write to, a note with
    // a request to anyone else, and never a second request while one is waiting
    const reach = await linkedinReachFor(person);
    if (reach.move === 'wait')
      return {
        draft: d,
        note: 'your connection request to them is still waiting, so this is kept for when they accept; no second request goes',
      };
    if (!reach.messageable) return { draft: d, note: 'a connection note, you are not connected yet' };
  }
  return { draft: d };
}

/**
 * A "first message" asked of someone the student is already in touch with (a call booked, an answer waiting, a
 * meeting held) is written as what the chat calls for: never a cold intro to someone who has already replied.
 */
async function fitKind(
  ctx: Pick<ToolContext, 'user' | 'now'>,
  personId: string,
  asked: MessageKind,
): Promise<MessageKind> {
  if (asked !== 'outreach') return asked;
  // a first message already started for them is the one to reopen: turning its kind into a check-in would write a
  // second draft next to it (one pending draft per person)
  if ((await startedFor(ctx, personId)).some((d) => d.kind === asked)) return asked;
  const next = await nextMessageKind(ctx.user, personId, ctx.now);
  return 'wait' in next ? asked : next.kind;
}

/** The messages already started for this person and not sent, newest first. */
async function startedFor(ctx: Pick<ToolContext, 'user'>, personId: string): Promise<OutboundMessage[]> {
  const mine = (await db.outbound.where('userId').equals(ctx.user.id).toArray()).filter(
    (o) => o.personId === personId && o.status === 'draft',
  );
  return mine.sort((a, b) => (b.draftedAt ?? b.createdAt).localeCompare(a.draftedAt ?? a.createdAt));
}

/** Kinds that mean "the next message to them": the chat says which one is true, so the word alone does not pick. */
const NEXT_KINDS: ReadonlySet<MessageKind> = new Set(['schedule', 'reply', 'bump', 'nurture']);

export type KindPick =
  | { kind: MessageKind; note?: string }
  /** a time is already booked: nothing to propose */
  | { booked: string }
  | { wait: { since: string; until?: string; reason?: 'away' | 'too_soon' } };

/**
 * The kind to write, from the person's real stage and not from the word the student used (V-2). A note that proposes
 * times or answers is only true to someone who wrote back ("Thanks for getting back to me" to someone who did not is
 * false), a thank-you is what follows a chat that took place, and a message already started for them is opened, never
 * a second of another kind next to it (CA-13). A kind the student named outright (a thank-you, a referral ask) is
 * theirs.
 */
export async function pickKind(
  ctx: Pick<ToolContext, 'user' | 'now'>,
  person: Pick<Person, 'id' | 'firstName'>,
  asked: MessageKind | undefined,
): Promise<KindPick> {
  const pending = await startedFor(ctx, person.id);
  const byStage = async (note?: string): Promise<KindPick> => {
    const next = await nextMessageKind(ctx.user, person.id, ctx.now);
    return 'wait' in next ? { wait: next.wait } : { kind: next.kind, ...(note ? { note } : {}) };
  };
  // nothing named, or the generic first message: what is started, else what the chat calls for
  if (!asked || asked === 'outreach') {
    if (pending[0]) return { kind: pending[0].kind };
    return asked ? { kind: asked } : byStage();
  }
  if (!NEXT_KINDS.has(asked)) return { kind: asked };
  if (pending.some((d) => d.kind === asked)) return { kind: asked };
  const chat = await liveChatOf(person.id);
  const instead = (note: string): Promise<KindPick> | KindPick =>
    pending[0] ? { kind: pending[0].kind, note } : byStage(note);
  if (asked === 'schedule' || asked === 'reply') {
    const held = await chatHeld(chat, ctx.now);
    // a time is on the calendar: there is nothing to propose
    if (asked === 'schedule' && chat?.stage === 'scheduled' && !held) {
      const own = chat.scheduledEventId ? await db.events.get(chat.scheduledEventId) : undefined;
      const ev =
        own ??
        (await db.events.where('chatId').equals(chat.id).toArray()).sort((a, b) =>
          b.startAt.localeCompare(a.startAt),
        )[0];
      if (ev && ev.status !== 'cancelled') return { booked: ev.startAt };
    }
    // the chat took place: the thank-you comes first, and no time is ever "already passed"
    if (held || (asked === 'schedule' && chat?.stage === 'completed' && !(await thankedOn(person.id))))
      return instead(`You already talked with ${person.firstName}.`);
    // they have not written back: a time or a reply is not true yet
    if (!(await theyHaveWritten(person.id))) return instead(`${person.firstName} has not replied yet.`);
  }
  if (asked === 'bump') {
    // they answered since the student's note: a follow-up in case it got buried is not true
    const next = await nextMessageKind(ctx.user, person.id, ctx.now);
    if (!('wait' in next) && ['reply', 'schedule', 'thank_you'].includes(next.kind))
      return instead(`${person.firstName} has already written back.`);
  }
  // another message is already started for them: open it, never a second one of another kind
  return pending[0] ? { kind: pending[0].kind } : { kind: asked };
}

/** The day the student already thanked them ("Oct 3"); undefined when no thank-you went since the meeting. */
async function thankedDay(ctx: Pick<ToolContext, 'user'>, personId: string): Promise<string | undefined> {
  const at = await thankedOn(personId);
  if (!at) return undefined;
  return new Date(at).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: ctx.user.timezone || undefined,
  });
}

/** What the draft says about a file: attached, or promised and not there (it cannot go until it is). */
export function fileNote(
  d: Pick<OutboundMessage, 'attachments' | 'channel' | 'bodyDraft' | 'bodyFinal'>,
): string {
  if (d.channel !== 'gmail' || !saysAttached(d.bodyFinal ?? d.bodyDraft)) return '';
  return d.attachments?.length
    ? ` Attached: ${d.attachments.map((a) => a.name).join(', ')}.`
    : ' It says a file is attached and none is. Attach it before sending.';
}

const FILE_MISSING =
  'The message says a file is attached and none is. Open the draft, attach it, then send it.';

/**
 * An email that says a file is attached, sent from Orbit with nothing attached: it would go out saying something
 * untrue. Pasting the text into Gmail (the student attaches it there) and the mail-app hand-off are the student's own.
 */
async function promisesMissingFile(
  ctx: Pick<ToolContext, 'user'>,
  draft: OutboundMessage,
  body: string,
  via: 'copy' | 'handoff' | undefined,
): Promise<boolean> {
  if (via || draft.channel !== 'gmail' || draft.attachments?.length || !saysAttached(body)) return false;
  return emailSendsFromOrbit(ctx.user, draft);
}

/** One person's draft, or the few words on why there is none. */
export type DraftedOne = { draft: OutboundMessage; reopened: boolean; note?: string } | { skipped: string };

/**
 * One draft for one person, the way a batch writes it: the kind from where the chat stands unless one is given (a
 * first message to someone never written to, a follow-up to an unanswered note, a reply to someone who answered), on
 * the channel asked for. Nobody hidden, nobody who asked not to be contacted, and nobody written to in the last few
 * days: those are named with the reason instead.
 */
export async function draftFor(
  ctx: ToolContext,
  person: Person,
  opts: {
    kind?: MessageKind;
    channel?: 'gmail' | 'linkedin';
    /** the student asked for the drafts themselves: a cold LinkedIn contact gets the message, not the warm-up choice */
    writeNow?: boolean;
    /** the student wants a second thank-you after being told one went already */
    again?: boolean;
  } = {},
): Promise<DraftedOne> {
  if (person.hiddenAt) return { skipped: 'hidden' };
  if (person.doNotContact) return { skipped: 'asked not to be contacted' };
  const cannot = opts.channel ? unreachableOn(person, opts.channel) : undefined;
  if (cannot) return { skipped: cannot };
  // the kind follows the person's real stage; what is already started for them is reopened (V-2)
  const picked = await pickKind(ctx, person, opts.kind);
  if ('booked' in picked)
    return { skipped: `a chat is already booked for ${fmtDay(picked.booked, ctx) ?? 'a day soon'}` };
  if ('wait' in picked) {
    const until = picked.wait.until ? fmtDay(picked.wait.until, ctx) : undefined;
    return {
      skipped: until
        ? `you wrote ${relTime(picked.wait.since, ctx.now)}, a message fits from ${until}`
        : `you wrote ${relTime(picked.wait.since, ctx.now)}`,
    };
  }
  const kind = await fitKind(ctx, person.id, picked.kind);
  if (kind === 'thank_you' && !opts.again) {
    const day = await thankedDay(ctx, person.id);
    if (day) return { skipped: `you already thanked them on ${day}` };
  }
  const r = await composeDraft(ctx.user, person.id, kind, {
    ...(opts.channel ? { channel: opts.channel } : {}),
    ...(opts.writeNow ? { confirmed: true, skipWarmUp: true } : {}),
  });
  if (r.kind === 'warmup_choice') return { skipped: 'LinkedIn only: warm up first, or write now?' };
  if (r.kind === 'warmup_started') return { skipped: 'warm-up started' };
  if (r.kind === 'no_way_to_reach') return { skipped: 'no email or LinkedIn on file' };
  if (r.kind !== 'draft') return { skipped: 'not found' };
  const on = await onAskedChannel(ctx, person, await settledDraft(r.draft), opts.channel);
  return { draft: on.draft, reopened: r.reopened, ...(on.note ? { note: on.note } : {}) };
}

export async function draftOut(ctx: ToolContext, d: OutboundMessage) {
  const person = await db.people.get(d.personId);
  const body = d.bodyFinal ?? d.bodyDraft;
  return {
    ...draftRef(d, person ?? undefined),
    body,
    to: d.toEmail,
    needsInput: d.needsInput,
    holdUntil: fmtDay(d.holdUntil, ctx),
    generatedBy: d.generatedBy,
  };
}

export const createDraft = defineTool({
  name: 'create_draft',
  kind: 'write',
  description:
    'Call this when the student asks to write to someone, draft a message, follow up, send a thank-you, ask for a referral or an intro, or start a first message. Leave kind out and Orbit picks it from where the chat stands (and says when a message should wait). A draft already started for that kind is reopened, never duplicated. For a cold LinkedIn-only stranger the answer is a warm-up choice; only its button starts one. To write now, call again with warmUp skip. For an intro request give targetPersonId (the person to be introduced to) and the connector as personId. Pass the channel they named. Pass the lines only the student can supply (connection, update, role, target) when they gave them. When the result says the draft still needs a line, ask the student for it and call redraft_with_inputs. Nothing is sent: that is send_draft.',
  input: z.object({
    personId: z
      .string()
      .describe(
        'The recipient (from search_people). For an intro request, the person who would make the introduction.',
      ),
    kind: z
      .enum(KINDS)
      .optional()
      .describe('The kind of message; leave out to let Orbit pick from the chat stage.'),
    targetPersonId: z
      .string()
      .optional()
      .describe('For intro_request: the person the student wants to be introduced to.'),
    warmUp: z
      .enum(['start', 'skip'])
      .optional()
      .describe(
        'Cold LinkedIn-only contact: skip writes the first message now; start only shows the choice again.',
      ),
    channel: channelInput,
    again: z.boolean().optional().describe('Only when the student asks for a second thank-you.'),
    ...inputsSchema,
  }),
  capabilities: [
    'person_write_to',
    'person_compose',
    'person_compose_kind_switch',
    'draft_start_message',
    'card_new_outreach_write',
    'map_write_directly',
    'discover_start',
    'map_ask_intro',
    'draft_map_ask_intro',
    'card_start_warmup',
    'today_write_to_added_person',
  ],
  progress: 'Writing the draft',
  async execute(input, ctx) {
    // "draft messages to the bankers I know" is draft_to_matching's: never one draft to someone the model picked
    const elsewhere = draftAskRedirect(ctx);
    if (elsewhere) return elsewhere;
    const person = await requirePerson(ctx, input.personId);
    if (person.hiddenAt)
      throw new Error(`${person.displayName} is hidden. Show them again before writing to them.`);
    const inputs = pickInputs(input);
    const channel = storedChannel(input.channel);
    const cannot = channel ? unreachableOn(person, channel) : undefined;
    if (cannot)
      throw new Error(
        `${person.firstName} has ${cannot}, so this cannot go as ${channel === 'gmail' ? 'an email' : 'a LinkedIn message'}. Say the other channel, or add it on their page.`,
      );
    if (input.kind === 'intro_request' && input.targetPersonId) {
      const target = await requirePerson(ctx, input.targetPersonId);
      const r = await requestIntro(ctx.user, person.id, target.id, { now: ctx.now });
      if (!r?.draft) throw new Error(`Orbit could not draft an intro request to ${person.firstName}.`);
      const out = {
        // the chat speaks of these words, so it waits for the ones that stay
        ...(await draftOut(ctx, await settledDraft(r.draft))),
        cardId: r.suggestion.id,
        reopened: r.existed,
        target: personRef(target),
      };
      return autoOpen(
        ok(
          'draft',
          out,
          out,
          `${r.existed ? 'You already asked' : 'Drafted an intro request to'} ${person.firstName} for an introduction to ${target.displayName}. Read it, then send it when you are happy.`,
          `/inbox?draft=${r.draft.id}`,
        ),
      );
    }
    // the kind follows the person's real stage; a message already started is the one to reopen (V-2, CA-13)
    const picked = await pickKind(ctx, person, input.kind);
    if ('booked' in picked) {
      const when = fmtDay(picked.booked, ctx) ?? 'a day soon';
      const out = { booked: picked.booked, person: personRef(person) };
      return ok(
        'text',
        out,
        out,
        `You already have a chat with ${person.firstName} on ${when}. Nothing to schedule.`,
        `/people/${person.id}`,
      );
    }
    if ('wait' in picked) {
      const until = picked.wait.until ? fmtDay(picked.wait.until, ctx) : undefined;
      const text =
        picked.wait.reason === 'away' && until
          ? `${person.firstName} is away. A follow-up fits from ${until}, once they have had a couple of days back, and Orbit will suggest it then.`
          : picked.wait.reason === 'too_soon' && until
            ? `${person.firstName} has not replied yet. You wrote ${relTime(picked.wait.since, ctx.now)}. A follow-up fits from ${until}, and Orbit will suggest it then.`
            : `You wrote to ${person.firstName} ${relTime(picked.wait.since, ctx.now)}. A check-in fits in a few weeks, and Orbit will suggest one.`;
      const out = { wait: { ...picked.wait, until }, person: personRef(person) };
      return ok('text', out, out, `${text} Pass a kind to write anyway.`, `/people/${person.id}`);
    }
    let kind: MessageKind = picked.kind;
    const askedKind: MessageKind = kind;
    kind = await fitKind(ctx, person.id, kind);
    if (kind === 'thank_you' && !input.again) {
      const day = await thankedDay(ctx, person.id);
      if (day) {
        const text = `You already thanked ${person.firstName} on ${day}. Orbit did not write a second one.`;
        const out = { alreadyThanked: day, person: personRef(person) };
        return ok('text', out, out, text, `/people/${person.id}`);
      }
    }
    // Starting a warm-up opens a card on the pipeline (Warming up) and two days of steps. That is the student's own
    // choice: the Warm up first button on the choice card, or their exact words read by the router. A model's turn
    // never starts one: its "start" gets the choice back, with the buttons, and nothing begins
    const byStudent = !!ctx.tapped || ctx.caller !== 'llm';
    // Orbit can run the warm-up itself (an Orbit account with LinkedIn connected): the student asked to start it (the
    // Warm up first button, or their own words), so it starts in one press and Orbit runs all of it: the profile
    // view and the like, then the connection request with the note and follow-up written at the press (the student
    // can change them until the request goes). No comment is posted.
    if (
      kind === 'outreach' &&
      input.warmUp === 'start' &&
      byStudent &&
      (await orbitRunsWarmUp(ctx.user, person.id))
    ) {
      const r = await startWarmUpOneClick(ctx.user, person.id, 'manual', ctx.now);
      if (r.kind === 'refused') {
        const out = { warmUpStarted: false, person: personRef(person) };
        return ok('text', out, out, `${r.notice.text} Nothing has started.`, `/people/${person.id}`);
      }
      const out = {
        warmUpStarted: true,
        ...(r.chat ? { chatId: r.chat.id } : {}),
        person: personRef(person),
        byOrbit: r.kind === 'started',
      };
      return ok(
        'text',
        out,
        out,
        r.kind === 'started'
          ? `${r.notice.text} Orbit runs it and sends the connection request itself, with the note and the follow-up on the plan. The student can edit both, send the request sooner, or stop it, on the person's pipeline card. Nothing more is needed from them.`
          : r.notice.text,
        `/people/${person.id}`,
      );
    }
    const asked = input.warmUp === 'start' && !byStudent ? undefined : input.warmUp;
    const r = await composeDraft(ctx.user, person.id, kind, {
      confirmed: !!asked,
      skipWarmUp: asked === 'skip',
      ...(channel ? { channel } : {}),
    });
    if (r.kind === 'no_person') throw new Error('Orbit has no such person.');
    if (r.kind === 'no_way_to_reach') {
      // not a failure: the card asks the student for one (a field and Add), and writing carries on once it is saved
      const out = { choice: 'reach' as const, person: personRef(person) };
      return ok(
        'text',
        out,
        {
          needsWayToReach: true,
          person: personRef(person),
          note: `${person.firstName} has no email or LinkedIn link, so no draft was saved. The card asks the student for one; wait for their answer.`,
        },
        `What is ${person.firstName}'s email or LinkedIn link? You can skip this.`,
        `/people/${person.id}`,
      );
    }
    if (r.kind === 'warmup_choice') {
      const out = { choice: 'warmup' as const, person: personRef(person) };
      return ok(
        'text',
        out,
        out,
        input.warmUp === 'start'
          ? `Nothing has started. A warm-up puts ${person.firstName} on the pipeline under Warming up, so the student starts it themselves: the card has two buttons, Warm up first and Write now. Tell them to press one.`
          : `You only have ${person.firstName} on LinkedIn and have not talked yet. Cold messages get far more replies when your name is already familiar, so Orbit suggests a short warm-up first (two days at most on LinkedIn, ending with the connection request). The card has two buttons, Warm up first and Write now: ask the student which, and let them press it. If they say to write now, call again with warmUp skip. You cannot start the warm-up for them.`,
        `/people/${person.id}`,
      );
    }
    if (r.kind === 'warmup_started') {
      const out = {
        warmUpStarted: true,
        chatId: r.chat.id,
        person: personRef(person),
        steps: r.chat.warmUp?.actions.map((a) => ({
          actionId: a.id,
          label: a.label,
          url: a.url,
          dueAt: fmtDay(a.dueAt, ctx),
        })),
      };
      return ok(
        'text',
        out,
        out,
        `Warm-up started for ${person.firstName}. The steps are theirs to do, two days at most: the first is in Drafts, and the last is the connection request.`,
        `/inbox?person=${person.id}`,
      );
    }
    // the channel they named holds: a draft started elsewhere moves, or the result says in a few words why not
    const on = await onAskedChannel(ctx, person, await settledDraft(r.draft), channel);
    let draft = on.draft;
    if (Object.keys(inputs).length && draft.status === 'draft') {
      const re = await regenerateDraft(ctx.user, draft.id, inputs, ctx.now);
      if (re) draft = re;
    }
    // the stage said otherwise than the words did ("schedule coffee" to someone who has not replied): said in plain words
    const swapped = picked.note
      ? `${picked.note} ${r.reopened ? 'This is the message already started' : `Here is a ${MESSAGE_KIND_LABELS[draft.kind].toLowerCase()} instead`}.`
      : undefined;
    const out = {
      ...(await draftOut(ctx, draft)),
      reopened: r.reopened,
      askedKind: kind,
      pickedByOrbit: !input.kind,
      ...(swapped ? { said: swapped } : {}),
    };
    const kindNote =
      draft.kind !== askedKind
        ? ` Orbit wrote a ${MESSAGE_KIND_LABELS[draft.kind].toLowerCase()} instead: that is what the thread calls for.`
        : '';
    const lines = (draft.needsInput ?? []).filter((n) => n !== 'resume');
    const needs =
      (lines.length ? ` It still needs a line only you can give: ${lines.join(', ')}.` : '') +
      fileNote(draft);
    const how = on.note ? ` It is ${on.note}.` : '';
    return autoOpen(
      ok(
        'draft',
        out,
        out,
        `${r.reopened ? 'Reopened the' : /^[aeiou]/i.test(MESSAGE_KIND_LABELS[draft.kind]) ? 'Drafted an' : 'Drafted a'} ${MESSAGE_KIND_LABELS[draft.kind].toLowerCase()} to ${person.firstName} (${CHANNEL_LABELS[draft.channel]}).${kindNote}${how}${needs} Nothing is sent until approved.`,
        `/people/${person.id}`,
      ),
    );
  },
  toModel,
});

export const createDrafts = defineTool({
  name: 'create_drafts',
  kind: 'write',
  description:
    'Call this when the student asks to write to several people at once ("draft a message to each of them", "follow up with everyone who went quiet"), with their personIds (from search_people or a list just shown). Leave kind out and Orbit picks each message from where that chat stands. Pass the channel they named. Hidden people, people a message should wait for, and LinkedIn-only strangers who first need the warm-up choice are skipped and named; ask about those one at a time with create_draft. A draft already started is reopened, never duplicated. Nothing is sent: each one waits for send_draft.',
  input: z.object({
    personIds: z
      .array(z.string().min(1))
      .min(1)
      .max(10)
      .describe('The recipients (from search_people or a list), at most 10.'),
    kind: z
      .enum(KINDS)
      .optional()
      .describe('One kind for all of them; leave out to let Orbit pick per person from the chat stage.'),
    channel: channelInput,
  }),
  capabilities: ['draft_start_message', 'person_write_to'],
  progress: 'Writing the drafts',
  async execute(input, ctx) {
    const elsewhere = draftAskRedirect(ctx);
    if (elsewhere) return elsewhere;
    const drafted: { draft: OutboundMessage; reopened: boolean; note?: string }[] = [];
    const skipped: { person: ReturnType<typeof personRef>; why: string }[] = [];
    const channel = storedChannel(input.channel);
    for (const id of [...new Set(input.personIds)]) {
      const person = await requirePerson(ctx, id);
      const one = await draftFor(ctx, person, { kind: input.kind, ...(channel ? { channel } : {}) });
      if ('skipped' in one) skipped.push({ person: personRef(person), why: one.skipped });
      else drafted.push(one);
    }
    const rows = await Promise.all(
      drafted.map(async ({ draft, reopened, note }) => ({
        ...(await draftOut(ctx, draft)),
        reopened,
        ...(note ? { note } : {}),
      })),
    );
    const names = (xs: { person?: string }[]) => xs.map((x) => x.person ?? 'someone');
    const list = (xs: string[]) =>
      xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
    const summary = [
      rows.length
        ? `Drafted ${rows.length === 1 ? 'a message' : `${rows.length} messages`} to ${list(names(rows))}.`
        : 'No drafts written.',
      skipped.length ? `Skipped ${list(skipped.map((s) => `${s.person.name} (${s.why})`))}.` : '',
      rows.length ? 'Nothing is sent until approved.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const out = { drafts: rows, skipped };
    return ok('drafts', out, out, summary, '/inbox');
  },
  toModel,
});

export const updateDraftBody = defineTool({
  name: 'update_draft_body',
  kind: 'write',
  description:
    'Call this when the student asks to change a draft\'s wording or subject ("shorten it", "change the second sentence", "make the subject Quick question about Evercore"). Pass the full new body and/or the subject. A connection note: 200 characters at most. Only a draft that has not been sent can change.',
  input: z.object({
    draftId: z.string().describe('The draft id.'),
    body: z.string().optional().describe('The whole message text as it should now read.'),
    subject: z.string().optional().describe('The subject line (new emails only).'),
  }),
  capabilities: ['draft_edit_text', 'draft_close_keep'],
  progress: 'Saving your edits',
  async execute(input, ctx) {
    let draft = await requireDraft(ctx, input.draftId);
    // a send the student scheduled comes off the schedule to change it, and goes once they approve it again
    let heldFromBatch = false;
    if (!draft.sentAt && isScheduled(draft, ctx.now.getTime())) {
      if (!(await cancelSend(ctx.user, draft))) throw new Error('It could not be taken off the schedule.');
      draft = await requireDraft(ctx, draft.id);
      heldFromBatch = draft.status === 'draft';
    }
    if (draft.status !== 'draft')
      throw new Error('This message is no longer a draft, so its text cannot change.');
    if (input.body === undefined && input.subject === undefined)
      throw new Error('Give the new body or subject.');
    if (input.body !== undefined && !input.body.trim()) throw new Error('The message cannot be empty.');
    // a connection note the assistant wrote is at most 200 characters, always; the student's own words stay theirs
    const words =
      input.body === undefined
        ? undefined
        : await chatWords(input.body, draft, await db.people.get(draft.personId), {
            // the model's rewrite, or Orbit's own shortening without a key: anything but the student's hand on the card
            assistant: ctx.caller !== 'ui',
            said: ctx.said,
          });
    const fresh = await setDraftText(draft.id, { body: words?.body, subject: input.subject });
    if (!fresh) throw new Error('The draft could not be updated.');
    if (words?.fitted) await keepFullForAfterAccept(draft.personId, draft.id, words.full);
    const issues = await reviewDraft(ctx.user, fresh, fresh.bodyFinal ?? fresh.bodyDraft, fresh.subject);
    const out = {
      ...(await draftOut(ctx, fresh)),
      issues: issues.map((i) => ({ code: i.code, text: i.text, blocking: i.blocking })),
    };
    const blocking = issues.filter((i) => i.blocking);
    return ok(
      'draft',
      out,
      out,
      `Saved your edits.${words?.fitted ? ` It is a connection note, so it is trimmed to ${(fresh.bodyFinal ?? fresh.bodyDraft).length} characters (200 at most).` : ''}${heldFromBatch ? ' It is off the schedule until you approve it again.' : ''}${blocking.length ? ` Before sending, fix: ${blocking.map((i) => i.text).join(' ')}` : ''}`,
      `/inbox?draft=${fresh.id}`,
    );
  },
  toModel,
});

export const manageDraft = defineTool({
  name: 'manage_draft',
  kind: 'write',
  description:
    'Call this only when the student asks to reset a draft to Orbit\'s suggested text (dropping their edits), to restore a discarded draft, to bring a handed-off message back for editing ("the mail app did not open, let me edit it"), or to undo an "I sent it" that was wrong.',
  input: z.object({
    draftId: z.string().describe('The draft id.'),
    action: z
      .enum(['reset_to_suggested', 'restore', 'revert_handoff', 'undo_confirm_sent'])
      .describe(
        'reset_to_suggested: Orbit\'s text. restore: undiscard. revert_handoff: a draft again. undo_confirm_sent: take back "I sent it".',
      ),
  }),
  capabilities: [
    'draft_reset_to_suggested',
    'draft_undo_changes',
    'draft_revert_handoff',
    'draft_undo_confirm_sent',
  ],
  progress: 'Updating the draft',
  async execute(input, ctx) {
    const draft = await requireDraft(ctx, input.draftId);
    const person = await db.people.get(draft.personId);
    const name = person?.firstName ?? 'them';
    let summary: string;
    switch (input.action) {
      case 'reset_to_suggested':
        if (!(await resetDraftToSuggested(draft.id)))
          throw new Error('Only a draft that has not been sent can be reset.');
        summary = "Back to Orbit's text.";
        break;
      case 'restore':
        if (!(await restoreDraft(draft.id))) throw new Error('That draft is not discarded.');
        summary = 'The draft is back.';
        break;
      case 'revert_handoff':
        if (!(await revertHandoff(ctx.user, draft.id)))
          throw new Error('That message is not waiting for an I sent it.');
        summary = `The message to ${name} is a draft again; edit it and send it when ready.`;
        break;
      case 'undo_confirm_sent': {
        const rows = await db.chatActions
          .where('conversationId')
          .equals(ctx.conversationId)
          .filter(
            (a) =>
              a.toolName === 'confirm_handoff' &&
              a.status === 'done' &&
              (a.input as { draftId?: string })?.draftId === draft.id,
          )
          .toArray();
        const last = rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        const snap = (last?.envelope?.data as { ui?: { snapshot?: PersonSnapshot } } | undefined)?.ui
          ?.snapshot;
        if (!snap)
          throw new Error(
            'Orbit has no record of that I sent it in this conversation, so it cannot take it back here.',
          );
        await restorePerson(ctx.user.id, snap);
        summary = `Not sent after all. The message to ${name} is waiting again.`;
        break;
      }
    }
    const fresh = (await db.outbound.get(draft.id)) ?? draft;
    const out = await draftOut(ctx, fresh);
    return ok('draft', out, out, summary, `/inbox?draft=${fresh.id}`);
  },
  toModel,
});

export const redraftWithInputs = defineTool({
  name: 'redraft_with_inputs',
  kind: 'write',
  description:
    'Call this when the student supplies the line a draft was missing (the "why them" connection, an update, the role for a referral ask, the person for an intro, their answer, a takeaway) and wants the draft rewritten with it. If the student edited the draft and it still holds the [Why them: ...] gap, only the gap is filled and their words stay. The connection line is kept as a fact for later drafts.',
  input: z.object({
    draftId: z.string().describe('The draft id.'),
    ...inputsSchema,
  }),
  capabilities: ['draft_redraft_with_inputs'],
  progress: 'Redrafting with your line',
  async execute(input, ctx) {
    const draft = await requireDraft(ctx, input.draftId);
    if (draft.status !== 'draft') throw new Error('Only a draft that has not been sent can be redrafted.');
    const inputs = pickInputs(input);
    if (!Object.keys(inputs).length)
      throw new Error(
        'Give at least one line: connection, update, news, target, answer, role, takeaway, posting or mutual.',
      );
    const mine =
      draft.bodyFinal && inputs.connection && WHY_THEM_GAP.test(draft.bodyFinal)
        ? draft.bodyFinal
        : undefined;
    const done = await regenerateDraft(ctx.user, draft.id, inputs, ctx.now, { mine });
    if (!done) throw new Error('Orbit could not redraft this message. The text is unchanged.');
    const fresh = (await db.outbound.get(draft.id)) ?? done;
    const out = { ...(await draftOut(ctx, fresh)), keptYourWords: !!mine };
    return autoOpen(
      ok(
        'draft',
        out,
        out,
        `${mine ? 'Added your line to your message.' : 'Redrafted with your line.'}${fresh.needsInput?.length ? ` It still needs: ${fresh.needsInput.join(', ')}.` : ''}`,
        `/inbox?draft=${fresh.id}`,
      ),
    );
  },
  toModel,
});

export const discardDraftTool = defineTool({
  name: 'discard_draft',
  kind: 'risky',
  description:
    "Call this only when the student asks to discard, throw away or delete a draft they started or a card's draft. The draft is cancelled (manage_draft restore brings it back). Needs the student's approval.",
  input: z.object({
    draftId: z.string().describe('The draft id.'),
  }),
  capabilities: ['person_discard_draft', 'draft_discard_started'],
  progress: 'Discarding the draft',
  async summarizeIntent(input, ctx) {
    const d = await requireDraft(ctx, input.draftId);
    const p = await db.people.get(d.personId);
    return {
      text: `Discard the ${MESSAGE_KIND_LABELS[d.kind].toLowerCase()} to ${p?.displayName ?? 'them'}${d.bodyFinal ? ', including your edits' : ''}. It can be restored.`,
      blockedReason:
        d.status !== 'draft' ? 'Only a draft that has not been sent can be discarded.' : undefined,
    };
  },
  async execute(input, ctx) {
    const d = await requireDraft(ctx, input.draftId);
    if (!(await discardDraft(d.id))) throw new Error('Only a draft that has not been sent can be discarded.');
    const out = {
      ...(await draftOut(ctx, (await db.outbound.get(d.id)) ?? d)),
      undo: { tool: 'manage_draft', input: { draftId: d.id, action: 'restore' } },
    };
    return ok('draft', out, out, 'Draft discarded. Ask me to restore it if that was wrong.', '/inbox');
  },
  toModel,
});

/** The approval card's words: recipient, channel, how it goes out, subject and first line. */
async function sendIntent(
  ctx: ToolContext,
  draft: OutboundMessage,
  body: string,
  subject: string | undefined,
  copy: boolean,
  /** the student asked to paste it into LinkedIn themselves */
  paste = false,
) {
  const person = await requirePerson(ctx, draft.personId);
  const [env, direct, fromServer, linkedin] = await Promise.all([
    draftEnvelope(draft),
    googleSendActive(ctx.user.id),
    copy ? undefined : serverEmailId(ctx.user, draft),
    draft.channel === 'linkedin' && !paste ? linkedInSendWay(ctx.user, person, draft.id) : undefined,
  ]);
  const account = isServerUser(ctx.user.id);
  // an account's LinkedIn message Orbit cannot send itself right now: the reason, with nothing opened behind it
  const linkedinBlocked =
    account && linkedin && !linkedin.inApp
      ? (linkedin.text ?? 'Orbit cannot send this LinkedIn message itself right now.')
      : undefined;
  const how =
    draft.channel === 'gmail'
      ? copy
        ? 'copied for you to paste into Gmail, then marked sent when you press I sent it'
        : fromServer
          ? 'sent by Gmail from your account, and you can stop it until it goes'
          : direct
            ? 'sent by Gmail after a 10 second undo window'
            : `opened in your mail app addressed to ${draft.toEmail ?? person.firstName}, then marked sent when you press I sent it`
      : linkedin?.inApp
        ? account
          ? 'sent by Orbit from your own LinkedIn account as soon as you approve'
          : 'sent from your LinkedIn after a 10 second undo window'
        : 'copied and opened on LinkedIn, then marked sent when you press I sent it';
  const subj =
    draft.channel === 'gmail'
      ? env.threaded
        ? ` as a reply in your thread${env.subject ? ` "${env.subject}"` : ''}`
        : ` with the subject "${(subject ?? draft.subject ?? '').trim() || 'none yet'}"`
      : '';
  const text = `Send the ${MESSAGE_KIND_LABELS[draft.kind].toLowerCase()} to ${person.displayName}: ${how}${subj}. It starts: "${firstLine(body) ?? ''}"`;
  return { person, env, direct: direct || !!fromServer, text, linkedinBlocked };
}

export const sendDraft = defineTool({
  name: 'send_draft',
  kind: 'risky',
  description:
    'Call this only when the student says to send, approve or hand off a specific draft ("send the follow-up to Priya", "ok send it"), to retry a failed send, or asks for the text to paste into Gmail themselves (via copy). It never sends on its own: it returns a confirmation the student approves in the card, and the approved text is bound by the engine. Email goes through Gmail (10 second undo) or opens in the mail app; LinkedIn, when connected, goes from the student\'s own account on approval (never on its own); not connected, the send is blocked with the reason (via handoff if they ask to paste it); hand-offs wait for the student\'s "I sent it". A blocked send gives the engine\'s reason.',
  input: z.object({
    draftId: z.string().describe('The draft id.'),
    body: z
      .string()
      .optional()
      .describe(
        'The final text, when the student changed it in this conversation; default the draft as stored.',
      ),
    subject: z.string().optional().describe('The subject for a new email, when the student set one.'),
    via: z
      .enum(['copy', 'handoff'])
      .optional()
      .describe(
        'copy: do not open anything, just hand the text to the student to paste into Gmail. handoff: copy it and open LinkedIn, only when they ask to paste it.',
      ),
  }),
  capabilities: ['draft_approve_send', 'card_approve_send', 'draft_copy_text', 'draft_retry_failed'],
  progress: 'Preparing to send',
  async summarizeIntent(input, ctx) {
    const draft = await requireDraft(ctx, input.draftId);
    const body = ctx.edited?.body ?? input.body ?? draft.bodyFinal ?? draft.bodyDraft;
    const subject = ctx.edited?.subject ?? input.subject ?? draft.subject;
    const { text, linkedinBlocked, person } = await sendIntent(
      ctx,
      draft,
      body,
      subject,
      input.via === 'copy',
      input.via === 'handoff',
    );
    let blockedReason: string | undefined;
    if (!['draft', 'failed', 'cancelled'].includes(draft.status))
      blockedReason =
        draft.status === 'sent'
          ? 'This message was already sent.'
          : draft.status === 'handed_off'
            ? 'This message is waiting for you to confirm you sent it.'
            : 'This message is already being sent.';
    else if (!body.trim()) blockedReason = 'The message is empty.';
    else if (afterAcceptState(draft, person) === 'waiting' && input.via !== 'handoff')
      // kept for after a request: sent now it would be a second request
      blockedReason = `Your request to ${person.firstName || person.displayName} is still waiting. This message goes once they accept.`;
    else {
      const issues = await reviewDraft(ctx.user, draft, body, subject);
      const blocking = issues.find((i) => i.blocking);
      if (blocking) blockedReason = blocking.text;
      else {
        const allowed = await checkSendAllowed(
          ctx.user.id,
          draft.personId,
          draft.channel,
          draft.kind,
          ctx.now,
          { chatId: draft.chatId, excludeMessageId: draft.id },
        );
        if (!allowed.allowed) blockedReason = allowed.reason;
        else if (WHY_THEM_GAP.test(body))
          blockedReason = `The "Why them" line is still missing. Add it and redraft first.`;
        else if (await promisesMissingFile(ctx, draft, body, input.via)) blockedReason = FILE_MISSING;
        else if (linkedinBlocked) blockedReason = linkedinBlocked;
      }
    }
    return { text, blockedReason };
  },
  async execute(input, ctx) {
    const draft = await requireDraft(ctx, input.draftId);
    const person = await requirePerson(ctx, draft.personId);
    const body = ctx.edited?.body ?? input.body ?? draft.bodyFinal ?? draft.bodyDraft;
    const subject = ctx.edited?.subject ?? input.subject ?? draft.subject;
    if (WHY_THEM_GAP.test(body))
      throw new Error('The "Why them" line is still missing. Redraft with it first.');
    if (await promisesMissingFile(ctx, draft, body, input.via)) throw new Error(FILE_MISSING);
    const notes: string[] = [];
    let error: string | undefined;
    if (input.via === 'copy') {
      const r = await approveAndSend(ctx.user, draft.id, body, subject, ctx.now, { via: 'copy' });
      if (!r.ok) error = r.error;
    } else {
      // the same path as the editor: the engine re-validates, binds the approved text and queues or hands off
      error = await runApproval(
        ctx.user,
        draft,
        body,
        subject,
        {
          push: (t) => {
            notes.push(t.text);
            return notes.length;
          },
          dismiss: () => undefined,
        },
        person.firstName,
        input.via === 'handoff' ? 'handoff' : undefined,
      );
    }
    // a free account out of notes: the draft card offers the request with no note, the note kept for after
    if (error && requestTrouble(error) === 'note_limit')
      throw new Error(
        `${error} The draft card can send the request without a note and keep this message for when ${person.firstName ? `${person.firstName} accepts` : 'they accept'}.`,
      );
    if (error) throw new Error(error);
    const fresh = (await db.outbound.get(draft.id)) ?? draft;
    const link = fresh.status === 'handed_off' ? await handoffLink(ctx.user, fresh.id) : undefined;
    const out = {
      ...(await draftOut(ctx, fresh)),
      status: fresh.status,
      sendAt: fresh.sendAt,
      sendsAt: fmtWhen(fresh.sendAt, ctx),
      handoffVia: fresh.handoffVia,
      handoffUrl: link?.url,
      textToPaste: fresh.status === 'handed_off' ? body : undefined,
      subjectToPaste: fresh.status === 'handed_off' && fresh.channel === 'gmail' ? fresh.subject : undefined,
      notes,
      next:
        fresh.status === 'queued' || fresh.status === 'approved'
          ? { tool: 'undo_send', input: { draftId: fresh.id } }
          : fresh.status === 'handed_off'
            ? { tool: 'confirm_handoff', input: { draftId: fresh.id } }
            : undefined,
    };
    // The mailto summary already says it opened in the mail app, so drop the toast that only repeats that
    // (keep any other toast, e.g. the "browser blocked the tab" fallback).
    const extraNotes = notes.filter((n) => !/^opened in your mail app\.?$/i.test(n.trim())).join(' ');
    // approved on the server (plan 29 §B2.1): soon after the undo window, or at a time the student picked
    const soon = !!fresh.sendAt && Date.parse(fresh.sendAt) - ctx.now.getTime() <= 60_000;
    const summary =
      fresh.status === 'approved' && fresh.channel === 'linkedin'
        ? // LinkedIn was busy when the server tried: it tries once more within the minute
          `Sent to ${person.firstName}. LinkedIn was busy, so it lands there within a minute. Say stop to hold it.`
        : fresh.status === 'queued' || (fresh.status === 'approved' && soon)
          ? `Sent to ${person.firstName} through Gmail. Say undo in the next 10 seconds to stop it.`
          : fresh.status === 'approved'
            ? `Scheduled for ${fmtWhen(fresh.sendAt, ctx) ?? 'later'}. Say stop and Orbit holds it.`
            : // 'sending': the page's Send answers at once while LinkedIn's call finishes behind (a refusal is
              // told in a toast of its own)
              fresh.status === 'sent' || fresh.status === 'sending'
              ? `Sent to ${person.firstName}.`
              : fresh.status === 'handed_off'
                ? fresh.handoffVia === 'copy'
                  ? `The text is ready to paste into Gmail${fresh.subject ? ` with the subject "${fresh.subject}"` : ''}. Once it is sent, say so and Orbit logs it.`
                  : fresh.channel === 'gmail'
                    ? `Opened in the mail app addressed to ${person.firstName}. Once it is sent, say so and Orbit logs it.${extraNotes ? ` ${extraNotes}` : ''}`
                    : `${notes.join(' ') || 'Copied and opened on LinkedIn.'} Once it is sent, say so and Orbit logs it.`
                : `The message is ${fresh.status}.`;
    return ok('draft', out, out, summary, `/inbox?draft=${fresh.id}`);
  },
  toModel,
});

export const undoSend = defineTool({
  name: 'undo_send',
  kind: 'risky',
  description:
    'Call this only when the student asks to stop or undo a Gmail send that is still inside its 10 second window ("undo, don\'t send that"). The message becomes a draft again. Too late once it went out. Needs the student\'s approval.',
  input: z.object({
    draftId: z.string().describe('The queued message id.'),
  }),
  capabilities: ['draft_undo_queued'],
  progress: 'Stopping the send',
  async summarizeIntent(input, ctx) {
    const d = await requireDraft(ctx, input.draftId);
    const p = await db.people.get(d.personId);
    return {
      text: `Stop the email to ${p?.displayName ?? 'them'} before Gmail sends it. It goes back to a draft.`,
      blockedReason:
        d.status !== 'queued' && d.status !== 'approved'
          ? d.status === 'sent'
            ? 'Too late, it already went out.'
            : 'This message is not waiting to be sent.'
          : undefined,
    };
  },
  async execute(input, ctx) {
    const d = await requireDraft(ctx, input.draftId);
    const undone = await undoQueued(ctx.user, d.id);
    const fresh = (await db.outbound.get(d.id)) ?? d;
    const out = { ...(await draftOut(ctx, fresh)), undone };
    return ok(
      'draft',
      out,
      out,
      undone ? 'Not sent. The draft is back.' : 'Too late, it already went out.',
      `/inbox?draft=${d.id}`,
    );
  },
  toModel,
});

export const confirmHandoffTool = defineTool({
  name: 'confirm_handoff',
  kind: 'risky',
  description:
    'Call this only when the student says a message they opened in the mail app, copied for Gmail or pasted into LinkedIn really went out ("I sent it to Priya"). Orbit records it as sent: the touchpoint, the stage move, a booked time if it confirmed one, and the next cards. Needs the student\'s approval; manage_draft undo_confirm_sent takes it back.',
  input: z.object({
    draftId: z.string().describe('The handed-off message id.'),
  }),
  capabilities: ['draft_confirm_sent'],
  progress: 'Logging it as sent',
  async summarizeIntent(input, ctx) {
    const d = await requireDraft(ctx, input.draftId);
    const p = await db.people.get(d.personId);
    return {
      text: `Record the ${MESSAGE_KIND_LABELS[d.kind].toLowerCase()} to ${p?.displayName ?? 'them'} as sent. Orbit logs the message, moves the chat on and plans the follow-up.`,
      blockedReason: d.status !== 'handed_off' ? 'This message is not waiting for confirmation.' : undefined,
    };
  },
  async execute(input, ctx) {
    const d = await requireDraft(ctx, input.draftId);
    const person = await requirePerson(ctx, d.personId);
    const snapshot = await snapshotPerson(ctx.user.id, d.personId);
    const r = await confirmHandoff(ctx.user, d.id, ctx.now);
    if (!r.ok) throw new Error(r.error);
    const fresh = (await db.outbound.get(d.id)) ?? d;
    const chat = fresh.chatId ? await db.chats.get(fresh.chatId) : undefined;
    const base = await draftOut(ctx, fresh);
    const model = {
      ...base,
      scheduledAt: fmtWhen(r.scheduledAt, ctx),
      chatStage: chat?.stage,
      undo: { tool: 'manage_draft', input: { draftId: d.id, action: 'undo_confirm_sent' } },
    };
    const ui = { ...model, snapshot };
    const summary = r.scheduledAt
      ? `Logged as sent. Your chat with ${person.firstName} is booked for ${fmtWhen(r.scheduledAt, ctx)}, under Coming up in Drafts.`
      : `Logged as sent to ${person.firstName}.`;
    return { kind: 'draft' as const, data: { ui, forModel: model }, summary, href: `/people/${person.id}` };
  },
  toModel,
});

/** The drafts to schedule when the student names none: today's messages to send and the ones they started. */
async function readyDrafts(ctx: ToolContext): Promise<OutboundMessage[]> {
  const [suggestions, outbound, briefs, batches] = await Promise.all([
    db.suggestions.where('userId').equals(ctx.user.id).toArray(),
    db.outbound.where('userId').equals(ctx.user.id).toArray(),
    db.briefs.where('userId').equals(ctx.user.id).toArray(),
    db.batches.where('userId').equals(ctx.user.id).toArray(),
  ]);
  // the one definition of what is waiting (engine/waiting.ts): a Send to many batch is not scheduled from here
  const { cards, started } = waitingFrom({
    suggestions,
    outbound,
    latest: newestCardsBrief(briefs),
    batches,
    now: ctx.now,
  });
  const ids = new Set([
    ...cards.map((s) => s.outboundMessageId).filter((x): x is string => !!x),
    ...started.map((o) => o.id),
  ]);
  return outbound.filter((o) => ids.has(o.id) && o.status === 'draft');
}

const scheduleInput = z.object({
  draftIds: z
    .array(z.string())
    .max(50)
    .optional()
    .describe(
      'The drafts to send (ids from the drafts list). Leave out for every draft ready to send today.',
    ),
  perDay: z
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe(
      'At most this many a day, when the student says; default 6, and never above their daily limits.',
    ),
  startAt: z
    .string()
    .optional()
    .describe('ISO time to start from, when the student names one ("from tomorrow morning"); default now.'),
  times: z
    .array(
      z
        .object({
          draftId: z.string().describe('The draft.'),
          at: z.string().describe('ISO time the student asked for this one to go.'),
        })
        .strict(),
    )
    .max(50)
    .optional()
    .describe('Exact times the student asked for, one per draft ("send Daniel\'s at 9 tomorrow").'),
});

async function sendPlan(input: z.infer<typeof scheduleInput>, ctx: ToolContext) {
  const picked = input.draftIds?.length
    ? await Promise.all(input.draftIds.map((id) => requireDraft(ctx, id)))
    : await readyDrafts(ctx);
  const drafts = picked.filter((d) => ['draft', 'failed', 'cancelled'].includes(d.status));
  const able: OutboundMessage[] = [];
  const unable: OutboundMessage[] = [];
  for (const d of drafts) ((await canPlanSend(ctx.user, d)) ? able : unable).push(d);
  const at: Record<string, Date> = {};
  for (const t of input.times ?? []) {
    const when = new Date(t.at);
    if (!Number.isNaN(when.getTime()) && when > ctx.now) at[t.draftId] = when;
  }
  const start = input.startAt ? new Date(input.startAt) : undefined;
  const startOk = start && !Number.isNaN(start.getTime()) ? start : undefined;
  const names = new Map<string, string>();
  for (const d of drafts) names.set(d.personId, (await db.people.get(d.personId))?.displayName ?? 'them');
  // pacing off (PACING_ENABLED in core): only the time the student named, every email listed at it together; with no
  // time named there is nothing to plan, and the student is asked when
  if (!PACING_ENABLED) {
    const plan: SchedulePlanItem[] = able
      .map((d) => ({ id: d.id, personId: d.personId, at: at[d.id] ?? startOk }))
      .filter((p): p is SchedulePlanItem => !!p.at);
    return { plan, unable, names, noTime: plan.length < able.length };
  }
  const plan = await planSchedule(ctx.user, able, {
    perDay: input.perDay,
    start: startOk,
    at,
    now: ctx.now,
  });
  return { plan, unable, names, noTime: false };
}

export const scheduleSendsTool = defineTool({
  name: 'schedule_sends',
  kind: 'risky',
  description: PACING_ENABLED
    ? 'Call this when the student wants to schedule their email drafts over time instead of sending them one by one ("spread my emails over the week so they do not look like spam", "send Daniel\'s at 9 tomorrow"). Orbit plans a time for each: the recipient\'s Tuesday to Thursday morning (8:00 to 10:30 their time, never a holiday), a different 25 to 70 minute gap between sends, at most a few a day under their limits. Each one is checked again when its time comes and held back if they replied. Email only: a LinkedIn message goes on the student\'s own tap, or paced one at a time from Send to many (People, Select, Write to them). Needs Gmail with send permission and the student\'s approval of the plan.'
    : 'Call this when the student wants their email drafts sent at a time they name ("schedule my drafts for Tuesday 9am", "send Daniel\'s at 9 tomorrow"). Every email listed goes at that time, together: startAt for all of them, or times for one each. Orbit never picks a time itself and never spreads them out, so when the student names no time, ask them when instead of calling this. Each is checked again at its time and held back if they replied. Email only: a LinkedIn message goes on the student\'s own tap. Needs Gmail with send permission and the student\'s approval.',
  input: scheduleInput,
  capabilities: ['draft_schedule'],
  progress: 'Planning the sends',
  async summarizeIntent(input, ctx) {
    const { plan, unable, names, noTime } = await sendPlan(input, ctx);
    // asked to schedule with no time named: the student says when (Orbit never picks one)
    if (!PACING_ENABLED && noTime && !plan.length)
      return { text: ASK_SEND_TIME, blockedReason: ASK_SEND_TIME, nothingToDo: true };
    const linkedin = unable.filter((d) => d.channel === 'linkedin').length;
    const noGmail = unable.length - linkedin;
    const skipped = [
      linkedin
        ? `${linkedin} LinkedIn ${linkedin === 1 ? 'message stays' : 'messages stay'} for your own tap.`
        : '',
      noGmail ? `${noGmail} cannot be scheduled until Gmail can send.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    const n = plan.length;
    return {
      // one short sentence, then the sends by day: who and when, readable at a glance
      text: n
        ? PACING_ENABLED
          ? `Schedule ${n} ${n === 1 ? 'email' : 'emails'} for each person's morning, their time, spaced out. The times below are yours. Each is checked again before it goes, and held back if they replied.${skipped ? ` ${skipped}` : ''}`
          : `Schedule ${n} ${n === 1 ? 'email' : 'emails'} for the time you picked. Each is checked again before it goes, and held back if they replied.${skipped ? ` ${skipped}` : ''}`
        : `Nothing to schedule.${skipped ? ` ${skipped}` : ''}`,
      lines: n
        ? sendsByDay(
            plan.map((p) => ({ name: names.get(p.personId) ?? 'them', at: p.at })),
            ctx,
          )
        : undefined,
      approveLabel: n ? `Schedule ${n}` : undefined,
      blockedReason: n
        ? undefined
        : unable.length
          ? noGmail
            ? 'Scheduled emails go out through Gmail. Connect Google with permission to send, in Settings, Integrations.'
            : LINKEDIN_WAITS
          : 'There are no drafts ready to send.',
    };
  },
  async execute(input, ctx) {
    const { plan, unable, names } = await sendPlan(input, ctx);
    // pacing off: every time here is one the student named
    const results = await scheduleSends(ctx.user, plan, ctx.now, !PACING_ENABLED);
    const okOnes = results.filter((r) => r.ok);
    const failed = results.filter((r): r is Extract<typeof r, { ok: false }> => !r.ok);
    const items = results.map((r) => {
      const p = plan.find((x) => x.id === r.id)!;
      return {
        text: names.get(p.personId) ?? 'them',
        sub: r.ok ? fmtWhen(r.at, ctx) : r.error,
        chip: r.ok ? 'Scheduled' : 'Not scheduled',
        href: `/inbox?draft=${r.id}`,
      };
    });
    const model = {
      scheduled: results.map((r) => (r.ok ? { draftId: r.id, at: r.at } : { draftId: r.id, error: r.error })),
      cannotSendYet: unable.map((d) => d.id),
    };
    const summary = okOnes.length
      ? PACING_ENABLED
        ? `Scheduled ${okOnes.length} message${okOnes.length === 1 ? '' : 's'}: the first goes ${fmtWhen((okOnes[0] as { at: string }).at, ctx)}. They wait under Scheduled in Drafts, where you can cancel any of them. Orbit sends them while it is open in a tab; one it misses goes at the next free slot.${failed.length ? ` ${failed.length} could not be scheduled: ${failed[0]!.error}` : ''}`
        : `Scheduled ${okOnes.length} ${okOnes.length === 1 ? 'email' : 'emails'} for ${fmtWhen((okOnes[0] as { at: string }).at, ctx)}. They wait under Scheduled in Drafts, where you can change or cancel any of them.${failed.length ? ` ${failed.length} could not be scheduled: ${failed[0]!.error}` : ''}`
      : `Nothing was scheduled.${failed.length ? ` ${failed[0]!.error}` : ''}`;
    return ok('list', { title: 'Scheduled', items }, model, summary, '/inbox?tab=scheduled');
  },
  toModel,
});

export const draftTools: AnyTool[] = [
  createDraft,
  createDrafts,
  updateDraftBody,
  manageDraft,
  redraftWithInputs,
  discardDraftTool,
  sendDraft,
  undoSend,
  confirmHandoffTool,
  scheduleSendsTool,
];

export { wrapped };
