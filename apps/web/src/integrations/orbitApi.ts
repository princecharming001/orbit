/**
 * Account mode's client for orbit-api (plan 16 §11.3, §12.3): a typed call per route over the contract in
 * `@orbit/core` (server/api.ts), the Orbit session, and Google sign-in from the app's side.
 *
 * Account mode is on only when the build sets `VITE_ORBIT_API`. Without it, `isAccountMode()` is false and nothing in
 * this file runs: local mode, the demo and every existing test behave as before.
 *
 * End-to-end tests turn account mode on without a second build: a browser under automation (navigator.webdriver) that
 * sets `window.__ORBIT_API__` before the app loads uses that base instead, and the test answers every request with
 * `page.route` (see e2e/account.spec.ts). A normal browser never has navigator.webdriver, so the switch cannot be used
 * to point a person's app at another server.
 *
 * Sessions: the access token (1 hour) stays in memory; the refresh token sits in the `orbit-local` IndexedDB (the
 * prefs database, never part of the data export). A call refreshes 5 minutes before expiry and retries once after a
 * 401. Refresh tokens rotate on every use, so tabs refresh one at a time (a Web Lock where there is one) and tell
 * each other the new pair on a BroadcastChannel.
 */

import type {
  ActionResultRequest,
  ActionResultResponse,
  AdminOverview,
  AppFeedbackList,
  AppFeedbackRequest,
  AppFeedbackResponse,
  BookRequest,
  BookResponse,
  BountiesMineResponse,
  BountiesResponse,
  BountyChatReadRequest,
  BountyChatRequest,
  BountyChatResponse,
  BountyChatSendRequest,
  BountyChatSendResponse,
  BountyClaimRequest,
  BountyEditRequest,
  BountyIdRequest,
  BountyNewRequest,
  BountyPassRequest,
  BountyReportRequest,
  BountyResolveRequest,
  BountyResponse,
  CallNotesRequest,
  CallNotesResponse,
  ChatFeedbackRequest,
  ChatFeedbackResponse,
  CloseToRequest,
  CloseToResponse,
  CommentsActRequest,
  CommentsActResponse,
  CommentsListRequest,
  CommentsListResponse,
  CommentsLookResponse,
  CommentsMoreResponse,
  CommentsSettingsRequest,
  CommentsSettingsResponse,
  CompanyFactsResponse,
  DraftApproveRequest,
  DraftComposeRequest,
  DraftIdRequest,
  DraftResponse,
  DraftWordsRequest,
  DraftWordsResponse,
  DueResponse,
  FeedbackShot,
  ForumPostResponse,
  ForumResponse,
  ForumStartResponse,
  ForumThreadResponse,
  FriendAskRequest,
  FriendAskRespondByIdRequest,
  FriendAskRespondResponse,
  FriendAskResponse,
  FriendAsksResponse,
  FriendBlockRequest,
  FriendNetworkRequest,
  FriendNetworkResponse,
  FriendPreviewRequest,
  FriendPreviewResponse,
  FriendRoutesRequest,
  FriendRoutesResponse,
  FriendSharesRequest,
  FriendSharesResponse,
  FriendsAcceptRequest,
  FriendsAcceptResponse,
  FriendsDeclineRequest,
  FriendsEndRequest,
  FriendsFindRequest,
  FriendsFindResponse,
  FriendsInviteRequest,
  FriendsInviteResponse,
  FriendsLinkResponse,
  FriendsListResponse,
  FriendsRequestResponse,
  FriendsSearchResponse,
  FriendsSettingsRequest,
  FriendsSettingsResponse,
  FriendsSuggestResponse,
  GoalsInferRequest,
  GoalsInferResponse,
  GoalsListResponse,
  GoalUpsertRequest,
  GoalUpsertResponse,
  GoogleAddStartRequest,
  GoogleAddStartResponse,
  GoogleConnectFinishRequest,
  GoogleConnectFinishResponse,
  GoogleConnectStartRequest,
  GoogleConnectStartResponse,
  GoogleDisconnectRequest,
  GoogleSyncRequest,
  IdRequest,
  InboxListRequest,
  InboxListResponse,
  IntroAskRequest,
  IntroAskResponse,
  InviteRequest,
  InviteResponse,
  LinkedinConnectStartResponse,
  LinkedinStatusResponse,
  MeetConnectStartResponse,
  MeetStatusResponse,
  MemoryAddRequest,
  MemoryAddResponse,
  MemoryExtractRequest,
  MemoryExtractResponse,
  MemoryListResponse,
  MemorySearchRequest,
  MemorySearchResponse,
  MessagesFillRequest,
  MessagesFillResponse,
  OptionalSource,
  OutreachSplitRequest,
  OutreachSplitResponse,
  PairCorrectionRequest,
  PairCorrectionResponse,
  PathsFindRequest,
  PathsFindResponse,
  PauseRequest,
  ProfileSettingsRequest,
  ProfileSettingsResponse,
  QueuedResponse,
  Readiness,
  RepliesListResponse,
  ReplyAnswerRequest,
  ReplyAnswerResponse,
  ReplyDraftRequest,
  ResearchChooseRequest,
  ResearchGetRequest,
  ResearchGetResponse,
  ResearchPersonRequest,
  ResearchPersonResponse,
  RolesActRequest,
  RolesActResponse,
  RolesCompanyRequest,
  RolesCompanyResponse,
  RolesListRequest,
  RolesListResponse,
  RolesMoreRequest,
  RolesMoreResponse,
  RolesProfileRequest,
  RolesProfileResponse,
  RolesScoreRequest,
  RolesScoreResponse,
  RolesSearchRequest,
  RolesSearchResponse,
  SchoolGroupMembersResponse,
  SchoolGroupRequest,
  SchoolGroupResponse,
  SchoolGroupsResponse,
  ScoreExplainRequest,
  ScoreExplainResponse,
  ScoreLabelRequest,
  SearchFacetsResponse,
  SearchFacetsWrite,
  SearchLabelRequest,
  SearchLookupRequest,
  SearchLookupResponse,
  SearchProfilesResponse,
  SearchReadRequest,
  SearchReadResponse,
  SlotsRequest,
  SlotsResponse,
  SourceActiveRequest,
  SourceActiveResponse,
  SourceAddRequest,
  SourceAddResponse,
  SourceConnectRequest,
  SourceConnectResponse,
  SourceEmailRequest,
  SourceEmailResponse,
  SourceSearchRequest,
  SourceSearchResponse,
  SourceState,
  VoiceNoteRequest,
  VoiceNoteResponse,
  VoiceRelearnResponse,
  VoiceResponse,
  VoiceToneRequest,
  VoiceToneResponse,
  WarmUpCommentResult,
  WarmUpPreviewResult,
  WarmUpRun,
  WarmUpStartResult,
  WarmUpWordsResult,
  ZoomConnectStartResponse,
  ZoomMeetingRequest,
  ZoomMeetingResponse,
  ZoomStatusResponse,
} from '@orbit/core';
import type {
  ExtensionKeepRequest,
  ExtensionPairResponse,
  ExtensionRemoveResponse,
} from '@orbit/core/extension';
import type { MembershipPlan } from '../engine/membershipPlans';
import { track } from '../lib/analytics';
import { noteNetworkFailure, noteNetworkSuccess } from '../state/useOnline';
import { inWalkFrame } from '../walkFrame';
import { announceMembershipRequired, MEMBERSHIP_REQUIRED_TEXT } from './membershipRequired';
import { readLocalRow, writeLocalRow } from './prefs';

// ---- the account the server knows ----------------------------------------------------------------------------------

/** The signed-in user as orbit-api returns it (/auth/session, /auth/me). */
export interface AccountUser {
  id: string;
  email: string;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  school: string | null;
  gradYear: number | null;
  timezone: string;
  autonomyLevel: number;
  settings: Record<string, unknown>;
  onboarding: Record<string, unknown>;
  createdAt: string;
  /**
   * Plan 43: this account is the owner's (ORBIT_OWNER_ID), who has the stop buttons and feature switches in Settings,
   * Admin. The server says so beside the user (`isOwner` on /auth/session and /auth/me), and the browser
   * keeps it here. Missing reads as not the owner.
   */
  isOwner?: boolean;
  /**
   * Plan 44 §9.4: the features the owner switched on for every student (`features` beside `isOwner` on /auth/session
   * and /auth/me), kept here. Missing reads as none.
   */
  features?: string[];
}

export interface SessionResponse {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  user: AccountUser;
  /** plan 43: the owner's account (ORBIT_OWNER_ID) */
  isOwner?: boolean;
  /** plan 44: the features that are on ("roles") */
  features?: string[];
}

/** One integration as /sync/status reports it. */
export interface SyncIntegration {
  /** the row's own id: a student may have several Google accounts (an older server does not send it) */
  id?: string;
  /** Google only: the account the student signed in with, the one Orbit sends from (an older server does not say) */
  isPrimary?: boolean;
  /** Google only: 'composio' when its mail and calendar are connected through Composio instead of Orbit's own app */
  via?: string;
  provider: string;
  status: string;
  email: string | null;
  scopes: string[];
  linked: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  watchExpiresAt: string | null;
  /** `stopped`: the import's job was set aside and nothing runs it again until the student tries again */
  backfill: { phase: string | null; done: number; total: number | null; stopped?: boolean } | null;
  /** LinkedIn only: its first full pass is still bringing connections in */
  importing?: boolean;
}

