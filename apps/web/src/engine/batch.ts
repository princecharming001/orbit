/**
 * Send to many (plan 38 §B): many people, one review, one press. A batch keeps the people and the drafts written for
 * them; each draft is an ordinary draft, approved as written at its planned time, so every check a single message
 * gets (the words bound by hash, the day's limit, the wait after an unanswered message, a reply since) still holds.
 *
 * Who can go: someone Orbit can reach, who did not ask not to be contacted, and to whom a message fits now. Each
 * person's way is picked for them: LinkedIn when they have a profile there and Orbit can send from the student's
 * LinkedIn, else email when they have an address (the pick menu's Email puts the address first). Email is planned
 * across days; the LinkedIn messages go with the same press, paced one at a time a minute or two apart in the
 * student's daytime under LinkedIn's daily limits (engine/linkedinPace.ts), after a pop-up that says so. An address
 * Orbit built or guessed can go, marked as not confirmed; one a verifier refused steps aside like no address at all.
 * An account's drafts are written on the server (`/drafts/compose`, which also looks for a missing address) and held
 * there until their time, so they go with the tab closed; elsewhere they wait in this browser's outbox.
 */
import type { ChatStage, GoalKind, MessageKind, OutboundMessage, Person, User } from '@orbit/core';
import {
  afterAcceptState,
  CLOSED_STAGES,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  isColdPitch,
  newId,
  SEND_CAPS,
} from '@orbit/core';
import { outboundIn, sentAround } from '../db/reads';
import { type BatchGroup, type BatchOutreach, type BatchRow, db } from '../db/schema';
import { callDraftStream, STREAM_CUT } from '../integrations/draftStream';
import { isServerUser } from '../integrations/orbitApi';
import { addressUnconfirmed, UNCONFIRMED_NOTE } from './addressNote';
import { fillTemplate } from './batchText';
import {
  type BatchItem,
  type BatchPace,
  companyKey,
  planBatch,
  studentWeek,
  type TakenSend,
} from './batchTime';
import { composeDraft, discardDraft, nextMessageKind, setDraftText } from './drafts';
import { linkedInSendWay } from './linkedinLive';
import { blockForStatus } from './linkedinSendWords';
import { approveAndSend, googleSendActive, revertHandoff, roomToday } from './send';
import { isUuid } from './syncIds';
import { personZone } from './timezone';

export type { BatchRow };

/** Which way a batch tries first: LinkedIn (the default), or email (the pick menu's Email). */
export type BatchVia = 'linkedin' | 'email';

/** How long an outreach batch (`/email`, `/linkedin`) is kept: LinkedIn takes a few a day, so one lasts for days. */
export const OUTREACH_DAYS = 30;

/** The kinds of message Send to many writes: a first message, a follow-up to one nobody answered, a check-in. */
export const FIRST_KINDS: MessageKind[] = ['outreach', 'first_touch', 'warm_first_touch'];
const BATCH_KINDS: MessageKind[] = [...FIRST_KINDS, 'bump', 'nurture'];
/** A chat past "First message sent": the student and this person are already talking. */
const TALKING_STAGES: ChatStage[] = [
  'replied',
  'scheduling',
  'scheduled',
  'completed',
  'followed_up',
  'nurturing',
];
/** A message to them is already out of the draft stage: scheduled, approved, sending, or opened elsewhere. */
const ON_ITS_WAY = new Set(['approved', 'queued', 'sending', 'handed_off']);

type ClosedStage = 'declined' | 'no_response';

/** Where one person stands for a batch. */
export type RecipientState =
  /**
   * `channel: 'linkedin'`: the message goes on LinkedIn, paced with the others (or on the tap, when it is the only
   * one). Otherwise by email; `unconfirmed`: the address is one Orbit built or guessed and nothing has confirmed it
   */
  | { state: 'ready'; unconfirmed?: true; channel?: 'linkedin' }
  /**
   * no way to reach them: no address, and no LinkedIn Orbit can send on (`linkedInOff`: they have one, it is off).
   * `only`: the batch goes one way and never another, and this is the way missing
   */
  | { state: 'no_email'; linkedInOff?: true; only?: BatchVia }
  /** the only address Orbit has for them failed a check: a message to it would be held, not sent */
  | { state: 'bad_email' }
  | { state: 'do_not_contact' }
  | { state: 'hidden' }
  /** they only ever pitched the student something (core text/coldPitch.ts): never a pick for Send to many */
  | { state: 'cold_pitch' }
  /** a message does not fit yet (they were written to and have not answered) */
  | { state: 'wait'; until?: string }
  /** the chat is past the first message (they replied, a call is booked, they are staying in touch): never a cold note */
  | { state: 'talking' }
  /** the chat ended: they said no, or never answered the follow-ups */
  | { state: 'closed'; stage: ClosedStage }
  /** a draft of another kind (a thank-you, a reply) is waiting for them: it stays as it is */
  | { state: 'has_draft' }
  /** a message to them is already scheduled, or opened elsewhere and waiting for "I sent it" */
  | { state: 'in_flight' };

/** Whether Orbit knows who someone is on LinkedIn. */
export const onLinkedIn = (p: Pick<Person, 'linkedinSlug' | 'linkedinMemberId' | 'linkedinUrl'>): boolean =>
  !!(p.linkedinSlug || p.linkedinMemberId || p.linkedinUrl);

type Next = Awaited<ReturnType<typeof nextMessageKind>>;

