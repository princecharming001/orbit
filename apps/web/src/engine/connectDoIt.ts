/**
 * "Do it" on a LinkedIn connection request card (the suggestion strip, engine/nextActions.ts), done on the card itself:
 * nothing opens and nobody is taken to a page.
 *
 *   1. `connectOffer`: a quiet "Warm up first?" only when a warm-up makes sense (a stranger known only from LinkedIn
 *      who has never been warmed up, with warm-ups offered for them). Otherwise straight to step 2.
 *   2. `sendConnectionRequestNow`: the student's own press sends the request with its note (at most
 *      LINKEDIN_NOTE_TARGET characters) and approves the follow-up that goes about 5 to 15 minutes after they accept
 *      (engine/afterAccept.ts: the same press approves its exact words). Both are written for them; the follow-up is
 *      the same default the two-step draft card shows. Nothing goes without this press, and nothing else goes.
 *
 * When the request cannot go, the answer is one plain line and the one useful step (Connect LinkedIn, Write a
 * message), never a dead end. The warm-up start itself is the existing one (components/StartWarmUp.tsx).
 */
import {
  DRAFT_AFTER_ACCEPT,
  fitNote,
  LINKEDIN_NOTE_TARGET,
  linkedinActivityOf,
  type OutboundMessage,
  type Person,
  type User,
} from '@orbit/core';
import { db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import { defaultFollowUp, followUpFor, saveFollowUp, writeFollowUp } from './afterAccept';
import { noteLimitKnown, sendRequestWithoutNote } from './blankRequest';
import { composeDraft, moveDraftToChannel } from './drafts';
import { linkedInSendWay } from './linkedinLive';
import { messageableOnLinkedIn } from './linkedinReach';
import {
  ALREADY_INVITED_TEXT,
  LINKEDIN_BLOCKS,
  type LinkedInBlock,
  NOTE_LIMIT_TEXT,
  requestTrouble,
} from './linkedinSendWords';
import { type ConnectPress, finishPressed, keepPressed } from './pressed';
import { approveAndSend, UNDO_WINDOW_MS } from './send';
import { orbitRunsWarmUp } from './warmupAuto';

/**
 * Whether this person can be messaged on LinkedIn right now, so a connection request is not what to send: they are a
 * connection, or the student already writes with them there (core's one "can message on LinkedIn" rule). The ONE place
 * the card asks this question.
 */
export function canMessageDirectly(person: Parameters<typeof messageableOnLinkedIn>[0]): Promise<boolean> {
  return messageableOnLinkedIn(person);
}

/** Whether Orbit is already waiting on a request to this person (one went from Orbit and they have not accepted). */
async function requestWaiting(personId: string): Promise<boolean> {
  const chats = await db.chats.where('personId').equals(personId).toArray();
  return chats.some((c) => !!c.connectionRequestedAt && !c.archivedAt);
}

/** How active someone is on LinkedIn: frequent recent posts (`active`), few or none (`quiet`), or not known. */
export type LinkedInActivity = 'active' | 'quiet' | 'unknown';

/**
 * The ONE place the card reads how active a person is on LinkedIn: the warm-up rule's shared reader
 * (`linkedinActivityOf` in core warmup/activity.ts), which reads the verdict Orbit stored when it last read their posts
 * and answers `unknown` when it never read them, or too long ago.
 */
export function linkedinActivityNow(person: object, now: Date = new Date()): LinkedInActivity {
  return linkedinActivityOf(person as Pick<Person, 'linkedinActivity'>, now);
}

/**
 * What Do it does first: `warm_up_first` shows the quiet "Warm up first?" line, `send` goes straight to the request.
 * A warm-up is worth offering only for someone known to be active on LinkedIn (`linkedinActivityNow`: unknown and
 * quiet go straight to the request), not warmed up before (no warm-up running or done), when Orbit offers one for
 * them: the same test the Warm up button on their page uses (`orbitRunsWarmUp`).
 */
export async function connectOffer(
  user: Pick<User, 'id'>,
  personId: string,
): Promise<'warm_up_first' | 'send'> {
  const person = await db.people.get(personId);
  if (!person || (await canMessageDirectly(person)) || (await requestWaiting(personId))) return 'send';
  if (linkedinActivityNow(person) !== 'active') return 'send';
  const chats = await db.chats.where('personId').equals(personId).toArray();
  if (chats.some((c) => !!c.warmUp || c.stage === 'warming')) return 'send';
  return (await orbitRunsWarmUp(user, personId).catch(() => false)) ? 'warm_up_first' : 'send';
}

/** The one step a refused card offers. */
export type ConnectFix =
  | { kind: 'connect_linkedin'; label: string; to: string }
  | { kind: 'write_message'; label: string }
  | { kind: 'send_blank'; label: string };

export type ConnectOutcome =
  | {
      kind: 'sent';
      /** "Request sent to Charlize. Your message goes out soon after they accept." */
      text: string;
    }
  | { kind: 'undone' }
  | { kind: 'refused'; text: string; fix?: ConnectFix };

const refuse = (text: string, fix?: ConnectFix): ConnectOutcome => ({ kind: 'refused', text, fix });
/** Connect (or Reconnect) LinkedIn, for the blocks that have that fix; none for "try again in a moment" ones. */
const connectFix = (block: LinkedInBlock = 'not_connected'): ConnectFix | undefined => {
  const fix = LINKEDIN_BLOCKS[block].fix;
  return fix
    ? {
        kind: 'connect_linkedin',
        label: block === 'not_connected' ? 'Connect LinkedIn' : fix.label,
        to: fix.to,
      }
    : undefined;
};

/** "Request sent to Charlize. Your message goes out soon after they accept." */
export function requestSentWords(first: string, followUp: boolean): string {
  return followUp
    ? `Request sent to ${first}. Your message goes out soon after they accept.`
    : `Request sent to ${first}. Orbit writes your follow-up when ${first} accepts.`;
}

const NOT_CONNECTED_LINE = 'LinkedIn is not connected. Connect it to send requests from Orbit.';

const inFlight = new Map<string, Promise<ConnectOutcome>>();

/** A request that is written and waiting for the student's press of Send request. Nothing has gone. */
export type PreparedRequest = {
  draftId: string;
  /** this press started the draft (so Cancel drops it again) */
  fresh: boolean;
  first: string;
  /** the note, at most LINKEDIN_NOTE_TARGET characters */
  note: string;
  /** the message that goes after they accept */
  followUp: string;
  /** this month's LinkedIn notes are known to be used up: the request goes without a note */
  noteLimit: boolean;
};

export type Prepared =
  | { kind: 'ready'; request: PreparedRequest }
  | Extract<ConnectOutcome, { kind: 'refused' }>;

/**
 * Step one of the press: check that a request can go, and write the note and the follow-up for the student to read.
 * Nothing is sent. A refusal is one plain line and its one useful step. A fresh draft made here is dropped again when
 * the request cannot go (`discardPrepared` drops it if the student cancels).
 */
export async function prepareConnectionRequest(user: User, personId: string): Promise<Prepared> {
  const person = await db.people.get(personId);
  if (!person || person.userId !== user.id)
    return refuse('This person is not in your list any more.') as Prepared;
  const first = person.firstName || person.displayName.split(/\s+/)[0] || 'them';
  if (person.doNotContact)
    return refuse(`${first} asked not to be contacted, so Orbit sends nothing.`) as Prepared;
  if (await canMessageDirectly(person))
    return refuse(`You can already message ${first} on LinkedIn.`, {
      kind: 'write_message',
      label: 'Write a message',
    }) as Prepared;
  if (await requestWaiting(personId)) return refuse(`Your request to ${first} is still waiting.`) as Prepared;

  const composed = await composeDraft(user, personId, 'outreach', {
    channel: 'linkedin',
    confirmed: true,
    skipWarmUp: true,
  });
  if (composed.kind === 'no_way_to_reach' || composed.kind === 'no_person')
    return refuse(`Orbit has no LinkedIn page for ${first}.`) as Prepared;
  if (composed.kind !== 'draft')
    return refuse(`Orbit could not write the request to ${first}. Try again.`) as Prepared;
  let draft: OutboundMessage = composed.draft;
  if (draft.channel !== 'linkedin') {
    // an email to them was started first: it moves to LinkedIn only when it is still Orbit's own words
    const moved = await moveDraftToChannel(user, draft.id, 'linkedin');
    if (!moved) return refuse(`You started an email to ${first}. Finish it on their page.`) as Prepared;
    draft = moved;
  }
  const fresh = !composed.reopened;

  // the way out: Orbit sends it from the student's LinkedIn, or says why it cannot (never a silent hand-off)
  const way = await linkedInSendWay(user, person, draft.id, { now: true });
  if (!way.inApp) {
    if (fresh) await db.outbound.delete(draft.id).catch(() => undefined);
    const notConnected = !way.reason || way.reason === 'not_connected';
    return refuse(
      notConnected ? NOT_CONNECTED_LINE : (way.text ?? NOT_CONNECTED_LINE),
      connectFix(way.reason),
    ) as Prepared;
  }

  // the note: Orbit's words (or the student's, if they changed them), at most the free-account length
  const note = fitNote((draft.bodyFinal ?? draft.bodyDraft).trim(), LINKEDIN_NOTE_TARGET);
  // the follow-up kept with it: their own words if they wrote some for this note, else the default the card shows
  const kept = await followUpFor(personId).catch(() => undefined);
  const followUp = kept?.text.trim() || (await writeFollowUp(user, person, { note }));
  const noteLimit = await noteLimitKnown(user.id).catch(() => false);
  return { kind: 'ready', request: { draftId: draft.id, fresh, first, note, followUp, noteLimit } };
}

/** The student cancelled the composer: a draft this press started goes away, nothing else changes. */
export async function discardPrepared(req: Pick<PreparedRequest, 'draftId' | 'fresh'>): Promise<void> {
  if (!req.fresh) return;
  const row = await db.outbound.get(req.draftId).catch(() => undefined);
  if (row && row.status === 'draft') await db.outbound.delete(req.draftId).catch(() => undefined);
}

/**
 * Send the connection request now, on the student's press of Send request, with the note and the follow-up as they
 * wrote them. Two presses in a row send once (the second gets the first's answer). `onQueued` is told when the send
 * waits out its short undo window, with the draft's id, so the card can offer Undo for exactly that long.
 */
export function sendPreparedRequest(
  user: User,
  personId: string,
  req: Pick<PreparedRequest, 'draftId' | 'first' | 'noteLimit'> & { note: string; followUp: string },
  opts: { onQueued?: (draftId: string) => void; blank?: boolean } = {},
): Promise<ConnectOutcome> {
  const key = `${user.id}:${personId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const p = sendPrepared(user, personId, req, opts).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** Prepare and send in one go, with the words as written for them (no composer). Two presses send once. */
export async function sendConnectionRequestNow(
  user: User,
  personId: string,
  opts: { onQueued?: (draftId: string) => void; blank?: boolean } = {},
): Promise<ConnectOutcome> {
  const key = `${user.id}:${personId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const p = (async (): Promise<ConnectOutcome> => {
    const prepared = await prepareConnectionRequest(user, personId);
    if (prepared.kind !== 'ready') return prepared;
    return sendPrepared(user, personId, prepared.request, opts);
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function sendPrepared(
  user: User,
  personId: string,
  req: Pick<PreparedRequest, 'draftId' | 'first' | 'noteLimit'> & { note: string; followUp: string },
  opts: { onQueued?: (draftId: string) => void; blank?: boolean },
): Promise<ConnectOutcome> {
  const { draftId, first } = req;
  const row = await db.outbound.get(draftId);
  if (!row || row.userId !== user.id) return refuse('This request is not waiting any more. Press again.');
  const note = fitNote(req.note.trim(), LINKEDIN_NOTE_TARGET);
  if (!note) return refuse('Write a note first, or send the request without one.', undefined);
  const person = await db.people.get(personId);
  const follow =
    req.followUp.trim() ||
    (person ? await writeFollowUp(user, person, { note }) : defaultFollowUp(first, undefined, { note }));
  await saveFollowUp(personId, follow, draftId);

  if (opts.blank || req.noteLimit) {
    const r = await sendRequestWithoutNote(user, draftId, note);
    if (!r.ok) return refuse(r.error);
    return { kind: 'sent', text: r.text };
  }

  const send = () => approveAndSend(user, draftId, note);
  const press: ConnectPress = {
    kind: 'connect',
    id: draftId,
    userId: user.id,
    at: new Date().toISOString(),
    who: first,
    personId,
    note,
    followUp: follow,
    draftWas: true,
    askOnNoteLimit: true,
  };
  // an account's request is kept until the server has answered, for a page that goes away in the middle
  if (isServerUser(user.id)) await keepPressed(press);
  const r = isServerUser(user.id) ? await finishPressed(press, send) : await send();
  if (!r.ok) {
    const trouble = requestTrouble(r.error);
    if (trouble === 'already_invited') return refuse(ALREADY_INVITED_TEXT);
    if (trouble === 'note_limit')
      return refuse(NOTE_LIMIT_TEXT, { kind: 'send_blank', label: 'Send without a note' });
    return refuse(r.error, r.linkedin ? connectFix(r.linkedin) : undefined);
  }
  if (r.status === 'handed_off') {
    // Orbit was meant to send it itself (checked above); a hand-off here would open LinkedIn, which this card never does
    await db.outbound.update(draftId, { status: 'draft', handoffVia: undefined, queuedAt: undefined });
    return refuse('Orbit could not send this itself just now. Try again in a moment.');
  }
  if (r.status === 'queued' || r.status === 'scheduled') {
    // waiting out the undo window (or LinkedIn was busy): the card keeps its sent line, with Undo, until it has gone
    opts.onQueued?.(draftId);
    const settled = await untilSent(draftId);
    if (settled.kind === 'undone') return { kind: 'undone' };
    if (settled.kind === 'failed') return refuse(settled.error);
  }
  return { kind: 'sent', text: requestSentWords(first, await followUpKept(personId)) };
}

/** Whether the follow-up was approved with the request (waiting for them to accept), for the line on the card. */
async function followUpKept(personId: string): Promise<boolean> {
  const rows = await db.outbound.where('personId').equals(personId).toArray();
  return rows.some((o) => o.error === DRAFT_AFTER_ACCEPT && o.status === 'draft' && !!o.afterAccept?.hash);
}

type Settled = { kind: 'sent' } | { kind: 'undone' } | { kind: 'failed'; error: string };

/** Watch a queued send until it has gone, was undone, or failed (a minute at most: then it is left to the outbox). */
async function untilSent(draftId: string): Promise<Settled> {
  const until = Date.now() + UNDO_WINDOW_MS + 50_000;
  while (Date.now() < until) {
    const row = await db.outbound.get(draftId);
    if (!row) return { kind: 'failed', error: 'Orbit could not send this just now. Try again in a moment.' };
    if (row.status === 'sent') return { kind: 'sent' };
    if (row.status === 'draft' || row.status === 'cancelled') return { kind: 'undone' };
    if (row.status === 'failed')
      return {
        kind: 'failed',
        error: row.error || 'LinkedIn did not take it just now. Try again in a moment.',
      };
    await new Promise((r) => setTimeout(r, 400));
  }
  return { kind: 'sent' };
}
