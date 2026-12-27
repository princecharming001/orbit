/**
 * How a warm-up ends, in the browser: the connection request and the follow-up after the accept.
 *
 * A warm-up Orbit runs ends with the connection request, sent by Orbit's server on its last day. Its words are
 * written here when the warm-up starts, from templates (no model call): the note that goes with the request (at most
 * LINKEDIN_NOTE_TARGET characters) and the follow-up that goes 5 to 15 minutes after they accept. The press of Warm
 * up approves them; the student can change them until the request goes (`setWarmUpWords`), send the request sooner
 * (`sendWarmUpRequestNow`), or stop the run (engine/warmupAuto.ts `stopWarmUp`).
 *
 * `needsConnectionRequest` is the ONE place a warm-up asks whether a person gets a request at all: someone the
 * student can already message gets none, and their warm-up ends with a message in Drafts for the student's own tap.
 * It answers from the one LinkedIn rule (core linkedin/reach.ts), so a warm-up never disagrees with a draft or a send.
 */
import {
  type CoffeeChat,
  canMessageOnLinkedIn,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  fitNote,
  followUpWords,
  LINKEDIN_NOTE_TARGET,
  type LinkedInFacts,
  type Person,
  replanWarmUp,
  skipToSendStep,
  type User,
  type WarmUpRun,
  warmUpSendStep,
} from '@orbit/core';
import { db } from '../db/schema';
import { usesMockConnectors } from '../integrations/mockFlag';
import { callApi } from '../integrations/orbitApi';
import { followUpFacts, followUpFor, saveFollowUp, writeFollowUp } from './afterAccept';
import { noteLimitKnown } from './blankRequest';
import { evaluateImmediateSuggestions } from './brief';
import { connectNoteFor } from './connectRequest';
import { messageableOnLinkedIn } from './linkedinReach';
import { talkedAlready } from './relationship';
import { serverIdOf } from './serverSync';
import { retireSuggestions } from './stages';
import { applyWarmUpRuns } from './warmupMirror';

/**
 * Does this person need a connection request before the student can message them on LinkedIn? Yes, unless LinkedIn
 * lets the student write to them already: a connection, or anyone with an open LinkedIn conversation, whatever their
 * degree (the one LinkedIn rule, core linkedin/reach.ts `canMessageOnLinkedIn`). Every warm-up asks here how it ends:
 * with the request, or with a message. `facts` is what Orbit knows about LinkedIn with them (their conversations and
 * the chats with them); `personNeedsRequest` reads it from this browser.
 */
export function needsConnectionRequest(
  person:
    | Partial<Pick<Person, 'linkedinConnectedOn' | 'linkedinUrl' | 'linkedinSlug' | 'linkedinMemberId'>>
    | undefined,
  facts: LinkedInFacts = {},
): boolean {
  return !canMessageOnLinkedIn(person, facts);
}

/** The same, looked up for a person in this browser (their LinkedIn conversations and chats, from the store). */
export async function personNeedsRequest(personId: string): Promise<boolean> {
  const person = await db.people.get(personId);
  if (!person) return true;
  return !(await messageableOnLinkedIn(person));
}

export interface WarmUpWords {
  /** the note on the request; empty: the request goes with no note */
  note: string;
  /** the message after they accept; empty: none is kept (only when there is no first name to write to) */
  followUp: string;
}

/**
 * The words of a warm-up's request, written from templates (no model call): the note and the follow-up. The note is
 * the one a press of Connect would start with (engine/connectRequest.ts `connectNoteFor`), so the two never say
 * different things to the same person; it is cut to what LinkedIn's free accounts take, and never has a gap left for
 * the student to fill in. No note when this month's notes are used up (LinkedIn refused one lately, engine/
 * blankRequest.ts): the request then goes without one. `hook` is what the warm-up learned (the post Orbit liked): the
 * follow-up names it.
 */
export async function warmUpWords(
  user: User,
  person: Person,
  opts: { hook?: string; now?: Date } = {},
): Promise<WarmUpWords> {
  let note = '';
  try {
    if (!(await noteLimitKnown(user.id, opts.now)))
      note = fitNote((await connectNoteFor(user, person)).trim(), LINKEDIN_NOTE_TARGET);
  } catch {
    // no note: the request goes blank, and the follow-up carries the words
  }
  // the two already talk: no thank-you for accepting from a stranger is kept
  if (await talkedAlready(user.id, person, opts.now).catch(() => false)) return { note, followUp: '' };
  // a warm-up's follow-up needs a real first name: none is written for someone known only by a display name
  const followUp = await writeFollowUp(user, person, {
    note,
    hook: opts.hook,
    now: opts.now,
    first: person.firstName,
  });
  return { note, followUp };
}