/** The Google rows of a /sync/status answer, the primary first. */
export function googleRows(rows: readonly SyncIntegration[] | undefined): SyncIntegration[] {
  const g = (rows ?? []).filter((i) => i.provider === 'google');
  return [...g.filter((i) => i.isPrimary), ...g.filter((i) => !i.isPrimary)];
}

/** The account the student signed in with: the row marked primary, else the first (an older server marks none). */
export function primaryGoogle(rows: readonly SyncIntegration[] | undefined): SyncIntegration | undefined {
  return googleRows(rows)[0];
}

const GOOGLE_BROKEN = ['needs_reauth', 'error'];
const PHASE_RANK: Record<string, number> = { recent: 0, deep: 1, complete: 2 };

/**
 * The Google row that stands for the whole connection: one that needs signing in again (or is in error) comes first,
 * then the one furthest from done, else the primary. With one account it is that account.
 */
export function worstGoogle(rows: readonly SyncIntegration[] | undefined): SyncIntegration | undefined {
  const g = googleRows(rows);
  const live = g.filter((i) => i.status !== 'revoked');
  const pool = live.length ? live : g;
  const broken =
    pool.find((i) => i.status === GOOGLE_BROKEN[0]) ?? pool.find((i) => i.status === GOOGLE_BROKEN[1]);
  if (broken) return broken;
  // then an import that stopped: it will not finish by itself
  const stopped = pool.find((i) => i.backfill?.stopped && i.backfill.phase !== 'complete');
  if (stopped) return stopped;
  // an account with no mail permission has no mail to wait for
  const rank = (i: SyncIntegration) =>
    (i.scopes ?? []).some((x) => x.endsWith('gmail.readonly'))
      ? (PHASE_RANK[i.backfill?.phase ?? 'recent'] ?? 0)
      : 2;
  return pool.reduce<SyncIntegration | undefined>((w, i) => (!w || rank(i) < rank(w) ? i : w), undefined);
}

/** POST /sync/status */
export interface SyncStatus {
  counts: Partial<
    Record<
      'people' | 'organizations' | 'threads' | 'messages' | 'events' | 'ties' | 'goals' | 'chats' | 'drafts',
      number
    >
  >;
  integrations: SyncIntegration[];
  /** what the server still has queued for this account; counted only while setup runs (plan 35 B3) */
  jobs: { pending: number };
  /**
   * Plan 35 B3: when what /sync/pull returns and what /linkedin/status answers last changed. Compared only for
   * equality. Missing from a server from before the marks.
   */
  marks?: { changed: string | null; linkedin: string | null };
  /** setup is still running on the server (onboarding unfinished, an import going) */
  setup?: boolean;
  /** the student's live channel (engine/liveChannel.ts); null or missing when the server has none */
  live?: { url: string; key: string; topic: string } | null;
}

/** What /sync/status is asked with so the first page of what changed comes along with it. */
export interface PullAsk {
  cursor: string;
  limit: number;
  /** what this browser last pulled to its end for: still so, and there is no page */
  key?: string;
  /** comes back with the page, to tell which request it answers */
  tag: string;
}

/** POST /notify/status: the first import's readiness as the server works it out, and how the student is told. */
export interface NotifyStatus {
  readiness: Readiness;
  contact: {
    /** the account's email: where "Orbit is ready" goes */
    email: string | null;
    /** E.164 ("+14155550123"), when the student gave one */
    phone: string | null;
    /** ISO country the number was entered for ("US") */
    country: string | null;
    emailOn: boolean;
    smsOn: boolean;
  };
  /** when "Orbit is ready" went out, if it has */
  notifiedAt: string | null;
  /** texting is set up on this server (an SMS provider's keys are saved) */
  smsAvailable: boolean;
  emailAvailable: boolean;
}

/** POST /notify/contact: a phone number (or none) and which ways to be told. */
export interface NotifyContactRequest {
  phone?: string | null;
  country?: string | null;
  emailOn?: boolean;
  smsOn?: boolean;
}

/** POST /sync/pull */
export interface SyncPullRequest {
  cursor?: string;
  tables?: string[];
  limit?: number;
}
export interface SyncPullResponse {
  changes: Record<string, Record<string, unknown>[]>;
  deleted: Record<string, string[]>;
  cursor: string;
  hasMore: boolean;
  /** something changed in the last moments, which the server may not have sent all of yet: ask again shortly */
  again?: boolean;
}

/** One change for POST /sync/push */
export interface PushChange {
  table: string;
  op: 'upsert' | 'delete';
  id: string;
  row?: Record<string, unknown>;
}
export interface PushResult {
  table: string | null;
  id: string | null;
  ok: boolean;
  row?: Record<string, unknown>;
  /** fields left out of the write (a person the server does not have yet, say); the rest was saved */
  dropped?: string[];
  error?: { code: string; message: string };
}

/**
 * GET /sources (plan 43 §3.1): the optional sources the owner offers, and where the student stands with each. The
 * server answers each source with its state, when it went off and whether friends may find paths through it; an older
 * answer (and the tests' fake, once) gave the state alone.
 */
export interface SourcesResponse {
  offered: OptionalSource[];
  states: Partial<
    Record<OptionalSource, SourceState | { state: SourceState; offSince?: string; shareFollows?: boolean }>
  >;
}

/** A merge kept on the server that can still be undone (POST /people/merged). */
export interface ServerMerged {
  id: string;
  /** the person kept, and the one folded into them */
  personId: string;
  mergedId: string;
  name: string;
  at: string;
  by: 'orbit' | 'student';
}

