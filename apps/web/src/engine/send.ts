import type {
  CoffeeChat,
  DraftWrite,
  EmailMessage,
  EmailThread,
  LinkedInFacts,
  OutboundMessage,
  OutboundStatus,
  Person,
  ProposedTime,
  Suggestion,
  User,
} from '@orbit/core';
import {
  afterAcceptApproved,
  afterAcceptAskLine,
  afterAcceptEarliest,
  afterAcceptHash,
  afterAcceptState,
  afterAcceptTapLine,
  canMessageOnLinkedIn,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  declineReengage,
  FIRST_TOUCH_KINDS,
  isColdPitch,
  LINKEDIN_NOTE_MAX,
  LINKEDIN_PACE,
  linkedinMessageUrl,
  linkedinProfileUrl,
  MESSAGE_KIND_LABELS,
  maxBumpsFor,
  newId,
  nextPaceMorning,
  normalizeEmail,
  OVER_CAPS,
  PACING_ENABLED,
  paceDay,
  pacedApprovalHolds,
  pacedSlot,
  reengageDueAt,
  SCHEDULE_MAX_DAYS,
  SCHEDULE_MIN_LEAD_MS,
  SEND_CAPS,
  sectorOf,
  sendsAfterAccept,
  sha256Hex,
  validateDraft,
} from '@orbit/core';
import { outboundIn, sentAround, threadsWith } from '../db/reads';
import { addTouchpoint, audit, feedback, notify, recomputePersonStrength } from '../db/repo';
import { db } from '../db/schema';
import {
  canSendWith,
  currentGoogleToken,
  GMAIL_SEND_SCOPE,
  gmailGet,
  gmailHeaders,
  gmailSend,
  messageIdTokens,
} from '../integrations/google';
import { demoSendsFromOrbit, usesMockConnectors } from '../integrations/mockFlag';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { keepFollowUpAfterRequest } from './afterAccept';
import {
  type ApprovalJob,
  type Approving,
  approvalJobs,
  forgetApproving,
  heldElsewhere,
  holdApproval,
  keepApproving,
  keptApprovals,
} from './approving';
import { forgetNoteLimit, noteRequestSent, rememberNoteLimit } from './blankRequest';
import { evaluateImmediateSuggestions, findReferrerFor } from './brief';
import { keepWords } from './draftLater';
import { bytesToBase64, draftFileBytes } from './files';
import { checkIntroNote } from './introNote';
import { lateNotice } from './lateNotice';
import { linkedInSendActive, linkedInSendWay, sendLinkedInLive } from './linkedinLive';
import { linkedinReachFor, messageableAmong, messageableOnLinkedIn } from './linkedinReach';
import {
  blockForStatus,
  LINKEDIN_BLOCKS,
  type LinkedInBlock,
  linkedinSendError,
  NOT_CONNECTED_CODE,
  requestTrouble,
} from './linkedinSendWords';
import { mailAddress } from './mailAddress';
import { scheduleChatAt, upcomingMeeting } from './move';
import { newsSoon } from './newsSoon';
import { whenWords } from './pickTime';
import { type ConnectPress, finishPressed, keepPressed } from './pressed';
import { nextSlotAfter } from './sendSpread';
import { evaluateTrigger, recordAlreadyDone } from './stages';
import { personZone } from './timezone';

/** Provider sends wait this long in `queued` so the student can undo (01 §6, 07 §5, 14 §7). */
export const UNDO_WINDOW_MS = 10_000;
/** A queued send found this long after its `sendAt` (Orbit was closed) is not sent blindly; it goes back to draft. */
const STALE_QUEUE_MS = 10 * 60_000;
/**
 * A send the student scheduled themselves, found this long after its time (Orbit was closed): it is not sent late on
 * its own; it waits under Drafts, Scheduled, for their Send now or Cancel. Within it, it goes when Orbit opens.
 */
export const MISSED_PICKED_MS = 12 * 3_600_000;

const HOUR = 3_600_000;
/**
 * Kinds the per-person cooldown never holds back: answers to them, scheduling, thank-yous and congratulations. Every
 * other message (outreach, bumps, check-ins, updates, referral and intro asks) waits until they answer the last one.
 */
// the note to forward is the second half of an intro ask the student just sent, so it never waits out the cooldown
const COOLDOWN_EXEMPT: OutboundMessage['kind'][] = [
  'reply',
  'schedule',
  'thank_you',
  'congratulate',
  'forwardable_blurb',
];
/** Chat stages that mean the person has answered at least once. */
const ANSWERED_STAGES: CoffeeChat['stage'][] = [
  'replied',
  'scheduling',
  'scheduled',
  'completed',
  'followed_up',
];
/**
 * Entering one of these after the student's last message means the person answered it. `followed_up` is not one:
 * the student's own thank-you puts the chat there.
 */
const ANSWER_STAGES: CoffeeChat['stage'][] = ANSWERED_STAGES.filter((st) => st !== 'followed_up');
const INACTIVE_STAGES: CoffeeChat['stage'][] = ['declined', 'no_response', 'archived'];
/** Statuses that count as "already written" for caps and cooldowns; a hand-off counts from the moment it opened. */
const COMMITTED: OutboundStatus[] = ['sent', 'queued', 'sending', 'handed_off', 'approved'];

/** When a committed message counts: when it went, or the time it is planned for (an account's held email included). */
function committedAt(o: OutboundMessage): string | undefined {
  if (o.status === 'sent') return o.sentAt;
  if (o.status === 'approved') return o.sendAt;
  return o.queuedAt ?? o.sendAt;
}

/**
 * Every message that can count toward the day from `from` to `to`: the ones sent around it, and all still on their way
 * (few, whenever they are for). Through the indexes, so asking "may I send?" never reads every message ever written.
 * Both reads see the same moment: one that goes between them would otherwise be in neither, and the limit one short.
 */
async function committedAround(userId: string, from: Date, to: Date): Promise<OutboundMessage[]> {
  const [sent, going] = await db.transaction('r', db.outbound, () =>
    Promise.all([
      sentAround(userId, from, to),
      outboundIn(userId, 'queued', 'sending', 'handed_off', 'approved'),
    ]),
  );
  return [...sent.filter((o) => o.status === 'sent'), ...going];
}

