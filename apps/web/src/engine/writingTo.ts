/**
 * How the student writes to one person (plan 53 §4.3, §4.10): read from their own messages here for the line on the
 * person's page, and set by them, by a press there or by what they ask a draft to change ("shorter", "less formal").
 * An account keeps what they set on the server, which its drafts read; without one it is kept with the voice notes here.
 */
import {
  activeVoiceNotes,
  buildRegister,
  type DiscardReason,
  habitWords,
  type MessageKind,
  moveOf,
  newId,
  type Person,
  registerWords,
  type SentMessage,
  setPersonTone,
  toneAsked,
  type User,
  type VoiceNote,
  type WritingLength,
  type WritingTone,
} from '@orbit/core';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { conversationWith } from './conversation';
import { briefOf } from './relationship';
import { serverIdOf } from './serverSync';

export interface WritingTo {
  /** "short, lower-case, no sign-off"; none before a few messages of the student's own */
  words?: string;
  /** what the student set, or keeps asking for */
  tone?: WritingTone;
  length?: WritingLength;
}

const isWay = (n: VoiceNote, personId: string) => n.scope?.personId === personId && (!!n.tone || !!n.length);

/** What the person's page says, from the channel the two write on most. */
export async function writingTo(user: Pick<User, 'id' | 'firstName'>, personId: string): Promise<WritingTo> {
  const [items, settings] = await Promise.all([
    conversationWith(user.id, personId),
    db.settings.get(user.id),
  ]);
  const direct = items.filter((i) => !i.group);
  const mine = direct.filter((i) => i.out && i.text.trim());
  const count = (channel: string) => mine.filter((i) => i.channel === channel).length;
  const channel = [...new Set(mine.map((i) => i.channel))].sort((a, b) => count(b) - count(a))[0];
  const here = direct.filter((i) => i.channel === channel);
  const sent = here.flatMap((m, i): SentMessage[] =>
    m.out && m.text.trim() ? [{ text: m.text, at: m.at, move: moveOf(here[i - 1], m.at), toThem: true }] : [],
  );
  const words = registerWords(buildRegister(sent, { move: 'reply', firstName: user.firstName }));
  const set = activeVoiceNotes(settings?.voiceNotes).find((n) => isWay(n, serverIdOf(personId) ?? personId));
  return {
    ...(words ? { words } : {}),
    ...(set?.tone ? { tone: set.tone } : {}),
    ...(set?.length ? { length: set.length } : {}),
  };
}

const HABIT_SAMPLES = 160;

/** How the student writes by email and on LinkedIn, each read from their newest messages there. */
export async function writingOn(
  user: Pick<User, 'id' | 'firstName'>,
): Promise<{ channel: 'gmail' | 'linkedin'; words: string }[]> {
  const [messages, threads] = await Promise.all([
    db.messages
      .where('userId')
      .equals(user.id)
      .filter((m) => m.direction === 'outbound' && !m.isAutomated && !!m.bodyText?.trim())
      .toArray(),
    db.threads.where('userId').equals(user.id).toArray(),
  ]);
  const onLinkedIn = new Set(threads.filter((t) => t.channel === 'linkedin').map((t) => t.id));
  const newest = messages.sort((a, b) => b.sentAt.localeCompare(a.sentAt));
  return (['gmail', 'linkedin'] as const).flatMap((channel) => {
    const sent = newest
      .filter((m) => onLinkedIn.has(m.threadId) === (channel === 'linkedin'))
      .slice(0, HABIT_SAMPLES)
      .map((m): SentMessage => ({ text: m.bodyText!, at: m.sentAt, move: 'reply' }));
    const r = buildRegister(sent, { move: 'reply', firstName: user.firstName });
    const words = r.basis === 'preset' ? undefined : habitWords(r);
    return words ? [{ channel, words }] : [];
  });
}

/** Keep how the student wants to sound with someone; `tone: null` goes back to what Orbit reads. */
export async function setWritingTo(
  user: Pick<User, 'id'>,
  person: Pick<Person, 'id' | 'firstName' | 'displayName' | 'contact' | 'doNotContact'>,
  way: { tone?: WritingTone | null; length?: WritingLength },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; message: string }> {
  const sid = serverIdOf(person.id);
  if (isServerUser(user.id)) {
    // someone only this browser has: the server learns of them with the next push
    if (!sid)
      return {
        ok: false,
        message: `${person.firstName || 'They'} are still being saved. Try again in a moment.`,
      };
    const r = await callApi('/voice/tone', { personId: sid, ...way });
    if (!r.ok) return { ok: false, message: r.message };
    // the forgotten ones stay in the copy, so this browser never shows them again either
    await db.settings
      .where('userId')
      .equals(user.id)
      .modify((s) => {
        s.voiceNotes = [
          ...r.value.notes,
          ...(s.voiceNotes ?? []).filter((n) => n.forgottenAt && !r.value.notes.some((x) => x.id === n.id)),
        ];
      });
    return { ok: true };
  }
  const { stage } = await briefOf(user.id, person, now);
  await db.settings
    .where('userId')
    .equals(user.id)
    .modify((s) => {
      s.voiceNotes = setPersonTone(
        s.voiceNotes,
        { personId: person.id, name: person.firstName || person.displayName, stage },
        way,
        { now, newId: () => newId('vn') },
      );
    });
  return { ok: true };
}

/** A change the student asked a draft for, when it is about how it sounds. Never fails the draft it came from. */
export async function learnFromChange(
  user: Pick<User, 'id'>,
  personId: string,
  change: string,
): Promise<void> {
  const way = toneAsked([change]);
  if (!way.tone && !way.length) return;
  const person = await db.people.get(personId);
  if (person) await setWritingTo(user, person, way).catch(() => undefined);
}

/** Why a draft was thrown away, one press each, and what it says about how the student writes to them. */
export const DISCARD_REASONS: { reason: DiscardReason; label: string; change?: string }[] = [
  { reason: 'too_long', label: 'Too long', change: 'shorter' },
  { reason: 'too_formal', label: 'Too formal', change: 'more casual' },
  { reason: 'too_casual', label: 'Too casual', change: 'more formal' },
  { reason: 'wrong_context', label: 'Did not fit' },
  { reason: 'not_now', label: 'Not now' },
];

/** The reason, said after the draft is gone: kept with it, and learned for that person. */
export async function sayWhyDiscarded(
  user: Pick<User, 'id'>,
  draft: { id: string; personId: string; kind?: MessageKind },
  reason: DiscardReason,
): Promise<void> {
  await db.outbound
    .where('id')
    .equals(draft.id)
    .filter((m) => m.status === 'cancelled')
    .modify({ discardReason: reason });
  const change = DISCARD_REASONS.find((r) => r.reason === reason)?.change;
  if (change) await learnFromChange(user, draft.personId, change);
}