/** Every route the client calls: [request body, response body]. */
export interface ApiRoutes {
  // plan 43: optional sources. Orbit offers none; GET /sources is read so a stored row is still left out
  '/sources': [Record<string, never>, SourcesResponse];
  // Zoom and Google Meet: notes from the call itself, and Zoom meetings for the calls Orbit books
  '/zoom/connect/start': [Record<string, never>, ZoomConnectStartResponse];
  '/zoom/status': [Record<string, never>, ZoomStatusResponse];
  '/zoom/disconnect': [Record<string, never>, { ok: boolean; revokedAtZoom?: boolean }];
  '/zoom/notes': [CallNotesRequest, CallNotesResponse];
  '/zoom/meetings': [ZoomMeetingRequest, ZoomMeetingResponse];
  '/meet/connect/start': [Record<string, never>, MeetConnectStartResponse];
  '/meet/status': [Record<string, never>, MeetStatusResponse];
  '/meet/disconnect': [Record<string, never>, { ok: boolean }];
  '/meet/notes': [CallNotesRequest, CallNotesResponse];
  // the merges Orbit made on its own on the server (the last 30 days, at most 20), and taking one back
  '/people/merged': [Record<string, never>, { merged: ServerMerged[] }];
  // the student says two people are one: `merge` is folded into `keep`
  '/people/merge': [{ keep: string; merge: string }, { mergeId: string }];
  '/people/unmerge': [{ mergeId: string }, { undone: true; personId: string; restoredId: string }];
  '/auth/logout': [{ refreshToken?: string }, { ok: boolean }];
  '/auth/me': [Record<string, never>, { user: AccountUser; isOwner?: boolean; features?: string[] }];
  // plan 44: Roles. Every route posts; a search is read in steps (/roles/search, then /roles/more until done), each
  // step well inside the client's 25 seconds (the server answers at once and reads 10 roles a call in the background)
  '/roles/profile': [RolesProfileRequest, RolesProfileResponse];
  '/roles/search': [RolesSearchRequest, RolesSearchResponse];
  '/roles/more': [RolesMoreRequest, RolesMoreResponse];
  '/roles/list': [RolesListRequest, RolesListResponse];
  '/roles/score': [RolesScoreRequest, RolesScoreResponse];
  // plan 48: one company's open roles, by name, looked for on demand when Orbit has none (`fetching`: ask again)
  '/roles/company': [RolesCompanyRequest, RolesCompanyResponse];
  '/roles/act': [RolesActRequest, RolesActResponse];
  // plan 46: Comments, the owner's alone until it is launched: every route posts
  '/comments/list': [CommentsListRequest, CommentsListResponse];
  '/comments/act': [CommentsActRequest, CommentsActResponse];
  '/comments/settings': [CommentsSettingsRequest, CommentsSettingsResponse];
  '/comments/look': [Record<string, never>, CommentsLookResponse];
  // the feed reached its end: the next few posts drafted now, or a look started when none are left
  '/comments/more': [Record<string, never>, CommentsMoreResponse];
  // membership: $30 once on Stripe's page, or a code (both post)
  '/membership': [
    // `paid`: Stripe's checkout session id, back from Stripe's page
    { paid?: string },
    {
      member: boolean;
      payUrl: string;
      plans?: MembershipPlan[];
      plan?: { months: number; cents: number; manageUrl?: string };
      /** there is a free tier: someone who is not a member may go on without paying (off until it is switched on) */
      freeTier?: boolean;
    },
  ];
  // Stripe's page for a plan, under Orbit's own logo
  '/membership/checkout': [{ plan: string }, { url: string }];
  '/membership/code': [{ code: string }, { member: true }];
  // plan 44 §9.4: the owner's switch for a feature (GET the list, PUT one); anyone else gets 404
  '/admin/features': [Record<string, never>, AdminFeaturesResponse];
  [route: `/admin/features/${string}`]: [{ offered: boolean }, { ok: true }];
  // the owner's stop buttons for sends, automatic sends, warm-ups and sign-ups (GET the list, PUT one)
  '/admin/switches': [Record<string, never>, AdminSwitchesResponse];
  [route: `/admin/switches/${string}`]: [{ on: boolean }, { ok: true; resumed?: number }];
  /** `pull`: the first page of changes comes along when something moved since `key` (a server before it leaves it out) */
  '/sync/status': [{ pull?: PullAsk }, SyncStatus & { pull?: SyncPullResponse & { tag?: string } }];
  '/sync/pull': [SyncPullRequest, SyncPullResponse];
  /** the reads of an opening in one request; only callApi itself sends it (OPEN_READS) */
  '/open': [{ asks: Record<string, unknown> }, OpenAnswers];
  '/sync/push': [{ changes: PushChange[] }, { results: PushResult[] }];
  '/account/export': [Record<string, never>, { exportedAt: string; format: string; data: unknown }];
  '/account/delete': [{ confirm: 'DELETE' }, { deleted: boolean }];
  '/google/sync': [GoogleSyncRequest, QueuedResponse];
  // more Google accounts for one Orbit account: the consent screen's address, and letting one go (not the sign-in one)
  '/google/accounts/add/start': [GoogleAddStartRequest, GoogleAddStartResponse];
  '/google/accounts/disconnect': [GoogleDisconnectRequest, { ok: true }];
  // mail and calendar through Composio, for a student the owner's switch shows it to (engine/googleConnect.ts)
  '/google/connect/start': [GoogleConnectStartRequest, GoogleConnectStartResponse];
  '/google/connect/finish': [GoogleConnectFinishRequest, GoogleConnectFinishResponse];
  '/linkedin/connect/start': [Record<string, never>, LinkedinConnectStartResponse];
  '/linkedin/status': [
    Record<string, never>,
    /** `extension`: what the Chrome extension brought, null when it brought nothing (an older server does not say) */
    LinkedinStatusResponse & { extension?: { connections?: number; lastImportAt?: string | null } | null },
  ];
  // the Chrome extension: a one-time code it signs in with, and taking out what only it brought
  '/extension/pair': [Record<string, never>, ExtensionPairResponse];
  '/extension/keep': [ExtensionKeepRequest, { kept: number }];
  '/extension/remove': [Record<string, never>, ExtensionRemoveResponse];
  '/linkedin/search': [
    /**
     * `cursor`: the next page (from the page before). `company`: only people who work there now (a server before it
     * took this searches `q` as words).
     */
    { q: string; cursor?: string; company?: string },
    (
      | { ok: true; people: import('./unipile').LinkedInFound[]; cursor?: string; company?: string }
      | { ok: false; reason: 'not_connected' | 'unconfigured' | 'limit' | 'error' }
    ),
  ];
  /**
   * Discover's Refresh (orbit-api routes/discover.ts): new people for the student's goals, from the people found
   * before and not shown yet, then LinkedIn searches; never anyone in `exclude`, shown in the last 14 days, or already
   * in Orbit.
   */
  '/discover/refresh': [
    {
      queries: {
        key: string;
        keywords?: string;
        title?: string;
        company?: string;
        school?: string;
        location?: string;
        why?: string;
        cursor?: string;
      }[];
      exclude: string[];
      want?: number;
    },
    (
      | {
          ok: true;
          people: (import('./unipile').LinkedInFound & { queryKey: string; why?: string })[];
          searches: number;
          progress: Record<string, { cursor?: string; done: boolean }>;
          left: number;
          stopped?: 'budget' | 'limit' | 'not_connected' | 'unconfigured' | 'error';
        }
      | { ok: false; reason: 'not_connected' | 'unconfigured' | 'budget' | 'limit' | 'error' }
    ),
  ];
  '/linkedin/reader': [
    Record<string, never>,
    { ok: true; accountId: string; token: string } | { ok: false; reason: 'not_connected' | 'unconfigured' },
  ];
  '/linkedin/sync': [Record<string, never>, QueuedResponse];
  '/people/history': [
    { personId: string },
    {
      threads: Record<string, unknown>[];
      messages: Record<string, unknown>[];
      events: Record<string, unknown>[];
    },
  ];
  /**
   * every networking message and meeting, times only: [person id, first contact], [person index, code, seconds];
   * `activity` is what the student did this year, once each: [0 message | 1 meeting, seconds]
   */
  '/profile/history': [
    Record<string, never>,
    {
      self: string[];
      people: [string, number][];
      touches: [number, number, number][];
      activity?: [number, number][];
    },
  ];
  // the text of emails Orbit stored without it, read again from Gmail for the threads a page shows
  '/messages/fill': [MessagesFillRequest, MessagesFillResponse];
  '/goals/list': [Record<string, never>, GoalsListResponse];
  '/goals/upsert': [GoalUpsertRequest, GoalUpsertResponse];
  '/goals/archive': [IdRequest, unknown];
  '/goals/infer': [GoalsInferRequest, GoalsInferResponse];
  '/scores/explain': [ScoreExplainRequest, ScoreExplainResponse];
  '/scores/label': [ScoreLabelRequest, unknown];
  '/research/person': [ResearchPersonRequest, ResearchPersonResponse];
  '/research/get': [ResearchGetRequest, ResearchGetResponse];
  '/research/choose': [ResearchChooseRequest, ResearchPersonResponse];
  '/source/search': [SourceSearchRequest, SourceSearchResponse];
  '/source/add': [SourceAddRequest, SourceAddResponse];
  '/source/connect': [SourceConnectRequest, SourceConnectResponse];
  '/source/email': [SourceEmailRequest, SourceEmailResponse];
  '/source/active': [SourceActiveRequest, SourceActiveResponse];
  '/paths/find': [PathsFindRequest, PathsFindResponse];
  '/paths/close-to': [CloseToRequest, CloseToResponse];
  '/intros/ask': [IntroAskRequest, IntroAskResponse];
  '/drafts/compose': [DraftComposeRequest, DraftResponse];
  '/drafts/words': [DraftWordsRequest, DraftWordsResponse];
  '/outreach/split': [OutreachSplitRequest, OutreachSplitResponse];
  '/drafts/approve': [DraftApproveRequest, DraftResponse];
  '/drafts/cancel': [DraftIdRequest, DraftResponse];
  '/drafts/discard': [DraftIdRequest, DraftResponse];
  '/replies/list': [Record<string, never>, RepliesListResponse];
  '/inbox/list': [InboxListRequest, InboxListResponse];
  '/replies/draft': [ReplyDraftRequest, DraftResponse];
  '/replies/answer': [ReplyAnswerRequest, ReplyAnswerResponse];
  '/calendar/slots': [SlotsRequest, SlotsResponse];
  '/calendar/book': [BookRequest, BookResponse];
  '/calendar/invite': [InviteRequest, InviteResponse];
  '/memory/search': [MemorySearchRequest, MemorySearchResponse];
  '/memory/add': [MemoryAddRequest, MemoryAddResponse];
  '/memory/list': [Record<string, never>, MemoryListResponse];
  '/memory/forget': [IdRequest, unknown];
  '/memory/extract': [MemoryExtractRequest, MemoryExtractResponse];
  '/settings/pause': [PauseRequest, unknown];
  '/settings/profile': [ProfileSettingsRequest, ProfileSettingsResponse];
  '/cadence/due': [Record<string, never>, DueResponse];
  '/pairs/block': [PairCorrectionRequest, PairCorrectionResponse];
  '/pairs/unblock': [PairCorrectionRequest, PairCorrectionResponse];
  '/pairs/close': [PairCorrectionRequest, PairCorrectionResponse];
  '/pairs/unclose': [PairCorrectionRequest, PairCorrectionResponse];
  // friends (plan 29 Part A); every call posts, the id-in-path forms have a body form
  '/friends': [Record<string, never>, FriendsListResponse];
  '/friends/invite': [FriendsInviteRequest, FriendsInviteResponse];
  '/friends/accept': [FriendsAcceptRequest, FriendsAcceptResponse];
  '/friends/decline': [FriendsDeclineRequest, { ok: boolean }];
  '/friends/end': [FriendsEndRequest, { ok: boolean }];
  '/friends/settings': [FriendsSettingsRequest, FriendsSettingsResponse];
  '/friends/preview': [FriendPreviewRequest, FriendPreviewResponse];
  '/friends/shares': [FriendSharesRequest, FriendSharesResponse];
  '/friends/network': [FriendNetworkRequest, FriendNetworkResponse];
  '/friends/find': [FriendsFindRequest, FriendsFindResponse];
  '/friends/routes': [FriendRoutesRequest, FriendRoutesResponse];
  '/friends/asks': [FriendAskRequest | Record<string, never>, FriendAskResponse | FriendAsksResponse];
  '/friends/asks/respond': [FriendAskRespondByIdRequest, FriendAskRespondResponse];
  '/friends/asks/send': [{ id: string }, FriendAskResponse];
  // finding friends (plan 37 follow-up)
  '/friends/suggest': [{ onOrbitShown?: number; toInviteShown?: number }, FriendsSuggestResponse];
  '/friends/search': [{ q: string }, FriendsSearchResponse];
  '/friends/request': [{ userId: string }, FriendsRequestResponse];
  '/friends/link': [{ reset?: boolean }, FriendsLinkResponse];
  // school groups
  '/friends/groups': [Record<string, never>, SchoolGroupsResponse];
  '/friends/groups/join': [SchoolGroupRequest, SchoolGroupResponse];
  '/friends/groups/leave': [SchoolGroupRequest, SchoolGroupResponse];
  '/friends/groups/members': [SchoolGroupRequest, SchoolGroupMembersResponse];
  '/friends/groups/forum': [
    SchoolGroupRequest & { track?: string; sort?: string; all?: boolean },
    ForumResponse,
  ];
  '/friends/groups/forum/posts': [SchoolGroupRequest & { threadId: string }, ForumThreadResponse];
  '/friends/groups/forum/thread': [
    SchoolGroupRequest & { track?: string; company?: string; body: string },
    ForumStartResponse,
  ];
  '/friends/groups/forum/post': [
    SchoolGroupRequest & { threadId: string; body: string; parentId?: string },
    ForumPostResponse,
  ];
  '/friends/groups/forum/vote': [
    SchoolGroupRequest & { postId: string; value?: -1 | 0 | 1 },
    ForumPostResponse,
  ];
  '/friends/groups/forum/edit': [SchoolGroupRequest & { postId: string; body: string }, ForumPostResponse];
  '/friends/groups/forum/delete': [SchoolGroupRequest & { postId: string }, ForumPostResponse];
  '/friends/groups/forum/report': [
    SchoolGroupRequest & { postId: string; reason?: string },
    ForumPostResponse,
  ];
  '/friends/groups/bounties': [SchoolGroupRequest, BountiesResponse];
  '/friends/groups/bounty': [BountyNewRequest, BountyResponse];
  '/friends/groups/bounty/edit': [BountyEditRequest, BountyResponse];
  '/friends/groups/bounty/claim': [BountyClaimRequest, BountyResponse];
  '/friends/groups/bounty/withdraw': [BountyIdRequest, BountyResponse];
  '/friends/groups/bounty/pass': [BountyPassRequest, BountyResponse];
  '/friends/groups/bounty/resolve': [BountyResolveRequest, BountyResponse];
  '/friends/groups/bounty/reopen': [BountyIdRequest, BountyResponse];
  '/friends/groups/bounty/extend': [BountyIdRequest, BountyResponse];
  '/friends/groups/bounty/cancel': [BountyIdRequest, BountyResponse];
  '/friends/groups/bounty/report': [BountyReportRequest, BountyResponse];
  // plan 52: a student's bounties across groups, and the private chat of each claim
  '/friends/bounties/mine': [Record<string, never>, BountiesMineResponse];
  '/friends/bounties/chat': [BountyChatRequest, BountyChatResponse];
  '/friends/bounties/chat/send': [BountyChatSendRequest, BountyChatSendResponse];
  '/friends/bounties/chat/read': [BountyChatReadRequest, { ok: boolean }];
  '/friends/block': [FriendBlockRequest, { ok: boolean }];
  // plan 40: where the first import stands, and how to tell the student it is done (orbit-notify)
  '/notify/status': [Record<string, never>, NotifyStatus];
  '/notify/contact': [NotifyContactRequest, NotifyStatus];
  // the student's voice (plan 29 §B2.4)
  '/voice': [Record<string, never>, VoiceResponse];
  '/voice/notes': [VoiceNoteRequest, VoiceNoteResponse];
  '/voice/tone': [VoiceToneRequest, VoiceToneResponse];
  '/voice/relearn': [Record<string, never>, VoiceRelearnResponse];
  // the thumbs under a chat answer
  '/chat/feedback': [ChatFeedbackRequest, ChatFeedbackResponse];
  // "/fb": what a student says about the app, and the owner's list of it
  '/feedback': [AppFeedbackRequest, AppFeedbackResponse];
  '/admin/feedback': [Record<string, never>, AppFeedbackList];
  '/admin/feedback/shot': [{ id: string }, FeedbackShot];
  '/admin/feedback/done': [{ id: string; done: boolean }, { ok: true }];
  // the owner's dashboard (Settings, Admin); anyone else gets 404
  '/admin/overview': [{ days: 7 | 30 | 90; others?: boolean }, AdminOverview];
  // network search (plan 32 §6)
  '/companies/facts': [{ since?: string }, CompanyFactsResponse];
  '/search/facets': [{ since?: string } | SearchFacetsWrite, SearchFacetsResponse | { written: number }];
  '/search/lookup': [SearchLookupRequest, SearchLookupResponse];
  '/search/labels': [SearchLabelRequest, { ok: boolean }];
  // profile reading (plan 33)
  '/search/profiles': [{ since?: string }, SearchProfilesResponse];
  '/search/read': [SearchReadRequest, SearchReadResponse];
  // the owner's cost view (plan 34 E3); anyone else gets 404
  '/admin/costs': [Record<string, never>, CostDigestResponse];
  // the automated LinkedIn warm-up: the plan before anything runs, Start with the approved comment, Stop, and "seen"
  // how something asked for with `background: true` went (integrations/behind.ts)
  '/actions/result': [ActionResultRequest, ActionResultResponse];
  '/warmups/go': [
    {
      personId: string;
      source?: string;
      /** the words of the request and of the message after the accept; the press of Warm up approves them */
      note?: string | null;
      followUp?: string | null;
      /** false: they can be messaged already, so the run ends with the student's message, not a request */
      needsRequest?: boolean;
    },
    WarmUpStartResult,
  ];
  '/warmups/words': [
    { warmupId?: string; personId?: string; note?: string | null; followUp?: string | null },
    WarmUpWordsResult,
  ];
  '/warmups/now': [{ warmupId?: string; personId?: string }, WarmUpWordsResult];
  '/warmups/preview': [{ personId: string; needsRequest?: boolean }, WarmUpPreviewResult];
  '/warmups/start': [{ warmupId: string; personId?: string; comment?: string | null }, WarmUpStartResult];
  '/warmups/comment': [{ warmupId: string; comment: string | null }, WarmUpCommentResult];
  '/warmups/stop': [{ warmupId?: string; personId?: string }, { stopped: boolean; run?: WarmUpRun }];
  '/warmups/told': [{ warmupId: string }, { ok: boolean }];
  // Orbit inside other assistants: the question a new one is asked with, the list in Settings, and a Send box
  '/connect/request': [{ request: string }, ConnectRequest];
  '/connect/decide': [{ request: string; allow: boolean; account?: string }, { url: string }];
  '/connect/apps': [Record<string, never>, { apps: ConnectedApp[]; member: boolean }];
  '/connect/apps/disconnect': [{ id: string }, { ok: boolean }];
  '/connect/sends/get': [{ id: string }, SendBox];
  '/connect/sends/edit': [{ id: string; draftId: string; body: string; subject?: string | null }, SendBox];
  '/connect/sends/approve': [{ id: string; pastSafe?: boolean }, SendBox];
  '/connect/sends/cancel': [{ id: string }, SendBox];
}