/**
 * Whether a first message or a follow-up fits this chat. Someone the student is already talking with, or whose chat
 * ended, never gets a cold note from Send to many: the batch leaves them out and says why. Taking a card off the
 * pipeline says nothing about writing to them again (Anish, Dec 31 2026): only what happened before it counts, so
 * someone who had said no stays out and anyone else is free to write to.
 */
async function conversationState(
  next: Next,
): Promise<Extract<RecipientState, { state: 'talking' | 'closed' }> | undefined> {
  const stage = next.chat?.stage === 'archived' ? await endedBefore(next.chat.id) : next.chat?.stage;
  if (stage && TALKING_STAGES.includes(stage)) return { state: 'talking' };
  if (stage && CLOSED_STAGES.includes(stage)) return { state: 'closed', stage: stage as ClosedStage };
  // a reply, a scheduling note or a thank-you is for someone already in a conversation, whatever the chat says
  if ('kind' in next && !BATCH_KINDS.includes(next.kind)) return { state: 'talking' };
  return undefined;
}

/** How a chat that was then taken off the pipeline had ended, when it had. */
async function endedBefore(chatId: string): Promise<ClosedStage | undefined> {
  const off = (await db.stageEvents.where('chatId').equals(chatId).toArray())
    .filter((e) => e.status !== 'rejected' && e.toStage === 'archived')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.fromStage;
  return off === 'declined' || off === 'no_response' ? off : undefined;
}

/** A draft that would be reused for this next message: the same kind, or one of the first-message kinds. */
const sameWay = (draft: MessageKind, next: MessageKind): boolean =>
  draft === next || (FIRST_KINDS.includes(draft) && FIRST_KINDS.includes(next));

/**
 * `linkedIn`: Orbit can send LinkedIn messages from the student's own LinkedIn here (`linkedInBatchReady`). `via`: the
 * way to try first; email first still goes on LinkedIn for someone without a working address. `ownDraftIds`: the
 * drafts the batch itself holds, which do not count as "already has a draft". `only`: the one way an outreach batch
 * goes (`outreach.channel`): someone it cannot reach that way is said to have no way, never moved to the other.
 */
export async function recipientState(
  user: Pick<User, 'timezone'>,
  person: Person,
  now = new Date(),
  opts: { linkedIn?: boolean; via?: BatchVia; ownDraftIds?: ReadonlySet<string>; only?: BatchVia } = {},
): Promise<RecipientState> {
  if (person.hiddenAt) return { state: 'hidden' };
  if (isColdPitch(person)) return { state: 'cold_pitch' };
  if (person.doNotContact) return { state: 'do_not_contact' };
  const next = await nextMessageKind(user, person.id, now);
  const conversation = await conversationState(next);
  if (conversation) return conversation;
  if ('wait' in next) return { state: 'wait', until: next.wait.until };
  const mine = (await db.outbound.where('personId').equals(person.id).toArray()).filter(
    (o) => !opts.ownDraftIds?.has(o.id),
  );
  if (mine.some((o) => ON_ITS_WAY.has(o.status))) return { state: 'in_flight' };
  if (mine.some((o) => o.status === 'draft' && !sameWay(o.kind, next.kind))) return { state: 'has_draft' };
  if (opts.only) {
    // a message is already waiting for them to accept a request sent some other way: not a second one
    if (mine.some((o) => afterAcceptState(o, person) !== undefined)) return { state: 'in_flight' };
    if (opts.only === 'linkedin') {
      if (!onLinkedIn(person)) return { state: 'no_email', only: 'linkedin' };
      return opts.linkedIn === false
        ? { state: 'no_email', linkedInOff: true, only: 'linkedin' }
        : { state: 'ready', channel: 'linkedin' };
    }
    if (!person.primaryEmail) return { state: 'no_email', only: 'email' };
  }
  const mailable = !!person.primaryEmail && person.emailConfidence !== 'invalid';
  if (opts.only !== 'email' && opts.linkedIn && onLinkedIn(person) && (opts.via !== 'email' || !mailable))
    return { state: 'ready', channel: 'linkedin' };
  if (!person.primaryEmail)
    return onLinkedIn(person) && opts.linkedIn === false
      ? { state: 'no_email', linkedInOff: true }
      : { state: 'no_email' };
  if (person.emailConfidence === 'invalid') return { state: 'bad_email' };
  return addressUnconfirmed(person) ? { state: 'ready', unconfirmed: true } : { state: 'ready' };
}

/**
 * Whether Orbit can send LinkedIn messages from the student's own LinkedIn here: an account's LinkedIn active on the
 * server, or LinkedIn connected live in this browser (the demo's sample one too).
 */
export async function linkedInBatchReady(user: Pick<User, 'id'>): Promise<boolean> {
  if (isServerUser(user.id)) {
    const sync = await import('./serverSync');
    const { status, asked } = await sync
      .freshLinkedinStatus()
      .catch(() => ({ status: undefined, asked: false }));
    return asked && !blockForStatus(status);
  }
  return (await linkedInSendWay(user)).inApp;
}

/** Why someone steps aside, in a few words; for someone ready, the note that their address is not confirmed. */
export function stateWords(s: RecipientState, firstName: string): string | undefined {
  switch (s.state) {
    case 'ready':
      return s.unconfirmed ? UNCONFIRMED_NOTE : undefined;
    case 'no_email':
      if (s.only === 'linkedin') return s.linkedInOff ? 'LinkedIn is not connected' : 'No LinkedIn profile';
      if (s.only === 'email') return 'No email address';
      return s.linkedInOff ? 'No email, and LinkedIn is not connected' : 'No LinkedIn or email';
    case 'bad_email':
      return 'The address Orbit had did not work';
    case 'do_not_contact':
      return `${firstName} asked not to be contacted`;
    case 'hidden':
      return 'Hidden';
    case 'cold_pitch':
      return 'A cold pitch';
    case 'wait':
      return s.until
        ? `A message fits from ${new Date(s.until).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`
        : 'You wrote recently';
    case 'talking':
      return 'Already talking';
    case 'closed':
      return s.stage === 'declined' ? 'Said no or not now' : 'Did not answer your follow-ups';
    case 'has_draft':
      return 'Already has a draft';
    case 'in_flight':
      return 'A message is already on its way';
    default:
      return undefined;
  }
}