/** "just now", "20 minutes ago", "5 hours ago", "2 days ago" for the cooldown message (never "0 hours ago"). */
export function timeAgo(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(ms / HOUR);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** The chat a message belongs to: its own, else the person's live chat; old declined or silent chats only for non-outreach. */
async function chatFor(
  personId: string,
  kind: OutboundMessage['kind'],
  chatId?: string,
): Promise<CoffeeChat | undefined> {
  if (chatId) {
    const c = await db.chats.get(chatId);
    if (c) return c;
  }
  const chats = (await db.chats.where('personId').equals(personId).toArray()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const live = chats.find((c) => !INACTIVE_STAGES.includes(c.stage));
  if (live || kind === 'outreach') return live;
  return chats.find((c) => c.stage !== 'archived');
}

/**
 * A decline with a time limit ("not this quarter") whose window has passed, with nothing sent since: the one polite
 * second try the re-engagement card offers (the same rule that makes the card) may go out.
 */
async function declineWindowPassed(chat: CoffeeChat, now: Date): Promise<boolean> {
  if (!chat.threadId) return false;
  const last = (await db.messages.where('threadId').equals(chat.threadId).toArray())
    .filter((m) => m.direction === 'inbound' && !m.isAutomated && m.signal !== 'out_of_office')
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0];
  if (last?.signal !== 'reply_decline') return false;
  const saidAt = new Date(last.sentAt);
  const re = declineReengage(last.bodyText, saidAt);
  if (!re || now < reengageDueAt(re, saidAt)) return false;
  return !chat.lastOutboundAt || new Date(chat.lastOutboundAt) < saidAt;
}

/**
 * Whether a message may go at `now`. A refusal that only means "not today" (`daily_cap`) or "not yet" (`cooldown`,
 * with `retryAt`) carries a code, so the caller can offer the next time it can go instead of a no.
 */
/** The day's limit for a channel: the provider's own (the cap table), or the most a press past the safe amount sends. */
export function dailyCapFor(channel: OutboundMessage['channel'], pastSafe = false): number {
  if (pastSafe) return channel === 'linkedin' ? OVER_CAPS.linkedinPerDay : OVER_CAPS.gmailPerDay;
  return channel === 'linkedin' ? SEND_CAPS.linkedinPerDay : SEND_CAPS.gmailPerDay;
}

/**
 * How many more messages on this channel fit in the student's day, counted the way `checkSendAllowed` counts them
 * (everything sent or on its way today). `pastSafe`: against OVER_CAPS and the last 24 hours, so two presses around
 * midnight never double it.
 */
export async function roomToday(
  userId: string,
  channel: OutboundMessage['channel'],
  now = new Date(),
  opts: { pastSafe?: boolean } = {},
): Promise<number> {
  const { dayStart, dayEnd } = countedDay(now, opts.pastSafe);
  const used = (await committedAround(userId, dayStart, dayEnd)).filter((o) => {
    const at = committedAt(o);
    return (
      COMMITTED.includes(o.status) &&
      o.channel === channel &&
      !!at &&
      new Date(at) >= dayStart &&
      new Date(at) < dayEnd
    );
  }).length;
  return Math.max(0, dailyCapFor(channel, opts.pastSafe) - used);
}

/** The sends a limit counts: the student's day, or for a press past the safe amount the 24 hours before it. */
function countedDay(now: Date, pastSafe = false): { dayStart: Date; dayEnd: Date } {
  if (pastSafe)
    return { dayStart: new Date(now.getTime() - 24 * HOUR), dayEnd: new Date(now.getTime() + 5 * 60_000) };
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  return { dayStart, dayEnd };
}

export interface SendAllowed {
  allowed: boolean;
  reason?: string;
  code?: 'daily_cap' | 'cooldown';
  retryAt?: string;
}

export async function checkSendAllowed(
  userId: string,
  personId: string,
  channel: OutboundMessage['channel'],
  kind: OutboundMessage['kind'],
  now = new Date(),
  opts: {
    chatId?: string;
    excludeMessageId?: string;
    goalId?: string;
    /** they accepted the connection request this message follows, then: the accept answers the request */
    acceptedAt?: string;
    /** the student chose, on this press, to go past the safe daily amount: lifts that number and nothing else */
    pastSafe?: boolean;
  } = {},
): Promise<SendAllowed> {
  const settings = await db.settings.get(userId);
  const person = await db.people.get(personId);
  if (!person || person.hiddenAt) return { allowed: false, reason: 'This person is hidden.' };
  // a sales goal's first touches by email have their own, larger day (the cap table, plan 29 §B2.1)
  const salesFirstTouch =
    channel === 'gmail' &&
    FIRST_TOUCH_KINDS.has(kind) &&
    !!opts.goalId &&
    (await db.userGoals.get(opts.goalId))?.kind === 'sales';
  const salesGoalIds = salesFirstTouch
    ? new Set(
        (await db.userGoals.where('userId').equals(userId).toArray())
          .filter((g) => g.kind === 'sales')
          .map((g) => g.id),
      )
    : undefined;
  // the sales limit is never lifted
  const past = !!opts.pastSafe && !salesGoalIds;
  // the day the message goes, in the student's own time: a send planned for Thursday counts against Thursday alone
  const { dayStart, dayEnd } = countedDay(now, past);
  const sentToday = (await committedAround(userId, dayStart, dayEnd)).filter((o) => {
    const at = committedAt(o);
    if (o.id === opts.excludeMessageId || !COMMITTED.includes(o.status) || o.channel !== channel || !at)
      return false;
    if (new Date(at) < dayStart || new Date(at) >= dayEnd) return false;
    return salesGoalIds ? FIRST_TOUCH_KINDS.has(o.kind) && !!o.goalId && salesGoalIds.has(o.goalId) : true;
  }).length;
  // the cap table, or (with pacing on) the student's own lower limit, which only pacing's controls set
  const cap = salesGoalIds
    ? SEND_CAPS.gmailSalesFirstTouchesPerDay
    : past
      ? dailyCapFor(channel, true)
      : channel === 'linkedin'
        ? Math.min(
            (PACING_ENABLED && settings?.dailySendCapLinkedin) || SEND_CAPS.linkedinPerDay,
            SEND_CAPS.linkedinPerDay,
          )
        : Math.min(
            (PACING_ENABLED && settings?.dailySendCapGmail) || SEND_CAPS.gmailPerDay,
            SEND_CAPS.gmailPerDay,
          );
  if (sentToday >= cap)
    return {
      allowed: false,
      code: 'daily_cap',
      reason: salesGoalIds
        ? `Daily limit reached: ${cap} first sales emails today. It resets at midnight.`
        : past
          ? `Orbit sends at most ${cap} ${channel === 'linkedin' ? 'LinkedIn messages' : 'emails'} in 24 hours.`
          : `Daily limit reached: ${cap} ${channel === 'linkedin' ? 'LinkedIn messages' : 'emails'} today. It resets at midnight.`,
    };
  const chat = await chatFor(personId, kind, opts.chatId);
  if (
    chat?.stage === 'declined' &&
    kind !== 'reply' &&
    kind !== 'thank_you' &&
    !(await declineWindowPassed(chat, now))
  )
    return {
      allowed: false,
      reason: `${person.firstName} declined earlier. Move the chat out of Declined first if that changed.`,
    };
  if (!COOLDOWN_EXEMPT.includes(kind)) {
    const cooldownHours = settings?.perPersonCooldownHours ?? 72;
    const prior = (
      await db.outbound
        .where('personId')
        .equals(personId)
        .filter((o) => o.id !== opts.excludeMessageId && COMMITTED.includes(o.status) && !!committedAt(o))
        .toArray()
    ).sort((a, b) => (committedAt(b) ?? '').localeCompare(committedAt(a) ?? ''))[0];
    const lastAt = prior ? new Date(committedAt(prior)!) : undefined;
    if (lastAt && now.getTime() - lastAt.getTime() < cooldownHours * HOUR) {
      const chats = await db.chats.where('personId').equals(personId).toArray();
      const answered =
        (!!opts.acceptedAt && new Date(opts.acceptedAt) > lastAt) ||
        chats.some((c) => !!c.lastInboundAt && new Date(c.lastInboundAt) > lastAt) ||
        (!!chat && ANSWER_STAGES.includes(chat.stage) && new Date(chat.stageEnteredAt) >= lastAt);
      if (!answered)
        return {
          allowed: false,
          code: 'cooldown',
          retryAt: new Date(lastAt.getTime() + cooldownHours * HOUR).toISOString(),
          reason: `You wrote to ${person.firstName} ${timeAgo(now.getTime() - lastAt.getTime())} and they have not replied yet. Orbit waits ${cooldownHours} hours before another unanswered message to the same person.`,
        };
    }
  }
  if (kind === 'bump' && chat?.stage === 'outreach_sent') {
    const max = maxBumpsFor(
      sectorOf({ title: person.currentTitle, org: person.currentOrganizationRaw }),
      settings?.maxBumps ?? 2,
    );
    if (chat.bumpCount >= max)
      return {
        allowed: false,
        reason: `You've already followed up ${max === 1 ? 'once' : `${max} times`}; the playbook says let it rest and try someone else on the team.`,
      };
  }
  return { allowed: true };
}

// ---------- threading ----------

/** `Re: <subject>` with any existing Re:/Fwd: prefixes collapsed. */
export function replySubject(subject?: string): string | undefined {
  const base = (subject ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^\s*((re|fwd?|aw|sv)\s*(\[\d+\])?\s*:\s*)+/i, '')
    .trim();
  return base ? `Re: ${base}` : undefined;
}

/** The email thread a message answers, if any (its own thread, or the chat's thread for non-outreach kinds). */
export async function threadForMessage(msg: OutboundMessage): Promise<EmailThread | undefined> {
  if (msg.channel !== 'gmail') return undefined;
  if (msg.externalThreadId) {
    const th = await db.threads
      .where('externalThreadId')
      .equals(msg.externalThreadId)
      .filter((t) => t.userId === msg.userId)
      .first();
    if (th) return th;
  }
  if (msg.kind === 'outreach') return undefined;
  const chat = await chatFor(msg.personId, msg.kind, msg.chatId);
  return chat?.threadId ? db.threads.get(chat.threadId) : undefined;
}

interface Envelope {
  subject?: string;
  externalThreadId?: string;
  inReplyTo?: string;
  references?: string;
  threaded: boolean;
  /** the server threads it with its own copy of the thread: no subject is known or needed here */
  serverHeld?: boolean;
}

/**
 * A reply the server holds for an account: it goes from the server into the thread it answers, under that thread's
 * subject, even when this browser has not synced the thread (so no subject is asked for here, and approving it never
 * waits on one). A reply the student wrote in this browser is not one of these: the server learns of it with the
 * tap that sends it, so it carries its own subject or the thread it answers.
 */
async function serverHeldReply(msg: OutboundMessage): Promise<boolean> {
  return (
    msg.kind === 'reply' &&
    msg.channel === 'gmail' &&
    isServerUser(msg.userId) &&
    (await import('./serverSync')).serverIdOf(msg.id) === msg.id
  );
}

async function envelopeFor(msg: OutboundMessage, subjectArg?: string): Promise<Envelope> {
  const thread = await threadForMessage(msg);
  if (!thread && !msg.externalThreadId) {
    if (await serverHeldReply(msg)) return { threaded: true, serverHeld: true };
    return { subject: (subjectArg ?? msg.subject)?.trim() || undefined, threaded: false };
  }
  // In a thread the subject is always the thread's, never an empty or made-up one
  const subject = replySubject(thread?.subject ?? msg.subject ?? subjectArg);
  const msgs = thread ? await db.messages.where('threadId').equals(thread.id).sortBy('sentAt') : [];
  const last = [...msgs].reverse().find((m) => !!m.headers?.['message-id']);
  const inReplyTo = last?.headers?.['message-id'] ?? msg.inReplyToMessageId;
  const references = messageIdTokens(last?.headers.references, inReplyTo).join(' ') || undefined;
  return {
    subject,
    externalThreadId: thread?.externalThreadId ?? msg.externalThreadId,
    inReplyTo,
    references,
    threaded: true,
  };
}

/** How the message will go out (for the editor): in a thread with the thread's subject, or as a new email. */
export async function draftEnvelope(msg: OutboundMessage): Promise<{ threaded: boolean; subject?: string }> {
  const env = await envelopeFor(msg);
  return { threaded: env.threaded, subject: env.subject };
}

// ---------- validation at approval ----------

export interface DraftIssue {
  code: string;
  text: string;
  blocking: boolean;
}

const TEXT_CODES = new Set([
  'too_long',
  'banned_phrase',
  'em_dash',
  'placeholder',
  'unknown_url',
  'unknown_email',
  'missing_name',
  'injection',
  'banned_subject',
  'exclamations',
  'long_sentences',
  'i_heavy',
  'never_do',
]);
/** Issues that only warn when the student wrote the text: their own link, a longer note, style. */
const SOFT_FOR_EDITS = new Set([
  'too_long',
  'unknown_url',
  'unknown_email',
  'exclamations',
  'long_sentences',
  'i_heavy',
]);

/**
 * Phrases Orbit never writes itself but that are ordinary speech when the student types them ("Aisha suggested I
 * reach out"): in the student's own words they are a suggestion, not a block. Form-letter openers still block.
 */
const PLAIN_SPEECH = new Set([
  'reach out',
  'reaching out',
  'touch base',
  'circle back',
  'leverage',
  'add value',
  'quick learner',
  'passionate about',
  'grab coffee sometime',
  'any advice you have',
]);

function issueText(code: string, detail: string, person: Person): string {
  switch (code) {
    case 'missing_name':
      return `The message never uses ${person.firstName}'s name. Check it is addressed to the right person.`;
    case 'banned_phrase':
      return PLAIN_SPEECH.has(detail.toLowerCase())
        ? `"${detail}" shows up in a lot of form emails. Fine to keep if it is how you talk.`
        : `"${detail}" reads like a template. Say it in your own words.`;
    case 'em_dash':
      return 'Swap the long dash for a comma or a period. Dashes read as machine-written.';
    case 'placeholder':
      // named the way the card and the editor name it ("Why them"), not by the whole instruction in the brackets
      return `Replace the line in brackets, "${detail.slice(1, -1).split(/[:,]/)[0]!.trim()}", with your own words before sending.`;
    case 'injection':
      return 'The message contains instruction-like text. Remove it before sending.';
    case 'banned_subject':
      return `The subject "${detail}" reads like a mass email. Make it specific.`;
    case 'too_long':
      return `${detail}. Shorter messages get more replies.`;
    case 'unknown_url':
      return `Check the link ${detail} before sending.`;
    case 'unknown_email':
      return `Check the email address ${detail} before sending.`;
    case 'exclamations':
      return 'More than one exclamation mark. One at most reads calmer.';
    case 'long_sentences':
      return `${detail}. Split them so they are easy to skim.`;
    case 'i_heavy':
      return `${detail}. Lead with them, not you.`;
    case 'never_do':
      return `This breaks your own rule: "${detail}". Change it before sending, or edit the rule in Settings.`;
    default:
      return detail;
  }
}

/**
 * Is this LinkedIn message a connection note? It is unless LinkedIn lets the student write to them (the one rule,
 * core linkedin/reach.ts): a 1st degree connection, or anyone with an open LinkedIn conversation, whatever their
 * degree. A note goes with Connect, Add a note, and LinkedIn caps it at 300 characters, whatever kind of message it is.
 */
export function isConnectionNote(
  msg: Pick<OutboundMessage, 'channel'>,
  person?: Partial<Pick<Person, 'linkedinConnectedOn' | 'linkedinUrl' | 'linkedinSlug' | 'linkedinMemberId'>>,
  facts: LinkedInFacts = {},
): boolean {
  if (msg.channel !== 'linkedin') return false;
  return !canMessageOnLinkedIn(person, facts);
}

/** The follow-up kept for after this draft's connection request (engine/afterAccept.ts), let go. */
async function dropKeptFollowUp(msg: Pick<OutboundMessage, 'id' | 'personId'>): Promise<void> {
  try {
    const { followUpFor, saveFollowUp } = await import('./afterAccept');
    const kept = await followUpFor(msg.personId);
    if (kept?.noteDraftId === msg.id) await saveFollowUp(msg.personId, '', msg.id);
  } catch {
    // never a reason a send does not go
  }
}

/** Whether this LinkedIn message would go as a connection note (capped at 300 characters), not a message. */
export async function connectionNoteFor(msg: OutboundMessage, person: Person): Promise<boolean> {
  if (msg.channel !== 'linkedin') return false;
  return !(await messageableOnLinkedIn(person));
}

/**
 * Re-validate the text the student is about to approve with the core validator. Issues the edit introduced keep the
 * validator's blocking flag; issues already in Orbit's draft, and style issues in the student's own words, only warn.
 */
export async function reviewDraft(
  user: User,
  msg: OutboundMessage,
  body: string,
  subject?: string,
): Promise<DraftIssue[]> {
  const person = await db.people.get(msg.personId);
  if (!person) return [];
  const [settings, goals] = await Promise.all([db.settings.get(user.id), db.goals.get(user.id)]);
  // a reply the server holds goes from the server into the thread it answers, under that thread's subject, even when
  // this browser has not synced the thread
  const threaded = !!msg.externalThreadId || !!(await threadForMessage(msg)) || (await serverHeldReply(msg));
  const opts = {
    kind: msg.kind,
    facts: [],
    allowedUrls: [settings?.schedulingLink, user.linkedinUrl, person.linkedinUrl].filter(
      (u): u is string => !!u,
    ),
    recipientEmail: person.primaryEmail,
    recipientFirstName: person.firstName,
    recipientFullName: person.displayName,
    channel: msg.channel,
    // the student's own never rules (plan 24): a warning, never a block
    neverDo: goals?.neverDo,
  };
  const check = (b: string, s?: string) =>
    validateDraft(
      { body: b, claims: [], subject: msg.channel === 'gmail' && !threaded ? s : undefined },
      opts,
    )
      .filter((i) => TEXT_CODES.has(i.code))
      .map((i) => ({ ...i, key: `${i.code}|${i.detail}` }));
  const original = new Set(check(msg.bodyDraft, msg.subject).map((i) => i.key));
  const issues: DraftIssue[] = check(body, subject ?? msg.subject).map((i) => ({
    code: i.code,
    text: issueText(i.code, i.detail, person),
    blocking:
      i.blocking &&
      !original.has(i.key) &&
      !SOFT_FOR_EDITS.has(i.code) &&
      !(i.code === 'banned_phrase' && PLAIN_SPEECH.has(i.detail.toLowerCase())),
  }));
  // a message kept for after they accept is a message, not a note: no note cap
  const kept = msg.error === DRAFT_AFTER_ACCEPT || msg.error === DRAFT_ACCEPTED;
  if (!kept && (await connectionNoteFor(msg, person)) && body.length > LINKEDIN_NOTE_MAX)
    issues.unshift({
      code: 'linkedin_note_too_long',
      text: `LinkedIn caps a connection note at ${LINKEDIN_NOTE_MAX} characters and this one is ${body.length}. Trim it before sending.`,
      blocking: true,
    });
  if (msg.channel === 'gmail' && !threaded && !(subject ?? msg.subject)?.trim())
    issues.unshift({ code: 'no_subject', text: 'Add a subject line.', blocking: true });
  return issues;
}

// ---------- approval ----------

/** Between an intro ask and the note under it, in one email: a plain rule, so the introducer can see where to cut. */
export const NOTE_RULE = '\n\n----\n\n';

/** An intro ask and the note to forward as one text (email, and anything the student pastes themselves). */
export function withNote(ask: string, note: string | undefined): string {
  return note?.trim() ? `${ask.trimEnd()}${NOTE_RULE}${note.trim()}` : ask;
}

export type HandoffVia = 'mailto' | 'linkedin_compose' | 'linkedin_connect' | 'copy';

/**
 * Orbit sends email and LinkedIn messages only (and copies text for the student to paste). A draft stored on another
 * channel by an earlier build (texts, Instagram, X) is refused with this, never sent.
 */
const sendsHere = (c: OutboundMessage['channel']): boolean =>
  c === 'gmail' || c === 'linkedin' || c === 'clipboard';
const ONLY_EMAIL_AND_LINKEDIN =
  'Orbit sends email and LinkedIn messages only. Write this one as an email or a LinkedIn message.';

export type ApproveResult =
  /**
   * `afterAccept`: a LinkedIn message tapped within 5 minutes of the person accepting the request it follows waits
   * until 5 minutes after the accept, and this says so ("Sends at 3:42 pm, 5 minutes after Bach accepted")
   */
  | { ok: true; status: 'queued'; sendAt: string; afterAccept?: string }
  /** an account's email, approved on the server, which sends it at `sendAt` (plan 29 §B2.1) */
  | { ok: true; status: 'scheduled'; sendAt: string; afterAccept?: string }
  /** `request`: a connection request answered at once while LinkedIn's call goes on behind ("Request sent") */
  | { ok: true; status: 'sent'; request?: boolean }
  | { ok: true; status: 'handed_off'; handoffUrl: string; via: HandoffVia; threaded: boolean }
  /**
   * `code`: a limit that only means not now (the day's limit, the wait after an unanswered message). `linkedin`: an
   * account's LinkedIn message Orbit could not send itself, and why (never a silent hand-off to LinkedIn).
   */
  | {
      ok: false;
      error: string;
      issues?: DraftIssue[];
      code?: SendAllowed['code'];
      retryAt?: string;
      linkedin?: LinkedInBlock;
    };

/**
 * True when approved email goes out through the Gmail API: Google is connected and the student granted the send
 * permission (they can untick it on the consent screen). Otherwise approval hands off to the mail app.
 */
export async function googleSendActive(userId: string): Promise<boolean> {
  const g = await db.integrations
    .where('userId')
    .equals(userId)
    .filter((i) => i.provider === 'google' && i.status === 'active')
    .first();
  if (!g) return false;
  return canSendWith(g.scopes) && canSendWith(currentGoogleToken()?.scopes);
}

/**
 * Whether Send on an email sends it from Orbit (Gmail's send permission here or on the server, or the demo, which
 * sends like an account does) instead of opening the mail app.
 */
export async function emailSendsFromOrbit(
  user: Pick<User, 'id'>,
  msg: Pick<OutboundMessage, 'id' | 'channel'>,
): Promise<boolean> {
  if (demoSendsFromOrbit(user.id) || (await googleSendActive(user.id))) return true;
  return !!(await serverEmailId(user, msg).catch(() => undefined));
}

/**
 * Whether email goes out from Orbit for this student at all (Gmail's send permission here or on the server, or the
 * demo): what Schedule send needs before there is a draft to ask about (the conversation's box).
 */
export async function orbitSendsEmail(user: Pick<User, 'id'>): Promise<boolean> {
  if (usesMockConnectors(user.id) || demoSendsFromOrbit(user.id) || (await googleSendActive(user.id)))
    return true;
  if (!isServerUser(user.id)) return false;
  const sync = await import('./serverSync');
  // the status the app already has (it asks the server itself): this check never adds a call of its own
  const g = sync.primaryGoogleStatus(sync.syncStatusNow());
  return !!g && g.status === 'active' && g.scopes.includes(GMAIL_SEND_SCOPE);
}

/**
 * Plan 29 §B2.1: for an account, the server is the sender (the worker, with the Gmail token in the Vault) whenever its
 * Google connection may send. The id the draft has there, or undefined when this message goes out from the browser.
 */
export async function serverEmailId(
  user: Pick<User, 'id'>,
  msg: Pick<OutboundMessage, 'id' | 'channel'>,
): Promise<string | undefined> {
  if (msg.channel !== 'gmail' || !isServerUser(user.id)) return undefined;
  const sync = await import('./serverSync');
  const id = sync.serverIdOf(msg.id);
  if (!id) return undefined;
  // the status the app already has (it asks the server itself): this check never adds a call of its own
  const g = sync.primaryGoogleStatus(sync.syncStatusNow());
  return g && g.status === 'active' && g.scopes.includes(GMAIL_SEND_SCOPE) ? id : undefined;
}

/**
 * Approve on the server: the words as the student left them, the undo window when approving is sending, the answer
 * written back into this browser. Undefined when the server does not have this draft (the browser sends it then).
 */
async function approveOnServer(
  user: User,
  msg: OutboundMessage,
  serverId: string,
  body: string,
  subject: string | undefined,
  undoMs: number,
  /** the time the student planned it for: the server holds it until then instead of the undo window */
  sendAt?: Date,
  /** a LinkedIn message: the student's tap is the confirmation the server asks for, and it goes at once */
  confirm = false,
  /**
   * an email the student wrote in this browser, which the server may not hold: who it is for, so the server keeps it
   * under this draft's id and sends it like one it composed, instead of a "not found" that opened the mail app
   */
  write?: DraftWrite,
  /** `sendAt` is a time the student picked themselves (Schedule send) */
  pickedTime = false,
  /** the student chose, on this press, to go past the safe daily amount: never with a `sendAt` */
  pastSafe = false,
  /** the student took it back while this was on its way: the answer is not written over their draft */
  wanted: () => boolean = () => true,
): Promise<(ApproveResult & { network?: boolean }) | undefined> {
  const sync = await import('./serverSync');
  // a draft made in this browser goes up first
  await sync.flushQueue().catch(() => undefined);
  // the files go up with the approval (a LinkedIn message carries none)
  let attachments: { name: string; mimeType: string; data: string }[] | undefined;
  if (!confirm && msg.attachments) {
    const files = await draftFileBytes(msg);
    if ('error' in files) return { ok: false, error: files.error };
    attachments = files.map((f) => ({ name: f.name, mimeType: f.mimeType, data: bytesToBase64(f.bytes) }));
  }
  const r = await callApi('/drafts/approve', {
    draftId: serverId,
    body,
    ...(attachments ? { attachments } : {}),
    ...(subject !== undefined ? { subject } : {}),
    ...(sendAt ? { sendAt: sendAt.toISOString() } : { undoSec: Math.round(undoMs / 1000) }),
    ...(sendAt && pickedTime ? { pickedTime: true } : {}),
    ...(confirm ? { confirm: true } : {}),
    ...(write ? { write } : {}),
    ...(pastSafe && !sendAt ? { pastSafe: true } : {}),
  });
  if (!r.ok) {
    // a draft the server never had, with nothing to say who it is for: this browser sends it as before
    if (r.code === 'not_found' && !write) return undefined;
    return {
      ok: false,
      error: emailWriteError(r.code, r.message),
      ...(r.reason === 'network' ? { network: true } : {}),
    };
  }
  if (!wanted()) return { ok: true, status: 'scheduled', sendAt: r.value.draft.sendAt ?? '' };
  await sync.keepServerDraft(r.value.draft, user.id);
  await audit(user.id, 'message.approved', {
    objectTable: 'outbound',
    objectId: msg.id,
    metadata: { channel: msg.channel, kind: msg.kind, sendAt: r.value.draft.sendAt, server: true },
  });
  // handed to Gmail behind the server's answer (`pending`), or waiting for its time: how it ends comes with the pull
  newsSoon();
  if (r.value.draft.status === 'sent') return { ok: true, status: 'sent' };
  // a LinkedIn message goes on the tap or not at all: what stopped it, in words
  if (confirm) return { ok: false, error: linkedinSendError(r.value.draft.error, body.length) };
  // an email to go now that came back held or refused did not go, and says why
  if (!sendAt && ['draft', 'failed', 'cancelled'].includes(r.value.draft.status))
    return {
      ok: false,
      error: emailHeldError(r.value.draft.error),
      ...(r.value.draft.error === 'gmail_daily_cap' ? { code: 'daily_cap' as const } : {}),
    };
  return { ok: true, status: 'scheduled', sendAt: r.value.draft.sendAt ?? new Date().toISOString() };
}

/** The toast key a send's countdown, its "Sent" and its "did not go" share, so each takes the last one's place. */
export const sendAbout = (draftId: string) => `send:${draftId}`;

/** Between tries when the server could not be reached: asking twice is safe, it approves a draft once. */
const AGAIN_AFTER_MS = [1500, 4000];
let againAfter: readonly number[] = AGAIN_AFTER_MS;
/** Unit-test hook: no waiting between tries. */
export function setSendRetryForTests(ms: readonly number[] | undefined): void {
  againAfter = ms ?? AGAIN_AFTER_MS;
}
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The page's Send on an account's email: the row reads as approved with its undo window the moment every check here has
 * passed, and the approval goes to the server behind it. A refusal puts the draft back as it was, with the reason in
 * the countdown's place. `Approving` is kept until the server has answered, for a tab closed in the middle.
 */
async function approveEmailBehind(user: User, a: Approving, now: Date): Promise<ApproveResult> {
  const sendAt = a.sendAt ?? new Date(now.getTime() + a.undoMs).toISOString();
  await keepApproving(a);
  const claimed = await transition(a.id, ['draft', 'failed', 'cancelled'], {
    status: 'approved',
    bodyFinal: a.body,
    ...(a.subject !== undefined ? { subject: a.subject } : {}),
    approvedAt: now.toISOString(),
    sendAt,
    error: undefined,
    ...(a.sendAt ? { pickedTime: true } : {}),
  });
  if (!claimed) {
    await forgetApproving(a);
    return { ok: false, error: alreadyText((await db.outbound.get(a.id))?.status) };
  }
  void carryApproval(user, a);
  return { ok: true, status: 'scheduled', sendAt };
}

/** One approval taken to the server, after any earlier one of the same draft (undone and sent again) is over. */
function carryApproval(user: User, a: Approving): Promise<void> {
  const before = approvalJobs.get(a.id)?.done;
  const job: ApprovalJob = { undone: a.step === 'cancel', landed: false, done: Promise.resolve() };
  approvalJobs.set(a.id, job);
  const last = () => approvalJobs.get(a.id) === job;
  const work = async () => {
    // taken back before the server heard of it: there is nothing to stop
    if (job.undone && a.step === 'approve') return void (last() && (await forgetApproving(a)));
    let r: Awaited<ReturnType<typeof approveOnServer>>;
    if (a.step === 'approve') {
      for (let i = 0; ; i++) {
        r = await toServer().catch((e: unknown) => ({
          ok: false as const,
          error: e instanceof Error && e.message.length < 160 ? e.message : 'That did not work. Try again.',
        }));
        if (!r || r.ok || !('network' in r && r.network) || job.undone || i >= againAfter.length) break;
        await pause(againAfter[i]!);
      }
      job.landed = true;
    }
    if (job.undone) return stopOnServer(user, a, last);
    await forgetApproving(a);
    if (r?.ok) return;
    const error = r ? r.error : emailWriteError('not_found', '');
    const back = await transition(a.id, ['approved'], {
      status: a.was.status,
      bodyFinal: a.typed,
      approvedAt: a.was.approvedAt,
      // on the draft too, for the page it is open on
      error,
      sendAt: undefined,
      pickedTime: undefined,
    });
    if (back)
      lateNotice({
        text: `Your email to ${a.who} did not go. ${error}`,
        tone: 'bad',
        about: sendAbout(a.id),
        link: { label: 'Open the draft', to: `/inbox?person=${encodeURIComponent(a.personId)}` },
      });
  };
  job.done = (async () => {
    await before?.catch(() => undefined);
    await holdApproval(a.id, work);
  })()
    .catch((e) => console.warn('[orbit send] approval', e))
    .finally(() => {
      job.landed = true;
      if (last()) approvalJobs.delete(a.id);
    });
  return job.done;

  async function toServer() {
    const sync = await import('./serverSync');
    // an email the student wrote in this browser: the server keeps it under the same uuid with this tap, and its copy
    // comes back onto this same row; someone added here goes up first, so the server knows who it is for
    if (a.serverId !== a.id) {
      await sync.rememberAlias(a.serverId, a.id);
      await sync.pushOutbox().catch(() => undefined);
    }
    const msg = await db.outbound.get(a.id);
    if (!msg || job.undone) return undefined;
    return approveOnServer(
      user,
      msg,
      a.serverId,
      a.body,
      a.subject,
      a.undoMs,
      a.sendAt ? new Date(a.sendAt) : undefined,
      false,
      a.write,
      !!a.sendAt,
      false,
      () => !job.undone,
    );
  }
}

/**
 * Take an approved email back on the server, behind an Undo the page has already shown. `last`: whether the student has
 * not sent it again since. An Undo that came too late, or never reached the server, is said: it is the one thing here
 * that must not be silent.
 */
async function stopOnServer(user: User, a: Approving, last: () => boolean = () => true): Promise<void> {
  const sync = await import('./serverSync');
  const what = a.channel === 'linkedin' ? 'message' : 'email';
  for (let i = 0; ; i++) {
    const r = await callApi('/drafts/cancel', { draftId: a.serverId });
    if (r.ok) {
      if (last()) {
        await forgetApproving(a);
        await sync.keepServerDraft(r.value.draft, user.id);
      }
      // a pull that read it before this may still be on its way down
      newsSoon();
      await audit(user.id, 'message.undone', { objectTable: 'outbound', objectId: a.id });
      return;
    }
    // the server never had it, so there is nothing to stop
    if (r.code === 'not_found') return void (last() && (await forgetApproving(a)));
    if (r.reason === 'network' && i < againAfter.length) {
      await pause(againAfter[i]!);
      continue;
    }
    const late = r.code === 'too_late';
    if (late && last()) await forgetApproving(a);
    // not reached: it stays kept, and is asked again while Orbit is open and at the next start (resumeApprovals)
    if (!late && last()) {
      await keepApproving({ ...a, told: true });
      setTimeout(() => void stopAgain(user, a), STOP_AGAIN_MS);
    }
    if (late || !a.told)
      lateNotice({
        text: late
          ? `Too late, your ${what} to ${a.who} already went out.`
          : a.goesAt && Date.parse(a.goesAt) > Date.now()
            ? `Orbit could not reach its server to stop your ${what} to ${a.who}. It keeps trying. Until it gets through, the ${what} still goes ${whenWords(new Date(a.goesAt))}.`
            : `Orbit could not reach its server to stop your ${what} to ${a.who}. Check your ${a.channel === 'linkedin' ? 'LinkedIn messages' : 'Gmail Sent folder'}.`,
        tone: 'bad',
        about: sendAbout(a.id),
      });
    void sync.pullNow(user.id).catch(() => undefined);
    return;
  }
}

/**
 * A message taken back and then sent again with an answer the press waits for: the stop still on its way is over first,
 * and one that never got through is let go once the new approval has, so it cannot stop the new one later.
 */
const stopFirst = (id: string) => approvalJobs.get(id)?.done.catch(() => undefined);
async function stopNoMore(userId: string, id: string): Promise<void> {
  const kept = (await keptApprovals(userId)).find((k) => k.id === id);
  if (kept?.step === 'cancel') await forgetApproving(kept);
}

/** Between tries at a server that could not be reached to stop a message. */
const STOP_AGAIN_MS = 30_000;
async function stopAgain(user: User, a: Approving): Promise<void> {
  if (approvalJobs.has(a.id) || !isServerUser(user.id)) return;
  const kept = (await keptApprovals(user.id)).find((k) => k.id === a.id);
  // not when it was sent again or stopped since
  if (kept?.step === 'cancel' && kept.at === a.at) await carryApproval(user, kept);
}

/**
 * At the app's start: messages whose approval, or whose Cancel, was still on its way when Orbit closed. An email sent
 * a moment ago (or scheduled for a time still ahead) is finished; an older one is never sent late on its own, it is
 * stopped on the server and is a draft again with the reason. A Cancel or Undo that never got through is carried out.
 */
export async function resumeApprovals(user: User, now = new Date()): Promise<void> {
  if (!isServerUser(user.id)) return;
  const kept = await keptApprovals(user.id);
  if (!kept.length) return;
  const sync = await import('./serverSync');
  const mine = async (a: Approving) =>
    !approvalJobs.has(a.id) && !(await heldElsewhere(a.id).catch(() => false));
  // one taken back is told to the server before anything else: its time may be moments away, and asking twice is safe
  for (const a of kept)
    if (a.step === 'cancel' && (await mine(a))) void carryApproval(user, { ...a, told: undefined });
  const sends = kept.filter((a) => a.step === 'approve');
  if (!sends.length) return;
  // what the server already knows comes first: one that went is recorded as sent, not asked about
  await sync.pullNow(user.id).catch(() => undefined);
  for (const a of sends) {
    if (!(await mine(a))) continue;
    const row = await db.outbound.get(a.id);
    if (row?.status !== 'approved') {
      await forgetApproving(a);
      continue;
    }
    const fresh = now.getTime() - Date.parse(a.at) < STALE_QUEUE_MS;
    if (fresh || (a.sendAt && Date.parse(a.sendAt) - now.getTime() > SCHEDULE_MIN_LEAD_MS)) {
      void carryApproval(user, a);
      continue;
    }
    const r = await callApi('/drafts/cancel', { draftId: a.serverId });
    if (!r.ok && r.reason === 'network') continue;
    await forgetApproving(a);
    if (!r.ok && r.code === 'too_late') {
      await sync.pullNow(user.id).catch(() => undefined);
      continue;
    }
    const error = 'Orbit was closed before this email went. Review it and send it again.';
    const back = await transition(a.id, ['approved'], {
      status: 'failed',
      bodyFinal: a.typed,
      sendAt: undefined,
      pickedTime: undefined,
      error,
    });
    if (back) lateNotice({ text: `Your email to ${a.who} did not go. ${error}`, tone: 'bad' });
  }
}

export { linkedinSendError };

/** Why an email the student sent did not go, from the server's reason. */
export function emailHeldError(code: string | null | undefined): string {
  if (code === 'email_invalid')
    return 'The address Orbit had for them did not work. Add another on their page.';
  if (code === 'no_email')
    return 'Orbit has no email address for them yet. Add one on their page, then send.';
  if (code === 'gmail_daily_cap') return linkedinSendError('email_daily_cap');
  if (code === 'past_safe_expired') return 'This waited too long to go. Press Send again.';
  if (code === 'gmail_unconfirmed')
    return 'Gmail did not confirm the send. Check your Sent mail before sending again.';
  if (code === 'attachment_missing') return 'A file attached to it is gone. Add it again, then send.';
  if (code && EMAIL_SAYS_THE_SAME.has(code)) return linkedinSendError(code);
  return 'Gmail did not take it just now. Try again in a moment.';
}
const EMAIL_SAYS_THE_SAME = new Set([
  'do_not_contact',
  'cold_pitch',
  'hidden',
  'minor',
  'unanswered_limit',
  'sensitive_category',
  'replied',
  'needs_input',
  'sends_paused_tap',
]);

/** Why the server would not keep or send an email the student wrote, in words; its own message otherwise. */
export function emailWriteError(code: string | undefined, message: string): string {
  if (code === 'person_not_found')
    return 'Orbit has not saved this person to your account yet. Try again in a moment.';
  if (code === 'no_email')
    return 'Orbit has no email address for them yet. Add one on their page, then send.';
  if (code === 'needs_subject') return 'Add a subject line.';
  if (code === 'not_found') return 'Orbit could not send this itself just now. Try again in a moment.';
  return message;
}

/**
 * A connection note LinkedIn refused for its monthly limit, sent behind the page: once more with no note, the
 * follow-up kept with it (when there is one) to go after they accept. What DraftEditor's own fallback does.
 */
async function requestAgainWithoutNote(
  user: User,
  msg: Pick<OutboundMessage, 'id' | 'personId'>,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const [{ followUpFor }, { requestWithoutNoteFrom }] = await Promise.all([
    import('./afterAccept'),
    import('./connectRequest'),
  ]);
  const follow = await followUpFor(msg.personId).catch(() => undefined);
  const text = follow && follow.noteDraftId === msg.id ? follow.text : '';
  return requestWithoutNoteFrom(user, msg.id, text, { fellBack: true });
}

/**
 * An account's LinkedIn message, sent by the server from the student's own LinkedIn on this tap (`confirm`), at once.
 * A message the student wrote in this browser goes the same way as one the server composed: the approval carries who
 * it is for (`write`), the server keeps it under the draft's own uuid, and this browser's row stays the one the
 * student sees, recorded as sent like any send from Orbit. Whatever stops it comes back in words with the draft kept;
 * nothing here ever opens LinkedIn.
 */
async function sendLinkedInOnServer(
  user: User,
  msg: OutboundMessage,
  serverId: string,
  body: string,
  note: string | undefined,
  now: Date,
  /**
   * The page's Send: answered at once as sent once the row is claimed here, while the call to the server goes on
   * behind; a refusal then puts the draft back and is told through lateNotice. `who`: their first name, for that line.
   * `checkLink`: whether LinkedIn is linked is not known here yet, so it is asked first, behind the page too.
   */
  background?: { who: string; request?: boolean; askOnNoteLimit?: boolean; checkLink?: boolean },
  /** the student chose, on this press, to go past the safe daily amount */
  pastSafe = false,
): Promise<ApproveResult> {
  const sync = await import('./serverSync');
  // made in this browser: the server learns of it now, and its copy comes back onto this same row
  const mine = serverId !== msg.id;
  // the row here is marked as sending first: always for one made here, and for the server's own when sent behind
  const claimedHere = mine || !!background;
  const approval = {
    bodyFinal: body,
    bodyFinalHash: await sha256Hex(body),
    approvedAt: now.toISOString(),
  };
  /** this browser's own row, back to what it was (nothing reached LinkedIn) or marked with why it did not go */
  const settle = (changes: Partial<OutboundMessage> & { status: OutboundStatus }) =>
    claimedHere ? transition(msg.id, ['sending'], changes) : Promise.resolve(undefined);
  const back = () =>
    settle({ status: msg.status, sendAt: undefined, queuedAt: undefined, approvedAt: msg.approvedAt });
  if (claimedHere) {
    // claimed first, so a second tap while this one is on its way finds nothing to send
    const claimed = await transition(msg.id, ['draft', 'failed', 'cancelled'], {
      ...approval,
      status: 'sending',
      queuedAt: now.toISOString(),
      sendAt: now.toISOString(),
      error: undefined,
    });
    if (!claimed) return { ok: false, error: alreadyText((await db.outbound.get(msg.id))?.status) };
  }
  if (!background) return toServer();
  // a connection request is kept until the server has answered, and asked again for this same draft at the next start
  // when the page goes away first (connectRequest.ts finishConnect). A message to someone they can already write to
  // is not: LinkedIn cannot say whether the first one went
  const press = background.request ? await keepRequest() : undefined;
  void (press ? finishPressed(press, toServer) : toServer())
    .catch(async (e: unknown): Promise<ApproveResult> => {
      await back();
      const m = e instanceof Error ? e.message : '';
      return { ok: false, error: m && m.length < 160 ? m : 'That did not work. Try again.' };
    })
    .then(async (r) => {
      if (
        !r.ok &&
        background.request &&
        !background.askOnNoteLimit &&
        requestTrouble(r.error) === 'note_limit'
      ) {
        // LinkedIn refused the note for its monthly limit (remembered above): the same press sends the request again
        // with no note, the follow-up kept for after they accept, and says how it ended
        const again = await requestAgainWithoutNote(user, msg).catch((e: unknown) => ({
          ok: false as const,
          error: e instanceof Error ? e.message : 'That did not work. Try again.',
        }));
        lateNotice(
          again.ok
            ? { text: again.text, tone: 'good' }
            : { text: `Your request to ${background.who} did not go. ${again.error}`, tone: 'bad' },
        );
        return;
      }
      if (!r.ok) {
        // a LinkedIn link that dropped is said on the draft itself (the page reads the link again), so the toast only
        // says it did not go, with the fix
        const fix = r.linkedin ? LINKEDIN_BLOCKS[r.linkedin].fix : undefined;
        lateNotice({
          text: `Your ${background.request ? 'request' : 'message'} to ${background.who} did not go.${r.linkedin ? '' : ` ${r.error}`}`,
          tone: 'bad',
          ...(fix ? { link: fix } : {}),
        });
      } else if (r.status === 'scheduled' && r.afterAccept)
        // they accepted moments ago: it waits until 5 minutes after the accept, says when, and can be held back
        lateNotice({
          text: `${r.afterAccept}.`,
          tone: 'good',
          action: {
            label: 'Cancel',
            run: () => {
              void undoQueued(user, msg.id).then((undone) =>
                lateNotice({
                  text: undone ? 'Not sent. The draft is back.' : 'Too late, it already went out.',
                }),
              );
            },
          },
        });
    });
  return { ok: true, status: 'sent', ...(background.request ? { request: true } : {}) };

  async function keepRequest(): Promise<ConnectPress> {
    const { followUpFor } = await import('./afterAccept');
    const follow = await followUpFor(msg.personId).catch(() => undefined);
    const p: ConnectPress = {
      kind: 'connect',
      id: msg.id,
      userId: user.id,
      at: now.toISOString(),
      who: background!.who,
      personId: msg.personId,
      note: body,
      followUp: follow?.noteDraftId === msg.id ? follow.text : '',
      draftWas: true,
      ...(background!.askOnNoteLimit ? { askOnNoteLimit: true } : {}),
    };
    await keepPressed(p);
    return p;
  }

  async function toServer(): Promise<ApproveResult> {
    if (background?.checkLink) {
      const way = await linkedInSendWay(user, await db.people.get(msg.personId), msg.id, { now: true });
      if (!way.inApp) {
        await back();
        const block = way.reason ?? 'unavailable';
        return { ok: false, error: way.text || LINKEDIN_BLOCKS[block].text, linkedin: block };
      }
    }
    if (mine) {
      await sync.rememberAlias(serverId, msg.id);
      // someone added here (by hand, from a search) goes up first, so the server knows who the message is for
      await sync.pushOutbox().catch(() => undefined);
    } else await sync.flushQueue().catch(() => undefined);
    const personId = sync.serverIdOf(msg.personId);
    await stopFirst(msg.id);
    const r = await callApi('/drafts/approve', {
      draftId: serverId,
      body,
      confirm: true,
      ...(personId ? { write: { personId, kind: msg.kind, channel: 'linkedin' as const } } : {}),
      ...(pastSafe ? { pastSafe: true } : {}),
    });
    if (!r.ok) {
      await back();
      // `not_found`: a server that does not keep the student's own drafts yet, or a draft it no longer has
      const block: LinkedInBlock | undefined =
        r.code === 'not_found' ? 'unavailable' : r.code === 'person_not_found' ? 'not_saved' : undefined;
      const error =
        r.code === 'do_not_contact'
          ? linkedinSendError('do_not_contact')
          : block
            ? LINKEDIN_BLOCKS[block].text
            : r.message;
      return { ok: false, error, ...(block ? { linkedin: block } : {}) };
    }
    await stopNoMore(user.id, msg.id);
    const d = r.value.draft;
    if (!mine) await sync.keepServerDraft(d, user.id);
    await audit(user.id, 'message.approved', {
      objectTable: 'outbound',
      objectId: msg.id,
      metadata: { channel: msg.channel, kind: msg.kind, sendAt: d.sendAt, server: true },
    });
    if (d.status === 'sent') {
      if (mine) {
        try {
          await finalizeSent(user, { ...msg, ...approval }, { via: 'orbit_server' }, now);
        } catch (e) {
          // it went out: recorded as sent whatever the bookkeeping after it managed
          await db.outbound
            .update(msg.id, { status: 'sent', sentAt: now.toISOString(), sendAt: undefined })
            .catch(() => undefined);
          await notify(
            user.id,
            'system',
            'Sent',
            chatBehind(e)
              ? 'Orbit sent it on LinkedIn but could not update the chat. Check its stage.'
              : 'Orbit sent it on LinkedIn and updated the chat, but could not save all of it to their history. Check their page.',
          ).catch(() => undefined);
        }
      }
      // an intro ask goes alone, and the note to forward waits as a second message for its own tap
      if (note) await queueNoteMessage(user, msg, note, now);
      // a note went with a request: this month's notes are not used up after all (a new month, or Premium), and the
      // follow-up kept with it is approved by this same tap to go once they accept
      const to = await db.people.get(msg.personId);
      if (to && (await connectionNoteFor(msg, to))) {
        await forgetNoteLimit(user.id);
        await keepFollowUpAfterRequest(user, { ...msg, approvedAt: now.toISOString() }, now).catch(
          () => undefined,
        );
      }
      return { ok: true, status: 'sent' };
    }
    // LinkedIn was busy and the server tries once more in a minute, inside the window this tap covers; or they
    // accepted the request this follows less than 5 minutes ago, and it goes 5 minutes after the accept
    if (d.status === 'approved' || d.status === 'scheduled' || d.status === 'sending') {
      const sendAt = d.sendAt ?? new Date(now.getTime() + 60_000).toISOString();
      await settle({ status: 'approved', sendAt });
      const to = await db.people.get(msg.personId);
      const waits =
        !!d.acceptedAt &&
        Date.parse(sendAt) - now.getTime() > 30_000 &&
        Date.parse(sendAt) <= afterAcceptEarliest(d.acceptedAt).getTime() + 1000;
      return {
        ok: true,
        status: 'scheduled',
        sendAt,
        ...(waits
          ? {
              afterAccept: afterAcceptTapLine(
                to?.firstName || to?.displayName || 'they',
                new Date(sendAt),
                user.timezone || undefined,
              ),
            }
          : {}),
      };
    }
    // it did not go: the reason in words, on the draft too, which stays to be sent again
    const code = d.error ?? d.cancelReason;
    if (code === NOT_CONNECTED_CODE) {
      // the link dropped since this browser last looked: the kept status is brought up to date, and the answer names
      // what the server now says (paused, signed out), with the fix. LinkedIn was never asked, so the student's own
      // draft is a plain draft again, with nothing on it to go stale once LinkedIn is linked.
      await back();
      const fresh = await sync.refreshSyncStatus().catch(() => undefined);
      const block = blockForStatus(sync.linkedinStatus(fresh)?.status) ?? 'not_connected';
      return { ok: false, error: LINKEDIN_BLOCKS[block].text, linkedin: block };
    }
    const error = linkedinSendError(code, body.length);
    // this month's notes are used up: the card offers the request with no note, and so does the next note
    if (requestTrouble(code) === 'note_limit') await rememberNoteLimit(user.id, now);
    if (mine) await settle({ status: 'failed', sendAt: undefined, error });
    else {
      if (claimedHere) await back();
      await db.outbound.update(msg.id, { error });
    }
    return { ok: false, error };
  }
}

/**
 * An account's LinkedIn message approved with Send to many's one click: the server keeps it approved for `sendAt` and
 * sends it then (the first one, due now, goes at once). The click is the confirmation, sent with its time. A message
 * written in this browser goes up first and stays the row the student sees, marked approved for its time.
 */
async function pacedOnServer(
  user: User,
  msg: OutboundMessage,
  serverId: string,
  body: string,
  sendAt: Date,
  clickedAt: Date,
  now: Date,
): Promise<ApproveResult> {
  const sync = await import('./serverSync');
  const mine = serverId !== msg.id;
  if (mine) {
    await sync.rememberAlias(serverId, msg.id);
    await sync.pushOutbox().catch(() => undefined);
  } else await sync.flushQueue().catch(() => undefined);
  const personId = sync.serverIdOf(msg.personId);
  const r = await callApi('/drafts/approve', {
    draftId: serverId,
    body,
    confirm: true,
    paced: true,
    sendAt: sendAt.toISOString(),
    clickedAt: clickedAt.toISOString(),
    ...(personId ? { write: { personId, kind: msg.kind, channel: 'linkedin' as const } } : {}),
  });
  if (!r.ok) {
    const block: LinkedInBlock | undefined =
      r.code === 'not_found' ? 'unavailable' : r.code === 'person_not_found' ? 'not_saved' : undefined;
    const error =
      r.code === 'do_not_contact'
        ? linkedinSendError('do_not_contact')
        : block
          ? LINKEDIN_BLOCKS[block].text
          : r.message;
    return { ok: false, error, ...(block ? { linkedin: block } : {}) };
  }
  const d = r.value.draft;
  const approval = {
    bodyFinal: body,
    bodyFinalHash: await sha256Hex(body),
    approvedAt: clickedAt.toISOString(),
  };
  await audit(user.id, 'message.approved', {
    objectTable: 'outbound',
    objectId: msg.id,
    metadata: { channel: msg.channel, kind: msg.kind, sendAt: d.sendAt, server: true, paced: true },
  });
  if (!mine) await sync.keepServerDraft(d, user.id);
  if (d.status === 'sent') {
    if (mine)
      await finalizeSent(user, { ...msg, ...approval }, { via: 'orbit_server' }, now).catch(() =>
        db.outbound.update(msg.id, { status: 'sent', sentAt: now.toISOString(), sendAt: undefined }),
      );
    return { ok: true, status: 'sent' };
  }
  if (d.status === 'approved' || d.status === 'scheduled' || d.status === 'sending') {
    const at = d.sendAt ?? sendAt.toISOString();
    if (mine)
      await transition(msg.id, ['draft', 'failed', 'cancelled'], {
        ...approval,
        status: 'approved',
        sendAt: at,
        queuedAt: at,
        error: undefined,
      });
    return { ok: true, status: 'scheduled', sendAt: at };
  }
  const error = linkedinSendError(d.error ?? d.cancelReason, body.length);
  if (mine) await db.outbound.update(msg.id, { error });
  return { ok: false, error };
}

/** Atomically move a message from one of `from` to `changes.status`; undefined when it was not in `from`. */
async function transition(
  id: string,
  from: OutboundStatus[],
  changes: Partial<OutboundMessage> & { status: OutboundStatus },
): Promise<OutboundMessage | undefined> {
  return db.transaction('rw', db.outbound, async () => {
    const m = await db.outbound.get(id);
    if (!m || !from.includes(m.status)) return undefined;
    await db.outbound.update(id, changes);
    return { ...m, ...changes };
  });
}

/** Where a hand-off opens: the mail app, LinkedIn compose for a connection, the profile (Connect, Add a note) otherwise. */
function handoffFor(
  msg: OutboundMessage,
  person: Person,
  body: string,
  env: Envelope,
  connectionNote: boolean,
): { url: string; via: HandoffVia } | { error: string } {
  if (msg.channel === 'gmail') {
    if (!msg.toEmail) return { error: `There is no email address for ${person.firstName}.` };
    return {
      url: `mailto:${encodeURIComponent(msg.toEmail)}?${msg.bccEmails?.length ? `bcc=${encodeURIComponent(msg.bccEmails.join(','))}&` : ''}subject=${encodeURIComponent(env.subject ?? '')}&body=${encodeURIComponent(body)}`,
      via: 'mailto',
    };
  }
  const slug = person.linkedinSlug;
  const profile = slug ? linkedinProfileUrl(slug) : person.linkedinUrl;
  if (!profile)
    return {
      error: `Orbit has no LinkedIn profile for ${person.firstName}, so there is nowhere to send this.`,
    };
  if (connectionNote) return { url: profile, via: 'linkedin_connect' };
  return { url: slug ? linkedinMessageUrl(slug) : profile, via: 'linkedin_compose' };
}

function alreadyText(status?: OutboundStatus): string {
  switch (status) {
    case 'queued':
    case 'sending':
      return 'This message is already being sent.';
    case 'handed_off':
      return 'This message is waiting for you to confirm you sent it.';
    case 'sent':
      return 'This message was already sent.';
    default:
      return 'This message can no longer be sent from here.';
  }
}

/**
 * Bind approval to the exact text, then queue a Gmail API send behind the undo window, or hand off to the mail app or
 * LinkedIn (status `handed_off` until the student confirms). A blocked approval changes nothing, and the suggestion is
 * only closed once the message has really gone out.
 */
/**
 * Why a time the student picked cannot be used, if it cannot (Schedule send): only email, a time at least two
 * minutes ahead and within SCHEDULE_MAX_DAYS. With pacing off, a time that is not the student's own is refused too.
 */
export function pickedTimeProblem(
  msg: Pick<OutboundMessage, 'channel'>,
  at: Date,
  picked: boolean,
  now = new Date(),
): string | undefined {
  if (!picked) return 'Orbit does not pick send times. Send it now, or pick a time.';
  if (msg.channel !== 'gmail')
    return 'Only emails can be scheduled. A LinkedIn message goes when you press Send.';
  if (Number.isNaN(at.getTime()) || at.getTime() - now.getTime() < SCHEDULE_MIN_LEAD_MS)
    return 'Pick a time later than now.';
  if (at.getTime() - now.getTime() > SCHEDULE_MAX_DAYS * 86_400_000)
    return `Pick a time in the next ${SCHEDULE_MAX_DAYS} days.`;
  return undefined;
}

export async function approveAndSend(
  user: User,
  messageId: string,
  bodyFinal: string,
  subject?: string,
  now = new Date(),
  /**
   * `copy`: the student copies the text to paste into Gmail in the browser, so nothing opens and no address is needed.
   * `handoff`: open LinkedIn (or the mail app) for the student to send it there, even when Orbit could send it.
   */
  opts: {
    undoWindowMs?: number;
    via?: 'copy' | 'handoff';
    /**
     * The page's own Send: an account's LinkedIn message is answered as sent the moment it is claimed here, and the
     * call to the server goes on behind (a refusal is told later through lateNotice). Off for the engine's own sends.
     */
    background?: boolean;
    /**
     * With `background`: a connection note LinkedIn refuses for its monthly limit is not sent again with no note on its
     * own; the draft keeps why, for the student to pick (the conversation's own choice, "Send a request without a note").
     */
    askOnNoteLimit?: boolean;
    /** a planned send: at this time instead, checked as if it went out then (its day's limits, cooldowns) */
    scheduleAt?: Date;
    /**
     * Send to many's one click on LinkedIn: the student approved this message with the others at `clickedAt`, for the
     * time Orbit paced it for (`scheduleAt`). The only way a LinkedIn message gets a time.
     */
    paced?: { clickedAt: Date };
    /** `scheduleAt` is a time the student picked themselves (Schedule send): email only */
    pickedTime?: boolean;
    /**
     * The student chose, on this press, to go past the safe daily amount (core OVER_CAPS). Only for a message that
     * goes now; every other check holds. Nothing in the background, and no chat tool, ever sets it.
     */
    pastSafe?: boolean;
  } = {},
): Promise<ApproveResult> {
  // what the student sends is what they read: nothing the model still writes reaches this draft any more
  keepWords(messageId);
  const msg = await db.outbound.get(messageId);
  if (!msg || msg.userId !== user.id) return { ok: false, error: 'Message not found' };
  if (!['draft', 'failed', 'cancelled'].includes(msg.status))
    return { ok: false, error: alreadyText(msg.status) };
  const person = await db.people.get(msg.personId);
  if (!person) return { ok: false, error: 'Person not found' };
  if (!sendsHere(msg.channel)) return { ok: false, error: ONLY_EMAIL_AND_LINKEDIN };
  if (!bodyFinal.trim()) return { ok: false, error: 'The message is empty.' };
  if (opts.pastSafe && opts.scheduleAt)
    return { ok: false, error: 'Only messages that go now can go past the safe amount.' };
  // a message kept for after a request waits for them to accept: sent now it would go as a second request. Opening
  // LinkedIn to paste it is still the student's own choice (they may have accepted before Orbit has heard).
  if (afterAcceptState(msg, person) === 'waiting' && opts.via !== 'handoff')
    return {
      ok: false,
      error: `Your request to ${person.firstName || person.displayName} is still waiting. Send this once they accept.`,
    };
  // a plain message (to a connection, or into a conversation already open) has no connect step: a follow-up kept
  // for "when they accept" from an earlier look at this draft as a note is let go, so it is never drafted later
  if (msg.channel === 'linkedin' && !(await connectionNoteFor(msg, person))) await dropKeptFollowUp(msg);
  // with pacing off (core PACING_ENABLED) a time is only ever one the student picked, and only for an email
  if (opts.scheduleAt && !PACING_ENABLED) {
    const refused = pickedTimeProblem(msg, opts.scheduleAt, !!opts.pickedTime, now);
    if (refused) return { ok: false, error: refused };
  }
  // a LinkedIn message gets a time only from Send to many's one click, never otherwise
  const paced =
    PACING_ENABLED && msg.channel === 'linkedin' && opts.scheduleAt && !opts.via ? opts.paced : undefined;
  if (msg.channel === 'linkedin' && opts.scheduleAt && !paced)
    return {
      ok: false,
      error:
        'Orbit plans a time for a LinkedIn message only when you send several at once from Send to many.',
    };
  const issues = await reviewDraft(user, msg, bodyFinal, subject);
  const blocking = issues.filter((i) => i.blocking);
  if (blocking.length) return { ok: false, error: blocking[0]!.text, issues };
  const allowed = await checkSendAllowed(
    user.id,
    msg.personId,
    msg.channel,
    msg.kind,
    opts.scheduleAt ?? now,
    {
      chatId: msg.chatId,
      excludeMessageId: msg.id,
      goalId: msg.goalId,
      ...(msg.acceptedAt ? { acceptedAt: msg.acceptedAt } : {}),
      ...(opts.pastSafe ? { pastSafe: true } : {}),
    },
  );
  if (!allowed.allowed)
    return {
      ok: false,
      error: allowed.reason ?? 'Not allowed',
      ...(allowed.code ? { code: allowed.code } : {}),
      ...(allowed.retryAt ? { retryAt: allowed.retryAt } : {}),
    };
  // plan 23 §4.3: an intro ask carries the note the introducer can forward, checked as hard as anything Orbit writes
  const note = msg.kind === 'intro_request' ? msg.forwardNote?.trim() || undefined : undefined;
  if (note) {
    const problems = checkIntroNote(note, user);
    if (problems.length) return { ok: false, error: `The note to forward: ${problems[0]}` };
  }
  const env: Envelope = await envelopeFor(msg, subject);
  if (msg.channel === 'gmail' && !env.subject && !env.serverHeld)
    return {
      ok: false,
      error: env.threaded
        ? 'Orbit could not find the subject of this thread. Reply from Gmail instead.'
        : 'Add a subject line.',
    };
  // an account's email goes out from the server, in the recipient's window or after the undo window (plan 29 §B2.1)
  // and its LinkedIn message from the server too, through the LinkedIn it connected, sent now on this tap
  // Send to many's one click on an account: the server holds this LinkedIn message for the time Orbit paced it for and
  // sends it then from the student's own LinkedIn, checking it again right before it goes
  if (paced && opts.scheduleAt && isServerUser(user.id)) {
    const way = await linkedInSendWay(user, person, msg.id, { now: true });
    if (!way.inApp || !way.serverId)
      return {
        ok: false,
        error: (!way.inApp && way.text) || LINKEDIN_BLOCKS.unavailable.text,
        linkedin: (!way.inApp && way.reason) || 'unavailable',
      };
    const r = await pacedOnServer(user, msg, way.serverId, bodyFinal, opts.scheduleAt, paced.clickedAt, now);
    // an intro ask goes alone, and the note to forward waits as a second message for its own tap
    if (r.ok && note) await queueNoteMessage(user, msg, note, now);
    return r;
  }
  // An account's LinkedIn message: Orbit sends it itself, from the server, on this tap, or says why it cannot. It is
  // never switched to LinkedIn without the student picking that (`via: 'handoff'`), and never sent at a time Orbit
  // planned unless the student approved it with Send to many's one click (above).
  if (msg.channel === 'linkedin' && isServerUser(user.id) && !opts.via && !opts.scheduleAt) {
    // the page's Send before the first status has arrived (Orbit just opened): the look at the link goes behind too
    const sync = opts.background ? await import('./serverSync') : undefined;
    const early = sync && !sync.syncStatusNow() ? sync.serverIdOf(msg.id) : undefined;
    const known = !!early && !!sync?.serverIdOf(msg.personId);
    const way = known
      ? { inApp: true as const, serverId: early }
      : await linkedInSendWay(user, person, msg.id, { now: true });
    if (!way.inApp || !way.serverId)
      return {
        ok: false,
        error: (!way.inApp && way.text) || LINKEDIN_BLOCKS.unavailable.text,
        linkedin: (!way.inApp && way.reason) || 'unavailable',
      };
    return sendLinkedInOnServer(
      user,
      msg,
      way.serverId,
      bodyFinal,
      note,
      now,
      // a connection note too: LinkedIn's note limit sends it again with no note behind, on the same press, unless the
      // page asks the student instead (askOnNoteLimit)
      opts.background
        ? {
            who: person.firstName || person.displayName.split(/\s+/)[0] || 'them',
            request: await connectionNoteFor(msg, person),
            askOnNoteLimit: opts.askOnNoteLimit,
            checkLink: known,
          }
        : undefined,
      !!opts.pastSafe,
    );
  }
  // a text is never sent by the server (it answers 409 handoff_only): Messages opens, and the student says it went
  if (!opts.via && msg.channel === 'gmail') {
    const serverId = await serverEmailId(user, msg);
    if (serverId) {
      const sync = await import('./serverSync');
      // an email the student wrote in this browser: the server keeps it under the same uuid with this tap, and its
      // copy comes back onto this same row (it used to answer "not found", and the mail app opened instead)
      if (serverId !== msg.id) {
        await sync.rememberAlias(serverId, msg.id);
        // someone added here (by hand, from a search) goes up first, so the server knows who it is for
        await sync.pushOutbox().catch(() => undefined);
      }
      const personId = sync.serverIdOf(msg.personId);
      const to = msg.toEmail ?? mailAddress(person);
      const write: DraftWrite | undefined = personId
        ? {
            personId,
            kind: msg.kind,
            channel: 'gmail',
            ...(to ? { to } : {}),
            ...(env.threaded && env.externalThreadId ? { threadId: env.externalThreadId } : {}),
            ...(env.threaded && env.inReplyTo ? { inReplyTo: env.inReplyTo } : {}),
          }
        : undefined;
      // the page's Send: everything Orbit can check here has passed, so it reads as sent now and the approval goes
      // behind. Only when the server has the draft or is told who it is for: this browser's mail app needs the tap.
      // Past the safe amount is never kept to finish later (a tab closed in the middle), so that press waits its answer.
      if (opts.background && !opts.pastSafe && (write || serverId === msg.id)) {
        const files = msg.attachments ? await draftFileBytes(msg) : [];
        if ('error' in files) return { ok: false, error: files.error };
        return approveEmailBehind(
          user,
          {
            id: msg.id,
            userId: user.id,
            personId: msg.personId,
            serverId,
            at: now.toISOString(),
            step: 'approve',
            body: note ? withNote(bodyFinal, note) : bodyFinal,
            typed: bodyFinal,
            ...(env.threaded ? {} : { subject: env.subject }),
            undoMs: opts.undoWindowMs ?? UNDO_WINDOW_MS,
            ...(opts.scheduleAt ? { sendAt: opts.scheduleAt.toISOString() } : {}),
            ...(write ? { write } : {}),
            who: person.firstName || person.displayName.split(/\s+/)[0] || 'them',
            was: { status: msg.status, approvedAt: msg.approvedAt },
          },
          now,
        );
      }
      await stopFirst(msg.id);
      const viaServer = await approveOnServer(
        user,
        msg,
        serverId,
        note ? withNote(bodyFinal, note) : bodyFinal,
        env.threaded ? undefined : env.subject,
        opts.undoWindowMs ?? UNDO_WINDOW_MS,
        opts.scheduleAt,
        false,
        write,
        !!opts.pickedTime,
        !!opts.pastSafe,
      );
      if (viaServer?.ok) await stopNoMore(user.id, msg.id);
      if (viaServer) return viaServer;
    }
  }
  // a draft the server wrote reaches this browser without an address: the person's own is the one it goes to
  if (msg.channel === 'gmail' && !msg.toEmail && person.primaryEmail) {
    // as the student wrote it: the plain form is for matching only (a dropped dot or +tag is a different address)
    msg.toEmail = mailAddress(person);
    await db.outbound.update(msg.id, { toEmail: msg.toEmail });
  }
  // and with no address here either, without Gmail's send permission it cannot go from this browser
  if (!opts.via && msg.channel === 'gmail' && !msg.toEmail && isServerUser(user.id)) {
    const { serverIdOf } = await import('./serverSync');
    if (serverIdOf(msg.id))
      return {
        ok: false,
        error:
          'To send it from Orbit, connect Gmail with permission to send, in Settings, Integrations. Or copy the text and send it from Gmail yourself.',
      };
  }
  // Orbit sends it itself, after the undo window: email through Gmail, LinkedIn through the student's own account
  const direct =
    !opts.via &&
    (msg.channel === 'gmail'
      ? (await googleSendActive(user.id)) ||
        demoSendsFromOrbit(user.id) ||
        (!!opts.scheduleAt && usesMockConnectors(user.id))
      : msg.channel === 'linkedin' && !isServerUser(user.id) && (await linkedInSendActive(user, person)));
  // the note goes in the same text by email and in anything handed off; a LinkedIn message Orbit sends itself goes
  // alone, and the note waits as a second message for the student's tap (every LinkedIn send is a tap)
  const noteApart = !!note && msg.channel === 'linkedin' && !!direct;
  const sent = note && !noteApart ? withNote(bodyFinal, note) : bodyFinal;
  const hash = await sha256Hex(sent);
  const approval: Partial<OutboundMessage> = {
    bodyFinal: sent,
    bodyFinalHash: hash,
    subject: env.subject,
    externalThreadId: env.externalThreadId,
    inReplyToMessageId: env.inReplyTo,
    approvedAt: now.toISOString(),
    error: undefined,
  };
  if (noteApart) await queueNoteMessage(user, msg, note!, now);
  if (opts.scheduleAt && !direct)
    return {
      ok: false,
      error:
        msg.channel === 'gmail'
          ? 'A planned email goes out through Gmail. Connect Google with permission to send first.'
          : 'Orbit sends LinkedIn messages itself only with your LinkedIn connected. Connect it in Settings, Integrations.',
    };
  if (direct && opts.scheduleAt) {
    if (msg.channel === 'gmail' && !msg.toEmail)
      return { ok: false, error: `There is no email address for ${person.firstName}.` };
    // waits in the outbox until its time; it counts toward the limits of the day it goes out
    const sendAt = opts.scheduleAt.toISOString();
    const claimed = await transition(msg.id, ['draft', 'failed', 'cancelled'], {
      ...approval,
      ...(paced ? { approvedAt: paced.clickedAt.toISOString() } : {}),
      status: 'queued',
      queuedAt: sendAt,
      sendAt,
      autopilot: true,
      ...(opts.pickedTime ? { pickedTime: true } : {}),
    });
    if (!claimed) return { ok: false, error: alreadyText((await db.outbound.get(msg.id))?.status) };
    await audit(user.id, 'message.approved', {
      objectTable: 'outbound',
      objectId: msg.id,
      metadata: {
        channel: msg.channel,
        kind: msg.kind,
        hash,
        sendAt,
        autopilot: true,
        ...(opts.pickedTime ? { pickedTime: true } : {}),
        ...(paced ? { paced: true, clickedAt: paced.clickedAt.toISOString() } : {}),
      },
    });
    return { ok: true, status: 'queued', sendAt };
  }
  // a LinkedIn message that follows an accepted request goes at least 5 minutes after the accept, a tap too: it waits
  // in the outbox until then, with Cancel, and goes after the same checks as one approved with the request
  const earliest =
    direct && msg.channel === 'linkedin' && msg.acceptedAt ? afterAcceptEarliest(msg.acceptedAt) : undefined;
  if (earliest && earliest.getTime() > now.getTime() + (opts.undoWindowMs ?? UNDO_WINDOW_MS)) {
    const sendAt = earliest.toISOString();
    const claimed = await transition(msg.id, ['draft', 'failed', 'cancelled'], {
      ...approval,
      status: 'queued',
      queuedAt: sendAt,
      sendAt,
      autopilot: true,
      afterAccept: { hash: afterAcceptHash(sent), approvedAt: now.toISOString() },
    });
    if (!claimed) return { ok: false, error: alreadyText((await db.outbound.get(msg.id))?.status) };
    await audit(user.id, 'message.approved', {
      objectTable: 'outbound',
      objectId: msg.id,
      metadata: { channel: msg.channel, kind: msg.kind, hash, sendAt, reason: 'after_accept' },
    });
    return {
      ok: true,
      status: 'queued',
      sendAt,
      afterAccept: afterAcceptTapLine(
        person.firstName || person.displayName,
        earliest,
        user.timezone || undefined,
      ),
    };
  }
  if (direct) {
    if (msg.channel === 'gmail' && !msg.toEmail)
      return { ok: false, error: `There is no email address for ${person.firstName}.` };
    const undoMs = opts.undoWindowMs ?? UNDO_WINDOW_MS;
    const sendAt = new Date(now.getTime() + undoMs).toISOString();
    const claimed = await transition(msg.id, ['draft', 'failed', 'cancelled'], {
      ...approval,
      status: undoMs > 0 ? 'queued' : 'sending',
      queuedAt: now.toISOString(),
      sendAt,
    });
    if (!claimed) return { ok: false, error: alreadyText((await db.outbound.get(msg.id))?.status) };
    await audit(user.id, 'message.approved', {
      objectTable: 'outbound',
      objectId: msg.id,
      metadata: { channel: msg.channel, kind: msg.kind, hash, sendAt },
    });
    if (undoMs > 0) return { ok: true, status: 'queued', sendAt };
    const r = await deliver(user, claimed, now);
    return r.ok ? { ok: true, status: 'sent' } : r;
  }
  const h: { url: string; via: HandoffVia } | { error: string } =
    opts.via === 'copy'
      ? { url: '', via: 'copy' }
      : handoffFor(msg, person, sent, env, await connectionNoteFor(msg, person));
  if ('error' in h) return { ok: false, error: h.error };
  const claimed = await transition(msg.id, ['draft', 'failed', 'cancelled'], {
    ...approval,
    status: 'handed_off',
    handoffVia: h.via,
    queuedAt: now.toISOString(),
    sendAt: undefined,
  });
  if (!claimed) return { ok: false, error: alreadyText((await db.outbound.get(msg.id))?.status) };
  await audit(user.id, 'message.handed_off', {
    objectTable: 'outbound',
    objectId: msg.id,
    metadata: { channel: msg.channel, kind: msg.kind, hash, via: h.via },
  });
  return { ok: true, status: 'handed_off', handoffUrl: h.url, via: h.via, threaded: env.threaded };
}

/**
 * The note to forward as its own message, waiting for the student's tap (one per ask: approving the ask again after
 * an undo keeps the same note). Two asks leave one: a LinkedIn ask Orbit sends itself goes alone, and an ask that
 * first checks whether the introducer knows the person (core drafts/introAsk.ts) offers the note for after their yes.
 */
export async function queueNoteMessage(
  user: User,
  ask: OutboundMessage,
  note: string,
  now: Date,
): Promise<void> {
  const had = await db.outbound
    .where('personId')
    .equals(ask.personId)
    .filter(
      (o) => o.kind === 'forwardable_blurb' && o.suggestionId === ask.suggestionId && o.status === 'draft',
    )
    .first();
  if (had) {
    await db.outbound.update(had.id, { bodyDraft: note });
    return;
  }
  await db.outbound.add({
    id: newId('out'),
    userId: user.id,
    personId: ask.personId,
    chatId: ask.chatId,
    suggestionId: ask.suggestionId,
    // the same way the ask goes: a LinkedIn message, or an email in the ask's thread
    channel: ask.channel,
    kind: 'forwardable_blurb',
    toLinkedinUrl: ask.toLinkedinUrl,
    ...(ask.channel === 'gmail' ? { toEmail: ask.toEmail, subject: ask.subject } : {}),
    bodyDraft: note,
    status: 'draft',
    generatedBy: 'template',
    createdAt: now.toISOString(),
  });
}

/** The note to forward waiting for its tap after a LinkedIn intro ask, if there is one. */
export async function pendingNoteFor(ask: Pick<OutboundMessage, 'personId' | 'suggestionId'>) {
  if (!ask.suggestionId) return undefined;
  return db.outbound
    .where('personId')
    .equals(ask.personId)
    .filter(
      (o) => o.kind === 'forwardable_blurb' && o.suggestionId === ask.suggestionId && o.status === 'draft',
    )
    .first();
}

/** The ask alone, from text that may carry the note under it (a send that came back to be edited). */
export function withoutNote(body: string, note: string | undefined): string {
  const i = body.indexOf(NOTE_RULE);
  return note?.trim() && i >= 0 && body.slice(i + NOTE_RULE.length).trim() === note.trim()
    ? body.slice(0, i)
    : body;
}

/** Undo a queued send inside the window: back to an editable draft; the suggestion stays where it was. */
export async function undoQueued(
  user: User,
  messageId: string,
  /**
   * `background`: the page's Undo or Cancel before its time: the draft is back at once and the server is told behind
   * it, again at the next start when the page goes away first
   */
  opts: { background?: boolean } = {},
): Promise<boolean> {
  // approved on the server (plan 29 §B2.1): the server stops it, and the student can approve it again
  const held = await db.outbound.get(messageId);
  if (held?.userId === user.id && held.status === 'approved' && isServerUser(user.id)) {
    const sync = await import('./serverSync');
    const id = sync.serverIdOf(messageId);
    if (!id) return false;
    const job = approvalJobs.get(messageId);
    const onItsWay = !!job && !job.landed && !job.undone;
    const inWindow = !!held.sendAt && Date.parse(held.sendAt) - Date.now() > 1500;
    if (onItsWay || (opts.background && inWindow)) {
      const kept = (await keptApprovals(user.id)).find((a) => a.id === messageId);
      const person = await db.people.get(held.personId);
      const stop: Approving = {
        id: messageId,
        userId: user.id,
        personId: held.personId,
        serverId: id,
        at: new Date().toISOString(),
        body: held.bodyFinal ?? held.bodyDraft,
        typed: withoutNote(held.bodyFinal ?? held.bodyDraft, held.forwardNote),
        undoMs: 0,
        who: person?.firstName || 'them',
        was: { status: 'draft' },
        ...kept,
        step: 'cancel',
        channel: held.channel,
        ...(onItsWay || !held.sendAt ? {} : { goesAt: held.sendAt }),
      };
      if (onItsWay) job.undone = true;
      await keepApproving(stop);
      const back = await transition(messageId, ['approved'], {
        status: 'draft',
        bodyFinal: stop.typed,
        sendAt: undefined,
        approvedAt: undefined,
        pickedTime: undefined,
        // a follow-up waiting for its time after the accept: a ready message again, for the student's tap
        ...(sendsAfterAccept(held) ? { error: DRAFT_ACCEPTED } : {}),
      });
      if (!back && !onItsWay) {
        await forgetApproving(stop);
        return false;
      }
      // the one on its way stops itself once it has landed
      if (!onItsWay) void carryApproval(user, stop);
      return true;
    }
    const r = await callApi('/drafts/cancel', { draftId: id });
    if (!r.ok) return false;
    await sync.keepServerDraft(r.value.draft, user.id);
    await audit(user.id, 'message.undone', { objectTable: 'outbound', objectId: messageId });
    // a follow-up after an accept comes back as a ready draft, any other as cancelled (approvable again)
    return r.value.draft.status === 'cancelled' || r.value.draft.status === 'draft';
  }
  const was = held?.status === 'queued' && sendsAfterAccept(held);
  const m = await transition(messageId, ['queued'], {
    status: 'draft',
    sendAt: undefined,
    queuedAt: undefined,
    approvedAt: undefined,
    autopilot: undefined,
    pickedTime: undefined,
    // a follow-up waiting for its time after the accept: a ready message again, for the student's tap
    ...(was ? { error: DRAFT_ACCEPTED } : {}),
  });
  if (m) await audit(user.id, 'message.undone', { objectTable: 'outbound', objectId: messageId });
  return !!m;
}

/** The student says the hand-off did not go out: back to an editable draft. */
export async function revertHandoff(user: User, messageId: string): Promise<boolean> {
  const m = await transition(messageId, ['handed_off'], {
    status: 'draft',
    handoffVia: undefined,
    queuedAt: undefined,
    approvedAt: undefined,
  });
  if (m) await audit(user.id, 'message.handoff_reverted', { objectTable: 'outbound', objectId: messageId });
  return !!m;
}

/**
 * The student picked another way to send Orbit's own draft (a follow-up written for email, sent on LinkedIn from the
 * Messages tab). The same draft goes there, so it keeps its kind (a follow-up still counts as a follow-up) and its card
 * leaves To send once it is handed off, instead of a second "Reply" being started beside it. Returns the way back, for
 * a send that fails.
 */
export async function switchDraftChannel(
  messageId: string,
  channel: 'gmail' | 'linkedin',
): Promise<{ undo: () => Promise<void> } | undefined> {
  const msg = await db.outbound.get(messageId);
  if (!msg || msg.status !== 'draft' || msg.channel === channel) return undefined;
  const person = await db.people.get(msg.personId);
  const was: Partial<OutboundMessage> = {
    channel: msg.channel,
    subject: msg.subject,
    externalThreadId: msg.externalThreadId,
    inReplyToMessageId: msg.inReplyToMessageId,
    toEmail: msg.toEmail,
    toLinkedinUrl: msg.toLinkedinUrl,
  };
  if (channel === 'linkedin') {
    // a LinkedIn message has no subject and no email thread
    await db.outbound.update(messageId, {
      channel,
      subject: undefined,
      externalThreadId: undefined,
      inReplyToMessageId: undefined,
      toLinkedinUrl: person?.linkedinUrl ?? msg.toLinkedinUrl,
    });
  } else {
    const thread = await threadForMessage({ ...msg, channel });
    let subject = replySubject(thread?.subject ?? msg.subject);
    if (!thread && !subject) {
      const threads = (await threadsWith(msg.userId, [msg.personId])).filter(
        (t) => t.channel !== 'linkedin' && !!t.subject,
      );
      const last = threads.sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))[0]
        ?.subject;
      subject = last ? replySubject(last) : 'Following up';
    }
    await db.outbound.update(messageId, {
      channel,
      subject,
      toEmail: mailAddress(person) ?? msg.toEmail,
    });
  }
  return { undo: async () => void (await db.outbound.update(messageId, was)) };
}

