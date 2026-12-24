/**
 * Sending a mass outreach, and where it stands (docs/plan/47-outreach-commands.md §7, §8). A send goes only from the
 * student's press, for exactly the people they picked; anyone else stays a draft. Email never becomes LinkedIn. On
 * LinkedIn a connection gets the message now; anyone else gets a connection request, and their message once they
 * accept, approved with the same press. Each kind has its own safe amount a day, and a press past it is the
 * student's own choice (`pastSafe`), which lifts that number and no other check.
 */
import {
  afterAcceptState,
  type CoffeeChat,
  type OutboundMessage,
  type Person,
  sendsAfterAccept,
  type User,
} from '@orbit/core';
import { type BatchRow, db } from '../db/schema';
import { usesMockConnectors } from '../integrations/connectorsMock';
import { followUpFor } from './afterAccept';
import { changeBatch, recipientState, sendBatchNow, stateWords } from './batch';
import { noteLimitKnown, rememberNoteLimit, sendRequestWithoutNote } from './blankRequest';
import { invitesRoom } from './invitesRoom';
import { messageableAmong } from './linkedinReach';
import { linkedinSendError, NOTE_LIMIT_CODE, requestTrouble } from './linkedinSendWords';
import { draftsOf, groupIdOf, isCurrent } from './outreachGroups';
import { roomToday } from './send';

/** What one press on a person sends: each is counted against its own limit. */
export type SendKind = 'email' | 'message' | 'request';
export type PerKind = Record<SendKind, number>;

const none = (): PerKind => ({ email: 0, message: 0, request: 0 });

/** What is left of today's safe amount, by kind (`pastSafe`: of the most Orbit sends past it). */
export async function outreachRoom(
  userId: string,
  channel: 'email' | 'linkedin',
  now = new Date(),
  opts: { pastSafe?: boolean } = {},
): Promise<PerKind> {
  if (channel === 'email') return { ...none(), email: await roomToday(userId, 'gmail', now, opts) };
  const [message, request] = await Promise.all([
    roomToday(userId, 'linkedin', now, opts),
    invitesRoom(userId, now, opts),
  ]);
  return { ...none(), message, request: request.room };
}

