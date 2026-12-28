/**
 * "/fb the map is slow": what a student thinks of Orbit, typed to Orbi or in the chat. It goes to the server with who
 * said it, when, and the page they were on; only the owner can read it back ("/fb list", or just asking for it).
 *
 * A note is written down in this browser first and struck off once the server has it, so one typed without a
 * connection goes out later, under the same id, and is never kept twice. Without an account (the demo) there is nobody
 * to send it to: it stays here and the student is told so. Screenshots wait and go with it (feedbackShots.ts).
 */
import {
  type AppFeedbackRequest,
  type AppFeedbackRow,
  FEEDBACK_LIMITS,
  type FeedbackShot,
  type User,
} from '@orbit/core';
import { accountUser, callApi, isServerUser } from '../integrations/orbitApi';
import { askable } from '../lib/askable';
import { dropShots, keepShots, onlyShots, shotsOf } from './feedbackShots';

export interface FeedbackNote {
  id: string;
  text: string;
  page?: string;
  at: string;
  /** how often it could not be sent with its screenshots */
  tries?: number;
}
export interface FeedbackSaid {
  text: string;
  /** the owner's list, newest first */
  rows?: AppFeedbackRow[];
  ok: boolean;
  /** something did not go through, and the student should hear it whatever they are doing by now */
  missed?: boolean;
}

const keyOf = (userId: string) => `orbit:feedback:${userId}`;
/** As many as are kept waiting: past this the oldest go. */
const KEPT = 50;
/** How often a note is tried with its screenshots before it goes without them. */
const TRIES = 3;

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
    if (notes.length > KEPT) void dropShots(notes.slice(0, -KEPT).map((n) => n.id));
    return true;
  } catch {
    return false;
  }
}

/** 'refused': the server will never take this one, so it is not tried again */
async function post({ tries = 0, ...n }: FeedbackNote): Promise<'sent' | 'later' | 'refused'> {
  const all = await shotsOf(n.id);
  // a connection too slow for its pictures, time after time: the words go without them
  const shots = tries < TRIES ? all : [];
  const ask = (body: AppFeedbackRequest) => callApi('/feedback', body).catch(() => undefined);
  const no = (r: Awaited<ReturnType<typeof ask>>) =>
    !!r && !r.ok && 'status' in r && (r.status === 400 || r.status === 413);
  let r = await ask(shots.length ? { ...n, shots } : n);
  let went = r?.ok ? (r.value.shots ?? 0) : 0;
  // the words are not lost over a picture the server will not have
  if (shots.length && no(r)) {
    r = await ask(n);
    went = 0;
  }
  if (r?.ok && went < all.length) short.add(n.id);
  return r?.ok ? 'sent' : no(r) ? 'refused' : 'later';
}

/** The owner asked for the list somewhere else in Orbit: Orbi opens and shows it. */
export const feedbackList = askable();

/** ones the server would not take: said to the student, never sent again */
const refused = new Set<string>();
/** ones that went without all of their screenshots */
const short = new Set<string>();
let sending: Promise<void> | undefined;
/** Sends what is still waiting, oldest first; stops at the first that does not get through. */
export function sendWaiting(user: Pick<User, 'id'>): Promise<void> {
  if (!isServerUser(user.id) || !unsent(user.id).length) return Promise.resolve();
  sending ??= (async () => {
    for (const n of unsent(user.id)) {
      const got = await post(n);
      if (got === 'later') {
        if (!(await shotsOf(n.id)).length) break;
        // its pictures may be all that is in the way: it does not hold up the ones after it
        if (navigator.onLine !== false)
          keep(
            user.id,
            unsent(user.id).map((x) => (x.id === n.id ? { ...x, tries: (x.tries ?? 0) + 1 } : x)),
          );
        continue;
      }
      if (got === 'refused') refused.add(n.id);
      keep(
        user.id,
        unsent(user.id).filter((x) => x.id !== n.id),
      );
      await dropShots([n.id]);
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
  opts: { page?: string; now?: Date; shots?: FeedbackShot[] } = {},
): Promise<'sent' | 'short' | 'later' | 'here' | 'lost'> {
  const shots = opts.shots ?? [];
  const note: FeedbackNote = {
    id: crypto.randomUUID(),
    text: (words.trim() || onlyShots(shots.length)).slice(0, FEEDBACK_LIMITS.text),
    at: (opts.now ?? new Date()).toISOString(),
    ...(opts.page ? { page: opts.page.slice(0, FEEDBACK_LIMITS.page) } : {}),
  };
  // before the note: a send already under way must not find it without them
  if (isServerUser(user.id)) await keepShots(note.id, shots);
  const kept = keep(user.id, [...unsent(user.id), note]);
  if (!isServerUser(user.id)) return kept ? 'here' : 'lost';
  const went = () => (short.has(note.id) ? 'short' : 'sent');
  if (!kept) {
    const got = await post(note);
    await dropShots([note.id]);
    return got === 'sent' ? went() : 'lost';
  }
  await sendWaiting(user);
  // a send that was already under way may have read the list before this note was on it
  if (unsent(user.id).some((n) => n.id === note.id)) await sendWaiting(user);
  if (refused.has(note.id)) return 'lost';
  return unsent(user.id).some((n) => n.id === note.id) ? 'later' : went();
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
  opts: { page?: string; now?: Date; shots?: FeedbackShot[] /** how many were added */; tried?: number } = {},
): Promise<FeedbackSaid> {
  const n = opts.shots?.length ?? 0;
  const tried = Math.max(n, opts.tried ?? 0);
  if (tried && !n && (!words.trim() || words.trim() === onlyShots(tried)))
    return {
      ok: false,
      missed: true,
      text: `I can't open ${tried === 1 ? 'that one' : 'those'}. A PNG or JPG works.`,
    };
  if (!tried && LIST.test(words.trim()) && ownsFeedback()) {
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
  const got = await leaveFeedback(user, words, opts);
  const where = got === 'sent' && n < tried ? 'short' : got;
  const cut = words.trim().length > FEEDBACK_LIMITS.text ? ' It was long, so I kept the first part.' : '';
  switch (where) {
    case 'sent':
      return {
        ok: true,
        text: `Got it, passed it on${n ? ` with your ${n === 1 ? 'screenshot' : `${n} screenshots`}` : ''}. Thanks for telling me.${cut}`,
      };
    case 'short':
      return {
        ok: true,
        missed: true,
        text: `Got it, passed on what you said. Not every screenshot made it though, so try ${tried === 1 ? 'it' : 'those'} again.${cut}`,
      };
    case 'later':
      return { ok: true, text: `Got it. I can't reach Orbit right now, so I'll send it when I can.${cut}` };
    case 'here':
      return {
        ok: true,
        text: "I can only keep that in this browser, so it won't reach the team. Once you have an account, tell me again and I'll pass it on.",
      };
    default:
      return { ok: false, missed: true, text: "Shoot, that didn't save. Try it again?" };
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