/** The few words for a group of people left out for the same reason ("26 no email"). */
const GROUP_WORDS: Record<Exclude<RecipientState['state'], 'ready'>, string> = {
  // in the order a tie is listed: the people the student is already dealing with first
  talking: 'already talking',
  // a closed chat is said the way its row says it (stateWords): "said no or not now", never a second phrase (V-13)
  closed: 'said no or not now',
  has_draft: 'already has a draft',
  in_flight: 'already on its way',
  wait: 'wrote recently',
  no_email: 'no LinkedIn or email',
  bad_email: 'address did not work',
  do_not_contact: 'asked not to be contacted',
  hidden: 'hidden',
  cold_pitch: 'cold pitch',
};

/** Why a chat ended, said for a group: a row's `stateWords` in lower case, so the line and the list agree (V-13). */
const CLOSED_WORDS: Record<ClosedStage, string> = {
  declined: 'said no or not now',
  no_response: 'did not answer your follow-ups',
};

/**
 * Everyone left out, grouped by reason, biggest first, so the numbers add up to the total ("31 left out: 26 no email,
 * 3 wrote recently, 1 cold pitch, 1 already talking"). Someone ready is not counted.
 */
export function leftOut(states: RecipientState[]): { total: number; parts: { n: number; words: string }[] } {
  const count = new Map<string, number>();
  for (const s of states) {
    if (s.state === 'ready') continue;
    const words =
      s.state === 'no_email' && s.only
        ? stateWords(s, '')!.replace(/^No/, 'no')
        : s.state === 'no_email' && s.linkedInOff
          ? 'no email, LinkedIn not connected'
          : s.state === 'closed'
            ? CLOSED_WORDS[s.stage]
            : GROUP_WORDS[s.state];
    count.set(words, (count.get(words) ?? 0) + 1);
  }
  const order = [...Object.values(GROUP_WORDS), ...Object.values(CLOSED_WORDS)];
  const rank = (words: string) => (order.includes(words) ? order.indexOf(words) : order.length);
  const parts = [...count]
    .map(([words, n]) => ({ n, words }))
    .sort((a, b) => b.n - a.n || rank(a.words) - rank(b.words));
  return { total: parts.reduce((t, p) => t + p.n, 0), parts };
}

/** The one line for them: "4 left out: 3 already talking, 1 no email". Undefined when nobody is left out. */
export function leftOutLine(states: RecipientState[]): string | undefined {
  const { total, parts } = leftOut(states);
  if (!total) return undefined;
  // one reason for everyone: the number once ("26 left out: no LinkedIn or email")
  if (parts.length === 1) return `${total} left out: ${parts[0]!.words}`;
  return `${total} left out: ${parts.map((p) => `${p.n} ${p.words}`).join(', ')}`;
}

/**
 * The words on a batch's line in Drafts: "Messages to 66 people, Dec 3" with the number of messages still waiting
 * (so the line and the page agree), and what else to say after it. A batch named for who is in it (Recruiters,
 * a company) says how many are waiting after the name. `kept` of them were written before the batch asked for them
 * (a draft the student already had): said apart, "46 new and 1 you already wrote", on this line and on the page.
 */
export function batchLine(name: string, unsent: number, kept = 0): { title: string; more: string } {
  const own = Math.max(0, unsent - kept);
  const apart = kept > 0 && own > 0 ? `${keptWords(own, kept)}, not approved yet` : '';
  const counted = /^\d+ (?:people|person), (.+)$/.exec(name);
  if (counted)
    return {
      title: `${unsent === 1 ? 'Message' : 'Messages'} to ${unsent} ${unsent === 1 ? 'person' : 'people'}, ${counted[1]}`,
      more: apart || 'not approved yet',
    };
  return { title: `Messages to ${name}`, more: apart || `${unsent} not approved yet` };
}

/** "46 new and 1 you already wrote": the messages of a batch, apart from a draft the student already had. */
export function keptWords(own: number, kept: number): string {
  return `${own} new and ${kept} you already wrote`;
}

/** A name for a new batch: what the people have in common, and the day. */
export function batchName(
  people: Pick<Person, 'currentTitle' | 'relationshipType'>[],
  now = new Date(),
): string {
  const day = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const recruiters = people.filter(
    (p) =>
      p.relationshipType === 'recruiter' ||
      /recruit|talent|sourcer|university|campus|early career/i.test(p.currentTitle ?? ''),
  ).length;
  if (people.length && recruiters / people.length >= 0.6) return `Recruiters, ${day}`;
  return `${people.length} ${people.length === 1 ? 'person' : 'people'}, ${day}`;
}

