/**
 * The one rule for the right first LinkedIn move with someone: write to them, ask to connect, wait, or accept.
 *
 * LinkedIn lets the student write to a person in two cases: they are a 1st degree connection, or a conversation with
 * them is already open (they answered a note without accepting, an InMail they replied to, a group or event message,
 * a connection Orbit has not heard of yet). Their degree alone does not say which: a 2nd degree person the student
 * has written back and forth with gets a message in that conversation, never a second connection request.
 *
 * Everything that decides between a message and a connection request reads this file: the draft (one message or a
 * note with a follow-up), the note limit, the send (into the open chat, or a request), warm-up plans, Connect in a
 * people search, and the server's send. The person's degree is shown as it is: this rule never calls them 1st.
 *
 *   message  a connection, or a conversation is open: one normal message, into that conversation when Orbit has it
 *   accept   they sent the student a request that is waiting: accept theirs, never send one back
 *   wait     the student's own request is waiting: no second one, the words wait until they accept
 *   connect  none of the above: a connection request, with a note when the account has one
 *   none     Orbit has no LinkedIn profile for them: nothing to do on LinkedIn
 */
import type { ChatStage, CoffeeChat, Person } from '../types';

/** LinkedIn caps a connection note at this many characters (also `LINKEDIN_NOTE_MAX` in drafts/templates). */
const NOTE_MAX = 300;

/** One LinkedIn conversation with the person, as Orbit stores it (a thread and its messages). */
export interface LinkedInThreadFact {
  /** LinkedIn's id for the chat, as the sender needs it (no `linkedin:` prefix); the next message goes here */
  chatId?: string;
  /** messages they wrote in it */
  inbound: number;
  /** messages the student wrote in it */
  outbound: number;
  /** the length of the longest message the student wrote in it, in characters */
  longestOutbound?: number;
  /** LinkedIn's kind of chat when it is not a plain one: `inmail`, `sponsored`, `linkedin_offer` */
  contentType?: string | null;
  /** more than one other person is in it: a group, never where a message to one person goes */
  group?: boolean;
  /** when the last message in it was written */
  lastAt?: string;
}

/** What one of Orbit's own chats with the person says about LinkedIn. */
export type LinkedInChatFact = Pick<
  CoffeeChat,
  'stage' | 'outreachChannel' | 'lastInboundAt' | 'completedAt' | 'followedUpAt'
> &
  Partial<Pick<CoffeeChat, 'connectionRequestedAt' | 'archivedAt'>>;

/** Everything the rule looks at beyond the person's own row. All of it is optional: unknown is read as "no". */
export interface LinkedInFacts {
  /** the LinkedIn conversations Orbit has with them */
  threads?: LinkedInThreadFact[];
  /** Orbit's chats with them */
  chats?: LinkedInChatFact[];
  /** a connection request from the student to them is waiting (the server's marker, or LinkedIn said so) */
  requestOut?: boolean;
  /** a connection request from them to the student is waiting */
  requestIn?: boolean;
}

export type LinkedInMove = 'message' | 'accept' | 'wait' | 'connect' | 'none';

export interface LinkedInReach {
  move: LinkedInMove;
  /** LinkedIn lets the student write to them now, like a 1st degree connection */
  messageable: boolean;
  /** why they can be written to: a connection, a conversation they wrote in, one the student wrote in */
  why?: 'connected' | 'they_wrote' | 'answered' | 'you_wrote';
  /**
   * the one-to-one LinkedIn conversation Orbit has with them, when it has one: a message goes into it. Given for
   * every move: a conversation that does not make them messageable is still where LinkedIn would put a message
   */
  chatId?: string;
}

type ReachPerson = Partial<
  Pick<Person, 'linkedinConnectedOn' | 'linkedinUrl' | 'linkedinSlug' | 'linkedinMemberId'>
>;

/** Chat stages that mean the person has answered at least once. */
const ANSWERED: ChatStage[] = ['replied', 'scheduling', 'scheduled', 'completed', 'followed_up'];