/**
 * Orbit can send this message itself: Gmail with the send permission, or LinkedIn (an account's from the server, else
 * live in this browser knowing who they are).
 */
export async function canSendFromOrbit(
  user: User,
  msg: Pick<OutboundMessage, 'channel' | 'personId'> & { id?: string },
) {
  if (msg.channel === 'gmail') return googleSendActive(user.id);
  if (msg.channel !== 'linkedin') return false;
  return linkedInSendActive(user, await db.people.get(msg.personId), msg.id);
}

/**
 * A message the student opened in their mail app or LinkedIn, sent from Orbit after all: it goes back to a draft and
 * is approved again with the same text, so it is checked and sent like any other. When that cannot go out, it waits
 * as a draft with the reason.
 */
export async function sendHandedOffFromOrbit(
  user: User,
  messageId: string,
  now = new Date(),
): Promise<ApproveResult> {
  const m = await db.outbound.get(messageId);
  if (!m || m.userId !== user.id || m.status !== 'handed_off')
    return { ok: false, error: 'This message is not waiting to be sent.' };
  if (!(await canSendFromOrbit(user, m))) {
    // an account's LinkedIn: the reason as the server gives it (not connected, paused, signed out), with the fix
    const way =
      m.channel === 'linkedin' && isServerUser(user.id)
        ? await linkedInSendWay(user, await db.people.get(m.personId), m.id, { now: true })
        : undefined;
    return {
      ok: false,
      error:
        m.channel === 'gmail'
          ? 'Connect Google with permission to send first.'
          : way && !way.inApp && way.text
            ? way.text
            : 'Connect LinkedIn live to send it from Orbit.',
      ...(way && !way.inApp && way.reason ? { linkedin: way.reason } : {}),
    };
  }
  const text = m.bodyFinal ?? m.bodyDraft;
  await revertHandoff(user, messageId);
  return approveAndSend(user, messageId, text, m.subject, now);
}