/** A message that still waits for a line: a gap Orbit left, or a field nothing filled. */
export function needsLine(
  d: Pick<OutboundMessage, 'bodyDraft' | 'bodyFinal' | 'subject' | 'needsInput'>,
): boolean {
  const text = `${d.subject ?? ''}\n${d.bodyFinal ?? d.bodyDraft}`;
  return (
    !(d.bodyFinal ?? d.bodyDraft).trim() ||
    (!!d.needsInput?.length && d.bodyFinal === undefined) ||
    /\[ASK USER/i.test(text) ||
    /\{(?:first|last|name|company|title|school)\}/i.test(text)
  );
}

// ---------- where each person stands ----------

export type Standing =
  /** wrote back after the message or the request */
  | 'replied'
  /** the message went (or goes on its own in a few minutes, after they accepted) */
  | 'sent'
  /** a connection request is out: their message goes once they accept */
  | 'requested'
  /** they accepted, and the message waits for the student's press */
  | 'accepted'
  | 'failed'
  | 'ready'
  | 'needs_line'
  /** no message yet, or one from before what they are told changed: it is written again first */
  | 'to_write'
  /** no address yet: Orbit is looking */
  | 'needs_address'
  | 'no_address';

/** One person's standing, from rows already read. */
function standingOf(
  b: BatchRow,
  person: Person | undefined,
  d: OutboundMessage | undefined,
  chats: CoffeeChat[],
): Standing {
  const wroteAfter = (at?: string) => !!at && chats.some((c) => !!c.lastInboundAt && c.lastInboundAt > at);
  if (d?.status === 'sent') {
    if (wroteAfter(d.sentAt)) return 'replied';
    // a request that carried its note is a request until they are a connection
    return b.outreach?.withNote &&
      d.channel === 'linkedin' &&
      !person?.linkedinConnectedOn &&
      chats.some((c) => !!c.connectionRequestedAt)
      ? 'requested'
      : 'sent';
  }
  if (d) {
    const kept = afterAcceptState(d, person);
    if (kept && chats.some((c) => wroteAfter(c.connectionRequestedAt))) return 'replied';
    if (kept) return kept === 'waiting' ? 'requested' : 'accepted';
    if (sendsAfterAccept(d) || ['queued', 'approved', 'sending', 'handed_off'].includes(d.status))
      return 'sent';
  }
  if (b.outreach?.channel === 'email' && !person?.primaryEmail)
    return b.outreach.noAddress?.includes(person?.id ?? '') ? 'no_address' : 'needs_address';
  if (!d) return 'to_write';
  if (d.status === 'failed') return 'failed';
  if (!isCurrent(b, d)) return 'to_write';
  return needsLine(d) ? 'needs_line' : 'ready';
}

/** Everyone's standing in three reads, whatever the size of the batch: cheap enough to read live. */
export async function standings(b: BatchRow): Promise<Map<string, Standing>> {
  const [drafts, people, chats] = await Promise.all([
    draftsOf(b),
    db.people.bulkGet(b.personIds),
    db.chats.where('personId').anyOf(b.personIds).toArray(),
  ]);
  const byPerson = new Map<string, CoffeeChat[]>();
  for (const c of chats) byPerson.set(c.personId, [...(byPerson.get(c.personId) ?? []), c]);
  return new Map(
    b.personIds.map((id, i) => [
      id,
      standingOf(b, people[i] ?? undefined, drafts.get(id), byPerson.get(id) ?? []),
    ]),
  );
}

export type OutreachCounts = Record<Standing, number> & { total: number };
export interface OutreachStatus {
  total: OutreachCounts;
  groups: Record<string, OutreachCounts>;
}

const zero = (): OutreachCounts => ({
  total: 0,
  replied: 0,
  sent: 0,
  requested: 0,
  accepted: 0,
  failed: 0,
  ready: 0,
  needs_line: 0,
  to_write: 0,
  needs_address: 0,
  no_address: 0,
});

/** How many people stand where, in all and per group. Each person is counted once. */
export async function outreachStatus(batchId: string): Promise<OutreachStatus | undefined> {
  const b = await db.batches.get(batchId);
  if (!b) return undefined;
  const out: OutreachStatus = { total: zero(), groups: {} };
  for (const g of b.groups ?? []) out.groups[g.id] = zero();
  for (const [id, s] of await standings(b))
    for (const c of [out.total, out.groups[groupIdOf(b, id) ?? '']]) {
      if (!c) continue;
      c.total++;
      c[s]++;
    }
  return out;
}

export interface OutreachSummary {
  replied: string[];
  /** the message went, no answer yet */
  waiting: string[];
  /** the connection request is still pending */
  notAccepted: string[];
  /** everyone else: a draft, one that failed, someone with no address, someone who accepted and waits for a press */
  notSent: string[];
}

/** Each person in exactly one list, in the order given. Pure. */
export function summarize(standing: ReadonlyMap<string, Standing>): OutreachSummary {
  const out: OutreachSummary = { replied: [], waiting: [], notAccepted: [], notSent: [] };
  for (const [id, s] of standing)
    (s === 'replied'
      ? out.replied
      : s === 'sent'
        ? out.waiting
        : s === 'requested'
          ? out.notAccepted
          : out.notSent
    ).push(id);
  return out;
}

export async function outreachSummary(batchId: string): Promise<OutreachSummary | undefined> {
  const b = await db.batches.get(batchId);
  return b ? summarize(await standings(b)) : undefined;
}

// ---------- who to send to now ----------

interface Sendable {
  personId: string;
  draft: OutboundMessage;
  kind: SendKind;
}

/** Everyone whose message can go now: the ones who accepted first, then in the order of the groups. */
async function sendable(b: BatchRow): Promise<Sendable[]> {
  const [at, drafts, people] = await Promise.all([standings(b), draftsOf(b), db.people.bulkGet(b.personIds)]);
  const messageable =
    b.outreach?.channel === 'linkedin' ? await messageableAmong(people.filter((p) => !!p)) : null;
  const order = new Map((b.groups ?? []).map((g, i) => [g.id, i]));
  const rank = (id: string) =>
    at.get(id) === 'accepted' ? -1 : (order.get(groupIdOf(b, id) ?? '') ?? Number.MAX_SAFE_INTEGER);
  return b.personIds
    .filter((id) => ['ready', 'accepted', 'failed'].includes(at.get(id)!) && !needsLine(drafts.get(id)!))
    .map((id) => ({
      personId: id,
      draft: drafts.get(id)!,
      kind: (!messageable
        ? 'email'
        : at.get(id) === 'accepted' || messageable.has(id)
          ? 'message'
          : 'request') as SendKind,
    }))
    .sort((x, y) => rank(x.personId) - rank(y.personId));
}

/** It may have gone: sending it again could reach them twice, so that is only ever the student's own pick. */
export const mayHaveGone = (d: Pick<OutboundMessage, 'status' | 'error'> | undefined): boolean =>
  d?.status === 'failed' && (d.error === 'linkedin_unconfirmed' || d.error === 'gmail_unconfirmed');

/** The people picked to start with: in group order, up to what is left of today's safe amount of each kind. */
export async function defaultSendPick(batchId: string, now = new Date()): Promise<string[]> {
  const b = await db.batches.get(batchId);
  if (!b?.outreach) return [];
  const left = await outreachRoom(b.userId, b.outreach.channel, now);
  const people = await db.people.bulkGet(b.personIds);
  const bad = new Set(people.filter((p) => p?.emailConfidence === 'invalid').map((p) => p!.id));
  return (await sendable(b))
    .filter(
      (s) => !mayHaveGone(s.draft) && isCurrent(b, s.draft) && !(s.kind === 'email' && bad.has(s.personId)),
    )
    .filter((s) => left[s.kind]-- > 0)
    .map((s) => s.personId);
}

/** How many of a pick are over today's safe amount, by kind. All zero: it goes without a second question. */
export async function overSafe(batchId: string, personIds: string[], now = new Date()): Promise<PerKind> {
  const over = none();
  const b = await db.batches.get(batchId);
  if (!b?.outreach) return over;
  const room = await outreachRoom(b.userId, b.outreach.channel, now);
  const picked = new Set(personIds);
  for (const s of await sendable(b)) if (picked.has(s.personId) && --room[s.kind] < 0) over[s.kind]++;
  return over;
}

// ---------- the send ----------

export interface SendOutreachOptions {
  /** exactly who this press sends to; everyone else stays a draft */
  personIds: string[];
  /** the student chose, on this press, to go past today's safe amount */
  pastSafe?: boolean;
  onProgress?: (done: number, total: number) => void;
  /** Stop: the one on its way finishes, the rest stay drafts */
  signal?: AbortSignal;
  /** milliseconds to wait after one LinkedIn send before the next; by default a few seconds, none in the demo */
  gap?: (kind: SendKind) => number;
}

export interface SendOutreachResult {
  /** messages that went, by person */
  sent: string[];
  /** connection requests that went (or were already out), each message kept for when they accept */
  requested: string[];
  failed: { personId: string; error: string }[];
  /** picked, and still a draft: over the amount, or after Stop or LinkedIn's own limit */
  left: string[];
  stopped?: true;
  /** why the rest did not go, when a limit ended it */
  limitText?: string;
  /** nothing was tried */
  error?: string;
}

const between = (from: number, to: number) => Math.round((from + Math.random() * (to - from)) * 1_000);
const humanGap = (kind: SendKind) => (kind === 'request' ? between(10, 16) : between(4, 8));

/** Wait, unless the student presses Stop. */
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    if (ms <= 0 || signal?.aborted) return done();
    const end = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', end);
      done();
    };
    const t = setTimeout(end, ms);
    signal?.addEventListener('abort', end);
  });