export async function createBatch(
  user: Pick<User, 'id'>,
  personIds: string[],
  opts: {
    name?: string;
    draftIds?: string[];
    /** an outreach batch: one way only, kept for days, its people in groups */
    outreach?: BatchOutreach;
    groups?: BatchGroup[];
    groupOf?: Record<string, string>;
  } = {},
): Promise<BatchRow> {
  const people = (await db.people.bulkGet(personIds)).filter((p): p is Person => !!p);
  const row: BatchRow = {
    id: newId('batch'),
    userId: user.id,
    name: opts.name ?? batchName(people),
    createdAt: new Date().toISOString(),
    personIds: [...new Set(personIds)],
    draftIds: opts.draftIds ?? [],
    // drafts handed in were there before the batch: the shared message leaves them as they are
    ...(opts.draftIds?.length ? { keptDraftIds: [...opts.draftIds] } : {}),
    pace: 'steady',
    ...(opts.outreach ? { outreach: opts.outreach } : {}),
    ...(opts.groups ? { groups: opts.groups } : {}),
    ...(opts.groupOf ? { groupOf: opts.groupOf } : {}),
  };
  await db.batches.add(row);
  return row;
}

/** Change a batch in one step, so a message being written and a person being moved never undo each other. */
export async function changeBatch(
  batchId: string,
  change: (b: BatchRow) => void,
): Promise<BatchRow | undefined> {
  await db.batches.where('id').equals(batchId).modify(change);
  return db.batches.get(batchId);
}

/**
 * A message of an outreach batch nothing may rewrite or put back: it went, it is on its way, its request is out (the
 * words are what goes once they accept, bound by hash) or they accepted and it is about to go.
 */
export function outreachFrozen(d: Pick<OutboundMessage, 'status' | 'error'>): boolean {
  if (d.error === DRAFT_AFTER_ACCEPT || d.error === DRAFT_ACCEPTED) return true;
  return d.status !== 'draft' && d.status !== 'failed' && d.status !== 'cancelled';
}

/**
 * Take someone out of a batch for good: out of its people and its drafts, and the message Orbit wrote for them is set
 * aside (one that was there before the batch stays in Drafts). Someone already written to, or whose request is out,
 * stays: false.
 */
export async function removeFromBatch(batchId: string, personId: string): Promise<boolean> {
  const b = await db.batches.get(batchId);
  if (!b?.personIds.includes(personId)) return false;
  const mine = (await db.outbound.bulkGet(b.draftIds)).filter(
    (o): o is OutboundMessage => o?.personId === personId && o.status !== 'cancelled',
  );
  if (mine.some(outreachFrozen)) return false;
  await changeBatch(batchId, (x) => {
    const gone = new Set(mine.map((o) => o.id));
    x.personIds = x.personIds.filter((id) => id !== personId);
    x.draftIds = x.draftIds.filter((id) => !gone.has(id));
    if (x.keptDraftIds) x.keptDraftIds = x.keptDraftIds.filter((id) => !gone.has(id));
    if (x.editedIds) x.editedIds = x.editedIds.filter((id) => !gone.has(id));
    if (x.groupOf) delete x.groupOf[personId];
    if (x.notes) delete x.notes[personId];
    for (const g of x.groups ?? []) if (g.sample?.personId === personId) delete g.sample;
  });
  for (const o of mine) if (!b.keptDraftIds?.includes(o.id)) await discardDraft(o.id);
  return true;
}

/**
 * The student changed this message by hand: saved, and remembered, so nothing writes over it. In a group's sample it is
 * also what every later change starts from, even when it came while Orbit was writing the sample again.
 */
export async function saveBatchEdit(
  batchId: string,
  draftId: string,
  changes: { body?: string; subject?: string },
): Promise<OutboundMessage | undefined> {
  const d = await db.outbound.get(draftId);
  if (!d || outreachFrozen(d)) return undefined;
  const saved = await setDraftText(draftId, changes);
  const subject = changes.subject ?? d.subject;
  let sample = false;
  await changeBatch(batchId, (b) => {
    const g = b.groups?.find((x) => x.sample?.draftId === draftId);
    if (g?.sample) {
      sample = true;
      g.sample.base = {
        ...(subject ? { subject } : {}),
        body: changes.body ?? d.bodyFinal ?? d.bodyDraft,
      };
    }
    if ((saved || sample) && !b.editedIds?.includes(draftId)) b.editedIds = [...(b.editedIds ?? []), draftId];
  });
  return saved ?? (sample ? d : undefined);
}

/** Whether this account's drafts are written and held on the server (it may send email there). */
async function serverWrites(user: Pick<User, 'id'>): Promise<boolean> {
  if (!isServerUser(user.id)) return false;
  const sync = await import('./serverSync');
  const status = sync.syncStatusNow() ?? (await sync.refreshSyncStatus().catch(() => undefined));
  const g = sync.primaryGoogleStatus(status);
  return !!g && g.status === 'active' && g.scopes.some((s) => s.includes('gmail.send'));
}

/** Whether a batch can be sent from Orbit here at all (Gmail's send permission, the server's, or the demo's). */
export async function batchCanSend(user: Pick<User, 'id'>): Promise<boolean> {
  const { usesMockConnectors } = await import('../integrations/mockFlag');
  if (usesMockConnectors(user.id)) return true;
  return (await googleSendActive(user.id)) || (await serverWrites(user));
}

/** What an outreach batch asks for in one message (docs/plan/47-outreach-commands.md §0.2, §6.2). */
export interface BatchWriter {
  outreach: true;
  /** unset: the student's own goal */
  register?: GoalKind;
  /** what to say to the group, the student's words */
  brief?: string;
  /** one line about this person only */
  note?: string;
  /** the group's approved sample, to follow */
  example?: { subject?: string; body: string; personId?: string; note?: string };
  /** what the student asked to change in this group's messages */
  changes?: string[];
  /** LinkedIn: a full message, not a 200-character note */
  asMessage?: boolean;
}

