/**
 * The orbit-api contract (plan 16 §11.3, §19 P3–P6): every request and response body the account-mode client and
 * the Edge Function exchange. Both sides import these types, so a change here is a change to both.
 *
 * All routes are POST with a JSON body and `Authorization: Bearer <Orbit access token>`, except the Google sign-in
 * redirects. Errors are `{ error: { code, message } }` with an HTTP status; a missing provider key answers 503 with
 * header `x-orbit-connector: unconfigured` and body `{ error: { code: 'unconfigured', missing: string[] } }`.
 */

import type { ReplyFunnel } from '../email/funnel';
import type { ReplyClass } from '../email/replyClass';
import type { CloseToEntry } from '../graph/closeTo';
import type { WarmPath } from '../graph/route';
import type { OwnWords } from '../ownWords';
import type { ContactState } from '../scoring/contact';
import type { TieBand } from '../scoring/tieScore';
import type { SchoolGroupSlug } from '../text/schoolGroups';
import type { BountyChat, Dossier, EmailChoice, Goal, GoalKind, MessageKind, StyleCard } from '../types';

export type ApiChannel = 'gmail' | 'linkedin';

// ---- integrations (P3) ---------------------------------------------------------------------------------------------

/** POST /google/sync */
export interface GoogleSyncRequest {
  mode: 'backfill' | 'incremental';
  /** one of the student's Google accounts; without it every connected account is synced */
  accountId?: string;
}
/** POST /google/accounts/add/start: `loginHint` names the address to reconnect, so Google opens on it */
export interface GoogleAddStartRequest {
  loginHint?: string;
}
/** POST /google/accounts/add/start → open `url` (Google's consent screen); the callback returns to Settings */
export interface GoogleAddStartResponse {
  url: string;
}
/** POST /google/accounts/disconnect: any connected Google account except the one the student signed in with */
export interface GoogleDisconnectRequest {
  id: string;
}
/** POST /google/connect/start: mail and calendar through Composio; `from` is where Google's screen comes back to */
export interface GoogleConnectStartRequest {
  from?: 'onboarding' | 'settings';
  /**
   * A school group to join by proving an address at the school, with any Google account rather than the one signed in
   * with. Only the address is read, and the connection is let go as soon as it is.
   */
  group?: SchoolGroupSlug;
}
/** Open `url`. `service`: what it connects, both at once ('google') or one of the two */
export interface GoogleConnectStartResponse {
  url: string;
  service: 'google' | 'mail' | 'calendar';
}
/** POST /google/connect/finish: the `connect` value the student came back with */
export interface GoogleConnectFinishRequest {
  state: string;
}
export interface GoogleConnectFinishResponse {
  /**
   * 'waiting': not finished yet, ask again. 'wrong_account': another mailbox than the one signed in with (`email` is the
   * right one). 'missing_permission': reading or sending mail was left unticked. Nothing is kept unless 'connected'.
   * For a school group: 'joined', 'wrong_school' (`email` is the address they picked, not one at the school) or 'in_use'
   * (the address belongs to another Orbit account).
   */
  status:
    | 'connected'
    | 'waiting'
    | 'denied'
    | 'expired'
    | 'wrong_account'
    | 'missing_permission'
    | 'failed'
    | 'joined'
    | 'wrong_school'
    | 'in_use';
  email?: string;
  /** the group a school check was for */
  group?: SchoolGroupSlug;
  /** what is still to be connected */
  next?: 'google' | 'mail' | 'calendar';
}
/** POST /linkedin/connect/start → open `url` (Unipile hosted auth); the webhook finishes the connection */
export interface LinkedinConnectStartResponse {
  url: string;
}
/** POST /linkedin/status */
export interface LinkedinStatusResponse {
  /** connections the Chrome extension brought in; null when it never did, absent from an older server */
  extension?: { connections: number; lastImportAt?: string | null } | null;
  /** 'parked': Orbit unlinked the account while the student was away (plan 35 E5); reconnecting resumes it */
  status: 'not_connected' | 'connecting' | 'active' | 'needs_reauth' | 'error' | 'parked';
  accountId: string | null;
  lastSyncedAt: string | null;
  relations: number;
}
/** POST /linkedin/sync, POST /google/sync, POST /research/person (queued work) */
export interface QueuedResponse {
  queued: boolean;
  /** why nothing was queued, e.g. 'already_running', 'not_connected', or 'recent' (checked minutes ago) */
  reason?: string;
}

// ---- goals and scores (P5) -----------------------------------------------------------------------------------------

/** POST /goals/list */
export interface GoalsListResponse {
  goals: Goal[];
}
/** POST /goals/upsert: `id` absent creates; at most 5 active goals (409 `too_many_goals`) */
export interface GoalUpsertRequest {
  goal: Partial<Goal> & { kind: GoalKind; title: string };
}
export interface GoalUpsertResponse {
  goal: Goal;
}
/** POST /goals/archive */
export interface IdRequest {
  id: string;
}

/** One turn of the chat, as the post-turn passes (memory, goal inference) read it. */
export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}
/** POST /goals/infer: at most 6 turns, 8,000 characters in all. Proposes goals (§1.6); nothing is saved. */
export interface GoalsInferRequest {
  turns: ChatTurn[];
}
export interface ProposedGoal {
  kind: GoalKind;
  /** at most 60 characters */
  title: string;
  targets: Goal['targets'];
  criteria: { sector?: string; stage?: string; seniority?: string[]; skills?: string[]; keywords?: string[] };
  successMetric: string | null;
  /** YYYY-MM-DD */
  dueAt: string | null;
  /** the active goal this refines, when it is one */
  isUpdateOf: string | null;
  /** the student's own words it came from (always a substring of what they wrote) */
  quote: string;
}
export interface GoalsInferResponse {
  goals: ProposedGoal[];
  /** Claude is not configured on the server: nothing was inferred */
  unconfigured?: true;
}

/** POST /scores/explain */
export interface ScoreExplainRequest {
  personId: string;
}
/** One of the people a person is close to, as the person page links them: their page id and full name. */
export interface ScoreCloseTo {
  id: string;
  name: string;
}
export interface ScoreExplainResponse {
  personId: string;
  score: number;
  band: TieBand;
  explanation: string[];
  contributions: Record<string, number>;
  modelVersion: string;
  computedAt: string;
  /** set when the student's own label overrides the model (§3.5) */
  labelled?: 1 | 2 | 3 | 4 | 5;
  /**
   * The person's closest contacts right now, best first (at most 3): the people behind "Close with people you're
   * close to (...)", with ids so the page can link them. Read when asked, not from the stored sentence, which has no
   * ids and may hold first names. Absent from an older server.
   */
  closeTo?: ScoreCloseTo[];
}
/** POST /scores/label */
export interface ScoreLabelRequest {
  personId: string;
  closeness: 1 | 2 | 3 | 4 | 5;
}

// ---- research and sourcing (P4) ------------------------------------------------------------------------------------

/** POST /research/person: queues `enrich.dossier` unless a fresh dossier exists (then returns it) */
export interface ResearchPersonRequest {
  personId: string;
  goalId?: string;
  refresh?: boolean;
}
export interface ResearchPersonResponse {
  status: 'queued' | Dossier['status'];
  dossier: Dossier | null;
}
/** POST /research/get */
export interface ResearchGetRequest {
  personId: string;
}
export interface ResearchGetResponse {
  dossier: Dossier | null;
}
/** POST /research/choose: answers a needs_disambiguation dossier and re-queues it */
export interface ResearchChooseRequest {
  personId: string;
  candidateIndex: number;
}

export interface SourcedCandidate {
  id: string;
  name: string;
  title?: string;
  org?: string;
  location?: string;
  linkedinUrl?: string;
  /** an email: written on a public page, built from the company's address pattern, or a marked guess */
  email?: string;
  /** how the email was found: page (as written there), pattern (the company's real pattern), guess (unconfirmed) */
  emailConfidence?: 'verified' | 'page' | 'pattern' | 'guess';
  /**
   * no email yet (plan 35 C3): 'not looked up' until the student adds them or asks to email them (POST /source/email),
   * 'not found' once a lookup found nothing, 'could not check' when the lookup could not ask its sources just now
   * (never stored on the server: the row stays 'not looked up' there, so the next ask tries again)
   */
  emailStatus?: 'not looked up' | 'not found' | 'could not check';
  /** how warm the student is to them: 1 in your world, 2 one hop away, 3 shared background, 4 open door, 5 cold */
  tier?: 1 | 2 | 3 | 4 | 5;
  /** the one reason for the tier, in plain words */
  why?: string;
  /** the contact to ask for an intro (tier 2), with how close the student is to them (0 to 100) */
  bridge?: { personId: string; name: string; score?: number };
  /** the bridge is someone the student is connected to but not close with */
  bridgeWeak?: boolean;
  /** the line under their name on LinkedIn */
  headline?: string;
  /** where they studied, when the profile said */
  schools?: string[];
  /** where they used to work, when the profile said */
  pastOrgs?: string[];
  /** the page they were found on */
  url?: string;
  /** what a first message can be written from: what they work on, the lab, the page */
  evidence?: string[];
  source: 'unipile' | 'apollo' | 'exa' | 'semantic_scholar' | 'web';
  rank: number;
  fit: number;
  reach: number;
  responsiveness: number;
  reasons: string[];
  /** already in the student's network */
  knownPersonId?: string;
  /** whether the student has talked to that person, as the server sees it (plan 48); absent before it is worked out */
  contactState?: ContactState;
  /** their LinkedIn photo, when the search that found them gave one (the link expires in a few weeks) */
  photoUrl?: string;
  /** LinkedIn's distance from the student: 1 connected, 2 a connection of a connection, 3 further */
  degree?: number;
  /** each check the search asked for, answered from what Orbit read about them, in the request's order */
  checks?: SourcedCheck[];
}
/** One criterion of a search asked of one person: yes, no, or unknown (what Orbit read does not say). */
export interface SourcedCheck {
  text: string;
  need: 'must' | 'nice';
  answer: 'yes' | 'no' | 'unknown';
  /** set when the check stands for one of the search's filters, not a criterion the student wrote */
  filter?: 'role' | 'current' | 'ever' | 'school' | 'place' | 'keywords';
}
/** POST /source/search */
export interface SourceSearchRequest {
  goalId?: string;
  purpose: GoalKind;
  query?: string;
  /** the student's hometown (kept in the browser), for the shared-background tier */
  homeCity?: string;
  filters?: {
    organizations?: string[];
    titles?: string[];
    locations?: string[];
    schools?: string[];
    seniority?: string[];
    keywords?: string[];
    /** a people search: where they work now, and where they work or worked (`organizations` is both, unsplit) */
    currentOrganizations?: string[];
    everOrganizations?: string[];
    /** a people search: which filters only rank (nice) instead of leaving people out (must, the default) */
    needs?: {
      role?: 'must' | 'nice';
      locations?: 'must' | 'nice';
      everOrganizations?: 'must' | 'nice';
      keywords?: 'must' | 'nice';
    };
  };
  limit?: number;
  /** look up emails for the best three (plan 35 C3); also when the query asks "with emails" */
  withEmails?: boolean;
  /**
   * Checks each person found is read against (at most 6). A must-have answered "no" leaves the person out; a
   * nice-to-have ranks them higher. Each result carries the answers (`checks`).
   */
  criteria?: { text: string; need?: 'must' | 'nice' }[];
  /** people only: companies and funds a provider returned are left out */
  peopleOnly?: boolean;
  /** answered at once with `pending` and a `jobId`; the search runs behind the answer */
  background?: boolean;
}
export interface SourceSearchResponse {
  batchId: string;
  results: SourcedCandidate[];
  /** providers skipped because their key is not set */
  unconfigured: string[];
  /** filters dropped to get results (§6.7); "place" means the web was searched by subject alone */
  relaxed: string[];
  /** the student's own school stood in for a place the ask did not name */
  assumedPlace?: string;
  /** what the web pass did (plan 31): hits, pages and profile pages read */
  notes?: string[];
  /**
   * A source that was not asked because the student has used today's allowance of it: `web` (the profile index),
   * `linkedin` (searches through their own LinkedIn). The results are what the other sources found.
   */
  limits?: ('web' | 'linkedin')[];
  /** how many were left out because there is nothing on their LinkedIn profile (core linkedin/substance.ts) */
  emptyProfiles?: number;
  /** with `background`: the search is running, `results` is empty, and POST /actions/result {jobId} has the answer */
  pending?: true;
  jobId?: string;
}
/** POST /actions/result: how something asked for with `background: true` went */
export interface ActionResultRequest {
  jobId: string;
}
export type ActionResultResponse<T = unknown> =
  | { status: 'pending' }
  /** `result` is what the route answers without `background` */
  | { status: 'done'; result: T }
  | { status: 'failed'; error: { code: string; message: string } };