/** Where a handed-off message opens again (the mail app or LinkedIn), for the "Open again" button. */
export async function handoffLink(
  user: User,
  messageId: string,
): Promise<{ url: string; via: HandoffVia } | undefined> {
  const m = await db.outbound.get(messageId);
  if (!m || m.userId !== user.id || m.status !== 'handed_off' || m.handoffVia === 'copy') return undefined;
  const person = await db.people.get(m.personId);
  if (!person) return undefined;
  const h = handoffFor(
    m,
    person,
    m.bodyFinal ?? m.bodyDraft,
    await envelopeFor(m, m.subject),
    await connectionNoteFor(m, person),
  );
  return 'error' in h ? undefined : h;
}

/**
 * The student confirms they sent the hand-off: record it as sent, with the touchpoint and stage change. The move to
 * `sent` is the atomic claim (a second click finds nothing to confirm), so a failure in the bookkeeping after it can
 * never leave the message stuck in between; the student is told to check the chat instead.
 */
export async function confirmHandoff(
  user: User,
  messageId: string,
  now = new Date(),
): Promise<{ ok: true; scheduledAt?: string } | { ok: false; error: string }> {
  const m = await transition(messageId, ['handed_off'], {
    status: 'sent',
    sentAt: now.toISOString(),
    sendAt: undefined,
  });
  if (!m) return { ok: false, error: 'This message is not waiting for confirmation.' };
  try {
    const done = await finalizeSent(user, m, {}, now);
    return { ok: true, scheduledAt: done.scheduledAt };
  } catch (e) {
    return {
      ok: false,
      error: chatBehind(e)
        ? 'Logged as sent, but Orbit could not update the chat. Check its stage on their page.'
        : 'Logged as sent and the chat is updated, but Orbit could not save all of it to their history. Check their page.',
    };
  }
}

