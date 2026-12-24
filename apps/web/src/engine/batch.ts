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
import type { ChatStage, MessageKind, OutboundMessage, Person, User } from '@orbit/core';
import { CLOSED_STAGES, isColdPitch, newId, SEND_CAPS } from '@orbit/core';
import { type BatchRow, db } from '../db/schema';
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
import { composeDraft, nextMessageKind, setDraftText } from './drafts';
import { linkedInSendWay } from './linkedinLive';
import { blockForStatus } from './linkedinSendWords';
import { approveAndSend, googleSendActive, revertHandoff, roomToday } from './send';
import { personZone } from './timezone';

export type { BatchRow };

/** Which way a batch tries first: LinkedIn (the default), or email (the pick menu's Email). */
export type BatchVia = 'linkedin' | 'email';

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

/** Where one person stands for a batch. */
export type RecipientState =
  /**
   * `channel: 'linkedin'`: the message goes on LinkedIn, paced with the others (or on the tap, when it is the only
   * one). Otherwise by email; `unconfirmed`: the address is one Orbit built or guessed and nothing has confirmed it
   */
  | { state: 'ready'; unconfirmed?: true; channel?: 'linkedin' }
  /** no way to reach them: no address, and no LinkedIn Orbit can send on (`linkedInOff`: they have one, it is off) */
  | { state: 'no_email'; linkedInOff?: true }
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
  /** the chat ended: they said no, never answered the follow-ups, or the student put it away */
  | { state: 'closed'; stage: 'declined' | 'no_response' | 'archived' }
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
 * ended, never gets a cold note from Send to many: the batch leaves them out and says why.
 */
function conversationState(next: Next): Extract<RecipientState, { state: 'talking' | 'closed' }> | undefined {
  const stage = next.chat?.stage;
  if (stage && TALKING_STAGES.includes(stage)) return { state: 'talking' };
  if (stage && CLOSED_STAGES.includes(stage))
    return { state: 'closed', stage: stage as 'declined' | 'no_response' | 'archived' };
  // a reply, a scheduling note or a thank-you is for someone already in a conversation, whatever the chat says
  if ('kind' in next && !BATCH_KINDS.includes(next.kind)) return { state: 'talking' };
  return undefined;
}

/** A draft that would be reused for this next message: the same kind, or one of the first-message kinds. */
const sameWay = (draft: MessageKind, next: MessageKind): boolean =>
  draft === next || (FIRST_KINDS.includes(draft) && FIRST_KINDS.includes(next));

/**
 * `linkedIn`: Orbit can send LinkedIn messages from the student's own LinkedIn here (`linkedInBatchReady`). `via`: the
 * way to try first; email first still goes on LinkedIn for someone without a working address. `ownDraftIds`: the
 * drafts the batch itself holds, which do not count as "already has a draft".
 */