/** POST /source/email: one person's address looked up on demand (plan 35 C3), by recommendation or by person */
export interface SourceEmailRequest {
  recommendationId?: string;
  personId?: string;
}
export interface SourceEmailResponse {
  email?: string;
  emailConfidence?: 'verified' | 'page' | 'pattern' | 'guess';
  /**
   * 'could not check': a source timed out, was over its daily cap or had no credits, so nothing was found but the
   * person may well have an address; shown as "Could not check just now", and asking again looks again
   */
  emailStatus: 'found' | 'not found' | 'could not check';
}
/**
 * POST /source/active: of the people at the top of a search, who has posted nothing in a year ("Only people active on
 * LinkedIn", off unless the student turned it on). Nobody is read twice in a month, and the reads come out of the
 * day's LinkedIn allowance: whoever could not be read is not in `quiet`.
 */
export interface SourceActiveRequest {
  recommendationIds?: string[];
  personIds?: string[];
}
export interface SourceActiveResponse {
  /** ids from the request, of either kind */
  quiet: string[];
  /** how many of those asked about Orbit does not know: not read yet, or LinkedIn did not say */
  unread: number;
}
/** POST /source/add */
export interface SourceAddRequest {
  recommendationIds: string[];
  /**
   * Ignored, kept so an older client's request is still read: a save always puts the person in People with a chat at
   * To contact (saving someone and putting them on the pipeline are one thing), whatever this says.
   */
  pipeline?: boolean;
}
export interface SourceAddResponse {
  /** `chatId`: their open chat, the one this save opened at To contact or the one they had already */
  people: { id: string; displayName: string; chatId: string }[];
}
/**
 * POST /source/connect: Connect on someone a people search found. Saves them to People (as /source/add does), then
 * sends one LinkedIn connection request, with no note, from the student's own LinkedIn. The click is the student's
 * approval of that one request: no message and no follow-up goes with it. Send one of the two ids.
 */
export interface SourceConnectRequest {
  recommendationId?: string;
  /** someone already in the student's People */
  personId?: string;
  /**
   * With `personId`: the student's LinkedIn note, kept as the message to send once they accept. A free account can
   * put a note on only a few requests a month, so the request goes with no note and the words wait in Drafts
   * (`DRAFT_AFTER_ACCEPT`). This press approves those exact words to go on their own about 5 to 15 minutes after the
   * accept (core linkedin/afterAccept.ts); words changed since wait for a tap. `draftId` is the draft's server id;
   * `body` is the words as the student left them.
   */
  keep?: { draftId: string; body: string; kind: MessageKind };
  /** the student chose, on this press, to go past the safe number of requests (OVER_CAPS) */
  pastSafe?: boolean;
  /** answered once the person is saved and the request is claimed (`pending`): LinkedIn is asked behind the answer */
  background?: boolean;
}
/** Why a connection request did not go on this call; the person is saved either way. */
export type SourceConnectCode =
  /** a request from the student to them is already out: nothing is sent twice */
  | 'already_requested'
  | 'already_connected'
  /** a LinkedIn conversation is already open with them, whatever their degree: they are written to, not asked */
  | 'can_message'
  /** Orbit has no LinkedIn profile for them */
  | 'no_profile'
  /** LinkedIn could not find the profile */
  | 'profile_not_found'
  /** the student's LinkedIn is not connected, is paused or needs a new sign-in */
  | 'linkedin_not_active'
  /** Orbit's own limits on connection requests (SEND_CAPS), a day and a week */
  | 'daily_limit'
  | 'weekly_limit'
  /** LinkedIn itself said the account has sent too many */
  | 'linkedin_limit'
  | 'do_not_contact'
  | 'minor'
  /** other accounts looked this person up lately (the swarm limit), or LinkedIn is slow: try again later */
  | 'busy'
  /** the call broke off after it left: the request may have gone, so it is not sent again */
  | 'unconfirmed'
  /** LinkedIn would not take the request */
  | 'refused'
  /** Orbit cannot send requests right now (not set up) */
  | 'unavailable';
export interface SourceConnectResponse {
  person: { id: string; displayName: string; chatId: string };
  /** a connection request went out on this call */
  sent: boolean;
  /** set when `sent` is false */
  code?: SourceConnectCode;
  /** why it did not go, in words the row or a toast shows as they are */
  reason?: string;
  /** the note from `keep` now waits for them to accept (a request went, or one was already out) */
  kept?: boolean;
  /** with `background`: LinkedIn is being asked, and POST /actions/result {jobId} has the answer */
  pending?: true;
  jobId?: string;
}
/**
 * The words for each reason a connection request did not go. Every one says what happened to the person too: they are
 * in People whatever LinkedIn said.
 */
export const SOURCE_CONNECT_REASONS: Record<SourceConnectCode, string> = {
  already_requested: 'You already sent them a connection request. Saved to People.',
  already_connected: 'You are already connected on LinkedIn. Saved to People.',
  can_message: 'You already have a LinkedIn conversation with them, so no request was sent. Saved to People.',
  no_profile: 'Orbit has no LinkedIn profile for them. Saved to People instead.',
  profile_not_found: 'LinkedIn could not find their profile. Saved to People instead.',
  linkedin_not_active: 'LinkedIn is not connected. Saved to People instead.',
  daily_limit: "Today's limit on connection requests is reached. Saved to People instead.",
  weekly_limit: "LinkedIn's weekly limit on connection requests is reached. Saved to People instead.",
  linkedin_limit: 'LinkedIn says you have reached its limit on connection requests. Saved to People instead.',
  do_not_contact: 'They asked not to be contacted, so no request was sent. Saved to People.',
  minor: 'Their profile reads as someone under 18, so no request was sent. Saved to People.',
  busy: 'LinkedIn is busy just now, so no request was sent. Saved to People instead.',
  unconfirmed:
    'LinkedIn did not confirm the request. Saved to People. Check their profile on LinkedIn before trying again.',
  refused: 'LinkedIn would not take the request. Saved to People instead.',
  unavailable: 'Orbit cannot send connection requests right now. Saved to People instead.',
};

// ---- warm paths (P4) -----------------------------------------------------------------------------------------------

export type PathTarget =
  | { personId: string }
  | { linkedinUrl: string; name?: string; company?: string }
  | { company: string; domain?: string };

/** POST /paths/find. Node ids are orbit.people ids; the student is 'user'. */
export interface PathsFindRequest {
  target: PathTarget;
  goalId?: string;
}
export interface PathsFindResponse {
  paths: (WarmPath & { id: string; names: Record<string, string> })[];
  fallback?: 'cold';
  direct?: { personId: string; score: number; band: string; text: string };
  /** sources consulted: 'graph', 'linkedin_mutual', 'village', 'friends' (plan 29: a hop through a friend's people) */
  sources: string[];
  unconfigured: string[];
  /**
   * Plan 21: how the hops into a person target were weighed. 'queued': the LinkedIn evidence is being read in the
   * background (hop words may change on the next find; the order only then); 'checked': read within the last 30 days.
   * Absent when there is nothing to read (no LinkedIn, no mutuals with member ids).
   */
  hopEvidence?: 'queued' | 'checked';
  /**
   * LinkedIn's mutual connections were not checked yet (other students' accounts looked this person up lately, and
   * LinkedIn bans a crowd of accounts opening one profile): the routes leave them out for now, and a find after
   * `retryAt` asks again. Absent when they were checked, kept, or not asked.
   */
  mutualsPending?: { retryAt?: string };
}
/**
 * POST /paths/close-to: the people the target knows best, whether or not the student knows them (the Map's "Close to
 * {target}"), each with one short reason and whether the student knows them. `exclude` holds the people the routes
 * already show, so no one is listed twice.
 */
export interface CloseToRequest {
  targetPersonId: string;
  exclude?: string[];
}
export interface CloseToView extends CloseToEntry {
  displayName: string;
  firstName: string;
  title?: string;
  org?: string;
  photoUrl?: string;
  linkedinUrl?: string;
}
export interface CloseToResponse {
  people: CloseToView[];
}
/** POST /intros/ask: drafts the intro request and the forwardable blurb (never sends) */
export interface IntroAskRequest {
  introducerPersonId: string;
  targetPersonId: string;
  goalId?: string;
  pathScore: number;
  path: WarmPath;
}
export interface IntroAskResponse {
  introRequestId: string;
  draftIds: string[];
}

/**
 * What the path looked like when the intro was asked for (plan 21 §8), stored on orbit.intro_requests.hop_features:
 * P and every hop's p, evidence kind and band, for the fit over outcomes.
 */
export interface IntroHopFeatures {
  p: number;
  hops: { fromId: string; toId: string; p: number; kind: string; band?: string }[];
}

/**
 * The student's corrections on a hop (plan 21 §3.5), both people theirs:
 *   POST /pairs/block    "they don't really know each other": the pair is never a hop until unblocked
 *   POST /pairs/unblock
 *   POST /pairs/close    "they're close": a student_says_close tie (and any block lifted)
 *   POST /pairs/unclose  the tie removed
 */
export interface PairCorrectionRequest {
  aPersonId: string;
  bPersonId: string;
}
export interface PairCorrectionResponse {
  /** the pair, a < b */
  aPersonId: string;
  bPersonId: string;
  blocked: boolean;
  close: boolean;
}

// ---- drafts, replies, calendar (P5) --------------------------------------------------------------------------------