export type WordsOutcome = { ok: true } | { ok: false; message: string };

const WORDS_REFUSALS: Record<string, string> = {
  gone: 'This warm-up is no longer running.',
  too_late: 'The request has already gone, so this was not saved.',
  too_long: `Keep the note under ${LINKEDIN_NOTE_TARGET} characters.`,
};

async function runFor(chatId: string): Promise<{ chat: CoffeeChat; run: WarmUpRun } | undefined> {
  const chat = await db.chats.get(chatId);
  const id = chat?.warmUp?.auto?.runId;
  const run = id ? await db.warmups.get(id) : undefined;
  return chat && run ? { chat, run } : undefined;
}

const requestOpen = (run: WarmUpRun) =>
  run.status === 'running' &&
  run.steps.some((s) => (s.kind === 'connect' || s.kind === 'message') && s.status === 'pending');

/**
 * The student's change to the note or the follow-up of a warm-up Orbit runs, any time before the request goes. A
 * field left out stays as it is; an empty one is cleared (no note, or no follow-up). Saving is the approval of the
 * new words: the server records it, and these are the words that go.
 */
export async function setWarmUpWords(
  user: Pick<User, 'id'>,
  chatId: string,
  words: { note?: string | null; followUp?: string | null },
  now = new Date(),
): Promise<WordsOutcome> {
  const found = await runFor(chatId);
  if (!found || !requestOpen(found.run)) return { ok: false, message: WORDS_REFUSALS.too_late! };
  const { chat, run } = found;
  if (typeof words.note === 'string' && words.note.trim().length > LINKEDIN_NOTE_TARGET)
    return { ok: false, message: WORDS_REFUSALS.too_long! };
  const tidy = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() ? v.trim() : null);
  const note = tidy(words.note);
  const followUp = tidy(words.followUp);
  let next: WarmUpRun;
  if (usesMockConnectors(user.id)) {
    next = {
      ...run,
      ...(note !== undefined ? { note } : {}),
      ...(followUp !== undefined ? { followUp } : {}),
      updatedAt: now.toISOString(),
    };
  } else {
    const r = await callApi('/warmups/words', {
      warmupId: serverIdOf(run.id) ?? run.id,
      ...(note !== undefined ? { note } : {}),
      ...(followUp !== undefined ? { followUp } : {}),
    });
    if (!r.ok)
      return {
        ok: false,
        message:
          r.reason === 'signed_out'
            ? 'Sign in to Orbit again to save this.'
            : 'Could not save it. Try again.',
      };
    if (r.value.run) {
      next = { ...r.value.run, id: run.id, userId: user.id, personId: chat.personId };
      await db.warmups.put(next);
      await applyWarmUpRuns(user.id, [next], now);
    }
    if (!r.value.ok) return { ok: false, message: WORDS_REFUSALS[r.value.reason] ?? WORDS_REFUSALS.gone! };
    return { ok: true };
  }
  await db.warmups.put(next);
  await applyWarmUpRuns(user.id, [next], now);
  return { ok: true };
}

/**
 * "Send request now": the warm-up steps that have not run are left out and the request is due at once. Orbit still
 * sends it inside its limits (daytime hours, the day's count, the spacing), so "now" can mean a few minutes.
 */
export async function sendWarmUpRequestNow(
  user: Pick<User, 'id'>,
  chatId: string,
  now = new Date(),
): Promise<WordsOutcome> {
  const found = await runFor(chatId);
  if (!found || !requestOpen(found.run)) return { ok: false, message: WORDS_REFUSALS.too_late! };
  const { chat, run } = found;
  const at = now.toISOString();
  if (usesMockConnectors(user.id)) {
    const next: WarmUpRun = {
      ...run,
      readyAt: at < run.readyAt ? at : run.readyAt,
      steps: run.steps.map((s) =>
        s.status !== 'pending'
          ? s
          : s.kind === 'connect' || s.kind === 'message'
            ? { ...s, dueAt: s.dueAt < at ? s.dueAt : at, note: undefined }
            : { ...s, status: 'skipped' as const, note: 'sent_sooner', ranAt: at },
      ),
      updatedAt: at,
    };
    await db.warmups.put(next);
    await applyWarmUpRuns(user.id, [next], now);
    return { ok: true };
  }
  const r = await callApi('/warmups/now', { warmupId: serverIdOf(run.id) ?? run.id });
  if (!r.ok)
    return {
      ok: false,
      message:
        r.reason === 'signed_out' ? 'Sign in to Orbit again to send it.' : 'Could not do that. Try again.',
    };
  if (r.value.run) {
    const next = { ...r.value.run, id: run.id, userId: user.id, personId: chat.personId };
    await db.warmups.put(next);
    await applyWarmUpRuns(user.id, [next], now);
  }
  if (!r.value.ok) return { ok: false, message: WORDS_REFUSALS[r.value.reason] ?? WORDS_REFUSALS.gone! };
  return { ok: true };
}