/**
 * Everything "I sent it" can change for one person: the person (closeness), their chats and stage history, cards,
 * messages, touchpoints, booked events and recommendations. Taken just before, it is what Undo puts back.
 */
export interface PersonSnapshot {
  personId: string;
  rows: { [table: string]: unknown[] };
}
const SNAPSHOT_TABLES = ['chats', 'suggestions', 'outbound', 'touchpoints', 'recommendations'] as const;
export async function snapshotPerson(userId: string, personId: string): Promise<PersonSnapshot> {
  const rows: PersonSnapshot['rows'] = {};
  for (const t of SNAPSHOT_TABLES) rows[t] = await db.table(t).where('personId').equals(personId).toArray();
  const chatIds = (rows.chats as CoffeeChat[]).map((c) => c.id);
  rows.stageEvents = chatIds.length ? await db.stageEvents.where('chatId').anyOf(chatIds).toArray() : [];
  rows.events = await db.events
    .where('attendeePersonIds')
    .equals(personId)
    .distinct()
    .filter((e) => e.userId === userId)
    .toArray();
  rows.people = [await db.people.get(personId)].filter(Boolean);
  return { personId, rows };
}
/** Put a person's rows back exactly as the snapshot holds them: rows added since go, rows changed are restored. */
export async function restorePerson(userId: string, snap: PersonSnapshot): Promise<void> {
  const now = await snapshotPerson(userId, snap.personId);
  // chats opened since the snapshot take their stage history with them
  const tables = [...SNAPSHOT_TABLES, 'stageEvents', 'events', 'people'] as const;
  await db.transaction(
    'rw',
    tables.map((t) => db.table(t)),
    async () => {
      for (const t of tables) {
        const keep = new Set((snap.rows[t] as { id: string }[]).map((r) => r.id));
        const added = (now.rows[t] as { id: string }[]).filter((r) => !keep.has(r.id)).map((r) => r.id);
        if (added.length) await db.table(t).bulkDelete(added);
        if (snap.rows[t]!.length) await db.table(t).bulkPut(snap.rows[t]!);
      }
    },
  );
}