export type ConnectScope = 'read' | 'draft' | 'send';
/** An app asking to use the student's Orbit (supabase/functions/_shared/connect/apps.ts). */
export interface ConnectRequest {
  app: string;
  host: 'claude' | 'chatgpt' | 'other';
  returnsTo: string;
  scopes: ConnectScope[];
  /** the account that would be connected, and whether it has the membership connecting needs */
  account: string;
  email: string | null;
  member: boolean;
}
export interface ConnectedApp {
  id: string;
  name: string;
  host: 'claude' | 'chatgpt' | 'other';
  scopes: ConnectScope[];
  connectedAt: string;
  lastUsedAt: string | null;
}
/** Messages an assistant wrote, waiting for the student's press (supabase/functions/_shared/connect/sends.ts). */
export interface SendBox {
  id: string;
  state: 'open' | 'sending' | 'done' | 'cancelled' | 'expired';
  sendAt: string | null;
  expiresAt: string;
  results: {
    draftId: string;
    status: 'sent' | 'scheduled' | 'sending' | 'changed' | 'refused' | 'failed';
    message?: string;
    past?: true;
  }[];
  cards: {
    draftId: string;
    personId: string;
    name: string;
    about: string;
    channel: string;
    /** the email address, or the LinkedIn profile, it goes to */
    to: string | null;
    cc: string | null;
    files: string[];
    kind: string;
    subject: string | null;
    body: string;
    status: string;
  }[];
}
export type ClientRoute = keyof ApiRoutes;

/** GET /admin/features (plan 44 §9.4): each feature the owner can switch on for every student. */
export interface AdminFeaturesResponse {
  features: { feature: string; offered: boolean }[];
}

/** GET /admin/switches: the owner's stop buttons, and how many sends wait behind the two send switches. */
export interface AdminSwitchesResponse {
  switches: { name: string; on: boolean; held: number }[];
}

/** One `cost.digest` row the worker writes each morning (plan 34 E2), as /admin/costs returns it. */
export interface CostDigestResponse {
  rows: { at: string; details: Record<string, unknown> }[];
}