/** The refusals that hold for everyone after this one too. */
const REQUEST_LIMITS = new Set(['daily_limit', 'weekly_limit', 'linkedin_limit', 'invite_limit']);
/** The same, as a request with a note says it (its error comes back as words). */
const REQUEST_LIMIT_WORDS = new Set([
  linkedinSendError('linkedin_invite_daily_cap'),
  linkedinSendError('linkedin_invite_weekly_cap'),
]);
/** Where someone who accepted stands because of the request itself. Anything else stops their message too. */
const AFTER_ACCEPT_FINE = new Set(['ready', 'wait', 'talking', 'in_flight', 'has_draft']);
const LINKEDIN_OFF = new Set(['linkedin_not_active']);

/** The batches a press is sending now, so a second press never sends anything twice. */
const sending = new Set<string>();

/** Send to the people picked. Only ever called from the student's press. */
export async function sendOutreach(batchId: string, opts: SendOutreachOptions): Promise<SendOutreachResult> {
  const out: SendOutreachResult = { sent: [], requested: [], failed: [], left: [] };
  const b = await db.batches.get(batchId);
  const user = b && (await db.users.get(b.userId));
  if (!b?.outreach || !user) return { ...out, error: 'That outreach is gone.' };
  if (sending.has(batchId)) return { ...out, error: 'This is already sending.' };
  sending.add(batchId);
  try {
    await sendPicked(user, b, opts, out);
    if (out.sent.length || out.requested.length)
      await changeBatch(batchId, (x) => {
        x.sentAt = new Date().toISOString();
      });
    return out;
  } finally {
    sending.delete(batchId);
  }
}