let draining: Promise<unknown> | undefined;

/**
 * Send every queued message whose undo window has ended. The app shell calls this on an interval; runs are serialised
 * and the queued to sending step is atomic, so a message is never sent twice.
 */
export async function sendDueQueued(
  user: User,
  now = new Date(),
): Promise<{ id: string; ok: boolean; error?: string }[]> {
  while (draining) await draining.catch(() => undefined);
  const run = (async () => {
    const out: { id: string; ok: boolean; error?: string }[] = [];
    // by the status index: this runs every second, and most rows are drafts or long sent
    const due = await db.outbound
      .where('status')
      .anyOf('queued', 'sending')
      .filter((o) => o.userId === user.id && !!o.sendAt)
      .toArray();
    const waiting = due.some((o) => o.autopilot && o.status === 'queued');
    // planned sends keep a gap after the last one that went, so the ones missed while Orbit was closed never go in a
    // burst (read only when one is waiting)
    const lastPlanned = waiting
      ? (
          await db.outbound
            .where('status')
            .equals('sent')
            .filter((o) => o.userId === user.id && !!o.autopilot && !!o.sentAt)
            .toArray()
        )
          .map((o) => new Date(o.sentAt!))
          .sort((a, b) => b.getTime() - a.getTime())[0]
      : undefined;
    // the last slot handed out in this run, so the sends it moves line up one after another
    let cursor: Date | undefined;
    for (const o of due.sort((a, b) => a.sendAt!.localeCompare(b.sendAt!))) {
      const late = now.getTime() - new Date(o.sendAt!).getTime();
      if (o.autopilot && o.status === 'queued') {
        if (late < 0) continue;
        // Orbit never sends on its own: one Orbit approved itself (the trust ladder or autopilot an older build ran)
        // goes back to a draft, untouched, for the student to send or not
        if (o.autoSent) {
          await transition(o.id, ['queued'], {
            status: 'draft',
            sendAt: undefined,
            queuedAt: undefined,
            autopilot: undefined,
            autoSent: undefined,
            error: undefined,
          });
          continue;
        }
        // a LinkedIn follow-up approved with its connection request (or tapped within 5 minutes of the accept): it
        // goes at its time, a few minutes after the accept, checked again first
        if (sendsAfterAccept(o)) {
          const r = await dueAfterAccept(user, o, now);
          if (r) out.push(r);
          continue;
        }
        // pacing off (core PACING_ENABLED): only a time the student picked goes on its own. One Orbit timed (a paced
        // batch, the chat's plan, from before) waits under Drafts, Scheduled, for the student's Send now or Cancel
        if (!PACING_ENABLED && !o.pickedTime) continue;
        // Send to many's one click on LinkedIn: one at a time at the pace, checked again right before it goes
        if (o.channel === 'linkedin') {
          const r = await duePacedLinkedIn(user, o, now, cursor);
          if (!r || r === 'moved') continue;
          if (r.ok) cursor = now;
          out.push(r);
          continue;
        }
        // a picked time missed by a long way (Orbit was closed): not sent late on its own, and never moved by Orbit
        if (!PACING_ENABLED && late > MISSED_PICKED_MS) continue;
        // missed while Orbit was closed: the next slot, never a burst
        if (PACING_ENABLED && late > STALE_QUEUE_MS) {
          // each one moved goes a gap after the one before it, in the recipient's window
          const person = await db.people.get(o.personId);
          const zone = (person && personZone(person)) || user.timezone;
          const next = nextSlotAfter(cursor ?? lastPlanned, now, o.id.length * 97 + now.getUTCHours(), zone);
          cursor = next;
          const at = next.toISOString();
          if (at !== o.sendAt)
            await transition(o.id, ['queued'], { status: 'queued', sendAt: at, queuedAt: at });
          continue;
        }
        // checked again now: a reply since, a cooldown, a limit, a hidden person
        const wrote = await wroteSince(o);
        const still: SendAllowed = wrote
          ? { allowed: false, reason: wrote }
          : await checkSendAllowed(user.id, o.personId, o.channel, o.kind, now, {
              chatId: o.chatId,
              excludeMessageId: o.id,
              goalId: o.goalId,
            });
        if (!still.allowed) {
          const m = await transition(o.id, ['queued'], {
            status: 'draft',
            sendAt: undefined,
            queuedAt: undefined,
            autopilot: undefined,
            error: `Held back at its time: ${still.reason ?? 'it is not a good time to send it'}`,
          });
          if (m) {
            await notify(user.id, 'system', 'A scheduled message was held back', m.error ?? '');
            out.push({ id: o.id, ok: false, error: m.error });
          }
          continue;
        }
        const claimed = await transition(o.id, ['queued'], { status: 'sending' });
        if (!claimed) continue;
        const r = await deliver(user, claimed, now);
        if (r.ok && (!cursor || cursor < now)) cursor = now;
        out.push(r.ok ? { id: o.id, ok: true } : { id: o.id, ok: false, error: r.error });
        continue;
      }
      if (o.status === 'sending') {
        // a send interrupted mid-flight (tab closed): never resend blindly
        if (late > STALE_QUEUE_MS) {
          const m = await transition(o.id, ['sending'], {
            status: 'failed',
            sendAt: undefined,
            error:
              o.channel === 'linkedin'
                ? 'Orbit could not confirm this was sent. Check your LinkedIn messages before sending it again.'
                : 'Orbit could not confirm this was sent. Check your Gmail Sent folder before sending it again.',
          });
          if (m) out.push({ id: o.id, ok: false, error: m.error });
        }
        continue;
      }
      if (late < 0) continue;
      if (late > STALE_QUEUE_MS) {
        const m = await transition(o.id, ['queued'], {
          status: 'failed',
          sendAt: undefined,
          error: 'Orbit was closed before the undo window ended. Review it and send again.',
        });
        if (m) out.push({ id: o.id, ok: false, error: m.error });
        continue;
      }
      const claimed = await transition(o.id, ['queued'], { status: 'sending' });
      if (!claimed) continue;
      const r = await deliver(user, claimed, now);
      out.push(r.ok ? { id: o.id, ok: true } : { id: o.id, ok: false, error: r.error });
    }
    return out;
  })();
  draining = run;
  try {
    return await run;
  } finally {
    draining = undefined;
  }
}