// ---- results ------------------------------------------------------------------------------------------------------

/**
 * Why a call has no value:
 * - `off`: this build has no Orbit server (local mode)
 * - `signed_out`: no session, or it ended; sign in with Google again
 * - `unconfigured`: the server is missing a key for this (503, `x-orbit-connector: unconfigured`)
 * - `rate_limited`: too many requests (429)
 * - `network`: the server could not be reached
 * - `error`: any other refusal, with the server's plain message
 */
export type ApiFailureReason = 'off' | 'signed_out' | 'unconfigured' | 'rate_limited' | 'network' | 'error';

export interface ApiFailure {
  ok: false;
  reason: ApiFailureReason;
  /** plain words for the student; never a code */
  message: string;
  status?: number;
  /** the server's error code, for callers that branch on it (never shown) */
  code?: string;
  /** for `unconfigured`: what the server is missing */
  missing?: string[];
  /** for `rate_limited`: the day's limit, so another try today is refused too */
  day?: boolean;
  /** for `rate_limited`: a route's own daily limit in the server's words, for callers that say it */
  said?: string;
  /** a 409's whole answer, for callers that offer a choice (plan 43's pick_person lists both people) */
  body?: Record<string, unknown>;
  /** the start of the server's request id, when the failure is one to report (also said at the end of `message`) */
  reference?: string;
}
export type ApiResult<T> = { ok: true; value: T } | ApiFailure;

export const SIGN_IN_FIRST =
  'That needs an Orbit account. Sign in with Google first (Settings, Account), then ask again.';
export const NO_SERVER =
  'That needs an Orbit account, and this copy of Orbit runs only on your device, so it is not available here.';

function failure(
  reason: ApiFailureReason,
  message: string,
  extra: Partial<Omit<ApiFailure, 'ok' | 'reason' | 'message'>> = {},
): ApiFailure {
  return { ok: false, reason, message, ...extra };
}

// ---- the server's address -----------------------------------------------------------------------------------------

let baseOverride: string | null | undefined;

/** Unit-test hook: the base to use (null = off); undefined restores the build's. */
export function setOrbitApiBaseForTests(base: string | null | undefined): void {
  baseOverride = base;
}

const trimBase = (s: string | undefined) => s?.trim().replace(/\/+$/, '') || undefined;

/** orbit-api's base URL, or undefined in local mode. */
export function orbitApiBase(): string | undefined {
  if (baseOverride !== undefined) return baseOverride ?? undefined;
  // the walkthrough's made-up student has no account anywhere
  if (inWalkFrame) return undefined;
  const env = trimBase(import.meta.env.VITE_ORBIT_API as string | undefined);
  if (env) return env;
  if (typeof navigator !== 'undefined' && navigator.webdriver) {
    const g = globalThis as { __ORBIT_API__?: unknown };
    if (typeof g.__ORBIT_API__ === 'string') return trimBase(g.__ORBIT_API__);
  }
  return undefined;
}

/** Account mode: this build talks to an Orbit server. Off unless VITE_ORBIT_API is set. */
export function isAccountMode(): boolean {
  return !!orbitApiBase();
}

/** Where the app lives, as the sign-in redirect wants it (origin + base path, no trailing slash). */
export function appBaseUrl(): string {
  const base = (import.meta.env.BASE_URL as string | undefined) ?? '/';
  return `${window.location.origin}${base}`.replace(/\/+$/, '');
}

// ---- transport ----------------------------------------------------------------------------------------------------

let fetchImpl: typeof fetch | undefined;

/** Unit-test hook: the fetch every call goes through; undefined restores the global one. */
export function setOrbitApiFetchForTests(f: typeof fetch | undefined): void {
  fetchImpl = f;
  forgetReads();
}

const doFetch: typeof fetch = (input, init) => (fetchImpl ?? globalThis.fetch)(input, init);

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * Most routes are POSTs. Reading the sources, a status and the owner's lists are GETs, and the owner's switches are
 * PUTs.
 */
export function methodOf(route: string): HttpMethod {
  if (
    route === '/auth/me' ||
    route === '/sources' ||
    route === '/zoom/status' ||
    route === '/meet/status' ||
    route === '/admin/features' ||
    route === '/admin/switches' ||
    route === '/admin/feedback'
  )
    return 'GET';
  if (route.startsWith('/admin/features/') || route.startsWith('/admin/switches/')) return 'PUT';
  return 'POST';
}

const REQUEST_TIMEOUT_MS = 25_000;
/** routes that read the web and look up emails take longer than a normal call (seen live: a 47-second search) */
const SLOW_ROUTES: Record<string, number> = {
  // the words are written from their conversation before it goes out (server friends/inviteWords.ts)
  '/friends/invite': 60_000,
  '/source/search': 75_000,
  // reads the person's posts on LinkedIn and drafts the comment before it answers
  '/warmups/preview': 60_000,
  '/warmups/go': 60_000,
  '/warmups/start': 60_000,
  // saves the person (an address lookup of up to 12 seconds), then asks LinkedIn, which may be slow to answer
  '/source/connect': 70_000,
  // the AI writes or thinks before it answers: a slow answer still arrives instead of reading as a lost connection
  '/drafts/compose': 60_000,
  '/drafts/words': 60_000,
  '/replies/draft': 60_000,
  '/intros/ask': 60_000,
  '/paths/find': 60_000,
  // up to four screenshots go with it, over whatever connection the student has
  '/feedback': 90_000,
};
/** refresh this long before the access token expires */
export const REFRESH_BEFORE_MS = 5 * 60_000;

/**
 * A press whose page is reloaded or closed right after still reaches the server: a small change is sent with
 * `keepalive`, which lets the browser finish it without the page. It is the same one request, never a second try, so
 * it is safe for anything, a LinkedIn message included.
 *
 * A browser takes 64 KB of these at once and refuses the rest, and a refusal looks exactly like a lost connection: it
 * could not be answered by asking again without risking the same message twice. So Orbit keeps well under that itself
 * (`KEEP_BYTES` for all of them together) and sends anything over it the plain way from the start.
 */
const KEEP_BYTES = 32 * 1024;
const KEEP_AT_ONCE = 12;
let keptBytes = 0;
let keptCalls = 0;
/** Not changes, or ones whose answer is lost with the page and is needed (the session's next token). */
const plainOnly = (route: string, method: HttpMethod) =>
  method === 'GET' ||
  route.startsWith('/auth/') ||
  route.startsWith('/sync/') ||
  route === '/actions/result' ||
  route in READ_KEEP_MS ||
  OTHER_READS.has(route) ||
  /\/(list|search|status)$/.test(route);

/** Whether this request may outlive its page; `done` gives its room back. */
function outlivesPage(route: string, method: HttpMethod, body: string | undefined, streams: boolean) {
  if (streams || body === undefined || plainOnly(route, method)) return undefined;
  if (body.length > KEEP_BYTES) return undefined;
  const bytes = new TextEncoder().encode(body).length;
  if (keptCalls >= KEEP_AT_ONCE || keptBytes + bytes > KEEP_BYTES) return undefined;
  keptBytes += bytes;
  keptCalls++;
  return {
    done: () => {
      keptBytes -= bytes;
      keptCalls--;
    },
  };
}

async function rawCall(
  route: string,
  body: unknown,
  opts: { token?: string; method?: HttpMethod; signal?: AbortSignal; streams?: boolean } = {},
): Promise<Response | ApiFailure> {
  const waitMs = SLOW_ROUTES[route] ?? REQUEST_TIMEOUT_MS;
  // plan 40: /notify/* lives in its own function (orbit-notify), next to orbit-api, with the same session
  const api = orbitApiBase();
  const base = api && route.startsWith('/notify/') ? api.replace(/\/orbit-api$/, '/orbit-notify') : api;
  if (!base) return failure('off', NO_SERVER);
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const method = opts.method ?? 'POST';
  const sends = method === 'POST' || method === 'PUT';
  if (sends) headers['content-type'] = 'application/json';
  const timeout =
    typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(waitMs) : undefined;
  const signal =
    opts.signal && timeout && 'any' in AbortSignal
      ? AbortSignal.any([opts.signal, timeout])
      : (opts.signal ?? timeout);
  const json = sends ? JSON.stringify(body ?? {}) : undefined;
  const kept = outlivesPage(route, method, json, !!opts.streams);
  try {
    const res = await doFetch(`${base}${route}`, {
      method,
      headers,
      body: json,
      signal,
      ...(kept ? { keepalive: true } : {}),
    });
    // an answer of any kind: there is a connection (state/useOnline.ts)
    noteNetworkSuccess();
    return res;
  } catch (e) {
    if (opts.signal?.aborted) return failure('network', 'Stopped.');
    void e;
    noteNetworkFailure();
    return failure('network', "Orbit's server could not be reached. Check your connection and try again.");
  } finally {
    kept?.done();
  }
}

/** The server's id for a request, short enough to read out: what a student can quote when something failed. */
function referenceOf(res: Response): string | undefined {
  const id = res.headers.get('x-request-id')?.trim();
  return id && /^[A-Za-z0-9._:-]{6,80}$/.test(id) ? id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) : undefined;
}

