/**
 * One connection request, sent the same way from everywhere a student presses Connect (the owner's rule: "whenever
 * sending a connection request across the app"). The composer (components/ConnectComposer.tsx) shows two boxes,
 * both filled in already, and one button:
 *
 *   Note              the words that go with the request, at most LINKEDIN_NOTE_TARGET (200) characters. Empty sends
 *                     the request with no note. Greyed out when this month's notes are used up (`outOfNotes`).
 *   When they accept  the follow-up, approved by the same press to go on its own about 5 to 15 minutes after they
 *                     accept (core linkedin/afterAccept.ts). Empty sends no follow-up.
 *
 * `connectWords` fills both at once from the template (the same words a first LinkedIn draft to them starts with,
 * engine/brief.ts `connectionNoteDraft`, and the follow-up from engine/afterAccept.ts `defaultFollowUp`), so the boxes
 * never wait; `betterConnectWords` asks the model path when there is one, and the composer swaps it in only when the
 * student has not started typing. A warm-up's request takes its note from the same place (`connectNoteFor`) and its
 * follow-up from the same sentence (core `followUpWords`, which also names the post the warm-up liked), so the
 * words match.
 *
 * `sendConnectRequest` is the press. It sends nothing on its own and every check that holds for a LinkedIn send holds
 * here (do not contact, a request already out, the day's limits, LinkedIn not connected, the server's own stops).
 * A note LinkedIn refuses for the monthly limit is remembered (engine/blankRequest.ts) and the request goes again,
 * once, with no note, the follow-up kept.
 */
import type { LinkedInFacts, OutboundMessage, Person, User } from '@orbit/core';
import {
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  fitNote,
  joinNoteAndFollowUp,
  LINKEDIN_NOTE_TARGET,
  linkedinReach,
  newId,
  plainWhyThem,
  suggestedWhyThem,
} from '@orbit/core';
import { audit } from '../db/repo';
import { db } from '../db/schema';
import { callBehind } from '../integrations/behind';
import { isServerUser } from '../integrations/orbitApi';
import { defaultFollowUp, keepFollowUpAfterRequest, saveFollowUp, writeFollowUp } from './afterAccept';
import { noteLimitKnown, sendRequestWithoutNote } from './blankRequest';
import { connectionNoteDraft } from './brief';
import { lateNotice } from './lateNotice';
import { linkedInSendWay, sendLinkedInLive } from './linkedinLive';
import { linkedinFactsFor } from './linkedinReach';
import { blockForStatus, LINKEDIN_BLOCKS, type LinkedInFix, requestTrouble } from './linkedinSendWords';
import { type ConnectPress, finishPressed, forgetPressed, keepPressed } from './pressed';
import { talkedAlready } from './relationship';
import { approveAndSend, checkSendAllowed } from './send';
import { addSourced, connectSourced } from './sourcing';

/** Who the request is for: someone in People, or a search row not saved yet (saved on the press). */
export type ConnectWho =
  | { personId: string }
  | {
      recommendationId: string;
      name: string;
      title?: string;
      company?: string;
      headline?: string;
      linkedinUrl?: string;
    };

export interface ConnectWords {
  note: string;
  followUp: string;
}

/** Why the request cannot go from here right now, in one line, with the one useful thing to do when there is one. */
export interface ConnectBlock {
  text: string;
  fix?: LinkedInFix;
}

export interface ConnectState {
  /** LinkedIn refused a note for its monthly limit lately: no note box shows and the request goes without */
  outOfNotes: boolean;
  block?: ConnectBlock;
}

/**
 * What a person gets: Connect (a request), Write (they can be messaged), Requested (one is waiting), Accept (they
 * asked the student; that is done on LinkedIn), or neither.
 */
export type ConnectOrWrite = 'connect' | 'write' | 'requested' | 'accept' | 'none';