/** A message overdue for longer than this waits on something else (the student, the pace), so it is looked at less often. */
const OVERDUE_SOON_MS = 2 * 60_000;

/**
 * How long until `sendDueQueued` has something to do: the time to the next message's hour, a second while one is due
 * and has not gone yet, and undefined when nothing is waiting (the queue filling up is what starts the clock again).
 */
export async function nextQueuedCheck(userId: string, now = new Date()): Promise<number | undefined> {
  const waiting = await db.outbound
    .where('status')
    .anyOf('queued', 'sending')
    .filter((o) => o.userId === userId && !!o.sendAt)
    .toArray();
  let soonest: number | undefined;
  for (const o of waiting) {
    // one under way is only looked at again when it has been too long
    const at = Date.parse(o.sendAt!) + (o.status === 'sending' ? STALE_QUEUE_MS : 0);
    const left = at - now.getTime();
    const wait = left > 0 ? left + 5 : left > -OVERDUE_SOON_MS ? 1000 : 15_000;
    soonest = Math.min(soonest ?? Number.POSITIVE_INFINITY, wait);
  }
  // never asleep for long while one waits: a laptop lid or a changed clock moves the hour
  return soonest === undefined ? undefined : Math.min(soonest, 30_000);
}

/**
 * They wrote after the student set this email's time, so it is held back for the student to read theirs first (an
 * account's server does the same). Undefined when they have not.
 */
async function wroteSince(o: OutboundMessage): Promise<string | undefined> {
  const since = o.approvedAt ?? o.createdAt;
  const chats = await db.chats.where('personId').equals(o.personId).toArray();
  if (!chats.some((c) => !!c.lastInboundAt && c.lastInboundAt > since)) return undefined;
  const person = await db.people.get(o.personId);
  return `${person?.firstName || 'They'} wrote back since. Read their message first.`;
}

/** The student's LinkedIn sends just before `now` (the last few hours, and any under way), newest first. */
async function recentLinkedInSends(userId: string, now: Date): Promise<Date[]> {
  const since = now.getTime() - 6 * HOUR;
  const rows = await db.outbound
    .where('status')
    .anyOf('sent', 'sending')
    .filter(
      (o) =>
        o.userId === userId &&
        o.channel === 'linkedin' &&
        (o.status === 'sending' || (!!o.sentAt && Date.parse(o.sentAt) >= since)),
    )
    .toArray();
  return rows
    .map((o) => (o.status === 'sending' ? now : new Date(o.sentAt!)))
    .sort((a, b) => b.getTime() - a.getTime());
}

/** Connection requests sent from this browser today: LinkedIn sends to someone who is not a connection. */
async function invitesToday(userId: string, now: Date, zone: string): Promise<number> {
  const today = paceDay(now, zone);
  const rows = await db.outbound
    .where('status')
    .equals('sent')
    .filter(
      (o) =>
        o.userId === userId &&
        o.channel === 'linkedin' &&
        !!o.sentAt &&
        paceDay(new Date(o.sentAt), zone) === today,
    )
    .toArray();
  const people = (await db.people.bulkGet([...new Set(rows.map((o) => o.personId))])).filter(
    (p): p is Person => !!p,
  );
  // a message to someone the student can write to (a connection, or an open conversation) was no request
  const messageable = await messageableAmong(people);
  const known = new Set(people.map((p) => p.id));
  return rows.filter((o) => known.has(o.personId) && !messageable.has(o.personId)).length;
}

/**
 * Why a paced LinkedIn message stops right before it goes, if it does: hidden, do-not-contact, a cold pitch, or they
 * wrote back since it was written.
 */
async function pacedStopHere(o: OutboundMessage): Promise<string | undefined> {
  const person = await db.people.get(o.personId);
  if (!person || person.hiddenAt) return 'this person is hidden.';
  if (person.doNotContact) return `${person.firstName} asked not to be contacted.`;
  if (isColdPitch(person)) return `${person.firstName} only pitched you something, so Orbit left it.`;
  const chats = await db.chats.where('personId').equals(o.personId).toArray();
  if (chats.some((c) => !!c.lastInboundAt && c.lastInboundAt > o.createdAt))
    return `${person.firstName} wrote back since. Read their message first.`;
  return undefined;
}

/** A follow-up found this long after its time (Orbit was closed) does not go late on its own: it is a draft again. */
export const AFTER_ACCEPT_MISSED_MS = 10 * 60_000;

/**
 * A LinkedIn follow-up whose time after the accept came, in this browser (an account's goes from the server): it goes
 * only while the student's approval holds (these words, within its days), never sooner than 5 minutes after the accept
 * and not long after its time (Orbit was closed), and after every check a send gets (hidden, do-not-contact, a cold
 * pitch, the day's limit, a cooldown, the unanswered limit). They wrote first, or anything else stops it: a ready
 * draft again ("Jane accepted your request"), for the student's tap.
 */
async function dueAfterAccept(
  user: User,
  o: OutboundMessage,
  now: Date,
): Promise<{ id: string; ok: boolean; error?: string } | undefined> {
  if (now.getTime() < Date.parse(o.sendAt!)) return undefined;
  if (now.getTime() < afterAcceptEarliest(o.acceptedAt!).getTime()) return undefined;
  const ready = async (why?: string) => {
    const m = await transition(o.id, ['queued'], {
      status: 'draft',
      sendAt: undefined,
      queuedAt: undefined,
      autopilot: undefined,
      error: DRAFT_ACCEPTED,
    });
    if (!m) return undefined;
    const person = await db.people.get(o.personId);
    if (why)
      await notify(user.id, 'system', afterAcceptAskLine(person?.firstName || 'They'), why, '/inbox').catch(
        () => undefined,
      );
    return { id: o.id, ok: false, error: why };
  };
  if (now.getTime() - Date.parse(o.sendAt!) > AFTER_ACCEPT_MISSED_MS)
    return ready('Orbit was closed when your follow up was due, so it waits for you in Drafts.');
  if (!afterAcceptApproved({ ...o, bodyDraft: o.bodyFinal ?? o.bodyDraft }, now))
    return ready('Your follow up changed after you approved it, so it waits for you in Drafts.');
  const stop = await pacedStopHere(o);
  if (stop) return ready(`Your follow up did not go: ${stop}`);
  const still = await checkSendAllowed(user.id, o.personId, o.channel, o.kind, now, {
    chatId: o.chatId,
    excludeMessageId: o.id,
    goalId: o.goalId,
    acceptedAt: o.acceptedAt,
  });
  if (!still.allowed) return ready(`Your follow up did not go: ${still.reason ?? 'it is not a good time'}`);
  const claimed = await transition(o.id, ['queued'], { status: 'sending' });
  if (!claimed) return undefined;
  const r = await deliver(user, claimed, now);
  return r.ok ? { id: o.id, ok: true } : { id: o.id, ok: false, error: r.error };
}

/**
 * One paced LinkedIn message whose time came, in this browser (an account's wait on the server): stopped if something
 * changed, moved when it would break the pace (a gap after the last LinkedIn send, the run's pause, the student's
 * daytime) or the day's limits (the next morning), otherwise claimed and sent. `cursor`: the last send of this run.
 */
async function duePacedLinkedIn(
  user: User,
  o: OutboundMessage,
  now: Date,
  cursor: Date | undefined,
): Promise<'moved' | { id: string; ok: boolean; error?: string } | undefined> {
  const zone = user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  const move = async (at: Date) => {
    const iso = at.toISOString();
    await transition(o.id, ['queued'], { status: 'queued', sendAt: iso, queuedAt: iso });
    return 'moved' as const;
  };
  const hold = async (why: string) => {
    const m = await transition(o.id, ['queued'], {
      status: 'draft',
      sendAt: undefined,
      queuedAt: undefined,
      autopilot: undefined,
      error: `Held back at its time: ${why}`,
    });
    if (!m) return undefined;
    await notify(user.id, 'system', 'A scheduled message was held back', m.error ?? '');
    return { id: o.id, ok: false, error: m.error };
  };
  // the one click holds for two weeks; past that it waits for a new press
  if (o.approvedAt && !pacedApprovalHolds(new Date(o.approvedAt), now))
    return hold('it waited more than two weeks. Send it again if it still fits.');
  const stop = await pacedStopHere(o);
  if (stop) return hold(stop);
  const recent = await recentLinkedInSends(user.id, now);
  if (cursor) recent.unshift(cursor);
  const slot = pacedSlot({ now, zone, recent });
  if (slot.getTime() > now.getTime() + 1000) return move(slot);
  const still = await checkSendAllowed(user.id, o.personId, o.channel, o.kind, now, {
    chatId: o.chatId,
    excludeMessageId: o.id,
    goalId: o.goalId,
  });
  if (!still.allowed) {
    if (still.code === 'daily_cap') return move(nextPaceMorning(now, zone));
    return hold(still.reason ?? 'it is not a good time to send it');
  }
  const person = await db.people.get(o.personId);
  if (
    person &&
    (await connectionNoteFor(o, person)) &&
    (await invitesToday(user.id, now, zone)) >= LINKEDIN_PACE.invitesPerDay
  )
    return move(nextPaceMorning(now, zone));
  const claimed = await transition(o.id, ['queued'], { status: 'sending' });
  if (!claimed) return undefined;
  const r = await deliver(user, claimed, now);
  return r.ok ? { id: o.id, ok: true } : { id: o.id, ok: false, error: r.error };
}

/** Send a claimed (`sending`) message through the Gmail API. */
async function deliver(
  user: User,
  msg: OutboundMessage,
  now: Date,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const fail = async (error: string) => {
    await db.outbound.update(msg.id, { status: 'failed', error, sendAt: undefined });
    await notify(user.id, 'system', 'Not sent', error);
    return { ok: false as const, error };
  };
  // integrity: the text sent is the text approved
  if (!msg.bodyFinal || msg.bodyFinalHash !== (await sha256Hex(msg.bodyFinal)))
    return fail('Approval did not match the text. Nothing was sent.');
  const person = await db.people.get(msg.personId);
  if (!person || person.hiddenAt) return fail('This person is hidden.');
  if (msg.channel === 'linkedin') return deliverLinkedIn(user, msg, person, now, fail);
  if (!sendsHere(msg.channel)) return fail(ONLY_EMAIL_AND_LINKEDIN);
  if (!msg.toEmail) return fail(`There is no email address for ${person.firstName}.`);
  const env = await envelopeFor(msg, msg.subject);
  if (!env.subject) return fail('This email has no subject.');
  // the demo sends like an account does, through Orbit (a planned send too): recorded as sent, and nothing leaves
  // the browser
  if (
    (msg.autopilot || demoSendsFromOrbit(user.id)) &&
    usesMockConnectors(user.id) &&
    !(await googleSendActive(user.id))
  ) {
    await finalizeSent(
      user,
      { ...msg, subject: env.subject },
      {
        providerMessageId: `demo-${msg.id}`,
        providerThreadId: env.externalThreadId ?? `demo-thread-${msg.id}`,
      },
      now,
    );
    return { ok: true };
  }
  const files = await draftFileBytes(msg);
  if ('error' in files) return fail(files.error);
  let r: { id: string; threadId: string };
  try {
    r = await gmailSend({
      attachments: files,
      to: msg.toEmail,
      bcc: msg.bccEmails,
      subject: env.subject,
      body: msg.bodyFinal,
      fromEmail: user.email,
      fromName: user.fullName,
      threadId: env.externalThreadId,
      inReplyTo: env.inReplyTo,
      references: env.references,
      orbitId: msg.id,
    });
  } catch (e) {
    return fail(String((e as Error).message ?? e));
  }
  try {
    await finalizeSent(
      user,
      { ...msg, subject: env.subject },
      { providerMessageId: r.id, providerThreadId: r.threadId },
      now,
    );
  } catch (e) {
    // it went out: record that much, never leave it in `sending`
    try {
      await db.outbound.update(msg.id, {
        status: 'sent',
        sentAt: now.toISOString(),
        sendAt: undefined,
        providerMessageId: r.id,
        externalThreadId: r.threadId,
      });
      await notify(
        user.id,
        'system',
        'Sent',
        chatBehind(e)
          ? 'Orbit sent it but could not update the chat. Check its stage.'
          : 'Orbit sent it and updated the chat, but could not save all of it to their history. Check their page.',
      );
    } catch {}
  }
  return { ok: true };
}

/** The LinkedIn half of deliver: a message to a connection, or a connection request with the note. */
async function deliverLinkedIn(
  user: User,
  msg: OutboundMessage,
  person: Person,
  now: Date,
  fail: (error: string) => Promise<{ ok: false; error: string }>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  // the one rule (core linkedin/reach.ts): a message, into the conversation already open with them when there is
  // one, or a connection request with the note
  const reach = await linkedinReachFor(person);
  const invite = !reach.messageable;
  const r = await sendLinkedInLive(user, person, msg.bodyFinal!, invite, reach.chatId);
  if (!r.ok) {
    // this month's notes are used up: the next note offers the request with no note first
    if (r.code === 'note_limit') await rememberNoteLimit(user.id, now);
    return fail(r.error);
  }
  if (invite) {
    await forgetNoteLimit(user.id);
    // a note goes as a request: the card remembers it, so a second note waits for them to accept instead
    await noteRequestSent(msg, now).catch(() => undefined);
    // the follow-up kept with the note: approved by the press that sent the note, to go once they accept
    await keepFollowUpAfterRequest(user, msg, now).catch(() => undefined);
  }
  try {
    await finalizeSent(user, msg, { providerMessageId: r.messageId, providerThreadId: r.chatId }, now);
  } catch (e) {
    try {
      await db.outbound.update(msg.id, {
        status: 'sent',
        sentAt: now.toISOString(),
        sendAt: undefined,
        providerMessageId: r.messageId,
      });
      await notify(
        user.id,
        'system',
        'Sent',
        chatBehind(e)
          ? 'Orbit sent it on LinkedIn but could not update the chat. Check its stage.'
          : 'Orbit sent it on LinkedIn and updated the chat, but could not save all of it to their history. Check their page.',
      );
    } catch {}
  }
  return { ok: true };
}

const TRIGGER_KIND: Partial<
  Record<OutboundMessage['kind'], 'outreach' | 'bump' | 'schedule' | 'thank_you' | 'nurture'>
> = {
  outreach: 'outreach',
  bump: 'bump',
  schedule: 'schedule',
  thank_you: 'thank_you',
  nurture: 'nurture',
};

/** The bookkeeping after a send failed somewhere; `chatBehind` says whether the chat itself missed the update. */
class FinalizeError extends Error {
  constructor(
    cause: unknown,
    readonly chatBehind: boolean,
  ) {
    super('Could not finish recording a sent message', { cause });
  }
}

/** Whether a failure from `finalizeSent` left the chat (its stage, last contact) behind. Unknown errors count as yes. */
function chatBehind(e: unknown): boolean {
  return e instanceof FinalizeError ? e.chatBehind : true;
}