/**
 * The follow-up that waits for their accept once the request of a warm-up has gone: the draft the server kept (or,
 * for the sample student, the words on the run). Shown on the plan after the request, where Drafts has it too.
 */
export async function followUpAfterRequest(
  personId: string,
): Promise<{ id: string; text: string; sendAt?: string; sent?: boolean } | undefined> {
  const rows = await db.outbound.where('personId').equals(personId).toArray();
  const kept = rows
    .filter(
      (o) =>
        o.channel === 'linkedin' &&
        o.status !== 'cancelled' &&
        (o.error === DRAFT_AFTER_ACCEPT || o.error === DRAFT_ACCEPTED || !!o.afterAccept || !!o.acceptedAt),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!kept) return undefined;
  return {
    id: kept.id,
    text: kept.bodyFinal ?? kept.bodyDraft,
    ...(kept.sendAt ? { sendAt: kept.sendAt } : {}),
    ...(kept.status === 'sent' ? { sent: true } : {}),
  };
}

/**
 * A by-hand warm-up, skipped ahead: "Send the request now". The warm-up steps left are skipped and the last step is
 * due now, so the card that opens the request (the note and its follow-up) shows at once. Nothing is sent here.
 */
export async function skipWarmUpToRequest(userId: string, chatId: string, now = new Date()): Promise<void> {
  const chat = await db.chats.get(chatId);
  if (!chat?.warmUp || chat.stage !== 'warming') return;
  // a warm-up Orbit runs is sent sooner on the server (`sendWarmUpRequestNow`), never here
  if (chat.warmUp.auto && chat.warmUp.auto.status !== 'stopped') return;
  const user = await db.users.get(userId);
  const person = await db.people.get(chat.personId);
  // a plan from before the two-day warm-up gets its last step first
  const current =
    replanWarmUp(chat.warmUp, now, user?.timezone, {
      needsRequest: await personNeedsRequest(chat.personId),
      ...(person?.linkedinSlug ? { slug: person.linkedinSlug } : {}),
    }) ?? chat.warmUp;
  await db.chats.update(chatId, { warmUp: skipToSendStep(current, now), updatedAt: now.toISOString() });
  const cards = await db.suggestions
    .where('chatId')
    .equals(chatId)
    .filter((s) => s.kind === 'warm_up_engage')
    .toArray();
  await retireSuggestions(cards, 'warmup:send_now', now);
  await evaluateImmediateSuggestions(userId, { chatId, personId: chat.personId }, now).catch(() => undefined);
}

/**
 * The follow-up of a by-hand warm-up's request, kept the moment the request is drafted, so it is there by default:
 * a thank-you and one small ask, naming what the warm-up learned (the post the student reacted to). The student can
 * change or clear it on the draft. Nothing is kept over words they already wrote, or for someone with no first name.
 */
export async function keepWarmUpFollowUp(
  person: Pick<Person, 'id' | 'firstName' | 'currentOrganizationRaw'> &
    Partial<Pick<Person, 'currentTitle' | 'school' | 'isAlumni'>>,
  chat: Pick<CoffeeChat, 'warmUp'> | undefined,
  note: { id: string; body: string },
): Promise<void> {
  if (!chat?.warmUp || (await followUpFor(person.id).catch(() => undefined))) return;
  const hook = chat.warmUp.actions.find((a) => a.doneAt && a.note)?.note;
  const text = followUpWords({
    first: person.firstName,
    company: person.currentOrganizationRaw,
    hook,
    note: note.body,
    ...followUpFacts(person),
  });
  if (text) await saveFollowUp(person.id, text, note.id);
}

/** The by-hand warm-ups Orbit could run instead: still warming, steps open, no request out, not run by Orbit. */
export async function byHandWarmUps(userId: string): Promise<CoffeeChat[]> {
  const chats = await db.chats.where('userId').equals(userId).toArray();
  return chats.filter((c) => {
    if (c.stage !== 'warming' || c.archivedAt || !c.warmUp || c.connectionRequestedAt) return false;
    const auto = c.warmUp.auto;
    if (auto && auto.status !== 'stopped') return false;
    const send = warmUpSendStep(c.warmUp);
    if (send?.doneAt) return false;
    return c.warmUp.actions.some((a) => !a.doneAt && !a.skippedAt);
  });
}