async function readBody(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

/** The server's message when it reads as plain words; a code or a stack never reaches the screen. */
export function plainServerMessage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const t = raw.trim();
  if (!t || t.length > 200 || /[_{}<>]|\b[a-z]+\.[a-z]+\(/.test(t)) return undefined;
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.?]$/.test(t) ? '' : '.'}`;
}

async function interpret<T>(res: Response, route?: string): Promise<ApiResult<T>> {
  const body = (await readBody(res)) as { error?: { code?: string; message?: string; missing?: string[] } };
  if (res.ok) return { ok: true, value: body as T };
  const code = body?.error?.code;
  if (res.status === 503 && res.headers.get('x-orbit-connector') === 'unconfigured')
    return failure('unconfigured', "That part of Orbit's server is not set up yet.", {
      status: 503,
      code: 'unconfigured',
      missing: body?.error?.missing,
    });
  if (res.status === 401)
    return failure('signed_out', 'Your Orbit session ended. Sign in with Google again.', {
      status: 401,
      code,
    });
  if (res.status === 429) {
    const limit = res.headers.get('x-orbit-limit');
    // a route's own limit has no header and says itself what it allows a day
    const own = limit ? undefined : plainServerMessage(body?.error?.message);
    const said = own && /\b(a day|today)\b/i.test(own) ? own : undefined;
    return failure(
      'rate_limited',
      limit === 'day'
        ? "You've hit today's limit for that. It resets tomorrow."
        : 'Orbit is getting a lot of requests. Try again in a minute.',
      { status: 429, code, ...(limit === 'day' || said ? { day: true } : {}), ...(said ? { said } : {}) },
    );
  }
  // a paid feature, and no membership: said plainly, and the app sends the student to the pay step
  if (res.status === 402 && code === 'membership_required') {
    announceMembershipRequired(route);
    return failure('error', plainServerMessage(body?.error?.message) ?? MEMBERSHIP_REQUIRED_TEXT, {
      status: 402,
      code,
    });
  }
  const said = plainServerMessage(body?.error?.message);
  // a failure that is the server's own fault (or one Orbit has no words for) carries the request's reference, so
  // whoever the student writes to can find it in the logs
  const reference = !said || res.status >= 500 ? referenceOf(res) : undefined;
  const words =
    said ??
    (res.status >= 500 ? "Orbit's server had a problem. Try again in a moment." : 'Orbit could not do that.');
  return failure('error', reference ? `${words} Reference ${reference}.` : words, {
    status: res.status,
    code,
    ...(reference ? { reference } : {}),
    ...(res.status === 409 ? { body: body as Record<string, unknown> } : {}),
  });
}

// ---- the session ---------------------------------------------------------------------------------------------------

const SESSION_ROW = 'orbit-session';
const CHANNEL = 'orbit-session';

interface StoredSession {
  refreshToken: string;
  user: AccountUser;
}

interface Tokens {
  accessToken?: string;
  expiresAt?: string;
  refreshToken?: string;
}

let tokens: Tokens = {};
let account: AccountUser | undefined;
let loaded: Promise<void> | undefined;
let refreshing: Promise<boolean> | undefined;
let channel: BroadcastChannel | undefined;
const listeners = new Set<() => void>();

type SessionMessage =
  | { type: 'tokens'; accessToken: string; expiresAt: string; refreshToken: string; user?: AccountUser }
  | { type: 'signed_out' };

function emit(): void {
  for (const l of listeners) l();
}

function ensureChannel(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e: MessageEvent<SessionMessage>) => {
      const m = e.data;
      if (m?.type === 'tokens') {
        tokens = { accessToken: m.accessToken, expiresAt: m.expiresAt, refreshToken: m.refreshToken };
        if (m.user) account = m.user;
        emit();
      } else if (m?.type === 'signed_out') {
        forgetReads();
        tokens = {};
        account = undefined;
        emit();
      }
    };
    (channel as unknown as { unref?: () => void }).unref?.();
  } catch {
    channel = undefined;
  }
}

function announce(m: SessionMessage): void {
  try {
    channel?.postMessage(m);
  } catch {}
}

/** Read the stored session (refresh token and user) once. Safe to call repeatedly. */
export function loadSession(): Promise<void> {
  ensureChannel();
  loaded ??= (async () => {
    if (!isAccountMode()) return;
    const stored = await readLocalRow<StoredSession>(SESSION_ROW);
    if (stored?.refreshToken && !tokens.refreshToken) {
      tokens = { ...tokens, refreshToken: stored.refreshToken };
      account = stored.user;
      emit();
    }
  })();
  return loaded;
}

/** Signed in to Orbit in this browser (a refresh token is held). Synchronous: `loadSession()` runs at startup. */
/** The current access token, when signed in and not yet expired; the chat's shared access counts spend by it. */
export function currentAccessToken(): string | undefined {
  return isAccountMode() &&
    tokens.accessToken &&
    tokens.expiresAt &&
    Date.parse(tokens.expiresAt) > Date.now()
    ? tokens.accessToken
    : undefined;
}

/**
 * The access token for a call to one of Orbit's other functions (orbit-connectors, orbit-research), refreshed first
 * when it is about to expire: they serve signed-in members only (x-orbit-session). Undefined when not signed in or the
 * refresh did not get through.
 */
export async function freshAccessToken(): Promise<string | undefined> {
  if (!isAccountMode()) return undefined;
  await loadSession();
  if (!isSignedIn()) return undefined;
  if (!fresh(tokens)) await refreshSession();
  return currentAccessToken();
}

export function isSignedIn(): boolean {
  return isAccountMode() && !!(tokens.refreshToken || tokens.accessToken);
}

/** The signed-in Orbit user, if any. */
export function accountUser(): AccountUser | undefined {
  return isSignedIn() ? account : undefined;
}

/** Called whenever the session changes in this tab or another. Returns an unsubscribe. */
export function subscribeSession(listener: () => void): () => void {
  ensureChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function adopt(
  s: { accessToken: string; refreshToken: string; expiresAt: string },
  user?: AccountUser,
) {
  tokens = { accessToken: s.accessToken, refreshToken: s.refreshToken, expiresAt: s.expiresAt };
  if (user) account = user;
  // the rotated refresh token is always stored, with the user from memory or from what was stored before (a tab that
  // heard "signed out" mid-refresh used to keep the new token in memory only, and lost the session on reload)
  account ??= (await readLocalRow<StoredSession>(SESSION_ROW))?.user;
  if (account)
    await writeLocalRow(SESSION_ROW, { refreshToken: s.refreshToken, user: account } satisfies StoredSession);
  announce({ type: 'tokens', ...s, user: account });
  emit();
}

/** Forget the session in this tab, the stored copy and every other tab. */
export async function clearSession(): Promise<void> {
  forgetReads();
  tokens = {};
  account = undefined;
  await writeLocalRow(SESSION_ROW, undefined);
  announce({ type: 'signed_out' });
  emit();
}

/** Run `fn` while holding the cross-tab refresh lock (a Web Lock where the browser has them). */
function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (typeof navigator !== 'undefined' ? navigator.locks : undefined) as LockManager | undefined;
  if (locks?.request) return locks.request('orbit-session-refresh', fn) as Promise<T>;
  return fn();
}

function fresh(t: Tokens, now = Date.now()): boolean {
  return !!t.accessToken && !!t.expiresAt && Date.parse(t.expiresAt) - now > REFRESH_BEFORE_MS;
}

/**
 * Get a new access token with the refresh token. One refresh at a time per tab, and one at a time across tabs: the
 * refresh token rotates on every use, so the tab that waited reads the stored token again and, if another tab already
 * refreshed (its new pair arrived on the channel), uses that instead of refreshing a spent token.
 */
export function refreshSession(opts: { force?: boolean } = {}): Promise<boolean> {
  const before = tokens.accessToken;
  refreshing ??= withRefreshLock(async () => {
    const stored = await readLocalRow<StoredSession>(SESSION_ROW);
    // another tab refreshed while this one waited for the lock
    if (tokens.accessToken && tokens.accessToken !== before && fresh(tokens)) return true;
    if (!opts.force && fresh(tokens)) return true;
    const refreshToken = stored?.refreshToken ?? tokens.refreshToken;
    if (!refreshToken) return false;
    if (stored?.user) account = stored.user;
    const res = await rawCall('/auth/refresh', { refreshToken });
    if (!(res instanceof Response)) return false;
    if (res.status === 401) {
      // spent or revoked; unless another tab stored a newer one meanwhile, the session is over
      const now = await readLocalRow<StoredSession>(SESSION_ROW);
      if (now?.refreshToken && now.refreshToken !== refreshToken) {
        tokens = { refreshToken: now.refreshToken };
        return false;
      }
      await clearSession();
      return false;
    }
    const r = await interpret<{ accessToken: string; refreshToken: string; expiresAt: string }>(res);
    if (!r.ok) return false;
    await adopt(r.value);
    return true;
  }).finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}

// ---- reads asked twice ----------------------------------------------------------------------------------------------

/**
 * Plain reads several parts of a page ask for in the same moment (the page, its rail, the chat beside it): one request
 * answers all of them, and the answer is kept for this many milliseconds. 0 shares a request that is on its way and
 * keeps nothing. Only reads that take no input are here, and a change to the same part of the server (`/friends/accept`
 * for `/friends`) drops what is kept, so a student never sees a list from before their own change. A read that a
 * change to another part makes out of date says so in ALSO_DROPPED_BY.
 */
const READ_KEEP_MS: Record<string, number> = {
  '/goals/list': 15_000,
  '/memory/list': 15_000,
  '/sources': 15_000,
  // short: a friend who stops sharing on their side must be gone here soon
  '/friends': 5_000,
  // the app's own look as it opens, and the page's a moment later. Dropped when something about it moved: a change to
  // that part of the server, or the sync status saying LinkedIn did (engine/serverSync.ts setStatus)
  '/linkedin/status': 10_000,
  '/zoom/status': 10_000,
  '/meet/status': 10_000,
  '/auth/me': 0,
  '/membership': 0,
  '/friends/groups': 0,
  '/notify/status': 0,
  '/replies/list': 0,
  // the page that opens and the sync engine's own look ask in the same moment
  '/sync/status': 0,
};
/**
 * "Not connected" is kept only as long as a page takes to load: someone may be connecting right now. A caller that waits
 * for a sign-in asks with `live`; Zoom's and Google's sign-ins leave the page, which starts over.
 */
const CONNECTIONS = new Set(['/linkedin/status', '/zoom/status', '/meet/status']);
const NOT_CONNECTED_KEEP_MS = 3_000;
/**
 * Reads that take input (whose people, which group, which words). They change nothing, so they drop nothing, and two
 * that ask the same thing in the same moment (the same route with the same body) share one request. Nothing is kept
 * once it lands. Only routes the server answers without writing anything are here: a route missing from both lists is
 * taken for a change and is never shared.
 */
const OTHER_READS = new Set([
  '/connect/request',
  '/connect/apps',
  '/friends/routes',
  '/friends/preview',
  '/friends/search',
  '/friends/groups/bounties',
  '/friends/bounties/mine',
  '/friends/bounties/chat',
  '/memory/search',
  '/friends/shares',
  '/friends/network',
  '/friends/find',
  '/friends/groups/members',
  '/friends/groups/forum',
  '/friends/groups/forum/posts',
]);

// ---- the opening ----------------------------------------------------------------------------------------------------

/**
 * What the app asks as it opens, whoever asks it: the first of these after a load or a sign-in sends one request for
 * all of them (POST /open), and each of the others takes its answer from it (plan 56). Every answer is used once, for
 * this long after it landed; after that, and from a server without the route, a read is asked by itself.
 */
const OPEN_READS: Record<string, number> = {
  '/auth/me': 30_000,
  // what changed since is for the next look to say
  '/sync/status': 5_000,
  '/notify/status': 30_000,
  '/replies/list': 30_000,
  '/linkedin/status': 30_000,
  '/zoom/status': 30_000,
  '/meet/status': 30_000,
};
type OpenAnswers = { answers?: Record<string, { status: number; body: unknown } | undefined> };
interface Opening {
  answer: Promise<OpenAnswers['answers']>;
  landed?: number;
  /** answers taken, or out of date */
  gone: Set<string>;
}
let opening: Opening | undefined;
let openingBody: (() => Promise<ApiRoutes['/sync/status'][0] | undefined>) | undefined;

/**
 * What the opening asks /sync/status with (engine/serverSync.ts: where this browser's last pull ended). Undefined: it
 * is left out, for a tab that will not use it (another tab of this browser does the syncing).
 */
export function askWithOpening(body: typeof openingBody): void {
  openingBody = body;
}

/** This read's part of the opening, or undefined when it has none to give and the read is asked by itself. */
async function fromOpening<R extends ClientRoute>(
  route: R,
  body: ApiRoutes[R][0],
): Promise<ApiResult<ApiRoutes[R][1]> | undefined> {
  const goodFor = OPEN_READS[route];
  if (goodFor === undefined) return undefined;
  const mine = (opening ??= startOpening(route, body));
  if (mine.gone.has(route) || (mine.landed && Date.now() - mine.landed > goodFor)) return undefined;
  const answers = await mine.answer;
  // a change made meanwhile put it out of date
  if (mine.gone.has(route)) return undefined;
  mine.gone.add(route);
  const a = answers?.[route];
  // one the server could not answer is asked by itself, once: its own answer says what is wrong
  if (!a || a.status >= 500) return undefined;
  return interpret(new Response(JSON.stringify(a.body ?? {}), { status: a.status }), route);
}

function startOpening(first: string, body: unknown): Opening {
  const mine: Opening = { answer: Promise.resolve(undefined), gone: new Set() };
  mine.answer = (async () => {
    const asks: Record<string, unknown> = Object.fromEntries(Object.keys(OPEN_READS).map((r) => [r, {}]));
    const status =
      first === '/sync/status' || !openingBody ? body : await openingBody().catch(() => undefined);
    if (first === '/sync/status' || status) asks['/sync/status'] = status ?? {};
    else delete asks['/sync/status'];
    const r = await callServer('/open', { asks }, {});
    mine.landed = Date.now();
    // not signed in (yet): the opening is still to come
    if (!r.ok && (r.reason === 'signed_out' || r.reason === 'off') && opening === mine) opening = undefined;
    return r.ok ? r.value.answers : undefined;
  })();
  return mine;
}

/** What the opening holds and nobody has taken is out of date: all of it (another session), a part, or a route. */
function dropOpening(part?: string): void {
  if (!part) opening = undefined;
  else for (const r of Object.keys(OPEN_READS)) if (r === part || partOf(r) === part) opening?.gone.add(r);
}

type Read = { at: number; answer: Promise<ApiResult<unknown>>; done: boolean; keep: number };
/** by route for a read with no input, by route and body for one with */
const reads = new Map<string, Read>();
const routeOf = (key: string) => key.split('\n')[0]!;

/** Forget what was read: everything, or one part of the server ("friends"). */
export function forgetReads(part?: string): void {
  dropOpening(part);
  for (const key of [...reads.keys()]) if (!part || partOf(routeOf(key)) === part) reads.delete(key);
}
const partOf = (route: string) => route.split('/')[1] ?? '';
/**
 * Reads that a change to another part of the server makes out of date: the sync status says where each Google and
 * LinkedIn connection stands, so a change to either (an account added or disconnected, a sync asked for) drops it too.
 * Without this, a status asked right after such a change could be handed one that left before it.
 */
const ALSO_DROPPED_BY: Record<string, string[]> = {
  google: ['/sync/status', '/notify/status', '/meet/status'],
  linkedin: ['/sync/status', '/notify/status'],
  account: ['/sync/status'],
  extension: ['/sync/status', '/linkedin/status'],
  // an answer sent or a call booked leaves the list of replies waiting; the owner's switches are in "who am I"
  drafts: ['/replies/list'],
  calendar: ['/replies/list'],
  admin: ['/auth/me'],
};

/**
 * Call an orbit-api route with the session. The reads in READ_KEEP_MS are shared while they are on their way and for
 * a few seconds after; the reads in OTHER_READS are shared while they are on their way, by what they ask; everything
 * else goes to the server every time, and a change is never shared or sent again. Never throws; the failure says why
 * in plain words.
 */
export async function callApi<R extends ClientRoute>(
  route: R,
  body: ApiRoutes[R][0],
  opts: {
    signal?: AbortSignal;
    /** for a caller waiting for the answer to change (a sign-in in another window): always asks the server */
    live?: boolean;
    /** reads an answer that comes as a stream of events (integrations/draftStream.ts); any other answer is read whole */
    onStream?: (res: Response) => Promise<ApiResult<ApiRoutes[R][1]>>;
  } = {},
): Promise<ApiResult<ApiRoutes[R][1]>> {
  const timed = READ_KEEP_MS[route];
  if (timed === undefined && !OTHER_READS.has(route)) {
    // a change: what was read before it is out of date, and so is anything read while it was being made
    const part = partOf(route);
    const forget = () => {
      forgetReads(part);
      for (const key of ALSO_DROPPED_BY[part] ?? []) {
        reads.delete(key);
        dropOpening(key);
      }
    };
    forget();
    return callServer(route, body, opts).finally(forget);
  }
  if (opts.live) {
    forgetReads(partOf(route));
    return callServer(route, body, opts);
  }
  // a read with input is the same question only with the same input, and is never kept once answered
  const keep = timed ?? 0;
  const key = timed === undefined ? `${route}\n${JSON.stringify(body ?? {})}` : route;
  const kept = reads.get(key);
  if (kept && (!kept.done || Date.now() - kept.at < kept.keep)) {
    const r = (await kept.answer) as ApiResult<ApiRoutes[R][1]>;
    if (opts.signal?.aborted) return failure('network', 'Stopped.');
    // each caller gets a copy of its own: one that sorts or fills in the list must not change another's
    return structuredClone(r);
  }
  // a request its caller can stop is that caller's alone: stopping it must not fail the others
  if (opts.signal) return callServer(route, body, opts);
  const read: Read = {
    at: Date.now(),
    answer:
      OPEN_READS[route] === undefined
        ? callServer(route, body, opts)
        : fromOpening(route, body).then((r) => r ?? callServer(route, body, opts)),
    done: false,
    keep,
  };
  reads.set(key, read);
  const r = (await read.answer) as ApiResult<ApiRoutes[R][1]>;
  read.done = true;
  read.at = Date.now();
  if (r.ok && CONNECTIONS.has(route) && (r.value as { status?: string }).status !== 'active')
    read.keep = NOT_CONNECTED_KEEP_MS;
  // a failure is never kept: the next caller asks again
  if ((!r.ok || !read.keep) && reads.get(key) === read) reads.delete(key);
  return r.ok && keep ? structuredClone(r) : r;
}

/** One call with the session: a token about to expire is refreshed first, and a 401 refreshes once and retries. */
async function callServer<R extends ClientRoute>(
  route: R,
  body: ApiRoutes[R][0],
  opts: { signal?: AbortSignal; onStream?: (res: Response) => Promise<ApiResult<ApiRoutes[R][1]>> },
): Promise<ApiResult<ApiRoutes[R][1]>> {
  if (!isAccountMode()) return failure('off', NO_SERVER);
  await loadSession();
  if (!isSignedIn()) return failure('signed_out', SIGN_IN_FIRST);
  if (!fresh(tokens)) {
    const ok = await refreshSession();
    if (!ok && !isSignedIn())
      return failure('signed_out', 'Your Orbit session ended. Sign in with Google again.');
    if (!ok) return failure('network', "Orbit's server could not be reached. Try again in a moment.");
  }
  const method = methodOf(route);
  const streams = !!opts.onStream;
  let res = await rawCall(route, body, { token: tokens.accessToken, method, signal: opts.signal, streams });
  if (!(res instanceof Response)) return res;
  if (res.status === 401) {
    await res.body?.cancel().catch(() => undefined);
    const ok = await refreshSession({ force: true });
    // the refresh itself did not get through (wifi dropped, the server was busy): the session is still held, so
    // this is a failed request, never "your session ended". Only a refresh the server refuses ends the session,
    // and refreshSession has cleared it by then.
    if (!ok && isSignedIn())
      return failure('network', "Orbit's server could not be reached. Try again in a moment.", {
        status: 401,
      });
    if (!ok)
      return failure('signed_out', 'Your Orbit session ended. Sign in with Google again.', { status: 401 });
    res = await rawCall(route, body, { token: tokens.accessToken, method, signal: opts.signal, streams });
    if (!(res instanceof Response)) return res;
    // a fresh token refused by one route says something about that route, not the session: keep the session (a
    // refresh the server refuses is what ends it, in refreshSession)
    if (res.status === 401)
      return failure('signed_out', 'Orbit could not confirm your session for this. Try again in a moment.', {
        status: 401,
      });
  }
  if (opts.onStream && res.ok && res.headers.get('content-type')?.includes('text/event-stream'))
    return opts.onStream(res);
  return interpret<ApiRoutes[R][1]>(res, route);
}

// ---- Google sign-in -------------------------------------------------------------------------------------------------

/** Where "Continue with Google" goes: orbit-api starts Google's consent screen and comes back to /auth/done. */
export function googleSignInUrl(appUrl = appBaseUrl(), choose = false): string | undefined {
  const base = orbitApiBase();
  if (!base) return undefined;
  return `${base}/auth/google/start?redirect=${encodeURIComponent(appUrl)}${choose ? '&choose=1' : ''}`;
}

const RETURN_PAGE = 'orbit.afterSignIn';
/** An app's request to connect is open this long (_shared/connect/apps.ts); later the page would only say it expired. */
const RETURN_PAGE_MS = 2 * 60 * 60_000;

/**
 * The page to come back to once signed in, or once a member, for this tab only: an app asking to connect, or messages to
 * approve.
 */
export function keepReturnPage(path: string | undefined): void {
  try {
    if (path) sessionStorage.setItem(RETURN_PAGE, `${Date.now()} ${path}`);
    else sessionStorage.removeItem(RETURN_PAGE);
  } catch {
    // storage is off: the sign-in ends on Orbit's first page, as before
  }
}

/** Takes that page, once. Only one of the pages that connect an app counts, whatever is stored. */
export function takeReturnPage(): string | undefined {
  try {
    const [, at, path] = /^(\d+) (.*)$/.exec(sessionStorage.getItem(RETURN_PAGE) ?? '') ?? [];
    sessionStorage.removeItem(RETURN_PAGE);
    if (!path || Date.now() - Number(at) > RETURN_PAGE_MS) return undefined;
    return /^\/(connect(?=[/?]|$)|extension(?=\?|$)|settings\/integrations$)/.test(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

/** Leave for Google. The page unloads; the sign-in finishes at /auth/done. */
export function startGoogleSignIn(opts: { backTo?: string } = {}): void {
  // from a page that connects an app the student picks the account: the wrong one would be connected without a word
  const url = googleSignInUrl(undefined, !!opts.backTo);
  keepReturnPage(opts.backTo);
  if (!url) return;
  track('sign_in_started');
  window.location.assign(url);
}

/** Plain words for each way a sign-in can come back without a session. */
export function signInErrorText(error: string): string {
  switch (error) {
    case 'access_denied':
      return "Google didn't let you in. Orbit is invite-only for now, so ask us to add your email address, then try again.";
    case 'email_unverified':
      return "Google says that email address isn't verified yet. Verify it with Google, then try again.";
    case 'account_deleted':
      return 'That Orbit account is being deleted. To start again, use another Google account.';
    case 'signups_closed':
      return 'Orbit is not taking new sign-ups right now. If you already have an account, sign in with the Google account you used before.';
    case 'invalid_state':
    case 'no_code':
    case 'bad_redirect':
    case 'expired':
      return 'That sign-in took too long or was interrupted. Try again.';
    case 'unconfigured':
      return "Google sign-in isn't set up on Orbit's server yet. Try again later.";
    case 'network':
      return "Orbit's server could not be reached. Check your connection and try again.";
    default:
      return "Google sign-in didn't finish. Try again in a moment.";
  }
}

export type SignInOutcome = { ok: true; user: AccountUser } | { ok: false; error: string; message: string };

/** Read `#code=…` or `#error=…` from the /auth/done address. */
export function parseAuthFragment(hash: string): { code?: string; error?: string } {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const code = p.get('code') ?? undefined;
  const error = p.get('error') ?? undefined;
  if (code) return { code };
  return { error: error ?? 'no_code' };
}