export interface ServerDraft {
  id: string;
  personId: string;
  chatId: string | null;
  goalId: string | null;
  channel: ApiChannel;
  kind: MessageKind;
  subject: string | null;
  body: string;
  status: 'draft' | 'approved' | 'scheduled' | 'sending' | 'sent' | 'failed' | 'discarded' | 'cancelled';
  sendAt: string | null;
  sentAt: string | null;
  /** why the last send did not go (`linkedin_note_too_long`, `unipile_422`, ...), when it did not */
  error?: string | null;
  /** the rule that stopped it for good (`do_not_contact`, `unanswered_limit`, `replied`, ...), when one did */
  cancelReason?: string | null;
  validator: { ok: boolean; issues: string[]; words: number; grade: number } | null;
  generatedBy: 'llm' | 'template';
  hooks: { text: string; sourceId: string }[];
  /** text the student must supply before it can be sent ([ASK USER: …], §8.6) */
  needsInput: string[];
  /** files sent with it (a resume) */
  attachments?: { id: string; name: string; mimeType: string; size: number }[];
  /** plan 43 §4: what the draft box says before it goes, e.g. an Instagram message that lands in their requests */
  note?: string;
  /** approved for a `sendAt` the student picked themselves (Schedule send) */
  pickedTime?: boolean;
  /**
   * A LinkedIn message kept for after a connection request, approved by the press that sent the request to go on its
   * own once they accept (core linkedin/afterAccept.ts): the hash of those words and when
   */
  afterAccept?: { hash: string; approvedAt: string };
  /** when Orbit saw them accept the request this message follows */
  acceptedAt?: string;
  createdAt: string;
  updatedAt: string;
}
/** POST /drafts/compose */
export interface DraftComposeRequest {
  personId: string;
  kind: MessageKind;
  goalId?: string;
  channel: ApiChannel;
  /** reply drafts point at the inbound message */
  replyToMessageId?: string;
  /**
   * A message of a mass outreach batch (docs/plan/47-outreach-commands.md §0): never written in the sales register, so
   * it never needs, asks for or adds a postal address or an opt-out line.
   */
  outreach?: boolean;
  /** what the batch asks for, when it is not the student's own goal ('fundraising' for investors, 'advice' otherwise) */
  register?: GoalKind;
  /** what the student wants to say to this group, their words (cut at 550 characters) */
  brief?: string;
  /** one line about this person only, the student's words (cut at 200) */
  note?: string;
  /** the group's sample the student approved: its structure, length, tone and ask, never its facts (cut at 2,000) */
  example?: { subject?: string; body: string };
  /** what the student asked to change in this group's message, each in their words: at most 6, 160 characters each */
  changes?: string[];
  /** LinkedIn: write a full message, not a 200-character connection note, even to someone not connected yet */
  asMessage?: boolean;
  /** the words as they are written, as server-sent events (DraftStreamEvent), instead of one JSON answer */
  stream?: boolean;
}
/**
 * POST /drafts/words: the same writer for a draft the browser keeps. Nothing is stored; the answer is the words. A
 * draft Orbit started on its own (`orbitStarted`) that should wait answers 409 `draft_hold` or `draft_skip`, or
 * `draft_ask_student` when only the student can answer what they asked, with the one line that says why.
 */
export interface DraftWordsRequest {
  personId: string;
  kind: MessageKind;
  channel: ApiChannel;
  goalId?: string;
  replyToMessageId?: string;
  /** an introduction: who to, when they are on the account */
  targetPersonId?: string;
  /** what only the card knows and the message may say (proposed times, the student's typed line); at most 2,500 */
  facts?: string;
  /** an intro request: the note to forward that goes under the ask when the ask points to one */
  forwardNote?: string;
  /** Orbit's own card, not a message the student asked for */
  orbitStarted?: boolean;
  /** the newest messages of a conversation only the browser holds, at most 12 */
  conversation?: { id: string; at: string; out: boolean; channel: string; text: string }[];
  /** messages of theirs the student chose to leave out of this one */
  leaveOut?: string[];
  /** what the student asked to change, in their words */
  changes?: string[];
  /** the draft as it stands, when `changes` are asked for: kept except for what they ask */
  current?: string;
  stream?: boolean;
}
/** The words of a draft and why they say what they say. */
export interface DraftWords {
  /** the kind it was written as: a check-in to someone waiting on an answer is a reply */
  kind: MessageKind;
  askedKind: MessageKind;
  subject: string | null;
  body: string;
  generatedBy: 'llm' | 'template';
  /** the state between them it was written from (relationship/brief.ts) */
  briefVersion: string;
  /** one line for the student ("Answers Maya's question from Tuesday first"); empty when there is nothing to say */
  reason: string;
  note?: string;
  /** what only the student can fill in */
  needsInput: string[];
  /** where the two stood and what it was written from, kept with the student's edit of it */
  stage?: string;
  move?: string;
  basis?: string;
}
export interface DraftWordsResponse {
  draft: DraftWords;
}
export interface DraftResponse {
  draft: ServerDraft;
  /** POST /drafts/approve with `background`: the send is running behind this answer; how it went is on the draft */
  pending?: true;
}
/**
 * One event of a streamed draft (`stream: true` on /drafts/compose and /replies/draft), each a `data: <json>` line. The
 * text that streams is a preview: only the draft in `done` has been checked and saved.
 */
export type DraftStreamEvent<D = ServerDraft> =
  | { type: 'delta'; field: 'subject' | 'body'; text: string }
  /** the first try failed the checks: both texts start again */
  | { type: 'reset' }
  | { type: 'done'; draft: D }
  | { type: 'error'; status: number; error: { code: string; message: string } };
/**
 * POST /drafts/approve: `sendAt` absent = next send window (§7.3); LinkedIn needs `confirm: true` from a tap, and goes
 * at once unless it is `paced` (Send to many's one click), when it waits for its `sendAt`
 */
export interface DraftApproveRequest {
  draftId: string;
  sendAt?: string;
  confirm?: boolean;
  /**
   * The student chose, on this press, to go past the safe daily amount (OVER_CAPS). Send-now only: refused with
   * `sendAt`, `paced` or a follow-up kept for after an accept. Lifts the daily numbers and nothing else.
   */
  pastSafe?: boolean;
  /** the words as the student left them (plan 29 §B2.4): approving an edited draft records the edit */
  body?: string;
  subject?: string | null;
  /**
   * approving is sending: wait this many seconds first (at most 60) so the student can undo:
   * the browser's ten seconds, kept when an account's email goes out from the server (plan 29 §B2.1)
   */
  undoSec?: number;
  /** the files to send with it, base64 (at most 3, 4 MB each, 5 MB in all); replaces any it had */
  attachments?: { name: string; mimeType: string; data: string; kind?: 'resume' | 'file' }[];
  /**
   * A message the student wrote in the app (on a person's page, in Drafts), which the server may not hold: with
   * `body` (and `confirm` for LinkedIn), the server keeps it as their draft under `draftId` and approves it on this
   * tap, like one it composed: an email after the undo window, a LinkedIn message at once. Ignored when the server
   * already holds the draft.
   */
  write?: DraftWrite;
  /**
   * A LinkedIn message the student approved with Send to many's one click (with `confirm` and `sendAt`): the server
   * holds it for `sendAt` and sends it then, paced after the others (core safety/linkedinPace.ts), checking it again
   * right before it goes. The approval is the student's own, recorded with the time of the click.
   */
  paced?: boolean;
  /** when the student clicked, for a paced approval (the server's own time when it is missing or not believable) */
  clickedAt?: string;
  /**
   * `sendAt` is a time the student picked themselves (Schedule send, email only). With pacing off (PACING_ENABLED in
   * core) a later `sendAt` needs this: Orbit never picks a send time itself.
   */
  pickedTime?: boolean;
  /**
   * A LinkedIn message for after a connection request (with `confirm`): the press approves these words to go on their
   * own once the person accepts, about 5 to 15 minutes after (core linkedin/afterAccept.ts), and sends nothing now.
   * Only for someone with a request out to them who is not yet a connection; the draft waits (`DRAFT_AFTER_ACCEPT`).
   */
  afterAccept?: boolean;
  /** one that is due now: answered once the approval is recorded (`pending`), and sent behind the answer */
  background?: boolean;
}
/** Who a message the student wrote in the app is for and what kind it is (POST /drafts/approve `write`). */
export interface DraftWrite {
  personId: string;
  kind: MessageKind;
  channel: 'linkedin' | 'gmail';
  /** an email: the address the student is writing to (filled in on the person when Orbit had none) */
  to?: string;
  /** an email reply: the Gmail thread it answers, and the message it replies to */
  threadId?: string;
  inReplyTo?: string;
}
/** POST /drafts/cancel, POST /drafts/discard */
export interface DraftIdRequest {
  draftId: string;
}

export interface ReplyItem {
  messageId: string;
  threadId: string;
  personId: string | null;
  personName: string;
  /** their face and LinkedIn page, when Orbit has them */
  photoUrl?: string | null;
  linkedinUrl?: string | null;
  /** messages they sent in this conversation in the window (the row is the latest one) */
  count?: number;
  /** the sender's company, when Orbit knows it (plan 29: the breaker names it) */
  company?: string | null;
  channel: ApiChannel;
  replyClass: ReplyClass;
  confidence: number;
  receivedAt: string;
  snippet: string;
  draftId: string | null;
  /** a question reply (plan 29 §B2.3): what they asked, and the student's answer once given */
  question?: string | null;
  answer?: string | null;
  /** the slots the student offered this person (plan 29 §B2.3), on the sent draft that carried them */
  offered?: { draftId: string; slots: string[] } | null;
  /** what the funnel did with it (plan 29 §B2.5): booked, replied, declined */
  outcome?: 'replied' | 'booked' | 'declined' | 'silent' | null;
}
/** POST /replies/list: inbound replies to the student's outreach, newest first, last 30 days */
export interface RepliesListResponse {
  replies: ReplyItem[];
}
/** One conversation in the student's inbox: its newest message from someone else, Gmail or LinkedIn. */
export interface InboxItem {
  /** gmail:<thread id> or linkedin:<thread row id> */
  key: string;
  channel: 'email' | 'linkedin';
  fromName: string;
  fromEmail?: string | null;
  personId?: string | null;
  photoUrl?: string | null;
  linkedinUrl?: string | null;
  subject?: string | null;
  snippet: string;
  receivedAt: string;
  /** messages from them in the window, this one included */
  count: number;
  unread?: boolean;
  /** a newsletter, receipt or notification (List-Unsubscribe, bulk precedence, no-reply sender) */
  automated?: boolean;
  /** the student wrote in this conversation before (a reply to them), as against a message out of the blue */
  replyToYou?: boolean;
  /** where to read it: the Gmail thread, or the person in Orbit */
  href: string;
}
/**
 * POST /messages/fill: the text of Gmail messages Orbit stored without it, read again from Gmail for the given threads
 * (at most 10). Only the student's own networking threads are read, and only messages with no text are written.
 */
export interface MessagesFillRequest {
  threadIds: string[];
}
export interface MessagesFillResponse {
  /** messages that got their text */
  filled: number;
  /** those messages, shaped as /sync/pull shapes them, to store at once */
  messages: Record<string, unknown>[];
}
/** Why POST /messages/fill could not read Gmail (a 409's error code): Google is not connected, or wants a new sign-in. */
export type MessagesFillRefusal = 'not_connected' | 'needs_reauth';

/** POST /inbox/list: the whole inbox, newest first; email read live from Gmail, LinkedIn from what Orbit synced */
export interface InboxListRequest {
  channel?: 'all' | 'email' | 'linkedin';
  /** how far back, in days (default 7, at most 30) */
  days?: number;
  /** at most this many conversations (default 25, at most 50) */
  limit?: number;
  unreadOnly?: boolean;
  /** words to look for (Gmail search syntax works for email) */
  query?: string;
  /** keep newsletters and notifications (default: left out) */
  includeAutomated?: boolean;
}
export interface InboxListResponse {
  items: InboxItem[];
  /** what each side could read: ok, not connected, Google wants a new sign-in, or it failed this time */
  email: 'ok' | 'not_connected' | 'needs_reauth' | 'error' | 'skipped';
  linkedin: 'ok' | 'not_connected' | 'skipped';
  /** when LinkedIn was last synced */
  linkedinSyncedAt?: string | null;
}
/** POST /replies/draft */
export interface ReplyDraftRequest {
  messageId: string;
}

export interface Slot {
  start: string;
  end: string;
  /** "Tue Oct 21, 10:00–10:30 ET" in the recipient's zone when known */
  label: string;
}
/** POST /calendar/slots */
export interface SlotsRequest {
  personId?: string;
  tz?: string;
  count?: number;
}
export interface SlotsResponse {
  slots: Slot[];
  tz: string;
}
/** POST /calendar/invite: a chat scheduled in the app, put on the student's calendar with the other person invited */
export interface InviteRequest {
  summary: string;
  description?: string;
  location?: string;
  startAt: string;
  endAt: string;
  timeZone?: string;
  attendee: { email: string; name?: string };
  /** a Google Meet link on the event */
  meet: boolean;
  requestId: string;
}
export interface InviteResponse {
  eventId: string;
  title: string;
  meetUrl?: string;
}
/** POST /calendar/book: creates the event after the student approved; asks for calendar.events the first time */
export interface BookRequest {
  draftId: string;
  slotStart: string;
}
export interface BookResponse {
  eventId?: string;
  needsConsent?: { url: string };
  /** the call link on the invite (Google Meet or Zoom, by users.settings.meeting_link), when it has one */
  meetingUrl?: string;
}