/** The server said the day's writing is used up. */
const WRITING_LIMIT = new Set(['rate_limited', 'budget_exceeded', 'budget']);
/** After a connection that dropped mid-draft: when the server's own copy is looked for. */
export const CUT_WAITS_MS = [1500, 3000, 5000, 8000];

/**
 * The draft for one person in a batch: the one already started, else a new one of the kind that fits (a first
 * message, a follow-up), written on the server for an account, by email or on LinkedIn. Undefined when nothing fits
 * or nothing could be written. Someone already in a conversation gets nothing written, and `reused` says the draft
 * was there before the batch asked (it keeps its own words).
 */
export async function draftForBatch(
  user: User,
  personId: string,
  now = new Date(),
  channel: 'gmail' | 'linkedin' = 'gmail',
  /** an outreach batch's own words for it (`limit`: the server has written all it writes in a day) */
  how?: BatchWriter,
  /** the words so far, while Orbit's server writes them: to read, never to send */
  onText?: (text: string) => void,
): Promise<{ draft?: OutboundMessage; why?: string; reused?: boolean; limit?: true }> {
  const person = await db.people.get(personId);
  if (!person) return { why: 'Not found' };
  const next = await nextMessageKind(user, personId, now);
  const conversation = await conversationState(next);
  if (conversation) return { why: stateWords(conversation, person.firstName) };
  if ('wait' in next) return { why: 'A message does not fit yet' };
  // what was waiting for them before this: a draft that turns up again afterwards was not written for the batch
  const before = new Set(
    (await db.outbound.where('personId').equals(personId).toArray())
      .filter((o) => o.status === 'draft')
      .map((o) => o.id),
  );
  const found = (draft: OutboundMessage) => ({ draft, reused: before.has(draft.id) });
  // an outreach batch on LinkedIn needs no Gmail to be written on the server
  if (how ? isServerUser(user.id) : await serverWrites(user)) {
    // an outreach is never written as a sale, whatever the student's own goal (§0.2)
    const goal =
      how && !how.register && next.chat?.goalId ? await db.userGoals.get(next.chat.goalId) : undefined;
    if (how && goal?.kind === 'sales') how = { ...how, register: 'advice' };
    const { serverIdOf, keepServerDraft } = await import('./serverSync');
    const sid = serverIdOf(personId);
    if (sid) {
      // a draft already started here is the one to send
      const onServer = () =>
        db.outbound
          .where('personId')
          .equals(personId)
          .filter(
            (o) =>
              o.status === 'draft' &&
              o.channel === channel &&
              !!serverIdOf(o.id) &&
              // one waiting on a request is not a message to start from
              !(how && outreachFrozen(o)),
          )
          .first();
      const started = await onServer();
      if (started) return found(started);
      const r = await callDraftStream(
        '/drafts/compose',
        {
          personId: sid,
          kind: next.kind,
          channel,
          // with a register of its own, the chat's goal does not decide the words
          ...(next.chat?.goalId && !how?.register ? { goalId: serverIdOf(next.chat.goalId) } : {}),
          ...(how
            ? {
                outreach: true,
                ...(how.register ? { register: how.register } : {}),
                ...(how.brief ? { brief: how.brief } : {}),
                ...(how.note ? { note: how.note } : {}),
                ...(how.example
                  ? {
                      example: {
                        ...(how.example.subject ? { subject: how.example.subject } : {}),
                        body: how.example.body,
                      },
                    }
                  : {}),
                ...(how.changes?.length ? { changes: how.changes } : {}),
                ...(how.asMessage ? { asMessage: true } : {}),
              }
            : {}),
        },
        (d) => onText?.(d.body),
      );
      if (!r.ok && r.code === STREAM_CUT) {
        // the server goes on writing and saves it: that one is waited for, a second is never asked for
        const { pullNow } = await import('./serverSync');
        for (const wait of CUT_WAITS_MS) {
          await new Promise((done) => setTimeout(done, wait));
          await pullNow(user.id).catch(() => undefined);
          const d = await onServer();
          if (d) return found(d);
        }
      }
      if (!r.ok)
        return how && (WRITING_LIMIT.has(r.reason) || (!!r.code && WRITING_LIMIT.has(r.code)))
          ? { why: r.message, limit: true }
          : { why: r.message };
      await keepServerDraft(r.value.draft, user.id);
      const d = await db.outbound.get(r.value.draft.id);
      if (d) return found(d);
    }
    // an outreach message is written on the server or not at all: never in the browser's own words by surprise
    if (how) return { why: 'Orbit has not saved them to your account yet' };
  }
  const r = await composeDraft(user, personId, next.kind, { skipWarmUp: true, channel });
  if (r.kind !== 'draft') return { why: 'Orbit could not write this one' };
  // a draft started another way stays where it is, for the student to send from Drafts
  if (r.draft.channel !== channel) return { why: 'A draft to them is already started in Drafts' };
  if (channel === 'gmail' && !person.primaryEmail) return { why: 'No email address' };
  if (how && !r.reopened) {
    const { writeHere } = await import('./outreachWords');
    return found(await writeHere(user, person, r.draft, how));
  }
  return found(r.draft);
}

/** Remember that a draft was there before the batch asked for it: the shared message and Discard leave it alone. */
export async function keepDraft(batchId: string, draftId: string): Promise<void> {
  await db.batches
    .where('id')
    .equals(batchId)
    .modify((b) => {
      if (!b.keptDraftIds?.includes(draftId)) b.keptDraftIds = [...(b.keptDraftIds ?? []), draftId];
    });
}