/** Finish a sign-in: trade the one-time code from the fragment for a session and keep it. */
export async function completeSignIn(hash: string): Promise<SignInOutcome> {
  const { code, error } = parseAuthFragment(hash);
  if (!code) {
    const e = error ?? 'no_code';
    return { ok: false, error: e, message: signInErrorText(e) };
  }
  const res = await rawCall('/auth/session', { code });
  if (!(res instanceof Response)) {
    const e = res.reason === 'off' ? 'unconfigured' : 'network';
    return { ok: false, error: e, message: signInErrorText(e) };
  }
  const r = await interpret<SessionResponse>(res);
  if (!r.ok) {
    const e = r.reason === 'unconfigured' ? 'unconfigured' : r.status === 401 ? 'expired' : 'sign_in_failed';
    return { ok: false, error: e, message: signInErrorText(e) };
  }
  forgetReads();
  const user = {
    ...r.value.user,
    isOwner: r.value.isOwner === true,
    features: featureList(r.value.features ?? r.value.user.features),
  };
  await adopt(r.value, user);
  return { ok: true, user };
}

/**
 * Ask the server again whether this is the owner's account (GET /auth/me), and keep the answer with the session, so
 * the Admin section appears (or goes) without signing in again.
 */
export async function refreshOwner(): Promise<boolean> {
  if (!isSignedIn()) return false;
  const r = await callApi('/auth/me', {});
  if (!r.ok || !account) return account?.isOwner === true;
  const isOwner = r.value.isOwner === true;
  const features = featureList(r.value.features ?? r.value.user?.features);
  if (account.isOwner !== isOwner || (account.features ?? []).join() !== features.join()) {
    account = { ...account, isOwner, features };
    if (tokens.refreshToken)
      await writeLocalRow(SESSION_ROW, {
        refreshToken: tokens.refreshToken,
        user: account,
      } satisfies StoredSession);
    emit();
  }
  return isOwner;
}

