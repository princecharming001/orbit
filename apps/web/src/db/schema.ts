import type {
  ActionItem,
  Affiliation,
  AuditEntry,
  BountyChat,
  Brief,
  CalendarEvent,
  CoffeeChat,
  Dossier,
  DraftEdit,
  Edge,
  EmailMessage,
  EmailThread,
  FeedbackEvent,
  Friend,
  FriendIntroAsk,
  Goal,
  MeetingNote,
  MemoryKind,
  MergeSuggestion,
  Notification,
  Organization,
  OutboundMessage,
  Person,
  PersonFact,
  ProfileReadWire,
  Recommendation,
  RecruitingGoals,
  Resume,
  ResumeFacet,
  RoleMatch,
  StageEvent,
  StoredFile,
  Suggestion,
  TargetCompany,
  TargetPlan,
  Touchpoint,
  User,
  UserSettings,
} from '@orbit/core';
import { normalizeCompany, noteToReader, withNoteInline } from '@orbit/core';
import Dexie, { type EntityTable } from 'dexie';
import type { ChatAction, ChatConversation, ChatMessage } from '../chat/types';
import { affiliationKey } from '../engine/roleDates';
import { walkDb } from '../walkFrame';
import { noteExactKeys } from './rowStore';
import { noteChangedElsewhere, noteStorageError } from './storageHealth';

export interface IntegrationAccount {
  id: string;
  userId: string;
  provider:
    | 'google'
    | 'linkedin_csv'
    | 'linkedin_live'
    /** the network Orbit's Chrome extension brought in (engine/linkedinExtension.ts) */
    | 'linkedin_extension'
    | 'granola'
    | 'fathom'
    | 'fireflies'
    | 'wispr'
    | 'calcom'
    | 'calendly'
    | 'wispr_export'
    | 'tracker_import'
    | 'imessage'
    /** Zoom and Google Meet (engine/callNotes.ts): a copy of the server's status, or the demo's */
    | 'zoom'
    | 'google_meet'
    | 'demo';
  externalAccountId?: string;
  /** live LinkedIn: the token Orbit's server gave this browser for the account; account calls carry it */
  accessToken?: string;
  /**
   * an app connected by signing in (Cal.com, Fathom, Granola, Wispr Flow): `accessToken` expires and is renewed with
   * this; `clientId` is the id the app gave Orbit when it registered itself there (Granola, Wispr Flow)
   */
  oauth?: { refreshToken?: string; expiresAt?: string; clientId?: string };
  status: 'active' | 'needs_reauth' | 'revoked' | 'error' | 'instructions_shown';
  scopes: string[];
  syncState: Record<string, unknown>;
  lastSyncedAt?: string;
  lastError?: string;
  connectedAt: string;
}

export interface StyleProfile {
  userId: string;
  card: import('@orbit/core').StyleCard;
  updatedAt: string;
  /** messages the student pasted in as examples of how they write */
  samples?: string[];
  /** the LinkedIn messages last read for the voice and when, so a relearn within a week reads them from here */
  linkedinSamples?: string[];
  linkedinReadAt?: string;
}

export interface KV {
  key: string;
  value: unknown;
}

/** The student's own closeness rating of a person, 1 ("barely know") to 5 ("very close") (plan 16 §3.5). */
/**
 * A next action the student put away from the suggestion strip (core suggestions/nextAction.ts), under the action's
 * key. Undo sets `deletedAt`. Synced to the account (orbit.action_dismissals) through /sync/push and /sync/pull.
 */
export interface ActionDismissalRow {
  id: string;
  userId: string;
  personId?: string;
  actionKey: string;
  kind: import('@orbit/core').NextActionKind;
  dismissedAt: string;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A Profile page mark (pages/profile, core profile/achievements.ts) under a medal's key: 'earned' (the day it was first
 * seen earned, and the tier), 'pinned' (rank 1 to 3 in the trophy case), 'moment' (a self-reported big moment, on the
 * day the student said) or 'seen' (the unlock toast was shown). Taking one back sets `deletedAt`. Synced to the
 * account (orbit.profile_marks) through /sync/push and /sync/pull.
 */