/**
 * Whether the shared message may be written into this draft: only a first message the batch wrote itself. A thank-you,
 * a reply, a follow-up, or a draft that was there before the batch keeps its own words and its own subject. So does one
 * the student edited by hand, and in an outreach batch one whose request is out.
 */
export function templateMayWrite(
  draft: Pick<OutboundMessage, 'id' | 'kind' | 'status'> & Partial<Pick<OutboundMessage, 'error'>>,
  batch?: Pick<BatchRow, 'keptDraftIds'> & Partial<Pick<BatchRow, 'editedIds' | 'outreach'>>,
): boolean {
  if (batch?.editedIds?.includes(draft.id)) return false;
  if (batch?.outreach && outreachFrozen(draft)) return false;
  return (
    draft.status === 'draft' && FIRST_KINDS.includes(draft.kind) && !batch?.keptDraftIds?.includes(draft.id)
  );
}

/**
 * The student's own words for one person, written into their draft. `kept` is true when the draft is one the shared
 * message leaves alone (see `templateMayWrite`): nothing is written.
 */
export async function applyTemplate(
  user: Pick<User, 'school'>,
  draft: OutboundMessage,
  person: Person,
  template: { subject: string; body: string },
  batch?: Parameters<typeof templateMayWrite>[1],
): Promise<{ missing: string[]; kept?: true }> {
  if (!templateMayWrite(draft, batch)) return { missing: [], kept: true };
  const fill = { ...person, school: user.school };
  const body = fillTemplate(template.body, fill);
  const subject = fillTemplate(template.subject, fill);
  await setDraftText(draft.id, { body: body.text, subject: subject.text });
  return { missing: [...new Set([...body.missing, ...subject.missing])] };
}

/** The student's daily email limit. */
export async function dailyEmailCap(userId: string): Promise<number> {
  const settings = await db.settings.get(userId);
  return Math.min(settings?.dailySendCapGmail ?? SEND_CAPS.gmailPerDay, SEND_CAPS.gmailPerDay);
}

/**
 * Every email that is going out or went this week, so a plan counts them: queued, held on the server, sent since
 * Monday (the day's number reads today's, the week's number reads them all).
 */
export async function takenSends(
  userId: string,
  except: Set<string>,
  now = new Date(),
): Promise<TakenSend[]> {
  const dayStart = new Date(`${studentWeek(now)}T00:00:00`);
  const [sent, planned] = await Promise.all([
    sentAround(userId, dayStart),
    outboundIn(userId, 'queued', 'approved', 'sending'),
  ]);
  const rows = [...sent.filter((o) => o.status === 'sent'), ...planned].filter(
    (o) =>
      !except.has(o.id) &&
      o.channel === 'gmail' &&
      ((['queued', 'approved', 'sending'].includes(o.status) && !!o.sendAt) ||
        (o.status === 'sent' && !!o.sentAt && new Date(o.sentAt) >= dayStart)),
  );
  const people = new Map(
    (await db.people.bulkGet([...new Set(rows.map((r) => r.personId))]))
      .filter((p): p is Person => !!p)
      .map((p) => [p.id, p]),
  );
  return rows.map((o) => ({
    at: new Date(o.status === 'sent' ? o.sentAt! : o.sendAt!),
    company: companyKey(people.get(o.personId)?.currentOrganizationRaw),
    first: FIRST_KINDS.includes(o.kind),
  }));
}

export interface PlannedSend {
  draftId: string;
  personId: string;
  at: Date;
}

/** The times for these drafts at this pace, around what is already going out. */
export async function planForBatch(
  user: Pick<User, 'id' | 'timezone'>,
  drafts: OutboundMessage[],
  pace: BatchPace,
  opts: {
    start?: Date;
    now?: Date;
    oneCompanyADay?: boolean;
    /** the student's goal: at most this many first messages in a week, the rest in the weeks after */
    perWeek?: number;
  } = {},
): Promise<PlannedSend[]> {
  const now = opts.now ?? new Date();
  const people = new Map(
    (await db.people.bulkGet(drafts.map((d) => d.personId)))
      .filter((p): p is Person => !!p)
      .map((p) => [p.id, p]),
  );
  const items: BatchItem[] = drafts.map((d) => {
    const p = people.get(d.personId);
    return {
      id: d.id,
      zone: (p && personZone(p)) || user.timezone || 'America/New_York',
      company: companyKey(p?.currentOrganizationRaw),
      first: FIRST_KINDS.includes(d.kind),
    };
  });
  const taken = await takenSends(user.id, new Set(drafts.map((d) => d.id)), now);
  const times = planBatch({
    items,
    pace,
    cap: await dailyEmailCap(user.id),
    start: opts.start && opts.start > now ? opts.start : now,
    taken,
    seed: drafts.length * 131 + Math.floor(now.getTime() / 3_600_000),
    oneCompanyADay: opts.oneCompanyADay,
    perWeek: opts.perWeek,
  });
  const byId = new Map(drafts.map((d) => [d.id, d]));
  return times.map((t) => ({ draftId: t.id, personId: byId.get(t.id)!.personId, at: t.at }));
}

export type BatchOutcome =
  | { draftId: string; ok: true; at: string }
  | { draftId: string; ok: false; error: string };

/**
 * Approve each draft at its planned time, as written. One that cannot go is left as a draft with the reason; the rest
 * still go. The batch remembers when it was scheduled.
 */