// ---- Zoom and Google Meet: notes from the call, and call links ----------------------------------------------------

/** GET /zoom/status. `configured` is false until the owner stores Orbit's Zoom app keys; nothing calls Zoom then. */
export interface ZoomStatusResponse {
  configured: boolean;
  status: 'not_connected' | 'active' | 'needs_reauth' | 'error';
  /** the Zoom account's email */
  email?: string;
  /** when a transcript was last fetched */
  lastSyncedAt?: string;
}
/** POST /zoom/connect/start → open `url` (Zoom's consent screen); Zoom comes back to /zoom/callback */
export interface ZoomConnectStartResponse {
  url: string;
}
/** POST /zoom/meetings: a Zoom meeting for a booked chat */
export interface ZoomMeetingRequest {
  topic: string;
  startAt: string;
  minutes: number;
  /** IANA zone */
  timezone?: string;
}
export interface ZoomMeetingResponse {
  joinUrl: string;
  meetingId: string;
}
/** GET /meet/status. `needs_consent`: Meet is on but Google has not given the transcript permission yet. */
export interface MeetStatusResponse {
  /** false until the owner turns Meet transcripts on (ORBIT_MEET_TRANSCRIPTS); the row then says not set up yet */
  configured?: boolean;
  status: 'not_connected' | 'needs_consent' | 'active' | 'needs_reauth';
  email?: string;
  lastSyncedAt?: string;
}
/** POST /meet/connect/start: Meet on; `url` when Google must be asked for the transcript permission first */
export interface MeetConnectStartResponse {
  connected: boolean;
  url?: string;
}
/** One coffee chat to look for: the browser's event id, its times, its join link and the other people on it. */
export interface CallEventRequest {
  id: string;
  startAt: string;
  endAt: string;
  title?: string;
  conferenceUrl?: string;
  attendees?: { name?: string; email?: string }[];
}
/** POST /zoom/notes and /meet/notes: at most 10 events a call */
export interface CallNotesRequest {
  events: CallEventRequest[];
}
export interface CallNotesResponse {
  notes: import('../notes/callNotes').CallNote[];
  /** events looked at with nothing recorded (yet) */
  none: string[];
}

// ---- memory, the pause, cadence (P5) -------------------------------------------------------------------------------

export type MemoryKind = 'preference' | 'constraint' | 'goal_detail' | 'outcome' | 'person_fact' | 'note';
export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  text: string;
  personId: string | null;
  importance: number;
  createdAt: string;
  lastSeenAt: string;
}
/** POST /memory/search */
export interface MemorySearchRequest {
  query: string;
  personId?: string;
  limit?: number;
}
export interface MemorySearchResponse {
  memories: (MemoryItem & { score: number })[];
}
/** POST /memory/add */
export interface MemoryAddRequest {
  text: string;
  kind: MemoryKind;
  personId?: string;
}
export interface MemoryAddResponse {
  memory: MemoryItem;
  /** true when an existing memory matched (cosine ≥ 0.92) and was refreshed instead */
  deduped: boolean;
}
/** POST /memory/list */
export interface MemoryListResponse {
  memories: MemoryItem[];
}
/** POST /memory/forget { id } */

/** POST /memory/extract: at most 6 turns, 8,000 characters in all; memories found are added (source 'chat'). */
export interface MemoryExtractRequest {
  turns: ChatTurn[];
}
export interface MemoryExtractResponse {
  /** what was found, as stored (a refreshed memory when it matched one already kept) */
  memories: MemoryItem[];
  /** how many of them are new */
  added: number;
  /** Claude is not configured on the server: nothing was extracted */
  unconfigured?: true;
}

/** POST /settings/pause { until } (quiet_until, §9.3) */
export interface PauseRequest {
  until: string | null;
}
/**
 * POST /settings/profile: what the server's drafting and sending read from the student's settings. A field left out
 * is kept; null (or an empty string) removes the address or the link. The address is at most 500 characters, the
 * link is https, the time zone an IANA zone.
 */
export interface ProfileSettingsRequest {
  postalAddress?: string | null;
  schedulingLink?: string | null;
  /** the call link on invites Orbit books (users.settings.meeting_link); Google Meet when unset */
  meetingLink?: 'meet' | 'zoom' | 'none';
  timezone?: string;
  /** setup was finished then (users.onboarding.completed_at), so signing in on another device skips it */
  onboardingCompletedAt?: string;
  /** who the student is, for the server's drafts and research (users.school, degree, majors, grad_year,
   * current_city); null or empty clears */
  school?: string | null;
  degree?: string | null;
  majors?: string[];
  graduationYear?: number | null;
  currentCity?: string | null;
  /**
   * the student's own words about their goals (plan 24: aim, success, story, proudOf, wantToMeet, networkingHard,
   * neverDo, currentJob), kept in users.settings.about for the server's drafts; the whole set replaces the stored
   * one, and null clears it
   */
  about?: OwnWords | null;
  /** read the tone of replies for closeness (plan 27): false turns it off (users.settings.read_reply_tone) */
  readReplyTone?: boolean;
  /**
   * set aside people who only ever pitched the student and were never answered: false turns it off and brings them
   * back (users.settings.hide_marketers); on unless turned off
   */
  hideMarketers?: boolean;
  /**
   * set aside people with nothing on their LinkedIn profile, and leave them out of searches outside the network: false
   * turns it off and brings them back (users.settings.hide_empty_profiles); on unless turned off
   */
  hideEmptyProfiles?: boolean;
  /** email about bounty chats while the app is closed: false turns it off (users.settings.bounty_emails); on otherwise */
  bountyEmails?: boolean;
  /** the one email about inviting friends: false turns it off (users.settings.friends_emails); on otherwise */
  friendsEmails?: boolean;
  /** which emails Orbit sends: all, only when a person is waiting, or none (users.settings.emails); all unless chosen */
  emails?: EmailChoice;
  /** Find people shows only those who posted in the last year (users.settings.only_active_linkedin); off by default */
  onlyActiveOnLinkedIn?: boolean;
  /**
   * "Run warm-ups for me": Orbit does the LinkedIn warm-up steps from the student's account after they approve the
   * plan (users.settings.warmup_auto); on unless turned off, and turning it off stops the warm-ups under way
   */
  warmUpAuto?: boolean;
  /** the student's own daily limits, when lower than the cap table (users.settings.daily_send_cap_gmail, _linkedin) */
  dailySendCapGmail?: number;
  dailySendCapLinkedin?: number;
  /** first messages a week: users.settings.weekly_target */
  weeklyOutreachTarget?: number;
  /**
   * the student's style card as this browser learned it (plan 29 §B2.4a), for the server's drafts and checks:
   * users.settings.style_card; null removes it
   */
  styleCard?: StyleCard | null;
  /** plan 38 §G: each group's funnel (what an interested reply gets, the follow-up's words): users.settings.reply_funnels */
  replyFunnels?: ReplyFunnel[];
}
export interface ProfileSettingsResponse {
  postalAddress: string | null;
  schedulingLink: string | null;
  timezone: string;
  school?: string | null;
  degree?: string | null;
  majors?: string[];
  graduationYear?: number | null;
  currentCity?: string | null;
  about?: OwnWords | null;
}

export interface DueItem {
  kind: 'bump' | 'went_quiet' | 'thank_you' | 'stage_timer' | 'nurture' | 'send_due';
  personId: string | null;
  chatId: string | null;
  draftId: string | null;
  reason: string;
  dueAt: string;
}
/** POST /cadence/due */
export interface DueResponse {
  items: DueItem[];
}

// ---- friends (plan 29 Part A) --------------------------------------------------------------------------------------

/** What one side of a friendship shares with the other: everyone, only people at some companies, or nothing yet. */
export type FriendShareMode = 'all' | 'companies' | 'none';

/** How well the owner knows a shared person, in a word: 1 knows, 2 knows well, 3 close (plan 29 A1). */
export type FriendCloseness = 1 | 2 | 3;

/**
 * One of a friend's shared people as the viewer may see them: name, title, company, public LinkedIn slug, school and
 * a closeness word. Never an email address, a phone number, a note, a score or anything derived from Gmail or
 * Calendar (plan 29 A2.2).
 */
export interface FriendShare {
  /** the owner's person id (the projection row); the viewer never has a row for it unless they save the person */
  personId: string;
  displayName: string;
  title: string | null;
  company: string | null;
  companyDomain: string | null;
  linkedinSlug: string | null;
  school: string | null;
  /** the person went to the owner's school */
  isAlumni: boolean;
  closeness: FriendCloseness;
  /** the person's public profile photo link, when Orbit has one */
  photoUrl?: string | null;
}

/**
 * What the server knows of a friend's network, for the one line under their name: `not_sharing` when their side shares
 * nothing with the viewer, `syncing` while an import of theirs is still running (LinkedIn's first pass, Gmail's
 * backfill), `empty` when they share but nobody is visible yet, `ready` when there are people to search.
 */
export type FriendNetworkState = 'ready' | 'syncing' | 'empty' | 'not_sharing';

/** A friend as the Friends tab lists them, with the counts the row shows. */
export interface Friend {
  friendshipId: string;
  userId: string;
  name: string;
  school: string | null;
  gradYear: number | null;
  avatarUrl: string | null;
  /** how many people the friend shares with the viewer */
  shares: number;
  /** how many of those the friend is close to (the strongest closeness word): who they can really introduce */
  close?: number;
  /** how many of those are at the viewer's target companies */
  atTargets: number;
  /** per target company, how many of the friend's people are there */
  knowsAt: { company: string; count: number }[];
  /** what the viewer shares back */
  myMode: FriendShareMode;
  myCompanyDomains: string[];
  since: string;
  /** the student's own record of them, which their name opens */
  personId?: string;
  /** their LinkedIn, which their name opens when there is no record */
  linkedinUrl?: string;
  /** where their network stands, for the status line; absent from a server that does not say */
  network?: FriendNetworkState;
}

/** An invite or request waiting on someone: sent by the viewer (out) or sent to them (in). */
export interface FriendInvite {
  id: string;
  direction: 'in' | 'out';
  /** the other side: an email when they are not on Orbit yet, a name when they are */
  email: string | null;
  name: string | null;
  /** their photo, when they are on Orbit and have one */
  avatarUrl?: string | null;
  /** the student's own record of them, which their name opens */
  personId?: string;
  /** their LinkedIn, which their name opens when there is no record */
  linkedinUrl?: string;
  status: 'pending' | 'accepted' | 'declined' | 'expired' | 'revoked';
  createdAt: string;
  /** an invite to an address: whether the email went out (false: the student still has to pass the link on) */
  emailed?: boolean;
}