export interface ProfileMarkRow {
  id: string;
  userId: string;
  markKey: string;
  kind: 'earned' | 'pinned' | 'moment' | 'seen';
  tier?: number;
  rank?: number;
  at: string;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A thumbs up or down on one chat answer (chat/feedback.ts), with what the answer was about, so Orbit's answers can be
 * improved. One row per conversation and turn (`id` = "<conversationId>:<turnId>"); a signed-in student's also goes to
 * the server (POST /chat/feedback, orbit.chat_feedback), `syncedAt` set once it is there.
 */
export interface ChatFeedbackRow {
  id: string;
  userId: string;
  conversationId: string;
  turnId: string;
  rating: 1 | -1;
  comment?: string;
  context: import('../chat/feedback').FeedbackContext;
  createdAt: string;
  updatedAt: string;
  syncedAt?: string;
}

export interface TieLabelRow {
  personId: string;
  userId: string;
  closeness: 1 | 2 | 3 | 4 | 5;
  /** the score the model gave before the rating, so the page can say what changed */
  modelScore?: number;
  updatedAt: string;
}

/** A tie score as orbit.tie_scores sends it (account mode); the person row carries the same numbers. */
export interface TieScoreRow {
  personId: string;
  userId: string;
  score: number;
  band: string;
  explanation: string[];
  contributions?: Record<string, number>;
  modelVersion?: string;
  computedAt?: string;
  [k: string]: unknown;
}

/** One cached value of network search (plan 32): company facts, a judge answer, a pull's position. */
export interface SearchCacheRow {
  key: string;
  /** '' for values shared by every student on this browser (company facts) */
  userId: string;
  at: string;
  value: unknown;
}

/** What LinkedIn listed about one person (orbit.facet_assertions); id = personId|kind|value|source. */
export interface FacetRow {
  id: string;
  userId: string;
  personId: string;
  kind: 'place' | 'school' | 'company' | 'past_company';
  value: string;
  positive: boolean;
  source: string;
  at: string;
}

/** A person's LinkedIn profile as the server read it (plan 33): their About, their jobs, the reading. */
export interface ProfileReadRow extends ProfileReadWire {
  userId: string;
}

/** One way to reach a person (orbit.person_identities): an address, a LinkedIn id or slug. */
export interface PersonIdentityRow {
  id: string;
  userId: string;
  personId: string;
  kind: string;
  [k: string]: unknown;
}

/** An introduction asked for (orbit.intro_requests), kept so the chat can say what came of it. */
/**
 * What the student said about two people (plan 21 §3.5): they don't really know each other (`blocked`: never a hop
 * until undone) or they're close. One row per pair and kind; aId < bId.
 */
export interface PairNote {
  /** `${userId}:${aId}|${bId}:${kind}` */
  id: string;
  userId: string;
  aId: string;
  bId: string;
  kind: 'blocked' | 'close';
  at: string;
}

/** One post of someone's, as Orbit keeps it for plan 21: no text, only what it says about who engages with whom. */
export interface EngagementPost {
  id: string;
  at?: string;
  /** the member id of the person whose post this one reposts */
  repostOf?: string;
  /** member ids of the people it mentions */
  mentions: string[];
  /** how many people it tagged in all */
  tagged: number;
}

/**
 * What LinkedIn showed of one person's public activity (plan 21 §4), kept 30 days and dropped when LinkedIn is
 * disconnected: their recent posts, the posts they reacted to and commented on (with the post's author where LinkedIn
 * gives it), and who commented under their latest posts. Ids, dates and counts only: never anyone's words.
 */
export interface EngagementRow {
  /** `${userId}:${memberId}` */
  id: string;
  userId: string;
  memberId: string;
  /** when each part was read (profileAt: their profile, for followers and recommendations) */
  profileAt?: string;
  postsAt?: string;
  reactionsAt?: string;
  commentsAt?: string;
  threadsAt?: string;
  posts?: EngagementPost[];
  /** posts (or comments) they reacted to, with that post's author */
  reactions?: { postId: string; authorId: string }[];
  comments?: { id: string; postId: string; at?: string; threadId?: string }[];
  /** top-level comments under their own posts, by post id */
  threads?: Record<string, { id: string; commenterId: string; at?: string }[]>;
  /** LinkedIn would not show this person's activity (a locked or private profile) */
  unavailableAt?: string;
}

export interface IntroRequestRow {
  id: string;
  userId: string;
  [k: string]: unknown;
}

/**
 * A friend as the Friends tab lists them (plan 29 §A3): the server's row with its counts, pulled on demand and read
 * only. `ownerId` is the student whose list it is. Friend projections are never a table here: the few fields a route
 * needs live in the paths cache only.
 */
export interface FriendRow extends Friend {
  ownerId: string;
  pulledAt: string;
}

/** An intro asked of a friend or by one (plan 29 §A4), both directions, pulled on demand. */
export interface FriendAskRow extends FriendIntroAsk {
  ownerId: string;
  pulledAt: string;
}

/**
 * Tables whose changes go up in the background with nothing said of them (cards, plans, briefs, conversations): never
 * counted as "waiting" to the student, never on the list of what was not saved.
 */
export const QUIET_TABLES = [
  'suggestions',
  'target_plans',
  'briefs',
  'chat_conversations',
  'chat_messages',
  'chat_actions',
];

/**
 * A change the student made in account mode that the server has not taken yet: the table and the row's id, read
 * fresh when it is pushed, so several edits to one row go up as one change (engine/serverSync.ts).
 */
export interface OutboxRow {
  /** `${table}:${id}` */
  key: string;
  /** the orbit table the change goes to (chats, stage_events, notes, people, drafts, tie_labels, memories) */
  table: string;
  /** the local row's id (for tie_labels, the person's id) */
  id: string;
  op: 'upsert' | 'delete';
  attempts: number;
  createdAt: string;
  updatedAt: string;
  lastError?: string;
  /**
   * The change did not go up and is kept, never dropped: `rejected` when the server refused it for good (it waits for
   * the student to retry or discard it), `failing` when it failed five times and is now tried at long intervals. A
   * new edit to the same row starts it afresh.
   */
  stuck?: 'rejected' | 'failing';
  /** the server's code for the refusal (invalid, not_allowed, not_found, missing_ref, conflict, failed) */
  code?: string;
  /** a `failing` change is not tried again before this time */
  nextAttemptAt?: string;
  /**
   * The build that last tried this stuck change again by itself (engine/serverSync autoRetryStuck): each build tries
   * a stuck change once, on its own, before it is left for the student, so a fix that shipped saves it unasked.
   */
  autoRetryBuild?: string;
  // the rest is noted only for the student's own records (engine/ownRows.ts)
  /** whose change it is: it waits here while someone else is signed in, and goes when they are back */
  userId?: string;
  /** the row was made here, or put back by Undo: the server makes it again when it had been removed */
  made?: boolean;
  /** the row was here before these records went to the server, sent once; for a reminder, which of identical ones it is */
  first?: number;
  /** the fields that changed; the whole row goes when this is not set */
  fields?: string[];
  /** a card's status here before the student changed it, which is what the server is believed to hold */
  from?: string;
  /** the same two since the last time this change was sent, for one edited again while it was out */
  recent?: string[];
  recentFrom?: string;
  /** a row made here went out and no answer came back: the server may hold it already (`recent` is since that time) */
  tried?: boolean;
}

/**
 * Someone the student texts, from the Mac's Messages: how much and when, and the last few messages for their page.
 * Kept in this browser only; the messages themselves are never sent anywhere.
 */
export interface TextThread {
  /** the person's id: one thread per person, whichever numbers or addresses they text from */
  id: string;
  userId: string;
  personId: string;
  /** the numbers and addresses the texts came from (+15551234567, name@icloud.com) */
  handles: string[];
  inCount: number;
  outCount: number;
  firstAt: string;
  lastAt: string;
  /** the latest messages, oldest first (one-to-one chats only; a group's words are never kept) */
  recent: { at: string; fromMe: boolean; text: string }[];
  /** group chats of up to eight they and the student both wrote in (plan 43 §6) */
  groups?: number;
  /** days with texts either way, one-to-one and in groups */
  days?: number;
  importedAt: string;
}

/**
 * One day of texts with one person as the server keeps it (orbit.text_days, plan 43 §6): counts and the day only,
 * never the words. Pulled in account mode, so a second device can say how much and how lately they text. The id is
 * `${personId}:${day}`.
 */
export interface TextDayRow {
  id: string;
  userId: string;
  personId: string;
  day: string;
  inCount: number;
  outCount: number;
  groupSize: number;
  words: boolean;
}

/**
 * Plan 43 §3.4: an Instagram or X account attached to one of the student's people. Pulled from the server
 * (social_links) in account mode; the demo keeps its own. The platform's id is the key; the handle is a label.
 */
export interface SocialLinkRow {
  id: string;
  userId: string;
  platform: 'instagram' | 'x';
  accountId: string;
  personId: string;
  /** the handle, without the @ */
  username?: string;
  /** the name on the account */
  name?: string;
  via: 'proof' | 'score' | 'student';
  proof?: 'own_links' | 'links_back' | 'contact' | 'address_book';
  score?: number;
  /** they follow the student back: a message lands in their inbox, not their requests (plan 43 §4) */
  followsYou?: boolean;
  /** X only: they accept messages from the student (plan 43 §5) */
  acceptsDms?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Plan 43 §3.4: "Is @handle the person you know?", asked of the student (social_match_asks). */
export interface SocialAskRow {
  id: string;
  userId: string;
  platform: 'instagram' | 'x';
  accountId: string;
  personId: string;
  username?: string;
  name?: string;
  personName?: string;
  score: number;
  /** the evidence both ways: `for` and `against`, each a list of plain lines, when the server gives them */
  signals: Record<string, unknown>;
  status: 'open' | 'yes' | 'no' | 'stale';
  createdAt: string;
  updatedAt: string;
}

/** Plan 43 §3.6: one "who could introduce me" check on Instagram or X, and what it found. */
export interface SocialLookupRow {
  id: string;
  userId: string;
  platform: 'instagram' | 'x';
  targetPersonId: string;
  status: 'queued' | 'running' | 'waiting' | 'done' | 'failed';
  result?: {
    bridges: { personId: string; accountId: string; name: string }[];
    oneWay: { personId: string; accountId: string; followerId: string }[];
    partial: boolean;
    reason?: string;
  };
  createdAt: string;
  updatedAt: string;
}

/**
 * Plan 43 §3.7, the demo only: who follows whom between two people on Instagram or X, as the sample student's fake
 * accounts say. An account's server keeps these as ties, which arrive as edges; the demo's are read into the graph
 * only while the source is in use.
 */
/**
 * Plan 44: one role matched to the student, as the server last answered it, kept in this browser so a reload, an
 * offline visit and a chat card opened later show the last matches. `id` is `<userId>:<match id>`.
 */
export interface RoleMatchRow {
  id: string;
  userId: string;
  match: RoleMatch;
  /** when this copy was written */
  keptAt: string;
  /** the search it came from ('pasted' for a posting the student scored); the table lists the current search's and those */
  searchId?: string;
}

export interface SocialTieRow {
  id: string;
  userId: string;
  platform: 'instagram' | 'x';
  kind: 'instagram_mutual' | 'instagram_follow' | 'x_mutual' | 'x_follow';
  aId: string;
  bId: string;
  /** a one-way follow: who follows */
  followerId?: string;
  createdAt: string;
}

/**
 * Something the student told Orbit that it keeps for later chats, in this browser (local mode; account mode keeps
 * memories on the server). The same shape as the server's memories: what to remember in the third person, the
 * student's own words it came from, a kind, an importance and the chat turn it came from. Forgetting one blanks its
 * words and marks it deleted.
 */
export interface LocalMemory {
  id: string;
  userId: string;
  kind: MemoryKind;
  /** at most 200 characters, in the third person ("Prefers morning calls") */
  text: string;
  /** the student's own words it came from */
  quote?: string;
  /** the person it is about */
  personId?: string;
  /** 0..1 */
  importance: number;
  /** 'remember': the student asked; 'chat': read from a chat turn by Claude; 'rules': read by Orbit's own rules */
  source: 'remember' | 'chat' | 'rules';
  /** the conversation and message it came from */
  sourceTurn?: { conversationId: string; seq: number };
  createdAt: string;
  lastSeenAt: string;
  deletedAt?: string;
}

/**
 * One deep-research call this browser made (docs/plan/20 §7): what kind, what it cost and when, for the month's count
 * and the dollars Settings shows. No brief content: that is the dossier row.
 */
export interface ResearchRun {
  id: string;
  userId: string;
  personId: string;
  kind: 'quick' | 'deeper';
  /** YYYY-MM, the allowance month */
  month: string;
  status: string;
  costUsd: number;
  createdAt: string;
}

/** Writes per table since the page loaded (this tab's and, through Dexie, other tabs'), for caches to check. */
const tableWrites = new Map<string, number>();
let wipes = 0;
/** The tables kept whole in memory (db/rows.ts): a write to one names every row it touched. */
const SHARED_TABLES: ReadonlySet<string> = new Set(['people', 'organizations']);
/** Told when the database is opened (again), so nothing read from an earlier one is trusted. */
const opened = new Set<(name: string) => void>();
export function onDatabaseOpened(fn: (name: string) => void): void {
  opened.add(fn);
}
const noteWrite = (table: string) => tableWrites.set(table, (tableWrites.get(table) ?? 0) + 1);

/** A number that changes whenever any of these tables is written to: equal stamps mean nothing changed between. */
export function writeStamp(tables: readonly string[]): string {
  return `${wipes}:${tables.map((t) => tableWrites.get(t) ?? 0).join(',')}`;
}

// another tab's writes (and this tab's, once committed) arrive as "idb://orbit/<table>/..." parts
Dexie.on('storagemutated', (parts) => {
  const seen = new Set<string>();
  for (const key of Object.keys(parts)) {
    const table = /^idb:\/\/[^/]+\/([^/]+)\//.exec(key)?.[1];
    if (table && !seen.has(table)) {
      seen.add(table);
      noteWrite(table);
    }
  }
});

/** Plan 38: one Send to many batch, as the student scheduled it. */
/** Who writes a group's messages: Orbit for each person, one shared message, or the student by hand. */
export type GroupMode = 'each' | 'same' | 'mine';
/** People in one outreach batch who are told the same kind of thing (docs/plan/47-outreach-commands.md §0.1). */
export interface BatchGroup {
  id: string;
  name: string;
  mode: GroupMode;
  /** what to tell or ask this group, the student's words */
  say: string;
  /** mode 'same': the shared message, with fields */
  template?: { subject: string; body: string };
  /** the message the student wrote (mode 'mine'), kept while Orbit writes instead */
  own?: { subject: string; body: string };
  /** mode 'each': the one draft written first; the rest follow it once `approvedAt` is set */
  sample?: {
    personId: string;
    draftId: string;
    approvedAt?: number;
    /** its words as approved, hashed: what the rest of the group follows */
    said?: string;
    /** what the group was told when it was approved, hashed */
    asked?: string;
    /** its words before any change (or the student's own last hand edit) */
    base?: { subject?: string; body: string };
  };
  /** mode 'each': what the student asked to change, one tag each; applies to the sample and everyone after it */
  changes?: string[];
}
/** What makes a batch an outreach batch (`/email`, `/linkedin`): it never changes channel and is kept for 30 days. */
export interface BatchOutreach {
  channel: 'email' | 'linkedin';
  query: string;
  purpose: 'coffee' | 'investors' | 'beta' | 'other';
  count?: number;
  /** LinkedIn: put a note on the request (off by default) */
  withNote?: boolean;
  /** the chat action that found these people */
  sourceActionId?: string;
  /** looked up, no address found */
  noAddress?: string[];
  /** how the people are split: one of Orbit's own ways, or `own` for the student's words in `byWords` */
  by?: 'role' | 'connection' | 'school' | 'company' | 'none' | 'own';
  byWords?: string;
}

export interface BatchRow {
  id: string;
  userId: string;
  name: string;
  createdAt: string;
  /** the people asked for, in the order shown */
  personIds: string[];
  /** the drafts written for them (outbound ids), filled in as they are written */
  draftIds: string[];
  pace: 'steady' | 'faster' | 'gentle';
  /** when it was scheduled; unset while the student is still reviewing */
  scheduledAt?: string;
  /** the LinkedIn messages the student approved with one click, paced one at a time (engine/linkedinPace.ts) */
  pacedIds?: string[];
  /** when they clicked */
  pacedAt?: string;
  /** when the student pressed Send all and it went at once (pacing off) */
  sentAt?: string;
  /** the student's own words, when they wrote one message for everyone */
  template?: { subject: string; body: string };
  /**
   * Drafts that were already there before the batch asked for them (a card's draft, one the student started): the
   * shared message and Discard leave them alone, and they keep their own words and subject.
   */
  keptDraftIds?: string[];
  outreach?: BatchOutreach;
  groups?: BatchGroup[];
  /** person id → group id */
  groupOf?: Record<string, string>;
  /** one line about one person, for their message only */
  notes?: Record<string, string>;
  /** draft id → what it was written from, hashed (`isCurrent`): one written from something else is never sent */
  wroteFrom?: Record<string, string>;
  /** drafts the student edited by hand: nothing rewrites them */
  editedIds?: string[];
}

export class OrbitDB extends Dexie {
  users!: EntityTable<User, 'id'>;
  settings!: EntityTable<UserSettings, 'userId'>;
  goals!: EntityTable<RecruitingGoals, 'userId'>;
  targetCompanies!: EntityTable<TargetCompany, 'id'>;
  resumes!: EntityTable<Resume, 'id'>;
  files!: EntityTable<StoredFile, 'id'>;
  resumeFacets!: EntityTable<ResumeFacet, 'id'>;
  organizations!: EntityTable<Organization, 'id'>;
  people!: EntityTable<Person, 'id'>;
  affiliations!: EntityTable<Affiliation, 'id'>;
  edges!: EntityTable<Edge, 'id'>;
  touchpoints!: EntityTable<Touchpoint, 'id'>;
  threads!: EntityTable<EmailThread, 'id'>;
  messages!: EntityTable<EmailMessage, 'id'>;
  events!: EntityTable<CalendarEvent, 'id'>;
  chats!: EntityTable<CoffeeChat, 'id'>;
  stageEvents!: EntityTable<StageEvent, 'id'>;
  notes!: EntityTable<MeetingNote, 'id'>;
  facts!: EntityTable<PersonFact, 'id'>;
  actionItems!: EntityTable<ActionItem, 'id'>;
  outbound!: EntityTable<OutboundMessage, 'id'>;
  suggestions!: EntityTable<Suggestion, 'id'>;
  briefs!: EntityTable<Brief, 'id'>;
  recommendations!: EntityTable<Recommendation, 'id'>;
  feedback!: EntityTable<FeedbackEvent, 'id'>;
  notifications!: EntityTable<Notification, 'id'>;
  audit!: EntityTable<AuditEntry, 'id'>;
  merges!: EntityTable<MergeSuggestion, 'id'>;
  integrations!: EntityTable<IntegrationAccount, 'id'>;
  styles!: EntityTable<StyleProfile, 'userId'>;
  kv!: EntityTable<KV, 'key'>;
  chatConversations!: EntityTable<ChatConversation, 'id'>;
  chatMessages!: EntityTable<ChatMessage, 'id'>;
  chatActions!: EntityTable<ChatAction, 'id'>;
  userGoals!: EntityTable<Goal, 'id'>;
  tieLabels!: EntityTable<TieLabelRow, 'personId'>;
  actionDismissals!: EntityTable<ActionDismissalRow, 'id'>;
  profileMarks!: EntityTable<ProfileMarkRow, 'id'>;
  bountyChats!: EntityTable<BountyChat, 'id'>;
  chatFeedback!: EntityTable<ChatFeedbackRow, 'id'>;
  tieScores!: EntityTable<TieScoreRow, 'personId'>;
  dossiers!: EntityTable<Dossier, 'id'>;
  personIdentities!: EntityTable<PersonIdentityRow, 'id'>;
  introRequests!: EntityTable<IntroRequestRow, 'id'>;
  outbox!: EntityTable<OutboxRow, 'key'>;
  textThreads!: EntityTable<TextThread, 'id'>;
  textDays!: EntityTable<TextDayRow, 'id'>;
  memories!: EntityTable<LocalMemory, 'id'>;
  researchRuns!: EntityTable<ResearchRun, 'id'>;
  pairNotes!: EntityTable<PairNote, 'id'>;
  engagement!: EntityTable<EngagementRow, 'id'>;
  targetPlans!: EntityTable<TargetPlan, 'id'>;
  friends!: EntityTable<FriendRow, 'friendshipId'>;
  friendAsks!: EntityTable<FriendAskRow, 'id'>;
  draftEdits!: EntityTable<DraftEdit, 'id'>;
  searchCache!: EntityTable<SearchCacheRow, 'key'>;
  facetAssertions!: EntityTable<FacetRow, 'id'>;
  profileReads!: EntityTable<ProfileReadRow, 'personId'>;
  batches!: EntityTable<BatchRow, 'id'>;
  socialLinks!: EntityTable<SocialLinkRow, 'id'>;
  socialAsks!: EntityTable<SocialAskRow, 'id'>;
  socialLookups!: EntityTable<SocialLookupRow, 'id'>;
  socialTies!: EntityTable<SocialTieRow, 'id'>;
  roleMatches!: EntityTable<RoleMatchRow, 'id'>;