export async function scheduleBatch(
  user: User,
  batchId: string,
  plan: PlannedSend[],
  now = new Date(),
): Promise<BatchOutcome[]> {
  const out: BatchOutcome[] = [];
  for (const p of plan) {
    const msg = await db.outbound.get(p.draftId);
    if (!msg) {
      out.push({ draftId: p.draftId, ok: false, error: 'That draft is gone.' });
      continue;
    }
    const r = await approveAndSend(user, msg.id, msg.bodyFinal ?? msg.bodyDraft, msg.subject, now, {
      scheduleAt: p.at,
    });
    if (r.ok && (r.status === 'queued' || r.status === 'scheduled'))
      out.push({
        draftId: p.draftId,
        ok: true,
        at: r.status === 'scheduled' ? r.sendAt : p.at.toISOString(),
      });
    else if (r.ok) out.push({ draftId: p.draftId, ok: false, error: 'It went another way. Check Drafts.' });
    else out.push({ draftId: p.draftId, ok: false, error: r.error });
  }
  await db.batches.update(batchId, {
    scheduledAt: now.toISOString(),
    draftIds: [
      ...new Set([...((await db.batches.get(batchId))?.draftIds ?? []), ...plan.map((p) => p.draftId)]),
    ],
  });
  return out;
}

export type SendNowOutcome =
  | { draftId: string; ok: true; channel: OutboundMessage['channel'] }
  | { draftId: string; ok: false; error: string; channel: OutboundMessage['channel']; overLimit?: true };

export interface SendNowOptions {
  /** the student chose, on this press, to go past the safe daily amount (core OVER_CAPS) */
  pastSafe?: boolean;
  /** Stop: the one on its way finishes, and the rest are not tried (they are not in the outcomes) */
  signal?: AbortSignal;
}

/** How many messages on each way fit in the student's day now (Gmail's and LinkedIn's own daily limits). */
export async function batchRoom(
  userId: string,
  now = new Date(),
): Promise<{ gmail: number; linkedin: number }> {
  return { gmail: await roomToday(userId, 'gmail', now), linkedin: await roomToday(userId, 'linkedin', now) };
}

/** "Over today's limit" for a message the press could not fit: it stays a draft for the student to send tomorrow. */
export const OVER_LIMIT = "Over today's limit. It stays a draft.";

/**
 * The press: every draft listed goes now, one after the other, each through the same approval as a single send. One
 * that cannot go stays a draft with the reason; the rest still go. Once a way's daily limit is reached, the rest on that
 * way stay drafts (`overLimit`) and nothing is set up for later. `onProgress` hears each one as it starts, so the page
 * can say "Sending 3 of 10".
 */
export async function sendBatchNow(
  user: User,
  batchId: string | undefined,
  drafts: OutboundMessage[],
  onProgress?: (n: number, total: number) => void,
  opts: SendNowOptions = {},
): Promise<SendNowOutcome[]> {
  const out: SendNowOutcome[] = [];
  const full = new Set<string>();
  for (const [i, d] of drafts.entries()) {
    if (opts.signal?.aborted) break;
    onProgress?.(i + 1, drafts.length);
    if (full.has(d.channel)) {
      out.push({ draftId: d.id, ok: false, error: OVER_LIMIT, channel: d.channel, overLimit: true });
      continue;
    }
    const msg = await db.outbound.get(d.id);
    if (!msg) {
      out.push({ draftId: d.id, ok: false, error: 'That draft is gone.', channel: d.channel });
      continue;
    }
    const r = await approveAndSend(user, msg.id, msg.bodyFinal ?? msg.bodyDraft, msg.subject, new Date(), {
      undoWindowMs: 0,
      ...(opts.pastSafe ? { pastSafe: true } : {}),
    });
    if (r.ok && r.status === 'handed_off') {
      // a send that would open another app is not part of one press: it stays a draft for its own Send
      await revertHandoff(user, msg.id);
      out.push({
        draftId: d.id,
        ok: false,
        error: 'Orbit could not send this one itself. Send it from Drafts.',
        channel: d.channel,
      });
    } else if (r.ok) out.push({ draftId: d.id, ok: true, channel: d.channel });
    else if (r.code === 'daily_cap') {
      full.add(d.channel);
      out.push({ draftId: d.id, ok: false, error: OVER_LIMIT, channel: d.channel, overLimit: true });
    } else out.push({ draftId: d.id, ok: false, error: r.error, channel: d.channel });
  }
  if (batchId) {
    const b = await db.batches.get(batchId);
    if (b)
      await db.batches.update(batchId, {
        sentAt: new Date().toISOString(),
        draftIds: [...new Set([...b.draftIds, ...drafts.map((d) => d.id)])],
      });
  }
  return out;
}

export interface BatchProgress {
  total: number;
  sent: number;
  scheduled: number;
  replied: number;
  /** an outreach batch: connection requests out, each message waiting for them to accept */
  requested?: number;
  /** put back as a draft, failed, or cancelled */
  stopped: number;
  nextAt?: string;
}

/** Where a batch stands now. */
export async function batchProgress(batch: BatchRow): Promise<BatchProgress> {
  const rows = (await db.outbound.bulkGet(batch.draftIds)).filter((o): o is OutboundMessage => !!o);
  const out: BatchProgress = { total: rows.length, sent: 0, scheduled: 0, replied: 0, stopped: 0 };
  if (batch.outreach) out.requested = 0;
  const written = [...new Set(rows.filter((o) => o.status === 'sent').map((o) => o.personId))];
  const theirChats = written.length ? await db.chats.where('personId').anyOf(written).toArray() : [];
  for (const o of rows) {
    // a request that went is not a message put back: its words go once they accept
    if (batch.outreach && o.status === 'draft' && o.error === DRAFT_AFTER_ACCEPT) out.requested!++;
    else if (o.status === 'sent') {
      out.sent++;
      if (
        theirChats.some(
          (c) => c.personId === o.personId && !!c.lastInboundAt && !!o.sentAt && c.lastInboundAt > o.sentAt,
        )
      )
        out.replied++;
    } else if (['queued', 'approved', 'sending'].includes(o.status) && o.sendAt) {
      out.scheduled++;
      if (!out.nextAt || o.sendAt < out.nextAt) out.nextAt = o.sendAt;
    } else out.stopped++;
  }
  return out;
}