/** POST /friends/invite { email? }: an email invite, or a link to copy when no email is given */
export interface FriendsInviteRequest {
  email?: string;
  /** someone in the student's People: the invite goes as a LinkedIn message, else to the address Orbit has */
  personId?: string;
}
export interface FriendsInviteResponse {
  code: string;
  link: string;
  /**
   * 'requested' when the invitee is already on Orbit (they see a request), 'sent' when the link went by email,
   * 'linkedin' when it went as a LinkedIn message from the student's own account
   */
  status: 'sent' | 'requested' | 'link' | 'linkedin';
  /** this address had an invite waiting already: it is that one, and nothing was sent a second time */
  already?: boolean;
  /** how the email went out: from the student's own Gmail, or from Orbit's address */
  via?: 'gmail' | 'orbit';
  /** an address was given and no email went: nothing here can send one (`none`), or the send failed (`failed`) */
  notSent?: 'none' | 'failed';
  invite: FriendInvite;
}
/** Someone on Orbit the student may know (plan 37 follow-up): a card on Friends with Add. Never their address. */
export interface FriendSuggestion {
  userId: string;
  name: string;
  avatarUrl: string | null;
  /** "Product Manager at Stripe", or their school and year */
  headline: string | null;
  /** how many people they have in Orbit, the size of the network a friendship would pool */
  connections: number;
  /** the student's own record of them, when they are in the student's people: the name opens it */
  personId?: string;
  /** their LinkedIn profile, when known: the name opens it when there is no record of them */
  linkedinUrl?: string;
  /** the strongest reason, in a few words ("In your contacts", "3 mutual friends", "Cornell '27") */
  reason: string;
  /** 'requested' once the student asked, 'incoming' when they asked the student */
  state: 'none' | 'requested' | 'incoming';
  /** the incoming request to accept, when there is one */
  friendshipId?: string;
}
/** Someone in the student's People who is not on Orbit yet, worth inviting. The address stays on the server. */
export interface InviteSuggestion {
  personId: string;
  name: string;
  photoUrl: string | null;
  headline: string | null;
  reason: string;
  /** how Invite reaches them: a LinkedIn message from the student's account, or their address when none is connected */
  via: 'email' | 'linkedin';
}
/** POST /friends/suggest: people on Orbit the student may know, and people worth inviting, best first */
/** Sent with `onOrbitShown` / `toInviteShown` (how many are already on screen), it answers the batch after them. */
export interface FriendsSuggestResponse {
  onOrbit: FriendSuggestion[];
  toInvite: InviteSuggestion[];
  /** there are more of each beyond this batch ("Show more") */
  moreOnOrbit?: boolean;
  moreToInvite?: boolean;
}
/** POST /friends/search { q }: someone on Orbit by name (among people with a tie to the student) or by exact email */
export interface FriendsSearchResponse {
  results: FriendSuggestion[];
}
/** POST /friends/request { userId }: a friend request to someone on Orbit */
export interface FriendsRequestResponse {
  friendshipId: string;
  name: string;
}
/** POST /friends/link { reset? }: the student's standing invite link, for a group chat; reset makes a new one */
export interface FriendsLinkResponse {
  code: string;
  link: string;
  expiresAt: string;
}

/** POST /friends/accept { code | friendshipId, mode }: accepting shares back in the chosen mode */
export interface FriendsAcceptRequest {
  code?: string;
  friendshipId?: string;
  mode: FriendShareMode;
  companyDomains?: string[];
}
export interface FriendsAcceptResponse {
  friend: Friend;
}
/** POST /friends/decline { code | friendshipId } */
export interface FriendsDeclineRequest {
  code?: string;
  friendshipId?: string;
}
/** POST /friends/end { friendshipId }: visibility ends both ways at once */
export interface FriendsEndRequest {
  friendshipId: string;
}
/** GET /friends */
export interface FriendsListResponse {
  friends: Friend[];
  pending: FriendInvite[];
}
/** POST /friends/settings { friendshipId?, mode, companyDomains }: for one friend, or for all when no id */
export interface FriendsSettingsRequest {
  friendshipId?: string;
  mode: FriendShareMode;
  companyDomains?: string[];
}
export interface FriendsSettingsResponse {
  mode: FriendShareMode;
  companyDomains: string[];
  /** how many of the viewer's people the projection now holds */
  shares: number;
}
/** POST /friends/preview { friendshipId?, limit?, cursor?, q? } */
export interface FriendPreviewRequest {
  friendshipId?: string;
  /** rows a page; 0 asks for the mode and the count alone */
  limit?: number;
  cursor?: string;
  /** a name, a company or a title: searched over everyone the friend sees, never over one page; `total` counts the matches */
  q?: string;
  /** only people whose closeness score (0 to 100, `FriendPreviewShare.score`) is in this range, both ends included */
  minScore?: number;
  maxScore?: number;
}
/** A row of the viewer's own projection, with the closeness score behind its word: the viewer's alone, no friend is sent it. */
export interface FriendPreviewShare extends FriendShare {
  score?: number;
}
/**
 * GET /friends/preview: the viewer's own projection, exactly as a friend sees it, a page at a time (the people the
 * viewer is closest to first). `total` is everyone a friend sees.
 */
export interface FriendPreviewResponse {
  mode: FriendShareMode;
  companyDomains: string[];
  shares: FriendPreviewShare[];
  total: number;
  nextCursor?: string | null;
}
/** POST /friends/shares { friendUserId, company?, q?, personId?, cursor? }: the same page, for clients that post every call */
export interface FriendSharesRequest {
  friendUserId: string;
  /** only people at this company (its name or domain) */
  company?: string;
  /** a name, a company or a title, any part of it: the search runs over everyone the friend shares */
  q?: string;
  /** one shared person, by the friend's own id for them */
  personId?: string;
  /** only people the friend knows at least this well: 2 is "knows well" and closer, 3 is "close" */
  minCloseness?: 2 | 3;
  cursor?: string;
}
/**
 * GET /friends/shares/:friendUserId?company=&q=: a friend's projection, paged, the people the friend is closest to
 * first. The student is never among them. `total` is every match.
 */
export interface FriendSharesResponse {
  friendUserId: string;
  shares: FriendShare[];
  total: number;
  nextCursor: string | null;
  /** the viewer can write to this friend on LinkedIn (a connection of theirs): an ask goes there too. First page only */
  linkedin?: boolean;
  /** with `linkedin: false`: why an ask would wait in Orbit alone */
  notOnLinkedin?: FriendAskNotSent;
}
/**
 * POST /friends/network: several people's networks searched as one, the closest first. `friendUserIds` are friends (or
 * classmates) who share with the viewer; `people` are the viewer's own people, whose connections are only what the
 * viewer's own Orbit says, so fewer and with a rougher closeness. At most 8 in all.
 */
export interface FriendNetworkRequest {
  friendUserIds?: string[];
  /** `mutualIds`: the viewer's people LinkedIn just said are connected to this one */
  people?: { personId: string; mutualIds?: string[] }[];
  /** a name, a company or a title, any part of it */
  q?: string;
  /** only people at least one of the picked knows this well: 2 knows well, 3 close */
  minCloseness?: 2 | 3;
  cursor?: string;
}
/** One of the picked who knows a person: a friend, or one of the viewer's own people. */
export interface NetworkVia {
  friendUserId?: string;
  personId?: string;
  /** the person's id with that friend, or the viewer's own record of them */
  targetId: string;
  closeness: FriendCloseness;
  /** what Orbit goes by, for one of the viewer's own people: "Worked with Sam at Stripe" */
  reason?: string;
  /** the viewer knows this person already (own people only) */
  youKnow?: boolean;
}
/** Someone the picked know: once, with everyone picked who knows them (the closest first). */
export interface NetworkPerson extends Omit<FriendShare, 'personId'> {
  via: NetworkVia[];
}
export interface FriendNetworkResponse {
  people: NetworkPerson[];
  total: number;
  nextCursor: string | null;
}
/**
 * POST /friends/find: everyone the viewer's friends and fellow group members share, searched at once by plain words.
 * The three lists are ANDed, the words inside one are ORed, and at least one list must hold a word. Each list takes at
 * most 24 words of 2 to 60 characters.
 *
 * A word matches where a word of the text starts, whatever the case: at the start of the text, or after a character
 * that is not a letter or a digit. "recruit" finds "Technical Recruiter"; "hr" finds "HR Manager" and "HRBP", never
 * "three"; "human resources" finds that phrase. Everything in it is plain text, no wildcards.
 */
export interface FriendsFindRequest {
  /** any of these at the start of a word in the shared title; empty or absent = any title */
  titles?: string[];
  /** any of these at the start of a word in the shared company name, or equal to its whole domain; empty or absent = any company */
  companies?: string[];
  /** any of these at the start of a word in the shared school; empty or absent = any school */
  schools?: string[];
  /** default 200, max 400 */
  limit?: number;
}
/** Someone a friend or classmate shares: once, with everyone the viewer can reach them through. Never the viewer, their own friends and fellow group members, nor anyone they already have. */
export interface FriendsFindPerson {
  /** the shared person's id in the first `via` owner's network */
  personId: string;
  displayName: string;
  title: string | null;
  company: string | null;
  companyDomain: string | null;
  linkedinSlug: string | null;
  school: string | null;
  isAlumni: boolean;
  photoUrl: string | null;
  /** who the caller can reach this person through: the closest first, friends before classmates, at most 10 */
  via: {
    friendUserId: string;
    /** the friend's or classmate's own name */
    name: string;
    /** "friend", or the group's short name when the caller only shares a group with them */
    label: string;
    /** the shared person's id in that owner's network (what an intro ask names) */
    targetId: string;
    closeness: 1 | 2 | 3;
  }[];
}
export interface FriendsFindResponse {
  /** the closest first, then people reachable through a friend before those only a group reaches, then by name */
  people: FriendsFindPerson[];
  /**
   * how many distinct people matched before the limit. Capped: the server reads the 4,000 closest matching rows (and as
   * many again for friends who share only some companies), so a very common word counts only the people in those
   */
  total: number;
  /** how many friends and classmates were searched */
  owners: number;
}
/**
 * POST /friends/routes { target }: the routes through friends to one of the viewer's people or to a company, and
 * nothing else. Read from the friends' projections alone: no LinkedIn lookup, no reading queued, nothing stored.
 * Each path is you, the friend, the person, shaped and scored as /paths/find shapes a friend route.
 */
export interface FriendRoutesRequest {
  target: { personId: string } | { company: string; domain?: string };
}
export interface FriendRoutesResponse {
  /** `links`: the public LinkedIn profile of a person the viewer does not have themselves, by node id */
  paths: (WarmPath & { id: string; names: Record<string, string>; links?: Record<string, string> })[];
  /** how many friends share with the viewer: zero means there is nothing to ask again until that changes */
  friends: number;
}

// ---- school groups ------------------------------------------------------------------------------------------------

/** One person in a school group, as another member sees them. */
export interface SchoolGroupMember {
  userId: string;
  name: string;
  avatarUrl: string | null;
  gradYear: number | null;
  /** how many people they share with the group */
  shares: number;
  /** already a friend of the viewer on Orbit */
  isFriend: boolean;
  /** the viewer's own record of them, which their name opens */
  personId?: string;
  /** their LinkedIn, which their name opens when there is no record */
  linkedinUrl?: string;
  /** the address they signed in to Orbit with, for the Gmail mark on their row */
  email?: string;
  /** how many people their network holds */
  network?: number;
}

/** A school group as the Friends tab shows it to one student. */
export interface SchoolGroup {
  slug: SchoolGroupSlug;
  /** "UC Berkeley" */
  name: string;
  /** "Berkeley" */
  short: string;
  joined: boolean;
  /** how the student proved they are at the school, once they joined ('open': a group anyone may join; 'linkedin': an older join, no longer offered) */
  verifiedBy?: 'email' | 'linkedin' | 'open';
  /** how many students are in it, the viewer included once they joined */
  members: number;
  /** how many people the other members share: what joining lets the student search */
  people: number;
  /** how many different people the members know between them, the viewer's own included once they joined */
  connections: number;
  /** a few members for the card; empty for a school that is not the viewer's */
  faces: { userId: string; name: string; avatarUrl: string | null }[];
  /**
   * What Join can rest on: a school address already on the account, or not yet. 'open': nothing to prove, the group
   * is open to anyone.
   */
  proof: 'email' | 'none' | 'open';
  /** the school on the student's profile is this one (always, for an open group) */
  yours: boolean;
  /** open to anyone on Orbit, with no school check */
  open?: boolean;
}
/** How the student stands in their groups: reputation, and how far the groups reach. */
export interface GroupStanding {
  /** reputation, starting at 1000 */
  elo: number;
  level: 'Member' | 'Regular' | 'Trusted' | 'Insider' | 'Pillar';
  /** people the other members of the student's groups share: who joining puts within reach */
  reach: number;
  /** bounties the student helped with */
  helped: number;
}
/** GET|POST /friends/groups */
export interface SchoolGroupsResponse {
  groups: SchoolGroup[];
  standing: GroupStanding;
}
/** POST /friends/groups/join { slug } and POST /friends/groups/leave { slug } */
export interface SchoolGroupRequest {
  slug: SchoolGroupSlug;
}
export interface SchoolGroupResponse {
  group: SchoolGroup;
}
/** POST /friends/groups/members { slug }: the members, for a member */
export interface SchoolGroupMembersResponse {
  slug: SchoolGroupSlug;
  members: SchoolGroupMember[];
  /** the student's own row, shown first */
  self?: SchoolGroupMember;
  total: number;
}