/** The feature names the server sent, as a clean list (an older server sends none). */
function featureList(x: unknown): string[] {
  return Array.isArray(x) ? [...new Set(x.filter((f): f is string => typeof f === 'string'))].sort() : [];
}

/** Plan 44: ask the server what this account is (owner, features on) once more; the same call as refreshOwner. */
export const refreshAccount = refreshOwner;

/** Sign out: the server revokes this session, then this browser forgets it. Local data stays. */
export async function signOutAccount(): Promise<void> {
  if (isSignedIn() && tokens.accessToken) {
    await rawCall('/auth/logout', { refreshToken: tokens.refreshToken }, { token: tokens.accessToken }).catch(
      () => undefined,
    );
  }
  await clearSession();
}

/** Test hook: forget everything in memory (the stored row stays). */
export function resetSessionForTests(): void {
  tokens = {};
  account = undefined;
  loaded = undefined;
  refreshing = undefined;
  listeners.clear();
}

/** Test hook: what the session holds in memory. */
export function sessionTokensForTests(): Readonly<Tokens> {
  return { ...tokens };
}

/** This local user is the signed-in Orbit account: its data comes from the server, which also scores it. */
export function isServerUser(userId: string | undefined): boolean {
  return !!userId && isSignedIn() && accountUser()?.id === userId;
}