/** The batch a draft belongs to, if any. */
export async function batchOf(userId: string, draftId: string): Promise<BatchRow | undefined> {
  return db.batches
    .where('userId')
    .equals(userId)
    .filter((b) => b.draftIds.includes(draftId))
    .first();
}

/**
 * Who in this list can get a message from Send to many now, and why the rest cannot: the People page says so before
 * it opens the batch, and Send to many says it again at the top of its page.
 */
export async function batchReach(
  user: Pick<User, 'id' | 'timezone'>,
  personIds: string[],
  now = new Date(),
  opts: { linkedIn?: boolean; via?: BatchVia } = {},
): Promise<{ ready: number; states: Map<string, RecipientState> }> {
  const states = new Map<string, RecipientState>();
  const linkedIn = opts.linkedIn ?? (await linkedInBatchReady(user).catch(() => false));
  const people = await db.people.bulkGet([...new Set(personIds)]);
  for (const p of people) {
    if (!p) continue;
    states.set(p.id, await recipientState(user, p, now, { linkedIn, via: opts.via }));
  }
  return { ready: [...states.values()].filter((s) => s.state === 'ready').length, states };
}

export interface DiscardedBatch {
  /** the batch as it was, to put back */
  batch: BatchRow;
  /** the drafts Orbit wrote for it, set aside (a draft that was there before stays where it is) */
  cancelled: string[];
}

/**
 * Throw a half-built batch away: the drafts it wrote are set aside, and the batch goes with them when nothing in it
 * was approved. A draft that was there before the batch (a card's, one the student started) stays a draft in Drafts,
 * and anything already scheduled or sent stays. `undoDiscard` puts it all back.
 */
export async function discardBatch(batchId: string): Promise<DiscardedBatch | undefined> {
  const batch = await db.batches.get(batchId);
  if (!batch) return undefined;
  const kept = new Set(batch.keptDraftIds ?? []);
  const rows = (await db.outbound.bulkGet(batch.draftIds)).filter((o): o is OutboundMessage => !!o);
  const cancelled: string[] = [];
  // an outreach batch: a message whose request is out was approved with it, so it stays like one that went
  const out = (o: OutboundMessage) => !!batch.outreach && outreachFrozen(o);
  const approved = rows.filter((o) => (o.status !== 'draft' && o.status !== 'cancelled') || out(o));
  // one transaction for the whole batch: forty-seven separate ones took about 2.6 seconds, each one waking every
  // screen that watches the drafts (V-12). Only a draft is set aside, the same rule as `discardDraft`.
  await db.transaction('rw', db.outbound, db.batches, async () => {
    const mine = rows.filter((o) => o.status === 'draft' && !kept.has(o.id) && !out(o)).map((o) => o.id);
    if (mine.length)
      await db.outbound
        .where('id')
        .anyOf(mine)
        .filter((m) => m.status === 'draft')
        .modify((m) => {
          cancelled.push(m.id);
          m.status = 'cancelled';
        });
    if (approved.length || batch.sentAt || batch.scheduledAt || batch.pacedAt) {
      // part of it already went: the rest of it is gone, what went stays
      await db.batches.update(batchId, { draftIds: approved.map((o) => o.id) });
    } else await db.batches.delete(batchId);
  });
  return { batch, cancelled };
}

/** "Undo" after `discardBatch`: the same single transaction back (only a draft set aside comes back, as `restoreDraft`). */
export async function undoDiscard(d: DiscardedBatch): Promise<void> {
  await db.transaction('rw', db.outbound, db.batches, async () => {
    if (d.cancelled.length)
      await db.outbound
        .where('id')
        .anyOf(d.cancelled)
        .filter((m) => m.status === 'cancelled')
        .modify({ status: 'draft' });
    await db.batches.put(d.batch);
  });
}

/**
 * A batch left alone for a day with nothing approved cleans itself up: its drafts are set aside and the batch goes,
 * so a half-built batch never sits in Drafts for good. An outreach batch is kept OUTREACH_DAYS: it is worked through
 * a few a day. Returns how many batches went.
 */
export async function cleanStaleBatches(userId: string, now = new Date()): Promise<number> {
  const DAY = 86_400_000;
  let n = 0;
  for (const b of await db.batches.where('userId').equals(userId).toArray()) {
    if (Date.parse(b.createdAt) > now.getTime() - (b.outreach ? OUTREACH_DAYS : 1) * DAY) continue;
    if (b.sentAt || b.scheduledAt || b.pacedAt || b.pacedIds?.length) continue;
    const rows = (await db.outbound.bulkGet(b.draftIds)).filter((o): o is OutboundMessage => !!o);
    // made on another device, where its drafts are: only there can it be said that nothing in it was approved
    if (isUuid(b.id) && rows.length < b.draftIds.length) continue;
    if (rows.some((o) => o.status !== 'draft' && o.status !== 'cancelled')) continue;
    if (b.outreach && rows.some(outreachFrozen)) continue;
    await discardBatch(b.id);
    n++;
  }
  return n;
}