// ---- the community inside a group: forums, bounties, reputation -------------------------------------------------------

/** A member as the forum and the bounties show them. */
export interface CommunityMember {
  userId: string;
  name: string;
  avatarUrl: string | null;
  elo: number;
  level: GroupStanding['level'];
}

export interface ForumTrackSummary {
  track: string;
  threads: number;
  posts: number;
}
export interface ForumThread {
  id: string;
  track: string;
  company: string;
  title: string;
  /** live posts, the first one included */
  posts: number;
  lastPostAt: string;
  createdAt: string;
  startedBy: string;
  /** net votes over all its posts: what Top sorts by and Hot weighs */
  score: number;
  /** the start of the first post, for the list */
  snippet: string;
  /** the faces of up to three members who wrote in it, newest first */
  faces: { name: string; avatarUrl: string | null }[];
  /** who started it, with their face, for the channel */
  author?: { name: string; avatarUrl: string | null };
}
export interface ForumPost {
  id: string;
  author: CommunityMember;
  body: string;
  createdAt: string;
  /** the post it answers, when it answers one (one level deep) */
  parentId: string | null;
  editedAt: string | null;
  /** up and down votes, and up minus down */
  up: number;
  down: number;
  score: number;
  /** the viewer's vote: 1, -1 or 0 */
  myVote: -1 | 0 | 1;
  /** deleted by its author but kept because others answered it: no body, no author */
  deleted: boolean;
  /** hidden after reports; its author still sees it */
  hidden: boolean;
  /** the viewer reported it */
  reported: boolean;
  /** members who marked it helpful (the same as up) */
  helpful: number;
  /** the viewer wrote it */
  mine: boolean;
  /** the viewer marked it helpful (myVote is 1) */
  voted: boolean;
}
/** POST /friends/groups/forum { slug, track?, sort? }: the tracks with their counts, a track's threads when one is named,
 * and the hottest threads across the group when none is */
export interface ForumResponse {
  slug: SchoolGroupSlug;
  tracks: ForumTrackSummary[];
  threads: ForumThread[];
  hot: ForumThread[];
}
/** POST /friends/groups/forum/posts { slug, threadId } */
export interface ForumThreadResponse {
  thread: ForumThread;
  posts: ForumPost[];
}
/** POST /friends/groups/forum/thread { slug, track, company, body }: starts a company's thread, or adds to it */
export interface ForumStartResponse {
  thread: ForumThread;
  post: ForumPost;
}
/**
 * POST /friends/groups/forum/post { slug, threadId, body, parentId? }, /forum/vote { slug, postId, value?: 1 | -1 | 0 }
 * (no value toggles helpful), /forum/edit { slug, postId, body }, /forum/delete { slug, postId } and
 * /forum/report { slug, postId, reason? }
 */
export interface ForumPostResponse {
  post: ForumPost;
  standing: GroupStanding;
  /** a delete took the thread's last post: the thread is closed */
  threadGone?: boolean;
}

/** `claimed` is what a browser from before claims is told when the asker chose a helper; it means open */
export type BountyStatus = 'open' | 'claimed' | 'done' | 'cancelled' | 'expired';
/**
 * One member's offer to help with a bounty (plan 52): `withdrawn` by the helper, `passed` by the asker, `helped` once
 * the asker thanked them or their forward went, `closed` when the bounty ended around it.
 */
export type BountyClaimStatus = 'active' | 'withdrawn' | 'passed' | 'helped' | 'closed';
/** Why a claim is `closed`. */
export type BountyClosedReason = 'resolved' | 'cancelled' | 'expired' | 'left' | 'blocked' | 'reported';
/** A claim as the asker sees it. */
export interface BountyClaim {
  id: string;
  helper: CommunityMember;
  status: BountyClaimStatus;
  /** what they offered with; empty when they wrote nothing */
  note: string;
  createdAt: string;
  /** the newest words in the chat, cut to 140 characters, and when */
  lastText?: string;
  lastAt?: string;
  /** messages the asker has not read */
  unread: number;
  /** already a friend of the asker on Orbit */
  isFriend: boolean;
}
export interface BountyOffer {
  member: CommunityMember;
  note: string;
  mine: boolean;
}
export interface Bounty {
  id: string;
  /** "an intro to someone at Sequoia" */
  ask: string;
  company?: string;
  /** who is asking and why, in their words */
  bio?: string;
  /** play dollars, 1 to 50: how much it matters to the one asking. Nothing is held or paid */
  reward: number;
  status: BountyStatus;
  author: CommunityMember;
  mine: boolean;
  createdAt: string;
  expiresAt: string;
  /** who said they can help; the names only for the one who asked, a count for the rest */
  offers: BountyOffer[];
  offerCount: number;
  /** the viewer already offered */
  offered: boolean;
  /** the one chosen to help */
  helper?: CommunityMember;
  // plan 52: absent from a server older than claims
  /** how urgent the asker says it is, 1 to 5 (`BOUNTY_URGENCY`) */
  urgency?: number;
  /** members helping now (active claims) */
  claimCount?: number;
  /** the viewer's own claim, in whatever state it is */
  myClaim?: { id: string; status: BountyClaimStatus };
  /** for the asker only: every claim ever made, ended ones too (any at all locks the ask and the company) */
  claims?: BountyClaim[];
  /** once done, for everyone: who the asker thanked */
  helpers?: CommunityMember[];
  /** for the asker: it ended recently enough to open again */
  canReopen?: boolean;
  /** for the asker, while open: how many times it can still be kept open longer */
  extendsLeft?: number;
  /** for the asker: hidden from the group after reports */
  hidden?: boolean;
  /** the group it was asked in, for a list across groups */
  groupSlug?: SchoolGroupSlug;
}
/** POST /friends/groups/bounties { slug } */
export interface BountiesResponse {
  slug: SchoolGroupSlug;
  bounties: Bounty[];
  standing: GroupStanding;
}
/**
 * POST /friends/groups/bounty (new), and /bio, /edit, /offer, /claim, /withdraw, /pick, /pass, /done, /resolve,
 * /reopen, /extend, /cancel and /report under it
 */
export interface BountyResponse {
  bounty: Bounty;
  standing: GroupStanding;
}
/** POST /friends/groups/bounty: `urgency` is 1 to 5, BOUNTY_URGENCY_DEFAULT when absent */
export interface BountyNewRequest extends SchoolGroupRequest {
  ask: string;
  company?: string;
  bio?: string;
  reward: number;
  urgency?: number;
}
/** POST /friends/groups/bounty/withdraw, /reopen, /extend, /done and /cancel */
export interface BountyIdRequest extends SchoolGroupRequest {
  id: string;
}
/**
 * POST /friends/groups/bounty/edit: only the fields sent change. An empty bio or company clears it. The ask and the
 * company are refused (`has_claims`) once anyone offered.
 */
export interface BountyEditRequest extends BountyIdRequest {
  bio?: string;
  urgency?: number;
  reward?: number;
  ask?: string;
  company?: string;
}
/** POST /friends/groups/bounty/claim, and /offer, its older name: "I can help". The note opens the chat */
export interface BountyClaimRequest extends BountyIdRequest {
  note?: string;
}
/** POST /friends/groups/bounty/pass: the asker goes another way; `undo` brings the helper back */
export interface BountyPassRequest extends BountyIdRequest {
  helperUserId: string;
  undo?: boolean;
}
/** POST /friends/groups/bounty/resolve: found. `helped` is the user ids of who helped, none or several */
export interface BountyResolveRequest extends BountyIdRequest {
  helped: string[];
  /** posted in the chat of each one who helped */
  thanks?: string;
}
/** POST /friends/groups/bounty/report: the bounty itself, or with `claimId` the reporter's own chat about it */
export interface BountyReportRequest extends BountyIdRequest {
  claimId?: string;
  reason?: string;
}
/** POST /friends/bounties/mine {}: across every group the student is in; open ones, and 30 days of ended ones */
export interface BountiesMineResponse {
  asked: Bounty[];
  helping: Bounty[];
  standing: GroupStanding;
}

/** `note` is the offer that opened the chat, `thanks` the asker's at the end, `system` a line nobody wrote */
export type BountyMessageKind = 'note' | 'text' | 'thanks' | 'system';
export interface BountyMessage {
  id: string;
  kind: BountyMessageKind;
  body: string;
  /** who wrote it; null for a system line */
  userId: string | null;
  /** the viewer wrote it */
  mine: boolean;
  createdAt: string;
  /** on the viewer's own: the id their browser sent it under */
  clientId?: string;
  /** on a system line that leads somewhere: an intro ask between the two, which the thread links to */
  askId?: string;
}
/** Why a chat can only be read. `former_member`: one of the two is no longer in the group, though the claim stands */
export type BountyChatWhy = 'withdrawn' | 'passed' | BountyClosedReason | 'former_member';
/**
 * POST /friends/bounties/chat: the newest messages, or the ones next to a message the browser holds (`before` and
 * `after` are message ids, one or the other). Anyone but its two people gets 404.
 */
export interface BountyChatRequest {
  claimId: string;
  before?: string;
  after?: string;
}
export interface BountyChatResponse {
  /** the viewer's own line for this chat, as the pull sends it, with unset fields left out */
  chat: BountyChat;
  bounty: Bounty;
  /** oldest first, at most 50 */
  messages: BountyMessage[];
  /** there are more in the direction asked: newer with `after`, older otherwise */
  more: boolean;
  canWrite: boolean;
  /** set when `canWrite` is false */
  why?: BountyChatWhy;
  other: {
    member: CommunityMember;
    isFriend: boolean;
    /** the viewer already asked to be friends */
    requested: boolean;
    /** how many people they share with the group, for an intro ask */
    shares: number;
  };
}
/** POST /friends/bounties/chat/send: `clientId` is a uuid, and sending the same one again returns the stored message */
export interface BountyChatSendRequest {
  claimId: string;
  body: string;
  clientId: string;
}
export interface BountyChatSendResponse {
  message: BountyMessage;
}
/** POST /friends/bounties/chat/read: answers { ok } */
export interface BountyChatReadRequest {
  claimId: string;
}
/** POST /friends/block and /friends/unblock: answers { ok }. Only the one who blocked can unblock */
export interface FriendBlockRequest {
  userId: string;
}
/** The error codes the bounty and chat routes refuse with, beside `bad_request` (400). */
export type BountyErrorCode =
  /** 403: the viewer is not in the group; or it is for the asker alone */
  | 'not_a_member'
  | 'not_yours'
  /** 404: no such bounty here, or a chat that is not the viewer's */
  | 'not_found'
  /** 429: over a day's claims or messages */
  | 'rate_limited'
  // the rest are 409
  | 'own_bounty'
  /** also what a blocked member is told, with 403 */
  | 'not_open'
  /** the asker passed on this helper, who cannot offer again */
  | 'passed'
  /** BOUNTY_CLAIMS_MAX are helping */
  | 'full'
  /** the ask and the company are locked: someone offered on this wording */
  | 'has_claims'
  /** they hold no claim on this bounty */
  | 'no_offer'
  /** done, with nobody chosen */
  | 'not_claimed'
  /** past the days to reopen */
  | 'too_late'
  /** BOUNTIES_OPEN_MAX are open already */
  | 'too_many'
  /** kept open BOUNTY_EXTENDS_MAX times already */
  | 'no_more'
  /** cancel: already closed. A message: the chat is read-only, and the error's message says why */
  | 'closed';