async function sendPicked(user: User, b: BatchRow, opts: SendOutreachOptions, out: SendOutreachResult) {
  const picked = new Set(opts.personIds);
  const pastSafe = !!opts.pastSafe;
  const room = await outreachRoom(user.id, b.outreach!.channel, new Date(), { pastSafe });
  const all = (await sendable(b)).filter((s) => picked.has(s.personId));
  // messages first: they reach someone today
  const order: SendKind[] = ['email', 'message', 'request'];
  const go: Sendable[] = [];
  for (const kind of order)
    for (const s of all.filter((x) => x.kind === kind))
      if (room[kind]-- > 0) go.push(s);
      else out.left.push(s.personId);
  const over = new Set<SendKind>();
  const gap = opts.gap ?? (usesMockConnectors(user.id) ? () => 0 : humanGap);
  for (const [i, s] of go.entries()) {
    if (opts.signal?.aborted) {
      out.stopped = true;
      out.left.push(...go.slice(i).map((x) => x.personId));
      return;
    }
    if (over.has(s.kind)) {
      out.left.push(s.personId);
      continue;
    }
    opts.onProgress?.(i + 1, go.length);
    const r = await sendOne(user, b, s, pastSafe).catch(
      (): One => ({ error: 'That did not work. Try again.' }),
    );
    if ('went' in r) (r.went === 'request' ? out.requested : out.sent).push(s.personId);
    else if (r.limit) {
      over.add(s.kind);
      out.limitText = r.error;
      out.left.push(s.personId);
      if (r.limit === 'all') {
        out.left.push(...go.slice(i + 1).map((x) => x.personId));
        return;
      }
      continue;
    } else out.failed.push({ personId: s.personId, error: r.error });
    if (s.kind !== 'email' && i < go.length - 1) await wait(gap(s.kind), opts.signal);
  }
}

type One = { went: 'message' | 'request' } | { error: string; limit?: 'kind' | 'all' };

async function sendOne(user: User, b: BatchRow, s: Sendable, pastSafe: boolean): Promise<One> {
  const now = new Date();
  const person = await db.people.get(s.personId);
  const draft = await db.outbound.get(s.draft.id);
  if (!person || !draft || (draft.status !== 'draft' && draft.status !== 'failed'))
    return { error: 'That draft is gone.' };
  // they may have written, or been written to, since this was drafted
  const state = await recipientState(user, person, now, {
    linkedIn: true,
    only: b.outreach!.channel,
    ownDraftIds: new Set(b.draftIds),
  });
  const fine = afterAcceptState(draft, person) ? AFTER_ACCEPT_FINE.has(state.state) : state.state === 'ready';
  if (!fine) return { error: stateWords(state, person.firstName) ?? 'They cannot get this now.' };
  // changed in another tab since the press
  const at = await db.batches.get(b.id);
  if (draft.status === 'draft' && at && !isCurrent(at, draft))
    return { error: 'What this group is told changed. Look at it again first.' };
  if (s.kind !== 'request') return sendMessage(user, b, draft, pastSafe, 'message');
  // a note goes with the request only when the student asked for one and LinkedIn still takes them
  if (b.outreach!.withNote && !(await noteLimitKnown(user.id, now))) {
    const r = await sendMessage(user, b, draft, pastSafe, 'request');
    if ('went' in r || r.limit) return r;
    const after = await db.outbound.get(draft.id);
    const refused = [r.error, after?.error].some(
      (e) => e === NOTE_LIMIT_CODE || requestTrouble(e) === 'note_limit',
    );
    if (!refused) return r;
    await rememberNoteLimit(user.id, now);
  }
  const words = (draft.bodyFinal ?? draft.bodyDraft).trim();
  // written as a note with a follow-up behind it: without the note, the follow-up is the message
  const follow = b.outreach!.withNote ? await followUpFor(person.id) : undefined;
  const text = follow?.noteDraftId === draft.id ? follow.text : words;
  const r = await sendRequestWithoutNote(user, draft.id, text, now, {
    alone: true,
    ...(pastSafe ? { pastSafe: true } : {}),
  });
  // they had accepted already: nothing to wait for, so their message goes as one
  if (r.ok)
    return r.state === 'waiting' ? { went: 'request' } : sendMessage(user, b, draft, pastSafe, 'message');
  return {
    error: r.error,
    ...(r.code && REQUEST_LIMITS.has(r.code) ? { limit: 'kind' as const } : {}),
    ...(r.code && LINKEDIN_OFF.has(r.code) ? { limit: 'all' as const } : {}),
  };
}

async function sendMessage(
  user: User,
  b: BatchRow,
  draft: OutboundMessage,
  pastSafe: boolean,
  went: 'message' | 'request',
): Promise<One> {
  const [r] = await sendBatchNow(user, b.id, [draft], undefined, pastSafe ? { pastSafe: true } : {});
  if (!r) return { error: 'That did not work. Try again.' };
  if (r.ok) return { went };
  return {
    error: r.error,
    ...(r.overLimit || REQUEST_LIMIT_WORDS.has(r.error) ? { limit: 'kind' as const } : {}),
  };
}