export async function recipientState(
  user: Pick<User, 'timezone'>,
  person: Person,
  now = new Date(),
  opts: { linkedIn?: boolean; via?: BatchVia; ownDraftIds?: ReadonlySet<string> } = {},
): Promise<RecipientState> {
  if (person.hiddenAt) return { state: 'hidden' };
  if (isColdPitch(person)) return { state: 'cold_pitch' };
  if (person.doNotContact) return { state: 'do_not_contact' };
  const next = await nextMessageKind(user, person.id, now);
  const conversation = conversationState(next);
  if (conversation) return conversation;
  if ('wait' in next) return { state: 'wait', until: next.wait.until };
  const mine = (await db.outbound.where('personId').equals(person.id).toArray()).filter(
    (o) => !opts.ownDraftIds?.has(o.id),
  );
  if (mine.some((o) => ON_ITS_WAY.has(o.status))) return { state: 'in_flight' };
  if (mine.some((o) => o.status === 'draft' && !sameWay(o.kind, next.kind))) return { state: 'has_draft' };
  const mailable = !!person.primaryEmail && person.emailConfidence !== 'invalid';
  if (opts.linkedIn && onLinkedIn(person) && (opts.via !== 'email' || !mailable))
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
      return s.stage === 'declined'
        ? 'Said no or not now'
        : s.stage === 'no_response'
          ? 'Did not answer your follow-ups'
          : 'You put the chat away';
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
const CLOSED_WORDS: Record<'declined' | 'no_response' | 'archived', string> = {
  declined: 'said no or not now',
  no_response: 'did not answer your follow-ups',
  archived: 'you put the chat away',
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
      s.state === 'no_email' && s.linkedInOff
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
  opts: { name?: string; draftIds?: string[] } = {},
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
  };
  await db.batches.add(row);
  return row;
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
  const { usesMockConnectors } = await import('../integrations/connectorsMock');
  if (usesMockConnectors(user.id)) return true;
  return (await googleSendActive(user.id)) || (await serverWrites(user));
}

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
  /** the words so far, while Orbit's server writes them: to read, never to send */
  onText?: (text: string) => void,
): Promise<{ draft?: OutboundMessage; why?: string; reused?: boolean }> {
  const person = await db.people.get(personId);
  if (!person) return { why: 'Not found' };
  const next = await nextMessageKind(user, personId, now);
  const conversation = conversationState(next);
  if (conversation) return { why: stateWords(conversation, person.firstName) };
  if ('wait' in next) return { why: 'A message does not fit yet' };
  // what was waiting for them before this: a draft that turns up again afterwards was not written for the batch
  const before = new Set(
    (await db.outbound.where('personId').equals(personId).toArray())
      .filter((o) => o.status === 'draft')
      .map((o) => o.id),
  );
  const found = (draft: OutboundMessage) => ({ draft, reused: before.has(draft.id) });
  if (await serverWrites(user)) {
    const { serverIdOf, keepServerDraft } = await import('./serverSync');
    const sid = serverIdOf(personId);
    if (sid) {
      // a draft already started here is the one to send
      const onServer = () =>
        db.outbound
          .where('personId')
          .equals(personId)
          .filter((o) => o.status === 'draft' && o.channel === channel && !!serverIdOf(o.id))
          .first();
      const started = await onServer();
      if (started) return found(started);
      const r = await callDraftStream(
        '/drafts/compose',
        {
          personId: sid,
          kind: next.kind,
          channel,
          ...(next.chat?.goalId ? { goalId: serverIdOf(next.chat.goalId) } : {}),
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
      if (!r.ok) return { why: r.message };
      await keepServerDraft(r.value.draft, user.id);
      const d = await db.outbound.get(r.value.draft.id);
      if (d) return found(d);
    }
  }
  const r = await composeDraft(user, personId, next.kind, { confirmed: true, skipWarmUp: true, channel });
  if (r.kind !== 'draft') return { why: 'Orbit could not write this one' };
  // a draft started another way stays where it is, for the student to send from Drafts
  if (r.draft.channel !== channel) return { why: 'A draft to them is already started in Drafts' };
  if (channel === 'gmail' && !person.primaryEmail) return { why: 'No email address' };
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
 * a reply, a follow-up, or a draft that was there before the batch keeps its own words and its own subject.
 */
export function templateMayWrite(
  draft: Pick<OutboundMessage, 'id' | 'kind' | 'status'>,
  batch?: Pick<BatchRow, 'keptDraftIds'>,
): boolean {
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
  batch?: Pick<BatchRow, 'keptDraftIds'>,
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
  const rows = await db.outbound
    .where('userId')
    .equals(userId)
    .filter(
      (o) =>
        !except.has(o.id) &&
        o.channel === 'gmail' &&
        ((['queued', 'approved', 'sending'].includes(o.status) && !!o.sendAt) ||
          (o.status === 'sent' && !!o.sentAt && new Date(o.sentAt) >= dayStart)),
    )
    .toArray();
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
): Promise<SendNowOutcome[]> {
  const out: SendNowOutcome[] = [];
  const full = new Set<string>();
  for (const [i, d] of drafts.entries()) {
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
  /** put back as a draft, failed, or cancelled */
  stopped: number;
  nextAt?: string;
}

/** Where a batch stands now. */
export async function batchProgress(batch: BatchRow): Promise<BatchProgress> {
  const rows = (await db.outbound.bulkGet(batch.draftIds)).filter((o): o is OutboundMessage => !!o);
  const out: BatchProgress = { total: rows.length, sent: 0, scheduled: 0, replied: 0, stopped: 0 };
  for (const o of rows) {
    if (o.status === 'sent') {
      out.sent++;
      const chats = await db.chats.where('personId').equals(o.personId).toArray();
      if (chats.some((c) => !!c.lastInboundAt && !!o.sentAt && c.lastInboundAt > o.sentAt)) out.replied++;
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
  const approved = rows.filter((o) => o.status !== 'draft' && o.status !== 'cancelled');
  // one transaction for the whole batch: forty-seven separate ones took about 2.6 seconds, each one waking every
  // screen that watches the drafts (V-12). Only a draft is set aside, the same rule as `discardDraft`.
  await db.transaction('rw', db.outbound, db.batches, async () => {
    const mine = rows.filter((o) => o.status === 'draft' && !kept.has(o.id)).map((o) => o.id);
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
 * so a half-built batch never sits in Drafts for good. Returns how many batches went.
 */
export async function cleanStaleBatches(userId: string, now = new Date()): Promise<number> {
  const cutoff = now.getTime() - 86_400_000;
  let n = 0;
  for (const b of await db.batches.where('userId').equals(userId).toArray()) {
    if (Date.parse(b.createdAt) > cutoff) continue;
    if (b.sentAt || b.scheduledAt || b.pacedAt || b.pacedIds?.length) continue;
    const rows = (await db.outbound.bulkGet(b.draftIds)).filter((o): o is OutboundMessage => !!o);
    if (rows.some((o) => o.status !== 'draft' && o.status !== 'cancelled')) continue;
    await discardBatch(b.id);
    n++;
  }
  return n;
}