/** An intro asked of a friend (plan 29 A4): the friend forwards or declines; the target is never written to directly. */
export interface FriendIntroAsk {
  id: string;
  /** the friendship the ask runs through; empty when it was asked of a classmate in a school group */
  friendshipId: string;
  /** the school group the two share, when the ask runs through one: "Berkeley" */
  group?: string;
  askerUserId: string;
  askerName: string;
  friendUserId: string;
  friendName: string;
  /** the friend's person id (their projection row) */
  targetPersonId: string;
  targetName: string;
  targetCompany: string | null;
  /** their photo, as the friend's shared card shows it */
  targetPhotoUrl?: string | null;
  /** the asker's own row for the same human, when they have one */
  askerPersonId: string | null;
  /** the forwardable blurb, in the asker's words */
  note: string;
  status: 'asked' | 'forwarded' | 'declined' | 'expired';
  createdAt: string;
  answeredAt: string | null;
  /** the friend's forward draft, once they answered */
  forwardedDraftId: string | null;
  /**
   * Where the ask went beyond Orbit: the asker's own LinkedIn message to the friend. Absent: it waits in Orbit alone,
   * and the friend sees it only when they open the app.
   */
  sent?: { channel: 'linkedin'; at: string };
  /** with `forwarded`: false while the friend's forward is a draft they have not sent yet */
  forwardSent?: boolean;
}
/** Why an ask did not go to the friend on LinkedIn; it waits for them in Orbit all the same. */
export type FriendAskNotSent =
  | 'linkedin_not_connected'
  | 'not_a_connection'
  | 'do_not_contact'
  | 'linkedin_failed'
  /** LinkedIn never answered: it may have gone, so the student looks at the chat before pressing again */
  | 'linkedin_unconfirmed';
/**
 * POST /friends/asks { friendUserId, targetPersonId, note, linkedin? }. With `linkedin` the ask also goes to the
 * friend as the asker's own LinkedIn message, when the two are connected there: the press that asks is the press that
 * sends. POST /friends/asks/send { id } sends one that waits in Orbit alone.
 */
export interface FriendAskRequest {
  friendUserId: string;
  targetPersonId: string;
  note: string;
  linkedin?: boolean;
}
export interface FriendAskResponse {
  ask: FriendIntroAsk;
  /** asked with `linkedin`, and it did not go there */
  notSent?: FriendAskNotSent;
}
/** GET /friends/asks: the asks the viewer made and the asks friends made of them */
export interface FriendAsksResponse {
  asked: FriendIntroAsk[];
  received: FriendIntroAsk[];
}
/** POST /friends/asks/:id/respond { action, body? }: forward makes the forward draft on the friend's side */
export interface FriendAskRespondRequest {
  action: 'forward' | 'decline';
  body?: string;
}
/** POST /friends/asks/respond { id, action, body? }: the same answer, with the ask's id in the body */
export interface FriendAskRespondByIdRequest extends FriendAskRespondRequest {
  id: string;
}
export interface FriendAskRespondResponse {
  ask: FriendIntroAsk;
  /** the forward draft, approved like any draft; null on a decline */
  draft: ServerDraft | null;
}

// ---- replies and voice (plan 29 Part B) ------------------------------------------------------------------------------

/**
 * POST /replies/answer { draftId | messageId, answer }: the student's one line answers the question a reply asked
 * (the Needs you card's message, or a draft that still asks for it) and the reply drafts itself around the answer.
 */
export interface ReplyAnswerRequest {
  draftId?: string;
  messageId?: string;
  answer: string;
}
export interface ReplyAnswerResponse {
  draft: ServerDraft;
}

/** One thing Orbit learned from the student's edits (plan 29 B2.4), kept or forgotten in Settings → Voice. */
export type WritingTone = 'casual' | 'neutral' | 'formal';
export type WritingLength = 'shorter' | 'longer';
/** Where a note holds. Everything named has to match. */
export interface NoteScope {
  channel?: string;
  /** core relationship/brief.ts Stage */
  stage?: string;
  personId?: string;
  /** their first name, to say who it is about */
  name?: string;
}
export interface VoiceNote {
  id: string;
  /** one line in the student's words: "You cut 'Thanks either way' every time" */
  text: string;
  /** the draft_edits rows behind it */
  evidence: string[];
  /** the phrase the note says the student never uses, exactly as Orbit wrote it; drafting avoids it */
  avoid?: string | null;
  /** where it holds: one channel, people at one stage, or one person; missing: everywhere */
  scope?: NoteScope | null;
  /** how the student wants to sound there: their own press, or what they keep asking for */
  tone?: WritingTone | null;
  length?: WritingLength | null;
  createdAt: string;
  keptAt: string | null;
  /** a forgotten note is never re-learned */
  forgottenAt: string | null;
}
/** GET /voice */
export interface VoiceResponse {
  card: StyleCard | null;
  /** the card as sentences: "You greet with Hi, sign off Thanks, write short, use contractions" */
  cardProse: string[];
  notes: VoiceNote[];
  /** 0 to 3, how much recent drafts sounded like the student; null before the first judge run */
  soundsLikeYou: number | null;
  relearnedAt: string | null;
}
/** POST /voice/notes { id, action } */
export interface VoiceNoteRequest {
  id: string;
  action: 'keep' | 'forget';
}
export interface VoiceNoteResponse {
  note: VoiceNote;
}
/** POST /voice/tone { personId, tone?, length? }: how the student writes to one person; tone null goes back to what Orbit reads */
export interface VoiceToneRequest {
  personId: string;
  tone?: WritingTone | null;
  length?: WritingLength;
}
export interface VoiceToneResponse {
  notes: VoiceNote[];
}
/** POST /voice/relearn: rebuilds the card from sent mail; the job runs in the background */
export interface VoiceRelearnResponse {
  queued: boolean;
}

// ---- chat answer ratings ----------------------------------------------------------------------------------------

/**
 * What a rated chat answer was about, kept with the rating so answers can be improved: the student's message, the
 * answer's words as shown, the tools it called with the kind of card each showed, the model and the system prompt's
 * version. Only what the student saw in that answer; no other message, no secret.
 */
export interface ChatFeedbackContext {
  question?: string;
  answer?: string;
  tools?: { name: string; kind?: string }[];
  model?: string;
  promptVersion?: number;
  /** when the answer was given */
  turnAt?: string;
  /** a temporary chat: the rating is kept without the words */
  temporary?: boolean;
}

/** POST /chat/feedback: a thumbs up (1) or down (-1) on one answer, with an optional line; 0 takes it back. */
export interface ChatFeedbackRequest {
  conversationId: string;
  turnId: string;
  rating: -1 | 0 | 1;
  comment?: string | null;
  context?: ChatFeedbackContext;
}
export interface ChatFeedbackResponse {
  saved: boolean;
  rating: -1 | 0 | 1;
}

/** What a student tells Orbit about the app with "/fb": the longest note, the page it names, and the owner's list. */
export const FEEDBACK_LIMITS = {
  text: 2000,
  page: 200,
  rows: 500,
  /** screenshots on one note, how big each may be, and how many one student may send in a day */
  shots: 4,
  shotBytes: 1_000_000,
  shotsADay: 40,
} as const;
export type FeedbackShotType = 'image/jpeg' | 'image/png' | 'image/webp';
/** A picture sent with a note: its bytes in base64. */
export interface FeedbackShot {
  type: FeedbackShotType;
  data: string;
  w: number;
  h: number;
}
/** POST /feedback: `id` is made by the browser, so a note sent twice is kept once. */
export interface AppFeedbackRequest {
  id: string;
  text: string;
  page?: string;
  at?: string;
  shots?: FeedbackShot[];
}
export interface AppFeedbackResponse {
  saved: boolean;
  /** how many of its screenshots were kept */
  shots?: number;
}
/** GET /admin/feedback, the owner's alone: who said what, when and where, newest first. */
export interface AppFeedbackRow {
  id: string;
  text: string;
  page?: string;
  at: string;
  name: string;
  email?: string;
  /** its screenshots, each read by itself with POST /admin/feedback/shot {id} */
  shots?: { id: string; w: number; h: number }[];
  /** when the owner ticked it off; open without it */
  doneAt?: string;
}
export interface AppFeedbackList {
  rows: AppFeedbackRow[];
}

/** One UTC day on the owner's dashboard. */
export interface AdminDay {
  day: string;
  usd: number;
  /** students who changed or asked something */
  active: number;
  signups: number;
  sent: number;
  replied: number;
  asked: number;
  feedback: number;
}
/** A student on the owner's dashboard; the counts and dollars are for the period asked for. */
export interface AdminStudent {
  id: string;
  name: string;
  email: string;
  joined: string;
  seen: string | null;
  usd: number;
  sent: number;
  asked: number;
  linkedin: boolean;
  google: boolean;
  paying: boolean;
}
/** POST /admin/overview {days, others?}, the owner's alone. No message, chat or note is in it. */
export interface AdminOverview {
  days: number;
  /** the first day of the period */
  from: string;
  /** the period before, then the period: twice `days`, oldest first, today last */
  daily: AdminDay[];
  /** different students over the whole period, and over the one before */
  active: { now: number; before: number };
  /** the period's dollars by day and task */
  spend: { day: string; provider: string; operation: string; usd: number; calls: number }[];
  /** dollars since the 1st */
  monthUsd: number;
  /** what paying members bring in over a month */
  monthlyCents: number;
  /** everyone so far, not only the period */
  funnel: { signedUp: number; connected: number; sent: number; replied: number; paying: number };
  students: AdminStudent[];
  openFeedback: number;
  /** the last 24 hours of background jobs */
  jobs: { runs: number; failing: { kind: string; errors: number; last: string }[] };
  /** accounts that stopped working until the student connects them again */
  reconnect: { name: string; email: string; provider: string }[];
}

/** The longest each part of a rating may be: the route refuses more, the browser cuts to it before sending. */
export const CHAT_FEEDBACK_LIMITS = {
  id: 200,
  comment: 500,
  question: 4000,
  answer: 8000,
  tools: 40,
  toolName: 80,
  model: 100,
} as const;