/**
 * The one place that decides whether someone gets Connect or Write, on the one LinkedIn rule (core linkedin/reach.ts,
 * `linkedinReach`): Write for a connection or anyone with an open LinkedIn conversation (they wrote, or the student
 * wrote a real message), so a person the student already messages is never offered a request. Requested: a request
 * from the student is still waiting. Accept: theirs is waiting for the student. Connect: on LinkedIn and none of
 * those. None: no LinkedIn profile. `connected` is a 1st-degree connection a search found, before Orbit has them.
 */
export function connectOrWrite(
  person: Pick<Person, 'linkedinConnectedOn' | 'linkedinUrl' | 'linkedinSlug' | 'linkedinMemberId'> & {
    connected?: boolean;
  },
  facts: LinkedInFacts = {},
): ConnectOrWrite {
  if (person.connected) return 'write';
  const move = linkedinReach(person, facts).move;
  return move === 'message' ? 'write' : move === 'wait' ? 'requested' : move;
}

/** The decision for someone in People, read from the database (the facts linkedinReach reads). */
export async function connectOrWriteFor(personId: string): Promise<ConnectOrWrite> {
  const person = await db.people.get(personId);
  if (!person) return 'none';
  return connectOrWrite(person, await linkedinFactsFor(person));
}

/** A search row as a person the template can write to (never saved). */
function transientPerson(
  user: Pick<User, 'id'>,
  who: Extract<ConnectWho, { recommendationId: string }>,
): Person {
  const parts = who.name.trim().split(/\s+/);
  const at = new Date().toISOString();
  return {
    id: `row_${who.recommendationId}`,
    userId: user.id,
    displayName: who.name,
    firstName: parts[0] ?? who.name,
    lastName: parts.slice(1).join(' ') || undefined,
    nameNormalized: who.name.toLowerCase(),
    emails: [],
    linkedinUrl: who.linkedinUrl,
    currentTitle: who.title,
    currentOrganizationRaw: who.company,
    headline: who.headline,
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as unknown as Person;
}

async function personOf(user: Pick<User, 'id'>, who: ConnectWho): Promise<Person | undefined> {
  if ('personId' in who) return db.people.get(who.personId);
  return transientPerson(user, who);
}

const firstOf = (p: Pick<Person, 'firstName' | 'displayName'>) =>
  p.firstName || p.displayName.split(/\s+/)[0] || 'them';

/** A note no longer than a free account's 200 characters, cut at a sentence (core fitNote). */
export function fitConnectNote(text: string): string {
  return fitNote(text.trim(), LINKEDIN_NOTE_TARGET);
}

/** The note Orbit writes, the "Why them" line filled the way the draft card fills it when only the student knows. */
async function noteFor(user: User, person: Person, model: boolean): Promise<string | undefined> {
  const plain = await connectionNoteDraft(user, person, { model }).catch(() => undefined);
  if (plain) return fitConnectNote(plain.note);
  const connection =
    suggestedWhyThem({
      headline: person.headline,
      title: person.currentTitle,
      org: person.currentOrganizationRaw,
    }) ?? plainWhyThem();
  const filled = await connectionNoteDraft(user, person, { model, inputs: { connection } }).catch(
    () => undefined,
  );
  return filled ? fitConnectNote(filled.note) : undefined;
}

/** A short true note when the template has nothing to go on: never empty, never a blank to fill. */
function plainNote(user: Pick<User, 'firstName' | 'fullName'>, first: string): string {
  const me = user.firstName || user.fullName?.split(/\s+/)[0] || '';
  return fitConnectNote(
    `Hi ${first}, curious what you wish you'd known starting out. Would be glad to connect.${me ? ` ${me}` : ''}`,
  );
}

/** The note to someone the student already talks to elsewhere: nothing about who they are, they know. */
function knownNote(user: Pick<User, 'firstName' | 'fullName'>, first: string): string {
  const me = user.firstName || user.fullName?.split(/\s+/)[0] || '';
  return fitConnectNote(`Hey ${first}, figured we should be connected on here too.${me ? ` ${me}` : ''}`);
}

/**
 * Both boxes, filled at once from the template (no model call): the note a first LinkedIn draft to them would start
 * with, and the follow-up for after they accept.
 */
export async function connectWords(user: User, who: ConnectWho): Promise<ConnectWords> {
  const person = await personOf(user, who);
  const first = person ? firstOf(person) : 'there';
  const note = person ? await connectNoteFor(user, person) : plainNote(user, first);
  return { note, followUp: await followUpWith(user, person, first, note) };
}

/**
 * The follow-up box's words: written knowing the note goes with the request, or, when this month's notes are used
 * up and the request goes blank, as the whole first message (who the student is, the tie, the ask).
 */
async function followUpWith(user: User, person: Person | undefined, first: string, note: string) {
  if (!person) return defaultFollowUp(first);
  // the two already talk: a stranger's thank-you after the accept would read wrong, so none is kept unless written
  if (await talkedAlready(user.id, person).catch(() => false)) return '';
  const outOfNotes = await noteLimitKnown(user.id).catch(() => false);
  return writeFollowUp(user, person, { note: outOfNotes ? '' : note });
}

/**
 * The note alone, from the template: what the Note box starts with. A warm-up writes its request's note here too
 * (engine/warmupSend.ts `warmUpWords`), so Connect and Warm up say the same thing to the same person.
 */
export async function connectNoteFor(user: User, person: Person): Promise<string> {
  // someone the student already writes to or has met is not introduced to them again
  if (await talkedAlready(user.id, person).catch(() => false)) return knownNote(user, firstOf(person));
  return (await noteFor(user, person, false)) || plainNote(user, firstOf(person));
}

/**
 * The model's note, when there is a model and its draft passes the same checks as the template's. Undefined when it
 * would only say the same thing (no model, or it fell back to the template).
 */
export async function betterConnectWords(user: User, who: ConnectWho): Promise<ConnectWords | undefined> {
  const person = await personOf(user, who);
  if (!person || (await talkedAlready(user.id, person).catch(() => false))) return undefined;
  const r = await connectionNoteDraft(user, person, { model: true }).catch(() => undefined);
  if (!r || r.generatedBy !== 'llm') return undefined;
  const note = fitConnectNote(r.note);
  return { note, followUp: await followUpWith(user, person, firstOf(person), note) };
}

/** Whether Orbit can send a LinkedIn request from here, and the one line why not. */
async function linkedInBlock(user: Pick<User, 'id'>, person?: Person): Promise<ConnectBlock | undefined> {
  if (isServerUser(user.id)) {
    const { freshLinkedinStatus } = await import('./serverSync');
    const { status, asked } = await freshLinkedinStatus().catch(() => ({ status: undefined, asked: false }));
    if (!asked) return { text: LINKEDIN_BLOCKS.unavailable.text };
    const block = blockForStatus(status);
    return block ? LINKEDIN_BLOCKS[block] : undefined;
  }
  const way = await linkedInSendWay(user, person && !person.id.startsWith('row_') ? person : undefined);
  return way.inApp ? undefined : LINKEDIN_BLOCKS.not_connected;
}

/**
 * What the composer shows before the press: whether the notes are used up, and anything that stops the request (said
 * in one line; Send request is off, or the fix takes its place).
 */
export async function connectState(user: User, who: ConnectWho, now = new Date()): Promise<ConnectState> {
  const outOfNotes = await noteLimitKnown(user.id, now);
  const person = await personOf(user, who);
  const first = person ? firstOf(person) : 'them';
  if ('personId' in who) {
    if (!person) return { outOfNotes, block: { text: 'Orbit does not have this person any more.' } };
    if (person.doNotContact)
      return { outOfNotes, block: { text: 'They asked not to be contacted, so Orbit sends nothing.' } };
    const decided = await connectOrWriteFor(person.id);
    if (decided === 'requested')
      return { outOfNotes, block: { text: `Your request to ${first} is still waiting.` } };
    if (decided === 'write')
      return {
        outOfNotes,
        block: { text: `You are already connected with ${first}. Write to them instead.` },
      };
    if (decided === 'accept')
      return { outOfNotes, block: { text: `${first} sent you a request. Accept it on LinkedIn.` } };
    if (decided === 'none')
      return { outOfNotes, block: { text: `Orbit has no LinkedIn profile for ${first}.` } };
  }
  const li = await linkedInBlock(user, person);
  if (li) return { outOfNotes, block: li };
  if ('personId' in who) {
    const allowed = await checkSendAllowed(user.id, who.personId, 'linkedin', 'outreach', now).catch(
      () => undefined,
    );
    if (allowed && !allowed.allowed) return { outOfNotes, block: { text: allowed.reason ?? 'Not now.' } };
  }
  return { outOfNotes };
}

export type ConnectResult =
  | {
      ok: true;
      personId: string;
      /** a request went on this press (false: one was already out, which counts as requested) */
      sent: boolean;
      /** a request from the student is waiting with them now */
      requested: boolean;
      /** the note went with it */
      noteWent: boolean;
      /** LinkedIn refused the note for its limit, so the request went again with none */
      fellBack?: boolean;
      /** what happened, in one line for the toast */
      text: string;
    }
  | { ok: false; error: string; personId?: string };

/**
 * "Request sent to Jane. Your message goes out soon after they accept." `noteLost`: the student wrote a note and
 * LinkedIn's monthly limit kept it from going. With no note written (its box is hidden when the notes are used up)
 * there is nothing to report, so notes are not mentioned.
 */
export function sentWords(first: string, followUp: boolean, noteLost = false): string {
  const lead = noteLost
    ? `Request sent to ${first} without the note, since LinkedIn limits those each month.`
    : `Request sent to ${first}.`;
  return followUp ? `${lead} Your message goes out soon after they accept.` : lead;
}

/** A LinkedIn draft of the student's own, to this person, holding `body` (the note, or the follow-up to keep). */
async function ownDraft(
  user: User,
  person: Person,
  body: string,
  kind: OutboundMessage['kind'],
  /** the press's own id for it: asked again, it is this same draft */
  id = newId('out'),
) {
  const chat = (await db.chats.where('personId').equals(person.id).toArray())
    .filter((c) => !c.archivedAt && c.stage !== 'archived')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const now = new Date().toISOString();
  const msg: OutboundMessage = {
    id,
    userId: user.id,
    personId: person.id,
    chatId: chat?.id,
    ...(chat?.goalId ? { goalId: chat.goalId } : {}),
    channel: 'linkedin',
    kind,
    toLinkedinUrl: person.linkedinUrl,
    bodyDraft: body,
    status: 'draft',
    generatedBy: 'template',
    draftedAt: now,
    createdAt: now,
  };
  await db.outbound.put(msg);
  return msg;
}

/** A draft that did not go is dropped: the composer keeps the words for another try. */
async function dropDraft(id: string) {
  await db.outbound.update(id, { status: 'cancelled' }).catch(() => undefined);
}

/** One request with nothing on it and nothing kept: the server's /source/connect, or LinkedIn live here. */
async function bareRequest(
  user: User,
  person: Person,
  now: Date,
): Promise<{ ok: true; sent: boolean } | { ok: false; error: string }> {
  if (isServerUser(user.id)) {
    const sync = await import('./serverSync');
    await sync.flushQueue().catch(() => undefined);
    const personId = sync.serverIdOf(person.id);
    if (!personId) return { ok: false, error: 'Orbit has not saved them to your account yet.' };
    const r = await callBehind('/source/connect', { personId });
    if (!r.ok) return { ok: false, error: r.message };
    await sync.pullNow(user.id).catch(() => undefined);
    const { sent, code, reason } = r.value;
    if (sent || code === 'already_requested' || code === 'unconfirmed') return { ok: true, sent };
    return {
      ok: false,
      error: (reason ?? 'LinkedIn would not take the request.').replace(
        /\s*Saved to People( instead)?\.$/,
        '',
      ),
    };
  }
  const r = await sendLinkedInLive(user, person, '', true);
  if (!r.ok && r.code !== 'already_invited') return { ok: false, error: r.error };
  const chats = (await db.chats.where('personId').equals(person.id).toArray()).filter((c) => !c.archivedAt);
  const chat = chats.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (chat && !chat.connectionRequestedAt) {
    await db.chats.update(chat.id, {
      connectionRequestedAt: now.toISOString(),
      outreachChannel: chat.outreachChannel ?? 'linkedin',
      updatedAt: now.toISOString(),
    });
    if (chat.stage === 'identified') {
      const { applyStage } = await import('./stages');
      await applyStage(
        { ...chat, connectionRequestedAt: now.toISOString() },
        'warming',
        'user',
        'connection request sent',
        { now },
      ).catch(() => undefined);
    }
  }
  await audit(user.id, 'linkedin.invite', {
    objectTable: 'people',
    objectId: person.id,
    metadata: { via: 'connect.composer', note: false, sent: r.ok },
  }).catch(() => undefined);
  return { ok: true, sent: r.ok };
}

/**
 * No note (left empty, or the notes are used up): the request on its own, and the follow-up, when there is one, kept
 * as the student's draft to go about 5 minutes after they accept (engine/blankRequest.ts, approved by this press).
 */
async function withoutNote(
  user: User,
  person: Person,
  followUp: string,
  now: Date,
  draft?: OutboundMessage,
  /** the id for the follow-up's draft when there is none yet */
  id?: string,
): Promise<{ ok: true; sent: boolean } | { ok: false; error: string }> {
  if (!followUp) {
    if (draft) await dropDraft(draft.id);
    return bareRequest(user, person, now);
  }
  let keep = draft;
  if (keep) {
    // the note did not go: the draft holds the follow-up now, and nothing else is kept for later
    await saveFollowUp(person.id, '', keep.id).catch(() => undefined);
    await db.outbound.update(keep.id, { bodyDraft: followUp, bodyFinal: undefined, kind: 'bump' });
  } else keep = await ownDraft(user, person, followUp, 'bump', id);
  const r = await sendRequestWithoutNote(user, keep.id, followUp, now, { alone: true });
  if (!r.ok) {
    await dropDraft(keep.id);
    return { ok: false, error: r.error };
  }
  return { ok: true, sent: !/still waiting|did not confirm/.test(r.text) };
}

/** The requests being sent right now, so a second press on the same person while the first is on its way sends nothing. */
const sendingTo = new Set<string>();
const whoKey = (who: ConnectWho) =>
  'recommendationId' in who ? `rec:${who.recommendationId}` : `person:${who.personId}`;

/**
 * Send request as the student sees it: done at once. The line for the toast comes back straight away (the words a
 * sent request gets), the real send (saving a search row, LinkedIn's call, the note limit's retry) carries on behind,
 * and `done` hears how it really ended, so a refusal can still be told. Undefined when this person's request is
 * already on its way.
 */
export function sendConnectRequestSoon(
  user: User,
  who: ConnectWho,
  words: ConnectWords,
  shown: { first: string; outOfNotes: boolean },
  done: (r: ConnectResult) => void,
): { text: string } | undefined {
  const key = whoKey(who);
  if (sendingTo.has(key)) return undefined;
  sendingTo.add(key);
  void sendConnectRequest(user, who, words)
    .catch((e: unknown): ConnectResult => {
      const m = e instanceof Error ? e.message : '';
      return { ok: false, error: m && m.length < 160 ? m : 'That did not work. Try again.' };
    })
    .then((r) => {
      sendingTo.delete(key);
      done(r);
    });
  return { text: sentWords(shown.first, !!words.followUp.trim(), shown.outOfNotes && !!words.note.trim()) };
}

/**
 * The press on Send request: one LinkedIn connection request with the note as it reads (none when empty or the notes
 * are used up), and the follow-up approved to go about 5 minutes after they accept (none when empty). A search row is
 * saved to People first. Nothing else goes.
 */
export async function sendConnectRequest(
  user: User,
  who: ConnectWho,
  words: ConnectWords,
  now = new Date(),
): Promise<ConnectResult> {
  const followUp = words.followUp.trim();
  const outOfNotes = await noteLimitKnown(user.id, now);
  const note = outOfNotes ? '' : fitConnectNote(words.note);
  const run = (id: string, press?: ConnectPress) =>
    connectPressed(user, who, { note, followUp, noteWritten: !!words.note.trim() }, id, now, press);
  const id = newId('out');
  // someone found by a search with nothing to say is one call the server finishes without the page; a request from
  // this browser's own LinkedIn is never asked for again, since only a server can say whether the first one went
  if (!isServerUser(user.id) || ('recommendationId' in who && !note && !followUp)) return run(id);
  const person = await personOf(user, who);
  const press: ConnectPress = {
    kind: 'connect',
    id,
    userId: user.id,
    at: now.toISOString(),
    who: person ? firstOf(person) : 'them',
    ...('personId' in who ? { personId: who.personId } : {}),
    note,
    followUp,
  };
  await keepPressed(press);
  return finishPressed(press, () => run(id, press));
}

async function connectPressed(
  user: User,
  who: ConnectWho,
  words: { note: string; followUp: string; noteWritten: boolean },
  id: string,
  now: Date,
  press?: ConnectPress,
): Promise<ConnectResult> {
  const { note, followUp } = words;
  // a search row: saved first. With nothing to say, the server saves them and sends the request in one call.
  let personId: string;
  if ('recommendationId' in who) {
    if (!note && !followUp) {
      const r = await connectSourced(user, who.recommendationId);
      if (!r.ok) return { ok: false, error: r.message };
      if (!r.requested)
        return {
          ok: false,
          personId: r.person.id,
          error: r.reason ?? 'No connection request was sent. Saved to People instead.',
        };
      const first = r.person.displayName.split(/\s+/)[0] || 'them';
      return {
        ok: true,
        personId: r.person.id,
        sent: r.sent,
        requested: true,
        noteWent: false,
        text: r.sent ? sentWords(first, false, false) : `Your request to ${first} is still waiting.`,
      };
    }
    const saved = await addSourced(user, [who.recommendationId]);
    if (!saved.ok) return { ok: false, error: saved.message };
    personId = saved.people[0]!.id;
    // from here on there is someone to ask for
    if (press) await keepPressed({ ...press, personId });
  } else personId = who.personId;
  return askConnect(user, personId, id, words, now);
}

/** The request itself, to someone in People, its words on the one draft `id`. */
async function askConnect(
  user: User,
  personId: string,
  id: string,
  words: { note: string; followUp: string; noteWritten: boolean },
  now: Date,
): Promise<ConnectResult> {
  const { note, followUp } = words;
  const outOfNotes = !note && words.noteWritten;

  const person = await db.people.get(personId);
  if (!person) return { ok: false, error: 'Person not found' };
  const first = firstOf(person);
  const state = await connectState(user, { personId }, now);
  if (state.block) return { ok: false, personId, error: state.block.text };

  if (!note) {
    const r = await withoutNote(user, person, followUp, now, undefined, id);
    if (!r.ok) return { ok: false, personId, error: r.error };
    return {
      ok: true,
      personId,
      sent: r.sent,
      requested: true,
      noteWent: false,
      text: r.sent ? sentWords(first, !!followUp, outOfNotes) : `Your request to ${first} is still waiting.`,
    };
  }

  // the note goes as the request; the follow-up is kept with it, and the same press approves it for after the accept
  const draft = await ownDraft(user, person, note, 'outreach', id);
  if (followUp) await saveFollowUp(personId, followUp, draft.id);
  return sendNoteDraft(user, person, draft, note, followUp, now);
}

/** The note's draft sent as the request, and what follows when LinkedIn takes no more notes this month. */
async function sendNoteDraft(
  user: User,
  person: Person,
  draft: OutboundMessage,
  note: string,
  followUp: string,
  now: Date,
): Promise<ConnectResult> {
  const personId = person.id;
  const first = firstOf(person);
  const r = await approveAndSend(user, draft.id, note, undefined, now, { undoWindowMs: 0 });
  if (r.ok) {
    return {
      ok: true,
      personId,
      sent: true,
      requested: true,
      noteWent: true,
      text: sentWords(first, !!followUp, false),
    };
  }
  // LinkedIn refused the note for its limit (remembered by the send): once more with no note, the follow-up kept
  const failed = (await db.outbound.get(draft.id)) ?? draft;
  if (requestTrouble(r.error) === 'note_limit' || requestTrouble(failed.error) === 'note_limit')
    return withoutRefusedNote(user, person, failed, note, followUp, now);
  await saveFollowUp(personId, '', draft.id).catch(() => undefined);
  await dropDraft(draft.id);
  return { ok: false, personId, error: r.error };
}

/** The same request once more with no note, on the same draft, after LinkedIn refused the note for its limit. */
async function withoutRefusedNote(
  user: User,
  person: Person,
  failed: OutboundMessage,
  note: string,
  followUp: string,
  now: Date,
): Promise<ConnectResult> {
  const personId = person.id;
  // the note they were never shown leads the kept message, joined with the follow-up as one (core
  // joinNoteAndFollowUp), so the first thing they read still says who the student is and why them
  const again = await withoutNote(
    user,
    person,
    followUp ? joinNoteAndFollowUp(note, followUp) : '',
    now,
    failed,
  );
  if (!again.ok) return { ok: false, personId, error: again.error };
  return {
    ok: true,
    personId,
    sent: again.sent,
    requested: true,
    noteWent: false,
    fellBack: true,
    text: sentWords(firstOf(person), !!followUp, true),
  };
}

/**
 * A Connect whose page went away before it had ended, at the next start. `hear` brings what the server has first: a
 * request that went, was refused or was never confirmed is not asked for again. Only one the server never heard of is,
 * for the same draft; nobody is saved again and nothing is written a second time.
 */
export async function finishConnect(
  user: User,
  p: ConnectPress,
  hear: () => Promise<{ stale: boolean }>,
): Promise<void> {
  const key = whoKey({ personId: p.personId ?? '' });
  // pressed again on the page before this had its turn: that press is the one that counts
  if (sendingTo.has(key)) return forgetPressed(p);
  sendingTo.add(key);
  try {
    const r = await finishPressed(p, async () => {
      const { stale } = await hear();
      return carryOn(user, p, stale);
    });
    const link = p.personId ? { link: { label: 'Open', to: `/people/${p.personId}` } } : {};
    if (r && !r.ok)
      lateNotice({ text: `Your request to ${p.who} did not go. ${r.error}`, tone: 'bad', ...link });
    else if (r?.fellBack) lateNotice({ text: r.text, tone: 'good' });
  } finally {
    sendingTo.delete(key);
  }
}

const CLOSED = 'Orbit was closed before it was sent.';

/** Undefined when there is nothing left to do and nothing to say. */
async function carryOn(user: User, p: ConnectPress, stale: boolean): Promise<ConnectResult | undefined> {
  const now = new Date();
  const person = p.personId ? await db.people.get(p.personId) : undefined;
  if (!person) return { ok: false, error: `${CLOSED} Press Connect again.` };
  const draft = await db.outbound.get(p.id);
  const no = (error: string): ConnectResult => ({ ok: false, personId: person.id, error });
  if (!draft) {
    // no words were written yet, or there were none: a request that went is on their card
    if ((await connectOrWriteFor(person.id)) !== 'connect') return undefined;
    if (stale) return no(`${CLOSED} Press Connect again.`);
    return askConnect(user, person.id, p.id, { ...p, noteWritten: !!p.note }, now);
  }
  if (draft.status === 'sent') {
    await followUpAfter(user, draft, p, now);
    return undefined;
  }
  // kept for after they accept (the request went with no note), or the server is trying again by itself
  if (draft.error === DRAFT_AFTER_ACCEPT || draft.error === DRAFT_ACCEPTED || draft.status === 'approved')
    return undefined;
  if (draft.status === 'failed') {
    if (!p.askOnNoteLimit && !stale && requestTrouble(draft.error) === 'note_limit')
      return p.draftWas
        ? blankFrom(user, person, draft, p.followUp, now)
        : withoutRefusedNote(user, person, draft, p.note, p.followUp, now);
    // one Orbit itself gave up on is told by the outbox (send.ts sendDueQueued)
    return draft.error?.startsWith('Orbit could not confirm') ? undefined : no(draft.error ?? CLOSED);
  }
  if (draft.status !== 'sending' && draft.status !== 'draft') return no(CLOSED);
  if (stale) return no(`${CLOSED} Its words are in Drafts.`);
  // the server never heard of it: the claim made here is let go, and the same draft is sent
  if (draft.status === 'sending')
    await db.outbound.update(draft.id, { status: 'draft', sendAt: undefined, queuedAt: undefined });
  if (!p.note) {
    const r = await withoutNote(user, person, p.followUp, now, draft);
    return r.ok ? undefined : no(r.error);
  }
  if (p.draftWas) {
    const r = await approveAndSend(user, draft.id, p.note, undefined, now, { undoWindowMs: 0 });
    if (r.ok) return undefined;
    if (p.askOnNoteLimit || requestTrouble(r.error) !== 'note_limit') return no(r.error);
    return blankFrom(user, person, draft, p.followUp, now);
  }
  return sendNoteDraft(user, person, draft, p.note, p.followUp, now);
}

/** A card's note LinkedIn refused for its limit: the request with no note, as its own press does (send.ts). */
async function blankFrom(
  user: User,
  person: Person,
  draft: OutboundMessage,
  followUp: string,
  now: Date,
): Promise<ConnectResult> {
  const r = await requestWithoutNoteFrom(user, draft.id, followUp, { fellBack: true }, now);
  if (!r.ok) return { ok: false, personId: person.id, error: r.error };
  return {
    ok: true,
    personId: person.id,
    sent: true,
    requested: true,
    noteWent: false,
    fellBack: true,
    text: r.text,
  };
}

/** The note went, and the page was gone before its follow-up was approved: approved now, unless it already is. */
async function followUpAfter(user: User, note: OutboundMessage, p: ConnectPress, now: Date): Promise<void> {
  if (!p.followUp) return;
  const rows = await db.outbound.where('personId').equals(note.personId).toArray();
  if (rows.some((o) => o.id !== note.id && o.channel === 'linkedin' && !!o.afterAccept?.hash)) return;
  await keepFollowUpAfterRequest(user, { ...note, approvedAt: p.at }, now).catch(() => undefined);
}

/**
 * A connection note already drafted (the chat's two-step card, a draft in Drafts) whose note cannot go: the notes are
 * used up, or LinkedIn just refused it for its limit. One request with no note on this press, and the follow-up, when
 * there is one, kept to go about 5 minutes after they accept. The note's words are not kept: its box was greyed.
 */
export async function requestWithoutNoteFrom(
  user: User,
  draftId: string,
  followUp: string,
  opts: { fellBack?: boolean } = {},
  now = new Date(),
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const draft = await db.outbound.get(draftId);
  if (!draft || draft.userId !== user.id || draft.channel !== 'linkedin')
    return { ok: false, error: 'Message not found' };
  const person = await db.people.get(draft.personId);
  if (!person) return { ok: false, error: 'Person not found' };
  if (person.doNotContact)
    return { ok: false, error: 'They asked not to be contacted, so Orbit sends nothing.' };
  const follow = followUp.trim();
  const r = await withoutNote(user, person, follow, now, draft);
  if (!r.ok) return r;
  const first = firstOf(person);
  return {
    ok: true,
    text: r.sent ? sentWords(first, !!follow, !!opts.fellBack) : `Your request to ${first} is still waiting.`,
  };
}