/**
 * Record a message that really went out, in this order: status, suggestion, feedback, audit, touchpoint, thread, then
 * the chat and its stage, recommendations, relationship strength and fresh suggestions. Each step runs even when an
 * earlier one fails, so one failed write (a full disk on the touchpoint, say) cannot leave the card pending or the chat
 * behind for a message that is already out. The first failure is rethrown at the end as a `FinalizeError` that says
 * whether the chat was updated, so the caller tells the student exactly what to check.
 */
async function finalizeSent(
  user: User,
  msg: OutboundMessage,
  /** `via`: how it went when no provider id came back to this browser (an account's LinkedIn, sent by the server) */
  provider: { providerMessageId?: string; providerThreadId?: string; via?: string },
  now: Date,
): Promise<{ scheduledAt?: string }> {
  let failure: unknown;
  let chatMissed = false;
  let scheduledAt: string | undefined;
  const step = async (run: () => Promise<unknown>): Promise<boolean> => {
    try {
      await run();
      return true;
    } catch (e) {
      failure ??= e;
      return false;
    }
  };
  let suggestion: Suggestion | undefined;
  let chat: CoffeeChat | undefined;
  await step(async () => {
    suggestion = msg.suggestionId ? await db.suggestions.get(msg.suggestionId) : undefined;
  });
  chatMissed = !(await step(async () => {
    chat = await chatFor(msg.personId, msg.kind, msg.chatId);
    if (!chat && msg.kind === 'outreach') chat = await openChatForOutreach(user, msg, suggestion, now);
  }));
  await step(() =>
    db.outbound.update(msg.id, {
      status: 'sent',
      sentAt: now.toISOString(),
      sendAt: undefined,
      error: undefined,
      chatId: msg.chatId ?? chat?.id,
      providerMessageId: provider.providerMessageId,
      externalThreadId: provider.providerThreadId ?? msg.externalThreadId,
    }),
  );
  if (suggestion) {
    const s = suggestion;
    await step(() => db.suggestions.update(s.id, { status: 'sent', decidedAt: now.toISOString() }));
    const edited = (msg.bodyFinal ?? '').trim() !== msg.bodyDraft.trim();
    await step(() =>
      feedback(user.id, edited ? 'edit' : 'approve', {
        suggestionId: s.id,
        outboundMessageId: msg.id,
        editDistance: edited ? Math.abs((msg.bodyFinal ?? '').length - msg.bodyDraft.length) : 0,
        editBefore: edited ? msg.bodyDraft : undefined,
        editAfter: edited ? msg.bodyFinal : undefined,
      }),
    );
  }
  // plan 29 §B2.4: an edited send is the student's voice, kept typed whether or not a card raised it; every tenth
  // send learns the card again (neither is ever a reason this send failed to record)
  await import('./voice')
    .then(async (m) => {
      await m.recordEdit(user.id, msg, suggestion, now);
      await m.noteSendForVoice(user, now);
    })
    .catch(() => undefined);
  await step(() =>
    audit(user.id, 'message.sent', {
      objectTable: 'outbound',
      objectId: msg.id,
      metadata: {
        channel: msg.channel,
        kind: msg.kind,
        hash: msg.bodyFinalHash,
        via: provider.via ?? (provider.providerMessageId ? 'gmail_api' : 'handoff_confirmed'),
      },
    }),
  );
  await step(() =>
    addTouchpoint({
      userId: user.id,
      personId: msg.personId,
      kind: msg.channel === 'linkedin' ? 'linkedin_out' : 'email_out',
      occurredAt: now.toISOString(),
      refTable: 'outbound',
      refId: msg.id,
      summary: `${msg.channel === 'linkedin' ? 'LinkedIn message' : 'Email'}: ${msg.subject ?? MESSAGE_KIND_LABELS[msg.kind]}`,
      weight: msg.channel === 'linkedin' ? 0.5 : 0.6,
    }),
  );
  if (provider.providerMessageId && provider.providerThreadId) {
    const { providerMessageId, providerThreadId } = provider;
    await step(() => recordSentEmail(user, msg, providerMessageId, providerThreadId, chat, now));
  }
  if (chat) {
    const known = chat;
    const updated = await step(async () => {
      const fresh = (await db.chats.get(known.id)) ?? known;
      const changes: Partial<CoffeeChat> = {
        lastOutboundAt: now.toISOString(),
        updatedAt: now.toISOString(),
        outreachChannel: fresh.outreachChannel ?? msg.channel,
      };
      if (msg.kind === 'outreach') changes.firstOutreachAt = fresh.firstOutreachAt ?? now.toISOString();
      if (msg.kind === 'bump') changes.bumpCount = fresh.bumpCount + 1;
      await db.chats.update(fresh.id, changes);
      Object.assign(fresh, changes);
      chat = fresh;
      // a 'reply' only moves the stage when it settles a time; an answer to a question is just a reply
      const kind =
        msg.kind === 'reply'
          ? suggestion?.kind === 'schedule_confirm' || suggestion?.kind === 'schedule_propose'
            ? 'schedule'
            : 'other'
          : (TRIGGER_KIND[msg.kind] ?? 'other');
      await evaluateTrigger(fresh, { type: 'outbound_sent', kind }, { table: 'outbound', id: msg.id }, now);
    });
    chatMissed ||= !updated;
  }
  // confirming the time they offered books the chat: it goes under Coming up, gets prep the day before and a thank-you
  // after, unless a calendar already holds the meeting
  const time =
    suggestion?.kind === 'schedule_confirm' ? (suggestion.payload.time as ProposedTime) : undefined;
  if (chat && time?.startIso && new Date(time.startIso).getTime() > now.getTime()) {
    const booked = chat;
    await step(async () => {
      if (await upcomingMeeting(booked, now)) return;
      const start = new Date(time.startIso);
      const minutes = time.endIso
        ? Math.max(15, Math.round((new Date(time.endIso).getTime() - start.getTime()) / 60_000))
        : 30;
      const fresh = (await db.chats.get(booked.id)) ?? booked;
      await scheduleChatAt(user, fresh, start, minutes, now);
      scheduledAt = start.toISOString();
    });
  }
  // a copy of the same message the student never touched is now stale: it would ask to be sent a second time
  await step(() =>
    db.outbound
      .where('personId')
      .equals(msg.personId)
      .filter(
        (o) =>
          o.id !== msg.id && o.kind === msg.kind && o.status === 'draft' && !o.bodyFinal && !o.suggestionId,
      )
      .modify({ status: 'cancelled' }),
  );
  if (msg.kind === 'outreach')
    await step(() =>
      db.recommendations
        .where('personId')
        .equals(msg.personId)
        .filter((r) => r.userId === user.id && (r.status === 'new' || r.status === 'saved'))
        .modify({ status: 'converted' }),
    );
  await step(() => recomputePersonStrength(msg.personId, now));
  await step(() => evaluateImmediateSuggestions(user.id, { personId: msg.personId, chatId: chat?.id }, now));
  if (failure !== undefined) throw new FinalizeError(failure, chatMissed);
  return { scheduledAt };
}

/** Outreach approved from a recommendation (or anywhere without a chat) opens the chat it starts. */
async function openChatForOutreach(
  user: User,
  msg: OutboundMessage,
  suggestion: Suggestion | undefined,
  now: Date,
): Promise<CoffeeChat | undefined> {
  const person = await db.people.get(msg.personId);
  if (!person) return undefined;
  const referrer = await findReferrerFor(user.id, person);
  const fromRec = !!suggestion?.payload.recommendationId;
  const chat: CoffeeChat = {
    id: newId('c'),
    userId: user.id,
    personId: person.id,
    organizationId: person.currentOrganizationId,
    stage: 'identified',
    stageEnteredAt: now.toISOString(),
    source: fromRec ? 'recommendation' : 'manual',
    goalTags: [],
    outreachChannel: msg.channel,
    bumpCount: 0,
    priority: 2,
    referrerPersonId: referrer?.id,
    referrerName: referrer?.firstName,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await db.chats.add(chat);
  await db.stageEvents.add({
    id: newId('se'),
    userId: user.id,
    chatId: chat.id,
    toStage: 'identified',
    status: 'applied',
    actor: 'user',
    reason: fromRec ? 'recommendation:approved' : 'user:start',
    createdAt: now.toISOString(),
    decidedAt: now.toISOString(),
  });
  if (suggestion && !suggestion.chatId) await db.suggestions.update(suggestion.id, { chatId: chat.id });
  return chat;
}

/**
 * Link a Gmail API send to its thread right away: the thread row (created if new) points at the chat, the chat points
 * at the thread, and the sent message is stored with its real Message-ID so the next message threads and the next
 * sync does not count it twice.
 */
async function recordSentEmail(
  user: User,
  msg: OutboundMessage,
  providerMessageId: string,
  providerThreadId: string,
  chat: CoffeeChat | undefined,
  now: Date,
): Promise<void> {
  let thread = await db.threads
    .where('externalThreadId')
    .equals(providerThreadId)
    .filter((t) => t.userId === user.id)
    .first();
  if (!thread) {
    thread = {
      id: newId('th'),
      userId: user.id,
      externalThreadId: providerThreadId,
      subject: msg.subject,
      messageCount: 0,
      participantEmails: msg.toEmail ? [msg.toEmail.toLowerCase()] : [],
      participantPersonIds: [msg.personId],
      category: 'networking',
      categoryConfidence: 1,
      isNetworking: true,
      chatId: chat?.id,
      classifiedAt: now.toISOString(),
      classifiedBy: 'heuristic',
    };
    await db.threads.add(thread);
  } else if (!thread.chatId && chat) await db.threads.update(thread.id, { chatId: chat.id });
  if (chat && !chat.threadId) {
    await db.chats.update(chat.id, { threadId: thread.id });
    chat.threadId = thread.id;
  }
  if (await db.messages.where('externalMessageId').equals(providerMessageId).first()) return;
  // best effort: the Message-ID Gmail assigned, so the next message can carry In-Reply-To and References
  let headers: Record<string, string> = {};
  try {
    headers = gmailHeaders(await gmailGet(providerMessageId, 'metadata'));
  } catch {}
  const message: EmailMessage = {
    id: newId('m'),
    userId: user.id,
    threadId: thread.id,
    externalMessageId: providerMessageId,
    direction: 'outbound',
    fromEmail: user.email.toLowerCase(),
    fromName: user.fullName,
    toEmails: msg.toEmail ? [msg.toEmail.toLowerCase()] : [],
    ccEmails: [],
    sentAt: now.toISOString(),
    subject: msg.subject,
    bodyText: msg.bodyFinal ?? msg.bodyDraft,
    headers: { ...headers, 'x-orbit-message-id': msg.id },
    isAutomated: false,
    processedAt: now.toISOString(),
  };
  await db.messages.add(message);
  const all = await db.messages.where('threadId').equals(thread.id).sortBy('sentAt');
  await db.threads.update(thread.id, {
    messageCount: all.length,
    firstMessageAt: all[0]?.sentAt,
    lastMessageAt: all[all.length - 1]?.sentAt,
    snippet: message.bodyText.slice(0, 140),
  });
}

export async function dismissSuggestion(userId: string, s: Suggestion, reason: string): Promise<void> {
  const now = new Date().toISOString();
  await db.suggestions.update(s.id, { status: 'dismissed', decidedAt: now });
  await feedback(userId, 'dismiss', {
    suggestionId: s.id,
    reason: `${reason}|${s.kind}:${s.personId ?? ''}`,
  });
  if (s.outboundMessageId)
    await transition(s.outboundMessageId, ['draft', 'failed', 'queued', 'handed_off'], {
      status: 'cancelled',
    });
  // an intro ask that only offered its note keeps it as a draft of its own: it goes with the ask
  if (s.kind === 'intro_request' && s.personId) {
    const notes = await db.outbound
      .where('personId')
      .equals(s.personId)
      .filter((o) => o.kind === 'forwardable_blurb' && o.suggestionId === s.id && o.status === 'draft')
      .toArray();
    for (const n of notes) await transition(n.id, ['draft'], { status: 'cancelled' });
  }
  if (reason === 'already_did') await recordAlreadyDone(s);
}

export async function snoozeSuggestion(userId: string, s: Suggestion, days: number): Promise<void> {
  const until = new Date();
  until.setDate(until.getDate() + days);
  until.setHours(6, 0, 0, 0);
  await db.suggestions.update(s.id, {
    status: 'snoozed',
    snoozedUntil: until.toISOString(),
    decidedAt: new Date().toISOString(),
  });
  await feedback(userId, 'snooze', { suggestionId: s.id, reason: `${days}d` });
}

/**
 * "Not now" said after the card was already removed (the one-click Dismiss, then "Say why"): the card is put off until
 * tomorrow instead, with the draft it had, never passing through "pending" so it does not flash back onto the page
 * (audit PL-18).
 */
export async function snoozeDismissed(
  userId: string,
  s: Suggestion,
  days: number,
  draftWas?: OutboundStatus,
): Promise<void> {
  await snoozeSuggestion(userId, s, days);
  if (s.outboundMessageId && draftWas && ['draft', 'failed'].includes(draftWas))
    await transition(s.outboundMessageId, ['cancelled'], { status: draftWas });
}

/**
 * Put a snoozed or dismissed card back as it was (the Undo on the toast). A dismissed card's draft comes back as a
 * draft; a message already handed off or queued stays cancelled, since Orbit cannot know what happened to it.
 */
export async function restoreSuggestion(s: Suggestion, draftWas?: OutboundStatus): Promise<void> {
  await db.suggestions.update(s.id, { status: 'pending', snoozedUntil: undefined, decidedAt: undefined });
  if (s.outboundMessageId && draftWas && ['draft', 'failed'].includes(draftWas))
    await transition(s.outboundMessageId, ['cancelled'], { status: draftWas });
}

/**
 * The name of Drafts' tab for messages that are not sent yet: "Sending" while every one of them is on its way (the
 * ten seconds to undo, the send itself), "Not sent" once one has failed.
 */
export function outboxTabLabel(messages: readonly Pick<OutboundMessage, 'status'>[]): 'Sending' | 'Not sent' {
  return messages.some((m) => m.status === 'failed') ? 'Not sent' : 'Sending';
}

/**
 * "Dismiss" on a message that did not go out (Drafts > Not sent): the message is dropped, and so is its card, or the
 * same follow-up would come straight back under To send. Returns the way back for the Undo on the toast.
 */
export async function dismissFailedSend(
  userId: string,
  messageId: string,
): Promise<{ undo: () => Promise<void> } | undefined> {
  const m = await db.outbound.get(messageId);
  if (!m || m.userId !== userId || m.status !== 'failed') return undefined;
  const card = m.suggestionId ? await db.suggestions.get(m.suggestionId) : undefined;
  if (card && card.status === 'pending' && card.outboundMessageId === m.id) {
    await dismissSuggestion(userId, card, 'not_now');
    return { undo: () => restoreSuggestion(card, 'failed') };
  }
  await transition(messageId, ['failed'], { status: 'cancelled' });
  return { undo: async () => void (await transition(messageId, ['cancelled'], { status: 'failed' })) };
}

/**
 * "Edit address" on a message that bounced: the email goes to the address the student typed. When the old address was
 * the person's own, the person's record gets the new one too (the old one stays on the record, so mail from it still
 * matches them), so the next message does not fail the same way.
 */
export async function fixDraftAddress(
  messageId: string,
  typed: string,
  now = new Date(),
): Promise<{ ok: true; address: string } | { ok: false; message: string }> {
  const raw = (typed.match(/<([^>]+)>/)?.[1] ?? typed).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw))
    return { ok: false, message: 'That does not look like an email address.' };
  const m = await db.outbound.get(messageId);
  if (!m || m.channel !== 'gmail' || (m.status !== 'failed' && m.status !== 'draft'))
    return { ok: false, message: 'This message cannot be changed now.' };
  const person = await db.people.get(m.personId);
  const old = m.toEmail ?? person?.primaryEmail;
  const email = normalizeEmail(raw);
  await db.outbound.update(messageId, { toEmail: raw });
  if (person) {
    const own = !person.primaryEmail || person.primaryEmail === old || person.primaryEmailAsWritten === old;
    await db.people.update(person.id, {
      emails: [...new Set(own ? [email, ...person.emails] : [...person.emails, email])],
      ...(own ? { primaryEmail: email, primaryEmailAsWritten: raw !== email ? raw : undefined } : {}),
      updatedAt: now.toISOString(),
    });
  }
  return { ok: true, address: raw };
}