/** Every route path, for both sides' tables and tests. */
export const API_ROUTES = [
  '/auth/session',
  '/auth/refresh',
  '/auth/logout',
  '/auth/me',
  '/sync/status',
  '/sync/pull',
  '/sync/push',
  '/account/export',
  '/account/delete',
  '/google/sync',
  '/google/connect/start',
  '/google/connect/finish',
  '/linkedin/connect/start',
  '/linkedin/status',
  '/linkedin/sync',
  '/goals/list',
  '/goals/upsert',
  '/goals/archive',
  '/goals/infer',
  '/scores/explain',
  '/scores/label',
  '/research/person',
  '/research/get',
  '/research/choose',
  '/source/search',
  '/source/add',
  '/source/connect',
  '/actions/result',
  '/paths/find',
  '/paths/close-to',
  '/intros/ask',
  '/drafts/compose',
  '/drafts/words',
  '/drafts/approve',
  '/drafts/cancel',
  '/drafts/discard',
  '/replies/list',
  '/replies/draft',
  '/calendar/slots',
  '/calendar/book',
  '/calendar/invite',
  '/memory/search',
  '/memory/add',
  '/memory/list',
  '/memory/forget',
  '/memory/extract',
  '/settings/pause',
  '/settings/profile',
  '/cadence/due',
  // plan 29 Part A: friends
  '/friends/invite',
  '/friends/accept',
  '/friends/decline',
  '/friends/end',
  '/friends',
  '/friends/settings',
  '/friends/preview',
  '/friends/shares/:friendUserId',
  '/friends/shares',
  '/friends/network',
  '/friends/find',
  '/friends/asks',
  '/friends/asks/:id/respond',
  '/friends/asks/respond',
  // plan 37 follow-up: finding friends
  '/friends/suggest',
  '/friends/search',
  '/friends/request',
  '/friends/link',
  // school groups
  '/friends/groups',
  '/friends/groups/join',
  '/friends/groups/leave',
  '/friends/groups/members',
  '/friends/groups/forum',
  '/friends/groups/forum/posts',
  '/friends/groups/forum/thread',
  '/friends/groups/forum/post',
  '/friends/groups/forum/vote',
  '/friends/groups/forum/edit',
  '/friends/groups/forum/delete',
  '/friends/groups/forum/report',
  '/friends/groups/bounties',
  '/friends/groups/bounty',
  '/friends/groups/bounty/bio',
  '/friends/groups/bounty/offer',
  '/friends/groups/bounty/pick',
  '/friends/groups/bounty/done',
  '/friends/groups/bounty/cancel',
  '/friends/groups/bounty/edit',
  '/friends/groups/bounty/claim',
  '/friends/groups/bounty/withdraw',
  '/friends/groups/bounty/pass',
  '/friends/groups/bounty/resolve',
  '/friends/groups/bounty/reopen',
  '/friends/groups/bounty/extend',
  '/friends/groups/bounty/report',
  // plan 52: a student's bounties across groups, and the private chat of each claim
  '/friends/bounties/mine',
  '/friends/bounties/chat',
  '/friends/bounties/chat/send',
  '/friends/bounties/chat/read',
  '/friends/block',
  '/friends/unblock',
  // plan 29 Part B: replies and voice
  '/replies/answer',
  '/voice',
  '/voice/notes',
  '/voice/tone',
  '/voice/relearn',
  // the thumbs under a chat answer
  '/chat/feedback',
  // "/fb" typed to Orbi or in the chat
  '/feedback',
  // plan 32: network search
  '/companies/facts',
  '/search/facets',
  '/search/lookup',
  '/search/labels',
  '/search/profiles',
  '/search/read',
] as const;
export type ApiRoute = (typeof API_ROUTES)[number];

// ---- network search (plan 32 §6) ----------------------------------------------------------------------------------

/** A company fact as the server sends it (core search CompanyFact). */
export interface CompanyFactWire {
  key: string;
  name: string;
  formerNames?: string[];
  website?: string;
  ycBatch?: string;
  ycStatus?: 'Active' | 'Inactive' | 'Acquired' | 'Public';
  ycStage?: 'Early' | 'Growth';
  teamSize?: number;
  industries?: string[];
  oneLiner?: string;
  ambiguousName?: boolean;
  source: 'yc' | 'bigpicture' | 'curated' | 'linkedin';
  asOf?: string;
  /** from the company's LinkedIn page (plan 33): its id, founding year, headcount growth over 12 months in percent */
  linkedinId?: string;
  linkedinHandle?: string;
  foundedYear?: number;
  growth12m?: number;
  /** a stage the company's own About states ("Series B"), with the words it rests on */
  stage?: 'pre_seed' | 'seed' | 'series_a' | 'series_b_plus' | 'growth' | 'public' | 'acquired' | 'inactive';
  stageEvidence?: string;
  kind?:
    | 'big_tech'
    | 'startup'
    | 'bank'
    | 'vc_firm'
    | 'consulting'
    | 'pe'
    | 'hedge_fund'
    | 'university'
    | 'nonprofit'
    | 'government'
    | 'student_org';
  /** the company's LinkedIn About, cut short */
  about?: string;
  /** the founders YC's company page lists, with the title each gives (a YC company only) */
  founders?: CompanyFounderWire[];
}

export interface CompanyFounderWire {
  name: string;
  title?: string;
  /** false when YC marks them as no longer at the company */
  active?: boolean;
}

export interface CompanyFactsResponse {
  facts: CompanyFactWire[];
  /** pass back as `since` for the facts changed after this answer */
  at: string;
}

export type FacetKind = 'place' | 'school' | 'company' | 'past_company';

export interface FacetWire {
  personId: string;
  kind: FacetKind;
  value: string;
  positive: boolean;
  source: 'census' | 'facet_search' | 'profile' | 'user';
  at: string;
}

export interface SearchFacetsResponse {
  facets: FacetWire[];
  at: string;
  /** the answer was cut at its limit: ask again with `since: at` */
  more: boolean;
  census: { seen: number; matched: number; doneAt: string | null; running: boolean } | null;
  /** complete lookups of the last 30 days: a connection with a LinkedIn id not listed for one lacks that facet */
  scans?: FacetScanWire[];
}

export interface FacetScanWire {
  kind: 'place' | 'school' | 'company';
  value: string;
  at: string;
}

export interface SearchLookupRequest {
  kind: 'place' | 'school' | 'company';
  value: string;
}

export interface SearchLookupResponse {
  ok: boolean;
  kind: 'place' | 'school' | 'company';
  value: string;
  personIds: string[];
  complete: boolean;
  cached?: boolean;
  reason?: string;
}

export interface SearchFacetsWrite {
  facets: { personId: string; kind: FacetKind; value: string; positive: boolean }[];
}

/** One job on a person's LinkedIn profile (plan 33). */
export interface ProfileExperienceWire {
  title?: string;
  company?: string;
  /** LinkedIn's company id, which names the company's page exactly */
  companyId?: string;
  current: boolean;
  /** ISO dates (YYYY-MM or YYYY-MM-DD) when LinkedIn gives them */
  start?: string;
  end?: string;
  /** what the person wrote under the job, cut short */
  description?: string;
}

/** A fact the reading step took from a person's own words; `quote` is copied from their profile. */
export interface ReadFactWire<T> {
  value: T;
  quote: string;
  /** the company it is about, as the person named it */
  company?: string;
}

export type ReadingSignal =
  | 'hiring'
  | 'raising'
  | 'angel_investing'
  | 'stealth'
  | 'open_to_work'
  | 'advising';

/** What the reading step understood from a person's About and job descriptions. */
export interface ProfileReadingWire {
  stage?: ReadFactWire<NonNullable<CompanyFactWire['stage']>>;
  teamSize?: ReadFactWire<number>;
  /** what they work on, a few words each ("AI agents for insurance") */
  focus?: ReadFactWire<string>[];
  signals?: ReadFactWire<ReadingSignal>[];
}

/** One school on a LinkedIn profile, as LinkedIn lists it: the major ("field of study") is what a search by major reads. */
export interface ProfileEducationWire {
  school: string;
  degree?: string;
  field?: string;
  /** ISO dates (YYYY-MM or YYYY-MM-DD) when LinkedIn gives them */
  start?: string;
  end?: string;
}

/** A person's LinkedIn profile as Orbit read it: their About, their jobs, and what the reading made of them. */
export interface ProfileReadWire {
  personId: string;
  about?: string;
  experience: ProfileExperienceWire[];
  /** their schools, with degree and major (read since plan "search by major"; older reads have none) */
  education?: ProfileEducationWire[];
  reading?: ProfileReadingWire;
  at: string;
}

export interface SearchProfilesResponse {
  profiles: ProfileReadWire[];
  at: string;
  more: boolean;
  /** how far the background reading has got: people read, and companies whose pages are known */
  progress: { read: number; readable: number; companies: number } | null;
}

export interface SearchReadRequest {
  personIds: string[];
}

export interface SearchReadResponse {
  ok: boolean;
  /** people whose profiles were read now (or were fresh already) */
  read: string[];
  reason?: string;
}

export interface SearchLabelRequest {
  personId: string;
  askHash: string;
  ask: string;
  verdict: 'yes' | 'no';
}

// ---- plan 43: optional sources ---------------------------------------------------------------------------------

/** One optional source's state for the student (GET /sources, and the pulled `source_states` rows). */
export interface SourceStateView {
  source: 'instagram' | 'x' | 'imessage';
  state: 'not_connected' | 'on' | 'off' | 'removed';
  /** when it last went off (ISO) */
  offSince?: string;
  /** the student lets Orbit friends find paths through who they follow (never for X) */
  shareFollows: boolean;
  updatedAt: string;
}

/** GET /sources */
export interface SourcesResponse {
  offered: ('instagram' | 'x' | 'imessage')[];
  states: Partial<
    Record<
      'instagram' | 'x' | 'imessage',
      { state: SourceStateView['state']; offSince?: string; shareFollows: boolean }
    >
  >;
}

/** PUT /sources/:source */
export interface SourcePutRequest {
  state: 'on' | 'off' | 'removed';
  shareFollows?: boolean;
}

/** An Instagram or X account attached to one of the student's people (pulled `social_links`). */
export interface SocialLinkView {
  id: string;
  platform: 'instagram' | 'x';
  accountId: string;
  personId: string;
  via: 'proof' | 'score' | 'student';
  proof?: 'own_links' | 'links_back' | 'contact' | 'address_book';
  score?: number;
  /** the handle, without the @, when Orbit holds the account's profile */
  username?: string;
  /** they follow the student (a message lands in their inbox, not their requests); null when Orbit does not know */
  followsYou?: boolean | null;
  /** X only: they accept messages from the student, from the last profile read; null when Orbit does not know */
  acceptsDms?: boolean | null;
  createdAt: string;
  updatedAt: string;
}

/** "Is this the same person" (pulled `social_match_asks`). */
export interface SocialMatchAskView {
  id: string;
  platform: 'instagram' | 'x';
  accountId: string;
  personId: string;
  score: number;
  signals: Record<string, unknown>;
  status: 'open' | 'yes' | 'no' | 'stale';
  decidedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** One "who could introduce me" lookup, as the browser sees it: its status and its result (pulled `social_lookups`). */
export interface SocialLookupView {
  id: string;
  platform: 'instagram' | 'x';
  targetPersonId: string;
  status: 'queued' | 'running' | 'waiting' | 'done' | 'failed';
  result?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/**
 * Texts with one person on one local day, never the words (pulled `text_days`, plan 43 §6), in the browser's own
 * field names (its `textDays` rows). A deleted day comes back in `deleted.text_days` as `personId:day`.
 */
export interface TextDayView {
  personId: string;
  /** YYYY-MM-DD, the student's local day */
  day: string;
  inCount: number;
  outCount: number;
  /** everyone in the smallest chat that day, the student included */
  groupSize: number;
  /** something was written that day (not only reactions); never the words themselves */
  words: boolean;
  updatedAt: string;
}

/** POST /texts/days: what a signed-in student's browser sends after reading their Messages file. */
export interface TextDaysRequest {
  days: {
    personId?: string;
    ref?: string;
    day: string;
    in: number;
    out: number;
    group: number;
    words: boolean;
  }[];
  people?: { ref: string; name: string; phones: string[] }[];
}

export interface TextDaysResponse {
  ok: true;
  /** rows written */
  days: number;
  /** each `ref` sent, as the server's person id */
  people: Record<string, string>;
  /** people made for texts alone */
  created: number;
}

/** POST /outreach/split: sorts the people of a mass outreach batch into groups by the student's own words. */
export interface OutreachSplitRequest {
  /** `message`: the whole /email or /linkedin message, which may name groups and what each gets; `split`: how to split everyone; `group`: one new group, who belongs in it */
  use: 'message' | 'split' | 'group';
  /** the student's words, at most 600 characters */
  words: string;
  /** at most 60 */
  people: OutreachSplitPerson[];
}
export interface OutreachSplitPerson {
  id: string;
  name: string;
  title?: string;
  company?: string;
  school?: string;
  headline?: string;
  /** past jobs, the company's industry and other facts known about them, at most 400 characters */
  more?: string;
  connected?: boolean;
}
export interface OutreachSplitResponse {
  /** none when the words name no groups; `say` only when the student said what that group gets */
  groups: { name: string; say?: string; personIds: string[] }[];
  /** people the facts could not place; they are in no group above */
  unsure: string[];
}