  constructor(name = 'orbit') {
    super(name);
    // every write counts as it starts and again once it is done, so a read that overlapped it is never kept as fresh
    this.use({
      stack: 'dbcore',
      name: 'writeStamp',
      // under Dexie's own hooks (2) and over its change events (0): with a "deleting" hook on a table (sync has them) a
      // whole table emptied arrives here as the rows it deletes, and is told to the shared rows
      level: 1.5,
      create: (down) => {
        for (const fn of opened) fn(name);
        return {
          ...down,
          table: (tableName) => {
            const t = down.table(tableName);
            return {
              ...t,
              mutate: (req) => {
                noteWrite(tableName);
                if (SHARED_TABLES.has(tableName)) noteExactKeys(name, tableName, req);
                return t.mutate(req).then(
                  (r) => {
                    noteWrite(tableName);
                    return r;
                  },
                  (e) => {
                    // the browser is out of space: said once, in plain words (db/storageHealth.ts); the write still
                    // fails for whoever asked for it
                    noteStorageError(e);
                    throw e;
                  },
                );
              },
            };
          },
        };
      },
    });
    // Another tab holds a newer Orbit and is upgrading this database, or deleted it (a reset, a sign-out). Let go at
    // once, so the upgrade is not blocked and this tab's older code never writes into the newer shape, and ask for a
    // reload (components/StorageNotice.tsx). Dexie's own handler closes too, but lets the next query open the
    // database again; returning false here stops it from running (the newest handler runs first).
    this.on('versionchange', (ev) => {
      this.close();
      noteChangedElsewhere(ev.newVersion ? 'updated' : 'cleared');
      return false;
    });
    // Dexie works out every version's tables again each time a version is declared: with 27 versions that was 54 passes
    // over the whole schema and a new set of table objects each time, 60 to 100 ms of every opening (0.2 s and more on
    // a slow laptop) before anything else could start. While the versions are declared the working out is switched
    // off (`_parseStoresSpec` is the part of a version Dexie lets an add-on replace); `declared()` below then does it
    // once for all of them. What Dexie ends up holding is the same (schema.test.ts compares the two).
    const declared = this.declareOnce();
    this.version(1).stores({
      users: 'id, email',
      settings: 'userId',
      goals: 'userId',
      targetCompanies: 'id, userId, organizationId',
      resumes: 'id, userId',
      resumeFacets: 'id, resumeId',
      organizations: 'id, nameNormalized',
      people:
        'id, userId, nameNormalized, primaryEmail, linkedinSlug, currentOrganizationId, strength, lastInteractionAt, *emails',
      affiliations: 'id, userId, personId, organizationId',
      edges: 'id, userId, personAId, personBId',
      touchpoints: 'id, userId, personId, occurredAt, [personId+refTable+refId]',
      threads: 'id, userId, externalThreadId, lastMessageAt, chatId',
      messages: 'id, userId, threadId, externalMessageId, sentAt, fromPersonId',
      events: 'id, userId, externalEventId, startAt, chatId',
      chats: 'id, userId, personId, stage, threadId',
      stageEvents: 'id, userId, chatId, status, createdAt',
      notes: 'id, userId, occurredAt, chatId, matchStatus, [source+externalId]',
      facts: 'id, userId, personId, type',
      actionItems: 'id, userId, personId, chatId, status, dueAt',
      outbound: 'id, userId, personId, chatId, status, sentAt, suggestionId',
      suggestions: 'id, userId, status, kind, personId, chatId, dedupeKey, briefId, priorityScore',
      briefs: 'id, userId, briefDate, [userId+kind+briefDate]',
      recommendations: 'id, userId, personId, status, score',
      feedback: 'id, userId, kind, createdAt',
      notifications: 'id, userId, createdAt, readAt',
      audit: 'id, userId, createdAt',
      merges: 'id, userId, status',
      integrations: 'id, userId, provider',
      styles: 'userId',
      kv: 'key',
    });
    // the chat on the home page: conversations, their whole content blocks (append-only) and every tool execution
    // or pending confirmation
    this.version(2).stores({
      chatConversations: 'id, userId, updatedAt',
      chatMessages: 'id, conversationId, [conversationId+seq]',
      chatActions: 'id, conversationId, status, createdAt',
    });
    // plan 16: goals of every kind (the v1 `goals` row stays: it is the recruiting goal's details), the student's
    // closeness ratings, and in account mode the server's scores, dossiers, identities and intro requests, plus the
    // outbox of changes waiting for the server
    this.version(3).stores({
      userGoals: 'id, userId, status, kind',
      tieLabels: 'personId, userId',
      tieScores: 'personId, userId',
      dossiers: 'id, userId, personId',
      personIdentities: 'id, userId, personId',
      introRequests: 'id, userId',
      outbox: 'key, table, createdAt',
    });
    // phone numbers on people (texts are matched by number), and each person's texting history from the Mac's
    // Messages: counts, dates and the last few messages, kept in this browser only
    this.version(4).stores({
      people:
        'id, userId, nameNormalized, primaryEmail, linkedinSlug, currentOrganizationId, strength, lastInteractionAt, *emails, *phones',
      textThreads: 'id, userId, personId',
    });
    // plan 17 §G: what the student told the chat, kept in this browser in local mode (account mode keeps it on the
    // server)
    this.version(5).stores({
      memories: 'id, userId, personId, kind',
    });
    // deep research (docs/plan/20): each call's cost for the month's count and Settings, and the facts a brief wrote
    // found by the brief, so deleting the brief (or its 90 days running out) deletes them too
    this.version(6).stores({
      researchRuns: 'id, userId, personId, month, createdAt',
      facts: 'id, userId, personId, type, [sourceTable+sourceId]',
    });
    // plan 21: what the student said about two people, and the LinkedIn activity Orbit read to weigh each hop
    this.version(7).stores({
      pairNotes: 'id, userId, kind',
      engagement: 'id, userId, memberId',
    });
    // plan 24: the goals' "Anything else?" (freeText) is retired; what was written there moves into what the student
    // is going for (aim), after any aim already there
    this.version(8)
      .stores({})
      .upgrade((tx) =>
        tx
          .table('goals')
          .toCollection()
          .modify((g: Record<string, unknown>) => {
            const free = typeof g.freeText === 'string' ? g.freeText.trim() : '';
            const aim = typeof g.aim === 'string' ? g.aim.trim() : '';
            if (free) g.aim = aim ? `${aim}\n\n${free}` : free;
            delete g.freeText;
          }),
      );
    // plan 23: the plan Orbit makes from a job posting, one per target company and role; and every target tied to its
    // organization, so the company page and the map match it by id (targets added before this matched by name only)
    this.version(9)
      .stores({
        targetPlans: 'id, userId, targetCompanyId',
      })
      .upgrade(async (tx) => {
        const orgs = await tx.table<Organization>('organizations').toArray();
        const byName = new Map(orgs.map((o) => [o.nameNormalized, o.id]));
        await tx
          .table<TargetCompany>('targetCompanies')
          .toCollection()
          .modify((t) => {
            if (t.organizationId) return;
            const id = byName.get(normalizeCompany(t.nameRaw));
            if (id) t.organizationId = id;
          });
      });
    // who was at each event, indexed, so one person's events are found without reading every event
    this.version(10).stores({
      events: 'id, userId, externalEventId, startAt, chatId, *attendeePersonIds',
    });
    // plan 29 §B3: the outbox and the settings row gained fields (since retired); none is indexed, so the stores
    // are unchanged and the version marks the shape
    this.version(11).stores({});
    // plan 29 §A3: the friends list and the asks either way, pulled from the server and read here; the settings row
    // gains friendShareMode and people gain `private` (neither indexed)
    this.version(12).stores({
      friends: 'friendshipId, ownerId, userId',
      friendAsks: 'id, ownerId, friendshipId, status',
    });
    // plan 29 §B2.4: every edit the student made before a send, typed (what Orbit wrote, what went), read by the
    // voice and pushed to orbit.draft_edits for an account; the settings row gains voiceNotes (not indexed)
    this.version(13).stores({
      draftEdits: 'id, userId, createdAt, draftId',
    });
    // plan 32: network search. searchCache holds the company facts, the judge's answers and each pull's position;
    // facetAssertions what LinkedIn listed about the student's people (from the server's census and lookups)
    this.version(14).stores({
      searchCache: 'key, userId, at',
      facetAssertions: 'id, userId, personId',
    });
    // plan 33: the LinkedIn profiles the server read for the student's people (About, jobs, the reading)
    this.version(15).stores({
      profileReads: 'personId, userId',
    });
    // files the student attaches to emails (their resume first), kept as blobs in this browser; outbound rows gain
    // `attachments` (not indexed)
    this.version(16).stores({
      files: 'id, userId, kind, createdAt',
    });
    // plan 38: Send to many. A batch is the people and drafts the student scheduled together, so the queue can show
    // its progress and cancel the rest; the messages themselves stay in outbound
    this.version(17).stores({
      batches: 'id, userId, createdAt',
    });
    // plan 43: the server's days of texts per person (account mode), for a device that did not read the Messages
    // file; people gain contactHandles (not indexed)
    this.version(18).stores({
      textDays: 'id, userId, personId',
    });
    // plan 43: Instagram and X accounts attached to people, the "same person" questions, the lookups (pulled in account
    // mode), and the demo's follow ties
    this.version(19).stores({
      socialLinks: 'id, userId, personId, accountId',
      socialAsks: 'id, userId, personId, status',
      socialLookups: 'id, userId, targetPersonId',
      socialTies: 'id, userId, aId, bId',
    });
    // plan 44: the student's last role matches, for a reload, an offline visit and a chat card; the profile and the
    // search's place are kept in kv (roles:profile:<userId>, roles:search:<userId>)
    this.version(20).stores({
      roleMatches: 'id, userId',
    });
    // a table version 29 takes away
    this.version(21).stores({
      warmups: 'id, userId, personId, status',
    });
    // the suggestion strip's dismissals (engine/nextActions.ts)
    this.version(22).stores({
      actionDismissals: 'id, userId, actionKey, personId',
    });
    // the thumbs under a chat answer (chat/feedback.ts): one rating per conversation and turn
    this.version(23).stores({
      chatFeedback: 'id, userId, conversationId, updatedAt',
    });
    // an intro ask once kept its note to forward as a second text under the ask. It lives inside the ask now, said to the
    // person it is forwarded to, so one text is read and edited: an ask not yet sent takes its note in, once
    this.version(24)
      .stores({})
      .upgrade((tx) =>
        tx
          .table('outbound')
          .toCollection()
          .modify((m: Record<string, unknown>) => {
            const note = typeof m.forwardNote === 'string' ? m.forwardNote.trim() : '';
            if (m.kind !== 'intro_request' || !note) return;
            if (m.status !== 'draft' && m.status !== 'approved' && m.status !== 'queued') return;
            const said = noteToReader(note);
            for (const k of ['bodyDraft', 'bodyFinal'] as const) {
              const body = m[k];
              if (typeof body === 'string' && body.trim() && !body.includes(said))
                m[k] = withNoteInline(body, said);
            }
            delete m.forwardNote;
          }),
      );
    // two reads of one LinkedIn profile once saved its history twice: each role and school is kept once
    this.version(25)
      .stores({})
      .upgrade(async (tx) => {
        const rows = (await tx.table('affiliations').toArray()) as Affiliation[];
        const seen = new Set<string>();
        const drop: string[] = [];
        for (const a of rows) {
          const k = `${a.personId}|${a.source}|${affiliationKey(a)}`;
          if (seen.has(k)) drop.push(a.id);
          else seen.add(k);
        }
        if (drop.length) await tx.table('affiliations').bulkDelete(drop);
      });
    // the Profile page's marks: medals first seen earned, pins, self-reported moments and unlocks already shown
    this.version(26).stores({
      profileMarks: 'id, userId, [userId+kind], markKey',
    });
    // the reads every page makes, answered from an index instead of by going through the whole table: the cards still
    // waiting, the messages by state and by the day they went, one person's notes and conversations, the last message
    // of a person or a conversation. Adding an index never changes a row, so an older browser's data comes through as
    // it is. The indexes nothing reads are taken away: a rescore rewrote four of them for every person.
    this.version(27).stores({
      people: 'id, userId, primaryEmail, linkedinSlug, *emails, *phones',
      suggestions: 'id, userId, [userId+status], kind, personId, chatId, dedupeKey',
      outbound:
        'id, userId, [userId+status], [userId+sentAt], personId, chatId, status, sentAt, suggestionId',
      notes: 'id, userId, *personIds, occurredAt, chatId, matchStatus, [source+externalId]',
      threads: 'id, userId, *participantPersonIds, externalThreadId, lastMessageAt, chatId',
      messages:
        'id, userId, threadId, [threadId+sentAt], externalMessageId, sentAt, fromPersonId, [fromPersonId+sentAt]',
      chats: 'id, userId, [userId+stage], personId, stage, threadId',
      events: 'id, userId, [userId+startAt], externalEventId, startAt, chatId, *attendeePersonIds',
    });
    // plan 52: the student's own line for each bounty chat they are in (what the unread dots, the rows and the badge on
    // Friends read), pulled from the server and never written back
    this.version(28).stores({
      bountyChats: 'id, userId, claimId',
    });
    // warm-ups are gone: their table, their cards, and their stage and plan step, which become To contact and a message
    this.version(29)
      .stores({ warmups: null })
      .upgrade(async (tx) => {
        await tx.table('chats').where('stage').equals('warming').modify({ stage: 'identified' });
        // their history too, so undoing an old move never puts a chat back into a stage that is gone
        await tx
          .table('stageEvents')
          .toCollection()
          .modify((e: { fromStage?: string; toStage?: string }) => {
            if (e.fromStage === 'warming') e.fromStage = 'identified';
            if (e.toStage === 'warming') e.toStage = 'identified';
          });
        await tx.table('suggestions').where('kind').equals('warm_up_engage').delete();
        await tx
          .table('suggestions')
          .where('kind')
          .equals('new_outreach')
          .filter((s: { reasonText?: string }) => /warm-up/i.test(s.reasonText ?? ''))
          .modify({ reasonText: 'Your first message is ready.' });
        // a press of Warm up that had not finished (engine/pressed.ts): nothing is left to finish
        await tx
          .table('kv')
          .where('key')
          .startsWith('pressed:')
          .filter((r: { value?: { kind?: string } }) => r.value?.kind === 'warmup')
          .delete();
        await tx
          .table('targetPlans')
          .toCollection()
          .modify((p: { steps?: { draft?: string; route?: { line?: string } }[] }) => {
            for (const s of p.steps ?? []) {
              if (s.draft !== 'warm_up') continue;
              s.draft = 'outreach';
              if (s.route?.line === 'on LinkedIn, a warm-up first') s.route.line = 'on LinkedIn';
            }
          });
      });
    declared();
    // a person row whose lists came in as null (a bad import, a hand-edited store) reads as empty lists, so one
    // record can never break the pages that read everyone ("n.emails is not iterable": audit SH-37). Only a field
    // that is there with a bad value is mended: a field the row simply does not have is left alone, so reading
    // never adds a key and what sync pushes about a person is exactly what is stored (engine/serverSync.ts picks
    // the keys a row has).
    this.people.hook('reading', (p) => {
      const r = p as unknown as Record<string, unknown> | undefined;
      if (!r || typeof r !== 'object') return p;
      for (const k of ['emails', 'tags', 'sources']) if (k in r && !Array.isArray(r[k])) r[k] = [];
      if ('displayName' in r && typeof r.displayName !== 'string') r.displayName = '';
      return p;
    });
  }

  /**
   * Switches off Dexie's working out of the tables until the returned function is called, which does it once, for
   * every version declared in between. `SLOW_SCHEMA` (a test's) leaves Dexie as it is, to compare the two.
   */
  private declareOnce(): () => void {
    if (OrbitDB.SLOW_SCHEMA) return () => undefined;
    const version = this.Version.prototype;
    const parse = version._parseStoresSpec;
    version._parseStoresSpec = () => undefined;
    return () => {
      version._parseStoresSpec = parse;
      // any version's `stores` works every version out again, with what each one declared
      this.version(this.verno).stores({});
    };
  }

  /** Tests only: declare the versions the way Dexie does by itself. */
  static SLOW_SCHEMA = false;
}

/** In the walkthrough's frame, the made-up student's own database (walkFrame.ts). */
export const db = new OrbitDB(walkDb);

export async function wipeDatabase(): Promise<void> {
  wipes++;
  await db.delete();
  await db.open();
  wipes++;
}
