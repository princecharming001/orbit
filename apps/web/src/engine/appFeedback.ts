/**
 * "/fb the map is slow": what a student thinks of Orbit, typed to Orbi or in the chat. It goes to the server with who
 * said it, when, and the page they were on; only the owner can read it back ("/fb list", or just asking for it).
 *
 * A note is written down in this browser first and struck off once the server has it, so one typed without a
 * connection goes out later, under the same id, and is never kept twice. Without an account (the demo) there is nobody
 * to send it to: it stays here and the student is told so.
 */
import { type AppFeedbackRow, FEEDBACK_LIMITS, type User } from '@orbit/core';
import { accountUser, callApi, isServerUser } from '../integrations/orbitApi';
import { askable } from '../lib/askable';

export interface FeedbackNote {
  id: string;
  text: string;
  page?: string;
  at: string;
}
export interface FeedbackSaid {
  text: string;
  /** the owner's list, newest first */
  rows?: AppFeedbackRow[];
  ok: boolean;
}

const keyOf = (userId: string) => `orbit:feedback:${userId}`;
/** As many as are kept waiting: past this the oldest go. */
const KEPT = 50;

export function unsent(userId: string): FeedbackNote[] {
  try {
    const got = JSON.parse(localStorage.getItem(keyOf(userId)) ?? '[]') as FeedbackNote[];
    return Array.isArray(got) ? got.filter((n) => n?.id && n.text) : [];
  } catch {
    return [];
  }
}
/** false when this browser could not write it down */
function keep(userId: string, notes: FeedbackNote[]): boolean {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify(notes.slice(-KEPT)));
    return true;
  } catch {
    return false;
  }
}

/** 'refused': the server will never take this one, so it is not tried again */
async function post(n: FeedbackNote): Promise<'sent' | 'later' | 'refused'> {
  const r = await callApi('/feedback', n).catch(() => undefined);
  if (r?.ok) return 'sent';
  return r && 'status' in r && r.status === 400 ? 'refused' : 'later';
}

/** The owner asked for the list somewhere else in Orbit: Orbi opens and shows it. */
export const feedbackList = askable();

/** ones the server would not take: said to the student, never sent again */
const refused = new Set<string>();
let sending: Promise<void> | undefined;
/** Sends what is still waiting, oldest first; stops at the first that does not get through. */
export function sendWaiting(user: Pick<User, 'id'>): Promise<void> {
  if (!isServerUser(user.id) || !unsent(user.id).length) return Promise.resolve();
  sending ??= (async () => {
    for (const n of unsent(user.id)) {
      const got = await post(n);
      if (got === 'later') break;
      if (got === 'refused') refused.add(n.id);
      keep(
        user.id,
        unsent(user.id).filter((x) => x.id !== n.id),
      );
    }
  })().finally(() => {
    sending = undefined;
  });
  return sending;
}

/** Where a note stands once it was said. */
export async function leaveFeedback(
  user: Pick<User, 'id'>,
  words: string,
  opts: { page?: string; now?: Date } = {},
): Promise<'sent' | 'later' | 'here' | 'lost'> {
  const note: FeedbackNote = {
    id: crypto.randomUUID(),
    text: words.trim().slice(0, FEEDBACK_LIMITS.text),
    at: (opts.now ?? new Date()).toISOString(),
    ...(opts.page ? { page: opts.page.slice(0, FEEDBACK_LIMITS.page) } : {}),
  };
  const kept = keep(user.id, [...unsent(user.id), note]);
  if (!isServerUser(user.id)) return kept ? 'here' : 'lost';
  if (!kept) return (await post(note)) === 'sent' ? 'sent' : 'lost';
  await sendWaiting(user);
  // a send that was already under way may have read the list before this note was on it
  if (unsent(user.id).some((n) => n.id === note.id)) await sendWaiting(user);
  if (refused.has(note.id)) return 'lost';
  return unsent(user.id).some((n) => n.id === note.id) ? 'later' : 'sent';
}

const ASKS =
  /^(?:(?:hey |yo )?(?:can you |could you |please )?(?:show|read|give|pull up|list|see|get|what(?:'s|’s| is)?|any|is there|check)\s+(?:me\s+)?(?:up\s+)?(?:all\s+)?(?:of\s+)?(?:the\s+|my\s+|our\s+|any\s+|new\s+|latest\s+|recent\s+|user\s+|users'?\s+|student\s+|app\s+)*feedback(?:\s+(?:so far|yet|today|list|from (?:users|students|people)))?|feedback list)[?.! ]*$/i;
export const ownsFeedback = (): boolean => accountUser()?.isOwner === true;
/** The owner, asking for what students said. Anyone else's words are for the assistant. */
export const ownerAsksFeedback = (text: string): boolean => ownsFeedback() && ASKS.test(text.trim());

export const LIST = /^(?:list|show|all|read)[.! ]*$/i;

/** Keeps the words, or reads the list to the owner, and what to say about it. */
export async function feedbackSaid(
  user: Pick<User, 'id'>,
  words: string,
  opts: { page?: string; now?: Date } = {},
): Promise<FeedbackSaid> {
  if (LIST.test(words.trim()) && ownsFeedback()) {
    const r = await callApi('/admin/feedback', {}).catch(() => undefined);
    if (!r?.ok) return { ok: false, text: "Couldn't get the feedback just now. Try again in a sec." };
    const rows = r.value.rows;
    if (!rows.length) return { ok: true, text: 'No feedback yet.' };
    const more = rows.length >= FEEDBACK_LIMITS.rows ? `The newest ${rows.length} notes.` : undefined;
    return {
      ok: true,
      rows,
      text: more ?? (rows.length === 1 ? 'One note so far.' : `${rows.length} notes so far, newest first.`),
    };
  }
  const where = await leaveFeedback(user, words, opts);
  const cut = words.trim().length > FEEDBACK_LIMITS.text ? ' It was long, so I kept the first part.' : '';
  switch (where) {
    case 'sent':
      return { ok: true, text: `Got it, passed it on. Thanks for telling me.${cut}` };
    case 'later':
      return { ok: true, text: `Got it. I can't reach Orbit right now, so I'll send it when I can.${cut}` };
    case 'here':
      return {
        ok: true,
        text: "I can only keep that in this browser, so it won't reach the team. Once you have an account, tell me again and I'll pass it on.",
      };
    default:
      return { ok: false, text: "Shoot, that didn't save. Try it again?" };
  }
}

/** "Dec 27, 3:04 PM", with the year when it is another one. */
export const saidAt = (iso: string, now = new Date()): string => {
  const d = new Date(iso);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
};