/**
 * Did they answer this chat that started on LinkedIn? Its stage says so while it is in an answered stage or Nurturing
 * (only answered chats get there), and its dates say so after it moves on, for example to Archived.
 */
export function answeredOnLinkedin(c: LinkedInChatFact): boolean {
  if (c.outreachChannel !== 'linkedin') return false;
  return (
    ANSWERED.includes(c.stage) ||
    c.stage === 'nurturing' ||
    !!c.lastInboundAt ||
    !!c.completedAt ||
    !!c.followedUpAt
  );
}

/** An ad or LinkedIn's own offer: not a person writing, never a conversation. */
const isAd = (t: LinkedInThreadFact) => t.contentType === 'sponsored' || t.contentType === 'linkedin_offer';

/** A conversation they wrote in: LinkedIn lets the student answer there, whatever their degree. */
const theyWrote = (t: LinkedInThreadFact) => !t.group && !isAd(t) && t.inbound > 0;

/**
 * A conversation only the student wrote in, that is surely a message and not a connection note. A note is one
 * message of at most 300 characters, and LinkedIn can show an unanswered one as a chat, so a single short message
 * with no answer does not count. Two messages, or one longer than a note can be, is a real message LinkedIn took.
 * An InMail with no answer does not count either: LinkedIn takes no second one until they reply.
 */
const youWrote = (t: LinkedInThreadFact) =>
  !t.group &&
  !isAd(t) &&
  t.contentType !== 'inmail' &&
  t.inbound === 0 &&
  (t.outbound >= 2 || (t.outbound >= 1 && (t.longestOutbound ?? 0) > NOTE_MAX));

const latest = (ts: LinkedInThreadFact[]) =>
  [...ts].sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''))[0];

/**
 * The right first LinkedIn move with this person (see the file comment). Pure: the caller gathers the facts
 * (the browser from its own store, the server from its tables).
 */
export function linkedinReach(person: ReachPerson | undefined, facts: LinkedInFacts = {}): LinkedInReach {
  const threads = (facts.threads ?? []).filter((t) => !t.group && !isAd(t));
  const withId = (ts: LinkedInThreadFact[]) => latest(ts.filter((t) => !!t.chatId))?.chatId;
  // the one-to-one conversation Orbit has with them, whatever the move: the latest one with an id
  const chatId = withId(threads);
  const answer = (
    move: LinkedInMove,
    why?: LinkedInReach['why'],
    id: string | undefined = chatId,
  ): LinkedInReach => ({
    move,
    messageable: move === 'message',
    ...(why ? { why } : {}),
    ...(id ? { chatId: id } : {}),
  });
  if (person?.linkedinConnectedOn) return answer('message', 'connected');
  const wrote = threads.filter(theyWrote);
  if (wrote.length) return answer('message', 'they_wrote', withId(wrote) ?? chatId);
  if ((facts.chats ?? []).some(answeredOnLinkedin)) return answer('message', 'answered');
  const mine = threads.filter(youWrote);
  if (mine.length) return answer('message', 'you_wrote', withId(mine) ?? chatId);
  if (facts.requestIn) return answer('accept');
  if (facts.requestOut || (facts.chats ?? []).some((c) => !!c.connectionRequestedAt && !c.archivedAt))
    return answer('wait');
  if (person && !person.linkedinUrl && !person.linkedinSlug && !person.linkedinMemberId && !chatId)
    return answer('none');
  return answer('connect');
}

/**
 * Can the student write to them on LinkedIn now, as to a 1st degree connection? True for a connection, and for
 * anyone with an open LinkedIn conversation (they wrote in it, or the student wrote a real message in it). A bare
 * connection note with no answer is not a conversation.
 */
export function canMessageOnLinkedIn(person: ReachPerson | undefined, facts: LinkedInFacts = {}): boolean {
  return linkedinReach(person, facts).messageable;
}
