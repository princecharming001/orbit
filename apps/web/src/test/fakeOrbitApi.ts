/**
 * An in-memory orbit-api for tests and the user simulation: every route the client calls, with sessions that expire
 * and rotate, sync pages, goals, scores, dossiers, sourcing, routes, replies, memory and settings. It answers through
 * a `fetch` the client is pointed at (setOrbitApiFetchForTests), so no test ever reaches a real server.
 */

import type {
  AdminOverview,
  AppFeedbackRow,
  BountyChat,
  CommunityMember,
  Dossier,
  DraftWords,
  DueItem,
  Friend,
  FriendCloseness,
  FriendIntroAsk,
  FriendInvite,
  FriendPreviewShare,
  FriendShare,
  FriendShareMode,
  FriendSuggestion,
  FriendsFindPerson,
  Goal,
  InboxListResponse,
  InviteSuggestion,
  MemoryItem,
  MemoryKind,
  NetworkPerson,
  NetworkVia,
  OptionalSource,
  OutreachSplitRequest,
  OutreachSplitResponse,
  ProposedGoal,
  ReplyClass,
  ReplyItem,
  SchoolGroup,
  SchoolGroupMember,
  SchoolGroupSlug,
  ServerDraft,
  SourceConnectCode,
  SourcedCandidate,
  SourceStates,
  StyleCard,
  VoiceNote,
  WarmHop,
  WarmPath,
  WarmUpRefusal,
  WarmUpRun,
} from '@orbit/core';
import {
  afterAcceptEarliest,
  afterAcceptHash,
  approvedCommentError,
  autoWarmUpSchedule,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  readiness,
  SOURCE_CONNECT_REASONS,
  setPersonTone,
} from '@orbit/core';
import { createRolesSim, type RolesSim } from '../engine/rolesSim';
import type { AccountUser } from '../integrations/orbitApi';
import { chatRows } from './fakeBounties';
import { createFakeComments, type FakeComments, handleComments } from './fakeComments';
import { createFakeCommunity, type FakeCommunity, handleCommunity, standingFor } from './fakeCommunity';

/** /zoom/notes and /meet/notes: the notes kept for the events asked about, the rest none. */
function callNotes(
  app: 'zoom' | 'google_meet',
  body: Record<string, unknown>,
  kept: Record<string, { meetingId: string; title: string; transcript?: string; summary?: string }>,
) {
  const events = (Array.isArray(body.events) ? body.events : []) as { id: string; startAt: string }[];
  const notes = events
    .filter((e) => kept[e.id])
    .map((e) => ({ app, eventId: e.id, startAt: e.startAt, ...kept[e.id]! }));
  return { notes, none: events.filter((e) => !kept[e.id]).map((e) => e.id) };
}

/**
 * Saves sourced candidates as /source/add does: each becomes a person with a chat at "to contact" (a save always
 * carries its card; an old `pipeline: false` is ignored), sent down with the next pull. Someone saved before keeps the
 * person they became and their chat.
 */
function saveSourced(
  state: FakeState,
  ids: string[],
  /** now, as ISO text */
  at: string,
): { id: string; displayName: string; chatId: string }[] {
  const uuid = () => crypto.randomUUID();
  const fresh: { id: string; displayName: string; chatId: string; from: SourcedCandidate }[] = [];
  const chats: { id: string; displayName: string; chatId: string }[] = [];
  const out: { id: string; displayName: string; chatId: string }[] = [];
  for (const id of ids) {
    const c = state.sourced.find((x) => x.id === id);
    if (!c) continue;
    let p = state.savedSourced.get(id);
    if (!p) {
      p = { id: uuid(), displayName: c.name, chatId: '' };
      state.savedSourced.set(id, p);
      fresh.push({ ...p, from: c });
    }
    if (!p.chatId) {
      p.chatId = uuid();
      chats.push(p);
    }
    out.push(p.chatId ? p : ({ id: p.id, displayName: p.displayName } as (typeof out)[number]));
  }
  if (!fresh.length && !chats.length) return out;
  state.pages.push({
    changes: {
      people: fresh.map((p) => ({
        id: p.id,
        userId: state.user.id,
        displayName: p.displayName,
        currentTitle: p.from.title,
        currentOrganizationRaw: p.from.org,
        // as the server keeps them (plan 31): the email the page gave, and a LinkedIn address when known
        primaryEmail: p.from.email ?? null,
        linkedinUrl: p.from.linkedinUrl ?? null,
        sources: ['manual'],
        createdAt: at,
        updatedAt: at,
      })),
      chats: chats.map((p) => ({
        id: p.chatId,
        userId: state.user.id,
        personId: p.id,
        stage: 'identified',
        stageEnteredAt: at,
        createdAt: at,
        updatedAt: at,
      })),
    },
  });
  return out;
}

export const FAKE_API_BASE = 'https://orbit-api.test/functions/v1/orbit-api';
/** The id of the signed-in student's own Google account in /sync/status (the primary one). */
export const FAKE_GOOGLE_PRIMARY_ID = '11111111-1111-4111-8111-111111111111';
/** The draft of Daniel's question that waits on the student: a uuid like every id the server mints, as the browser's rules expect. */
export const DANIEL_QUESTION_DRAFT = '0d2a7c4e-5b1f-4a9e-8c3d-0a11e10c0a7e';

export interface FakeCall {
  route: string;
  body: Record<string, unknown>;
  auth?: string;
  /** answered inside the app's one opening request (POST /open), not asked by itself */
  opening?: boolean;
  /** a page of changes that came with the status, not asked for by itself */
  withStatus?: boolean;
}

export interface FakeState {
  user: AccountUser;
  /** access tokens and when they expire (ms) */
  access: Map<string, number>;
  /** the refresh token that is currently valid (rotates on every refresh) */
  refresh: string | undefined;
  /** /sync/pull pages, served in order; the cursor is the index of the next page */
  pages: { changes: Record<string, Record<string, unknown>[]>; deleted?: Record<string, string[]> }[];
  pushed: { table: string; op: string; id: string; row?: Record<string, unknown> }[];
  /** how many opening requests came (POST /open) */
  opens: number;
  /** a server from before POST /open */
  noOpen?: boolean;
  /** push ids the server refuses, with the code */
  rejectPush: Map<string, string>;
  /**
   * The ids the server holds, when a test wants references checked as orbit-api does: a chat whose person, or a stage
   * change or note whose chat or people, is not here is refused with `missing_ref`; each upsert taken is added.
   */
  serverRows?: Set<string>;
  /** the reports the browser sent to POST /client-error (errorReport.ts), kept apart from `calls` */
  clientErrors: Record<string, unknown>[];
  /**
   * A server from before it kept the student's own LinkedIn messages: `write` on /drafts/approve is ignored, so a
   * draft made in the browser is not found.
   */
  ignoreWrite?: boolean;
  /** plan 40: how the student hears "Orbit is ready", the queue the network step waits on, and LinkedIn's stage */
  notify: {
    phone: string | null;
    country: string | null;
    emailOn: boolean;
    smsOn: boolean;
    notifiedAt: string | null;
    emailAvailable: boolean;
    smsAvailable: boolean;
    pending: number;
    linkedinStage?: 'relations' | 'chats' | 'done';
  };
  /** what POST /google/connect/finish says next */
  googleConnect?: import('@orbit/core').GoogleConnectFinishResponse;
  status: {
    counts: Record<string, number>;
    google: {
      status: string;
      backfill: { phase: string | null; done: number; total: number | null; stopped?: boolean } | null;
      /** what /sync/status reports as granted; the send scope lets the server send the account's email */
      scopes?: string[];
      /** 'composio' once its mail is connected that way */
      via?: string;
    };
    /**
     * Google accounts the student added after signing in (the primary is `google`): each is a row in /sync/status with
     * its own id, never primary. POST /google/accounts/disconnect removes one; the primary is refused with 409.
     */
    googleAccounts?: {
      id: string;
      email: string;
      status: string;
      lastSyncedAt?: string | null;
      backfill?: { phase: string | null; done: number; total: number | null } | null;
    }[];
    /** plan 35 B3: the marks /sync/status carries; left out, the fake answers like a server from before them */
    /** the server still sends an `autopilot` mark (a timestamp the database keeps); nothing reads it */
    marks?: { changed: string | null; linkedin: string | null; autopilot?: string | null };
  };
  goals: Goal[];
  /** /friends/network: who each of the student's own people knows, as the student's Orbit sees it, by person id */
  ownNetworks: Record<string, (FriendShare & { reason: string; youKnow: boolean })[]>;
  scores: Map<
    string,
    { score: number; band: string; explanation: string[]; closeTo?: { id: string; name: string }[] }
  >;
  labels: Map<string, number>;
  dossiers: Map<string, Dossier>;
  /** dossiers asked for that become ready on the next /research/get */
  researchQueue: Map<string, Dossier>;
  sourced: SourcedCandidate[];
  /** how many more messages /drafts/compose writes before it answers 429 (unset: no limit) */
  composeLeft?: number;
  /** who writes an outreach message ('template': the model's budget is used up) */
  composeBy?: ServerDraft['generatedBy'];
  /** what /drafts/words answers: the words, or a code to refuse with (`draft_hold`, `rate_limited`, …) */
  words?: Partial<DraftWords> | { code: string; message: string; status?: number };
  /** an email approved to go now is held as a draft for this reason, as the server's sendDraft does */
  emailHeld?: string;
  /** how /outreach/split sorts people, or the code it refuses with (unset: 502 upstream) */
  split?: ((ask: OutreachSplitRequest) => OutreachSplitResponse) | 'budget_exceeded' | 'unconfigured';
  /** who each sourced candidate became when it was saved (by /source/add or /source/connect), by recommendation id */
  savedSourced: Map<string, { id: string; displayName: string; chatId: string }>;
  /** every POST /source/search body, in order, for tests that check what a search asked */
  sourceSearches: Record<string, unknown>[];
  paths: Map<string, (WarmPath & { id: string; names: Record<string, string> })[]>;
  replies: ReplyItem[];
  /** what /inbox/list answers */
  inbox: InboxListResponse;
  drafts: Map<string, ServerDraft>;
  memories: MemoryItem[];
  pausedUntil: string | null | undefined;
  /** what /settings/profile keeps (users.settings and users.timezone on the server) */
  profile: {
    postalAddress: string | null;
    schedulingLink: string | null;
    timezone: string;
    /** the call link on booked invites (users.settings.meeting_link); unset is Google Meet */
    meetingLink?: 'zoom' | 'none';
    /** the student's own words (plan 24), as users.settings.about keeps them */
    about?: Record<string, unknown> | null;
    /** "Run warm-ups for me" (users.settings.warmup_auto): false is off, unset is on */
    warmUpAuto?: boolean;
    /** "Email me about bounty chats" (users.settings.bounty_emails): false is off, unset is on */
    bountyEmails?: boolean;
    /** "Email me about inviting friends" (users.settings.friends_emails): false is off, unset is on */
    friendsEmails?: boolean;
    /** which emails Orbit sends (users.settings.emails): unset is all */
    emails?: string;
  };
  /** what the next /memory/extract finds (each added like /memory/add) */
  extractable: { text: string; kind: MemoryKind }[];
  /** what /goals/infer proposes */
  proposals: ProposedGoal[];
  due: DueItem[];
  /**
   * The automated LinkedIn warm-up. `post` and `comment` are what the next /warmups/preview or /warmups/go makes
   * (post null: the person has no recent post); `refuse` answers a refusal instead (`refuseOnce`: the next call only,
   * then it goes through); `failOnce` answers the next call with that HTTP status; `started` keeps the comment each
   * Start arrived with, exactly (undefined: none sent, it waits for the OK); `approved` keeps each OK of a comment;
   * `runs` are the runs as the server holds them (advanceWarmup moves one and sends it down the pull).
   * `activity`: what the person's posts say (unset: active with a post, quiet without); `went` keeps what each
   * /warmups/go arrived with, `words` each change of the note or follow-up, `nows` each "Send request now".
   * `legacy`: runs are made in the shape from before the request was the last step (view, like, comment).
   */
  warmups: {
    post: { url?: string; excerpt: string } | null;
    comment: string | null;
    activity?: 'active' | 'quiet' | 'unknown';
    legacy?: boolean;
    went: {
      personId: string;
      source?: string;
      note?: string | null;
      followUp?: string | null;
      needsRequest?: boolean;
    }[];
    words: { warmupId: string; note?: string | null; followUp?: string | null }[];
    nows: string[];
    refuse?: WarmUpRefusal;
    refuseOnce?: WarmUpRefusal;
    failOnce?: number;
    previews: Map<string, { personId: string; hasPost: boolean }>;
    started: { warmupId: string; personId: string; comment?: string | null }[];
    approved: { warmupId: string; comment: string | null }[];
    stopped: string[];
    told: string[];
    runs: WarmUpRun[];
  };
  /** what the Chrome extension brought; undefined is a server that does not say */
  extension?: { connections: number; lastImportAt: string | null } | null;
  /** /membership offers going on without paying */
  freeTier?: boolean;
  /** `sendError`: what the server's LinkedIn send answers with instead of sending (`linkedin_note_too_long`, ...) */
  linkedin: {
    status: string;
    relations: number;
    sendError?: string;
    /** who /linkedin/search finds (matched on the typed words), and a reason it answers with instead */
    found?: {
      memberId: string;
      name: string;
      headline?: string;
      distance?: number;
      profileUrl?: string;
      mutualCount?: number;
    }[];
    searchReason?: 'limit' | 'error';
    searches?: string[];
    /**
     * POST /discover/refresh: who Discover's searches for the student's goals find (each person once, never anyone
     * already sent or in `exclude`), what it answers with instead (`budget`, `limit`, `error`), the asks it got, and
     * the member ids it has sent (as the server marks them shown)
     */
    discover?: {
      memberId: string;
      name: string;
      headline?: string;
      distance?: number;
      profileUrl?: string;
      mutualCount?: number;
    }[];
    discoverReason?: 'budget' | 'limit' | 'error';
    discoverAsks?: Record<string, unknown>[];
    discoverShown?: string[];
    /**
     * POST /source/connect: the recommendations a connection request went out for (one each, however often asked),
     * and what LinkedIn answers with instead of taking a request (`weekly_limit`, `profile_not_found`, ...)
     */
    connects?: string[];
    connectError?: SourceConnectCode;
  };
  /** what /people/history answers per person (empty lists otherwise) */
  history: Map<
    string,
    {
      threads: Record<string, unknown>[];
      messages: Record<string, unknown>[];
      events: Record<string, unknown>[];
    }
  >;
  deleted: boolean;
  /** routes that answer 503 unconfigured */
  unconfigured: Set<string>;
  /** the student's target companies, for a friend's "at your targets" count (plan 29 A1) */
  targets: string[];
  /** friends (plan 29 A): each with the people they share with the student */
  friends: FakeFriend[];
  /** school groups: who is in each, whether the student is, and what a join would rest on */
  groups: FakeGroup[];
  /** the forums and bounties inside the groups, and the student's ELO */
  community: FakeCommunity;
  friendInvites: FriendInvite[];
  /** finding friends (plan 37 follow-up): who is suggested, who can be found by email, and the standing link */
  friendFinder: {
    onOrbit: (FriendSuggestion & { email: string })[];
    others: (FriendSuggestion & { email: string })[];
    toInvite: InviteSuggestion[];
    linkCode: string;
    requests: string[];
    invitedPeople: string[];
  };
  /** what the student shares back with every friend, unless a friend has their own setting */
  friendShareMode: FriendShareMode;
  friendCompanyDomains: string[];
  /** the student's own projection, as a friend would see it (/friends/preview) */
  ownShares: FriendPreviewShare[];
  /** intros asked of friends and asked by them, both directions */
  friendAsks: FriendIntroAsk[];
  /** the friends (by user id) the student is connected to on LinkedIn: an ask goes to them there too */
  linkedinFriends: string[];
  /** the asks that went out on LinkedIn, in order: the friend's user id and the ask's id */
  linkedinAsks: { friendUserId: string; askId: string }[];
  /** what /voice answers; relearnRequests counts /voice/relearn calls */
  voice: {
    card?: StyleCard;
    cardProse: string[];
    notes: VoiceNote[];
    soundsLikeYou: number | null;
    relearnedAt: string | null;
    relearnRequests: number;
  };
  /** POST /chat/feedback: the ratings kept, by "<conversationId>:<turnId>", as the server's table holds them */
  chatFeedback: Map<
    string,
    { conversationId: string; turnId: string; rating: -1 | 1; comment: string | null; context: unknown }
  >;
  /** plan 43: what GET /sources answers (Orbit offers nothing, whatever the server lists) */
  sources: {
    offered: OptionalSource[];
    states: SourceStates;
  };
  /** plan 43: the signed-in account is the owner's (isOwner beside the user on /auth/session and /auth/me) */
  isOwner: boolean;
  /**
   * plan 44 §9.4: the features the owner switched on for everyone (the public switch); the owner's Launch row
   * (GET /admin/features, PUT /admin/features/:feature) reads and changes it. What /auth/session and /auth/me send
   * beside the user is this list, plus every feature for the owner's own account, who tries one before it is launched
   */
  features: string[];
  /**
   * plan 44: the Roles routes, answered from the sample roles the demo uses (engine/rolesSim): a profile read from the
   * lines sent, a search read 10 at a time, Saved, Watch and a pasted posting scored now. Tests switch the model off
   * (`roles.setModelOff`) or take a posting down (`roles.close`).
   */
  roles: RolesSim;
  /** every /roles/* call, with its body, in order */
  roleCalls: { route: string; body: Record<string, unknown> }[];
  /** plan 46: the Comments routes (the owner's alone until it is launched) */
  comments: FakeComments;
  /** the owner's stop buttons (GET /admin/switches, PUT /admin/switches/:name): the ones turned off, and what waits */
  stops: { off: string[]; held: Record<string, number> };
  /** the owner's dashboard (POST /admin/overview), by the days asked for, and the "/fb" notes; 404 for anyone else */
  overview: (days: number, others: boolean) => AdminOverview;
  notes: AppFeedbackRow[];
  /**
   * Zoom and Google Meet. `zoom.configured` false: the owner has not stored Zoom's keys (status says so, the rest is
   * 503). `notes`: what /zoom/notes and /meet/notes find, by the browser's event id; the rest are none.
   */
  callApps: {
    zoom: {
      configured: boolean;
      status: 'not_connected' | 'active' | 'needs_reauth' | 'error';
      email?: string;
      notes: Record<string, { meetingId: string; title: string; transcript?: string; summary?: string }>;
      meetings: { topic: string; startAt: string; minutes: number; timezone?: string }[];
    };
    meet: {
      /** the owner turned Meet transcripts on (ORBIT_MEET_TRANSCRIPTS) */
      configured: boolean;
      status: 'not_connected' | 'needs_consent' | 'active' | 'needs_reauth';
      /** Google has given the Meet permission (else connect answers a consent url) */
      granted: boolean;
      notes: Record<string, { meetingId: string; title: string; transcript?: string }>;
    };
  };
}

/** One of a friend's shared people in the fake, plus the student's own row for the same human when they have one. */
export interface FakeFriendShare extends FriendShare {
  /** the identity join of plan 29 A2.6: the student's person id for the same human */
  matchesPersonId?: string;
}

/** A friend in the fake: the row the tab shows, with the people behind the counts and what the friend shares. */
export interface FakeFriend extends Omit<Friend, 'shares' | 'atTargets' | 'knowsAt' | 'network'> {
  people: FakeFriendShare[];
  /** what the friend shares with the student */
  theirMode: FriendShareMode;
  theirCompanyDomains: string[];
  /** an import of theirs is still running (LinkedIn's first pass, Gmail's backfill): their line says so */
  syncing?: boolean;
}

/** A classmate in a school group in the fake, with the people they share with its members. */
export interface FakeGroupMember extends SchoolGroupMember {
  people: FakeFriendShare[];
}

/** A school group in the fake. */
export interface FakeGroup {
  /** what the card counts; the members' people when not set */
  connections?: number;
  slug: SchoolGroupSlug;
  joined: boolean;
  verifiedBy?: 'email' | 'open';
  proof: SchoolGroup['proof'];
  yours: boolean;
  /** the other members, never the student */
  members: FakeGroupMember[];
  /** a join is refused this way (the school could not be shown): the server's code and words */
  refuse?: { status: number; code: string; message: string };
}

export interface FakeOrbitApi {
  base: string;
  fetch: typeof fetch;
  calls: FakeCall[];
  state: FakeState;
  /** the routes called, in order */
  routes(): string[];
  /** move the fake clock (access tokens expire by it) */
  advance(ms: number): void;
  /** a login code /auth/session accepts */
  code: string;
}

const uuid = () => crypto.randomUUID();
const iso = (ms: number) => new Date(ms).toISOString();

export function fakeAccountUser(over: Partial<AccountUser> = {}): AccountUser {
  return {
    id: '7d0c4a52-6c38-4a8e-9a55-1f2e3d4c5b6a',
    email: 'maya@cornell.edu',
    fullName: 'Maya Lin',
    firstName: 'Maya',
    lastName: 'Lin',
    avatarUrl: null,
    school: 'Cornell University',
    gradYear: 2027,
    timezone: 'America/New_York',
    autonomyLevel: 0,
    settings: {},
    onboarding: {},
    createdAt: '2026-10-01T12:00:00.000Z',
    ...over,
  };
}

/** A made-up few weeks of Orbit for the owner's dashboard, the same every time for the same day. */
export function sampleOverview(days: number, others = false): AdminOverview {
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const share = others ? 0.6 : 1;
  const daily = Array.from({ length: 2 * days }, (_, i) => {
    const back = 2 * days - 1 - i;
    const wave = (k: number) => Math.abs(Math.sin((back + 1) * k));
    return {
      day: new Date(today - back * 86_400_000).toISOString().slice(0, 10),
      usd: Math.round((0.4 + wave(0.7) * 1.6 + (back === 3 ? 2 : 0)) * share * 100) / 100,
      active: 1 + Math.round(wave(0.4) * 5),
      signups: back % 6 === 0 ? 2 : 0,
      sent: Math.round(wave(0.9) * 7),
      replied: back % 4 === 0 ? 1 : 0,
      asked: Math.round(wave(0.5) * 24),
      feedback: back % 9 === 0 ? 1 : 0,
    };
  });
  const shown = daily.slice(-days);
  const total = shown.reduce((n, d) => n + d.usd, 0);
  const tasks: [string, number][] = [
    ['chat', 0.55],
    ['comment_write', 0.2],
    ['compose', 0.15],
    ['search', 0.1],
  ];
  const at = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  return {
    days,
    from: shown[0]!.day,
    daily,
    active: { now: 9, before: 6 },
    spend: shown.flatMap((d) =>
      tasks.map(([operation, k]) => ({
        day: d.day,
        provider: operation === 'search' ? 'exa' : 'anthropic',
        operation,
        usd: d.usd * k,
        calls: 4,
      })),
    ),
    monthUsd: 31.4,
    monthlyCents: 8500,
    funnel: { signedUp: 24, connected: 19, sent: 11, replied: 6, paying: 3 },
    students: ['Alex Kim', 'Sam Lee', 'Priya Shah', 'Jordan Bell', 'Noor Haddad'].map((name, i) => ({
      id: `student-${i}`,
      name,
      email: `${name.toLowerCase().replace(' ', '.')}@example.edu`,
      joined: at(24 * (i + 3)),
      seen: i === 4 ? null : at(1 + i * 30),
      usd: (total * (5 - i)) / 20,
      sent: Math.max(0, 9 - i * 3),
      asked: 40 - i * 9,
      linkedin: i < 3,
      google: i < 4,
      paying: i < 2,
    })),
    openFeedback: 0,
    jobs: { runs: 434, failing: [{ kind: 'sync.calendar', errors: 11, last: 'never finished' }] },
    reconnect: [{ name: 'Sam Lee', email: 'sam.lee@example.edu', provider: 'google' }],
  };
}

export function createFakeOrbitApi(
  opts: { base?: string; user?: AccountUser; now?: number; accessTtlMs?: number } = {},
): FakeOrbitApi {
  const base = opts.base ?? FAKE_API_BASE;
  // the client checks expiry against Date.now(), so the fake's clock starts there (tests move both together)
  let clock = opts.now ?? Date.now();
  const ttl = opts.accessTtlMs ?? 60 * 60_000;
  const calls: FakeCall[] = [];
  const state: FakeState = {
    user: opts.user ?? fakeAccountUser(),
    access: new Map(),
    refresh: undefined,
    pages: [],
    pushed: [],
    opens: 0,
    rejectPush: new Map(),
    clientErrors: [],
    warmups: {
      post: {
        url: 'https://www.linkedin.com/posts/priya-rao_onboarding-activity-7332661864792854528-hcGT',
        excerpt: 'New analysts should ship something real in their first week.',
      },
      comment: 'Did the week one rule hold once the team passed twenty people?',
      went: [],
      words: [],
      nows: [],
      previews: new Map(),
      started: [],
      approved: [],
      stopped: [],
      told: [],
      runs: [],
    },
    notify: {
      phone: null,
      country: null,
      emailOn: true,
      smsOn: false,
      notifiedAt: null,
      emailAvailable: true,
      smsAvailable: true,
      pending: 0,
    },
    status: {
      counts: { people: 0, messages: 0, threads: 0, ties: 0, goals: 0, chats: 0, drafts: 0 },
      google: { status: 'active', backfill: { phase: 'recent', done: 0, total: null } },
    },
    goals: [],
    ownNetworks: {},
    scores: new Map(),
    labels: new Map(),
    dossiers: new Map(),
    researchQueue: new Map(),
    sourced: [],
    savedSourced: new Map(),
    sourceSearches: [],
    paths: new Map(),
    replies: [],
    inbox: { items: [], email: 'ok', linkedin: 'ok' },
    drafts: new Map(),
    memories: [],
    pausedUntil: undefined,
    profile: { postalAddress: null, schedulingLink: null, timezone: 'America/New_York' },
    extractable: [],
    proposals: [],
    due: [],
    linkedin: { status: 'not_connected', relations: 0 },
    history: new Map(),
    deleted: false,
    unconfigured: new Set(),
    targets: [],
    friends: [],
    groups: [
      { slug: 'berkeley', joined: false, proof: 'none', yours: false, members: [] },
      { slug: 'stanford', joined: false, proof: 'none', yours: false, members: [] },
      { slug: 'hustlers', joined: false, proof: 'open', yours: true, members: [] },
    ],
    community: createFakeCommunity(),
    friendInvites: [],
    friendFinder: {
      onOrbit: [
        {
          userId: 'u_jordan',
          name: 'Jordan Ellis',
          email: 'jordan@cornell.edu',
          avatarUrl: null,
          headline: 'Product Manager at Notion',
          connections: 2_840,
          reason: 'In your contacts',
          state: 'none',
        },
        {
          userId: 'u_priya',
          name: 'Priya Shah',
          email: 'priya@cornell.edu',
          avatarUrl: null,
          headline: "Cornell '27",
          connections: 412,
          reason: '2 mutual friends',
          state: 'incoming',
          friendshipId: 'fs_priya',
        },
        {
          userId: 'u_marcus',
          name: 'Marcus Wei',
          email: 'marcus@cornell.edu',
          avatarUrl: null,
          headline: "Cornell '26",
          linkedinUrl: 'https://www.linkedin.com/in/marcus-wei',
          connections: 7_600,
          reason: "Cornell '26",
          state: 'none',
        },
      ],
      others: [
        {
          userId: 'u_noor',
          name: 'Noor Haddad',
          email: 'noor@example.org',
          avatarUrl: null,
          headline: 'Analyst at Evercore',
          connections: 150,
          reason: 'On Orbit',
          state: 'none',
        },
      ],
      toInvite: [
        {
          personId: 'p_inv_sam',
          name: 'Sam Okafor',
          photoUrl: null,
          headline: 'Engineer at Ramp',
          reason: 'You know them well',
          via: 'email',
        },
        {
          personId: 'p_inv_lee',
          name: 'Lee Park',
          photoUrl: null,
          headline: null,
          reason: 'Cornell alum',
          via: 'linkedin',
        },
      ],
      linkCode: 'standinglink0000000001',
      requests: [],
      invitedPeople: [],
    },
    friendShareMode: 'all',
    friendCompanyDomains: [],
    ownShares: [],
    friendAsks: [],
    linkedinFriends: [],
    linkedinAsks: [],
    voice: { cardProse: [], notes: [], soundsLikeYou: null, relearnedAt: null, relearnRequests: 0 },
    chatFeedback: new Map(),
    sources: { offered: [], states: {} },
    isOwner: false,
    features: [],
    roles: createRolesSim({ now: () => new Date(clock) }),
    roleCalls: [],
    comments: createFakeComments(),
    stops: { off: [], held: {} },
    overview: sampleOverview,
    notes: [],
    callApps: {
      zoom: { configured: true, status: 'not_connected', notes: {}, meetings: [] },
      meet: { configured: true, status: 'not_connected', granted: false, notes: {} },
    },
  };
  const code = 'good-code';

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const error = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
    json(status, { error: { code, message } }, headers);

  const issue = () => {
    const accessToken = `at_${uuid()}`;
    const refreshToken = `rt_${uuid()}`;
    state.access.set(accessToken, clock + ttl);
    state.refresh = refreshToken;
    return { accessToken, refreshToken, expiresAt: iso(clock + ttl) };
  };

  const authed = (req: Request): boolean => {
    const h = req.headers.get('authorization') ?? '';
    const t = h.replace(/^Bearer /, '');
    const exp = state.access.get(t);
    return !!exp && exp > clock;
  };

  const addMemory = (text: string, kind: MemoryKind, personId?: string) => {
    const dup = state.memories.find((m) => m.text.toLowerCase() === text.toLowerCase());
    if (dup) {
      dup.lastSeenAt = iso(clock);
      return { memory: dup, deduped: true };
    }
    const m: MemoryItem = {
      id: uuid(),
      kind,
      text,
      personId: personId ?? null,
      importance: 0.5,
      createdAt: iso(clock),
      lastSeenAt: iso(clock),
    };
    state.memories.push(m);
    return { memory: m, deduped: false };
  };

  /**
   * Start a preview of the fake's warm-ups, as the server's startWarmup: `comment` approved (text, or null to leave it
   * out), or undefined to leave the drafted comment waiting for the student's OK.
   */
  const startFake = (
    id: string,
    comment: string | null | undefined,
    words: { note?: string | null; followUp?: string | null; needsRequest?: boolean } = {},
  ) => {
    const w = state.warmups;
    const pre = w.previews.get(id)!;
    const decided = comment !== undefined;
    const withComment = !!w.legacy && pre.hasPost && (decided ? comment !== null : !!w.comment);
    const activity = w.activity ?? (pre.hasPost ? 'active' : 'quiet');
    const active = activity === 'active';
    const needsRequest = words.needsRequest !== false;
    const sched = autoWarmUpSchedule({
      now: new Date(clock),
      tz: state.profile.timezone,
      hasPost: pre.hasPost && active,
      needsRequest,
      active,
      random: () => 0,
    });
    if (w.legacy) {
      // a run from before the request was its last step: the view, the like, and a comment the day after
      sched.steps = sched.steps.filter((x) => x.kind !== 'connect' && x.kind !== 'message');
      if (withComment) {
        const last = sched.steps[sched.steps.length - 1]!;
        sched.steps.push({
          id: `w${sched.steps.length + 1}`,
          seq: sched.steps.length + 1,
          kind: 'comment_post',
          dueAt: new Date(Date.parse(last.dueAt) + 86_400_000).toISOString(),
        });
      }
      sched.readyAt = sched.steps[sched.steps.length - 1]!.dueAt;
    }
    const tidy = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const run: WarmUpRun = {
      id,
      userId: state.user.id,
      personId: pre.personId,
      status: 'running',
      ...(pre.hasPost && active && w.post
        ? { post: { ...w.post, topic: 'new analysts shipping in week one' } }
        : {}),
      comment: decided && w.legacy ? comment : null,
      ...(decided && w.legacy ? { commentApprovedAt: iso(clock) } : {}),
      ...(!decided && withComment && w.comment ? { commentDraft: w.comment } : {}),
      ...(w.legacy
        ? {}
        : {
            note: needsRequest ? tidy(words.note) : null,
            followUp: needsRequest ? tidy(words.followUp) : null,
            activity,
          }),
      steps: sched.steps.map((x) => ({
        id: uuid(),
        seq: x.seq,
        kind: x.kind,
        dueAt: x.dueAt,
        status: 'pending' as const,
        attempts: 0,
      })),
      startedAt: iso(clock),
      readyAt: sched.readyAt,
      updatedAt: iso(clock),
    };
    w.previews.delete(id);
    w.started.push({ warmupId: id, personId: pre.personId, ...(decided ? { comment } : {}) });
    w.runs.push(run);
    return { ok: true as const, run };
  };

  const handle = async (route: string, body: Record<string, unknown>, req: Request): Promise<Response> => {
    if (state.unconfigured.has(route))
      return json(
        503,
        { error: { code: 'unconfigured', message: 'not configured', missing: ['EXA_API_KEY'] } },
        { 'x-orbit-connector': 'unconfigured' },
      );
    // what this account is shown: what is offered to everyone, and for the owner every feature (the real
    // _shared/features.ts featuresShownTo)
    const shownFeatures = () =>
      state.isOwner ? [...new Set([...state.features, 'roles', 'comments', 'assistants'])] : state.features;
    // sign-in and sessions
    if (route === '/auth/session') {
      if (body.code !== code)
        return error(401, 'unauthorized', 'that sign-in link has expired; sign in again');
      return json(200, { ...issue(), user: state.user, isOwner: state.isOwner, features: shownFeatures() });
    }
    if (route === '/auth/refresh') {
      if (!state.refresh || body.refreshToken !== state.refresh)
        return error(401, 'unauthorized', 'the session has ended; sign in again');
      return json(200, issue());
    }
    if (!authed(req)) return error(401, 'unauthorized', 'sign in again');
    // plan 29: routes with a path parameter, matched before the table
    const friendShares = route.match(/^\/friends\/shares\/([^/]+)$/);
    // the body form the client posts: the same answer as the id in the path
    const sharesFor = friendShares
      ? decodeURIComponent(friendShares[1]!)
      : route === '/friends/shares' && typeof body.friendUserId === 'string'
        ? body.friendUserId
        : undefined;
    if (sharesFor) {
      const f = sharer(state, sharesFor);
      if (!f || f.theirMode === 'none')
        return error(403, 'forbidden', 'not a friend or a classmate who shares with you');
      const param = (name: string) =>
        (
          new URL(req.url).searchParams.get(name) ??
          (typeof body[name] === 'string' ? (body[name] as string) : '')
        )
          .trim()
          .toLowerCase();
      const company = param('company');
      const q = param('q');
      const personId = param('personId');
      const offset = /^c\d+$/.test(param('cursor')) ? Number(param('cursor').slice(1)) : 0;
      // the server's page: narrowed by company, by words or to one person; the closest first, those at the student's
      // targets ahead of the rest, then by name
      const wanted = new Set(state.targets.map((t) => t.toLowerCase()));
      const atTarget = (s: FakeFriendShare) => (s.company && wanted.has(s.company.toLowerCase()) ? 0 : 1);
      const all = visibleShares(f)
        .filter(
          (s) =>
            (!company ||
              s.company?.toLowerCase() === company ||
              s.companyDomain?.toLowerCase() === company) &&
            (!q || [s.displayName, s.company, s.title].some((x) => x?.toLowerCase().includes(q))) &&
            (!personId || s.personId === personId) &&
            s.closeness >= Number(body.minCloseness ?? 1),
        )
        .sort(
          (a, b) =>
            b.closeness - a.closeness ||
            atTarget(a) - atTarget(b) ||
            a.displayName.localeCompare(b.displayName),
        );
      return json(200, {
        friendUserId: f.userId,
        shares: all.slice(offset, offset + 50).map(publicShare),
        total: all.length,
        nextCursor: offset + 50 < all.length ? `c${offset + 50}` : null,
        // the first page of everyone says where an ask of them would go, like the server
        ...(!company && !q && !personId && !offset
          ? state.linkedinFriends.includes(f.userId)
            ? { linkedin: true }
            : { linkedin: false, notOnLinkedin: 'not_a_connection' }
          : {}),
      });
    }
    // an ask that waits in Orbit alone, sent to the friend on LinkedIn
    const askSend = route.match(/^\/friends\/asks\/([^/]+)\/send$/);
    const sendId = askSend
      ? askSend[1]
      : route === '/friends/asks/send' && typeof body.id === 'string'
        ? body.id
        : undefined;
    if (sendId) {
      const ask = state.friendAsks.find((a) => a.id === sendId && a.askerUserId === state.user.id);
      if (!ask) return error(404, 'not_found', 'no such ask');
      if (ask.status !== 'asked') return error(409, 'already_answered', 'that ask was answered');
      if (ask.sent) return json(200, { ask });
      if (!state.linkedinFriends.includes(ask.friendUserId))
        return json(200, { ask, notSent: 'not_a_connection' });
      ask.sent = { channel: 'linkedin', at: iso(clock) };
      state.linkedinAsks.push({ friendUserId: ask.friendUserId, askId: ask.id });
      return json(200, { ask });
    }
    const askRespond = route.match(/^\/friends\/asks\/([^/]+)\/respond$/);
    const respondTo = askRespond
      ? askRespond[1]
      : route === '/friends/asks/respond' && typeof body.id === 'string'
        ? body.id
        : undefined;
    if (respondTo) {
      const ask = state.friendAsks.find((a) => a.id === respondTo && a.friendUserId === state.user.id);
      if (!ask) return error(404, 'not_found', 'no such ask');
      if (ask.status !== 'asked') return error(409, 'already_answered', 'that ask was answered');
      ask.answeredAt = iso(clock);
      if (body.action === 'decline') {
        ask.status = 'declined';
        return json(200, { ask, draft: null });
      }
      if (body.action !== 'forward') return error(400, 'bad_request', 'action is forward or decline');
      const id = uuid();
      const d = draftRow(
        id,
        ask.targetPersonId,
        'gmail',
        typeof body.body === 'string' && body.body.trim()
          ? body.body
          : `Hi ${ask.targetName.split(' ')[0]},\n\nI'd like to introduce you to ${ask.askerName}, who asked me for an intro and would love to talk with you.\n\nCc'ing ${ask.askerName.split(' ')[0]} so you two can take it from here. No worries if now isn't a good time.\n\n${state.user.firstName ?? ''}`,
        clock,
      );
      d.subject = `Intro: ${ask.askerName.split(' ')[0]} and ${ask.targetName.split(' ')[0]}`;
      state.drafts.set(id, d);
      ask.status = 'forwarded';
      ask.forwardedDraftId = id;
      return json(200, { ask, draft: d });
    }
    if (route === '/sources') {
      if (req.method !== 'GET') return error(405, 'method_not_allowed', 'use GET');
      // the server's shape: each offered source as {state, offSince?, shareFollows}
      const states = Object.fromEntries(
        state.sources.offered.map((s) => [
          s,
          { state: state.sources.states[s] ?? 'not_connected', shareFollows: false },
        ]),
      );
      return json(200, { offered: state.sources.offered, states });
    }
    // plan 44 §9.4: the owner's switch for a feature; anyone else is refused
    const adminFeature = route.match(/^\/admin\/features\/([^/]+)$/);
    if (route === '/admin/features' || adminFeature) {
      if (!state.isOwner) return error(403, 'forbidden', 'Only the owner of this Orbit can do this.');
      if (route === '/admin/features')
        return json(200, {
          features: ['roles', 'comments', 'assistants'].map((feature) => ({
            feature,
            offered: state.features.includes(feature),
          })),
        });
      if (req.method !== 'PUT') return error(405, 'method_not_allowed', 'use PUT');
      const name = decodeURIComponent(adminFeature![1]!);
      if (name !== 'roles' && name !== 'comments') return error(404, 'not_found', 'no such feature');
      state.features = body.offered
        ? [...new Set([...state.features, name])]
        : state.features.filter((f) => f !== name);
      return json(200, { ok: true });
    }
    // the owner's dashboard and the "/fb" notes; the routes are not there for anyone else
    if (route === '/admin/overview' || route.startsWith('/admin/feedback')) {
      if (!state.isOwner) return error(404, 'not_found', 'not found');
      if (route === '/admin/overview')
        return json(200, {
          ...state.overview(Number(body.days), body.others === true),
          openFeedback: state.notes.filter((n) => !n.doneAt).length,
        });
      if (route === '/admin/feedback') return json(200, { rows: state.notes });
      if (route === '/admin/feedback/done') {
        const note = state.notes.find((n) => n.id === body.id);
        if (!note) return error(404, 'not_found', 'not found');
        note.doneAt = body.done ? new Date().toISOString() : undefined;
        return json(200, { ok: true });
      }
    }
    // the owner's stop buttons; anyone else is refused
    const adminSwitch = route.match(/^\/admin\/switches\/([^/]+)$/);
    if (route === '/admin/switches' || adminSwitch) {
      if (!state.isOwner) return error(403, 'forbidden', 'Only the owner of this Orbit can do this.');
      const names = ['sends', 'auto_sends', 'warmups', 'signups'];
      if (route === '/admin/switches')
        return json(200, {
          switches: names.map((name) => ({
            name,
            on: !state.stops.off.includes(name),
            held: state.stops.held[name] ?? 0,
          })),
        });
      if (req.method !== 'PUT') return error(405, 'method_not_allowed', 'use PUT');
      const name = decodeURIComponent(adminSwitch![1]!);
      if (!names.includes(name)) return error(404, 'not_found', 'no such switch');
      if (typeof body.on !== 'boolean') return error(400, 'bad_request', 'on is true or false');
      state.stops.off = body.on
        ? state.stops.off.filter((s) => s !== name)
        : [...new Set([...state.stops.off, name])];
      const resumed = body.on ? (state.stops.held[name] ?? 0) : 0;
      if (body.on) delete state.stops.held[name];
      return json(200, { ok: true, resumed });
    }
    // plan 44: Roles, only while the owner offers it
    if (route.startsWith('/roles/')) {
      state.roleCalls.push({ route, body });
      if (!shownFeatures().includes('roles')) return error(404, 'not_offered', 'Roles is not offered yet.');
      const r = await state.roles.handle(route, body);
      return r.ok ? json(200, r.value) : error(r.status, r.code, r.message);
    }
    // plan 46: Comments, only while it is offered (to the owner always)
    if (route.startsWith('/comments/')) {
      if (!shownFeatures().includes('comments'))
        return error(404, 'not_offered', 'Comments is not offered yet.');
      const r = handleComments(state.comments, route, body, new Date(clock));
      return json(r.status, r.body);
    }
    // Zoom and Google Meet: notes from the call, and Zoom meetings for booked calls
    if (route.startsWith('/zoom/')) {
      const z = state.callApps.zoom;
      if (route === '/zoom/status')
        return json(200, {
          configured: z.configured,
          status: z.configured ? z.status : 'not_connected',
          ...(z.configured && z.email && z.status !== 'not_connected' ? { email: z.email } : {}),
        });
      if (!z.configured)
        return json(
          503,
          { error: { code: 'unconfigured', message: 'Zoom is not set up', missing: ['ZOOM_CLIENT_ID'] } },
          { 'x-orbit-connector': 'unconfigured' },
        );
      if (route === '/zoom/connect/start')
        return json(200, { url: 'https://zoom.test/oauth/authorize?state=fake' });
      if (route === '/zoom/disconnect') {
        z.status = 'not_connected';
        return json(200, { ok: true, revokedAtZoom: true });
      }
      if (z.status === 'needs_reauth') return error(409, 'needs_reauth', 'sign in with Zoom again');
      if (z.status !== 'active') return error(409, 'not_connected', 'Zoom is not connected');
      if (route === '/zoom/notes') return json(200, callNotes('zoom', body, z.notes));
      if (route === '/zoom/meetings') {
        z.meetings.push(body as (typeof z.meetings)[number]);
        return json(200, {
          joinUrl: `https://zoom.us/j/8${String(z.meetings.length).padStart(10, '0')}`,
          meetingId: '1',
        });
      }
    }
    if (route.startsWith('/meet/')) {
      const m = state.callApps.meet;
      const status = () => (m.status === 'active' && !m.granted ? 'needs_consent' : m.status);
      if (!m.configured && route.startsWith('/meet/') && route !== '/meet/status')
        return error(503, 'unconfigured', 'Google Meet is not set up', {
          'x-orbit-connector': 'unconfigured',
        });
      if (route === '/meet/status')
        return json(200, {
          configured: m.configured,
          status: m.configured ? status() : 'not_connected',
          ...(m.status !== 'not_connected' ? { email: state.user.email } : {}),
        });
      if (route === '/meet/connect/start') {
        m.status = 'active';
        return json(
          200,
          m.granted
            ? { connected: true }
            : { connected: false, url: 'https://accounts.google.test/o/oauth2/v2/auth' },
        );
      }
      if (route === '/meet/disconnect') {
        m.status = 'not_connected';
        return json(200, { ok: true });
      }
      if (route === '/meet/notes') {
        const st = status();
        if (st !== 'active') return error(409, st, 'Google Meet is not ready');
        return json(200, callNotes('google_meet', body, m.notes));
      }
    }
    switch (route) {
      // finding friends (plan 37 follow-up)
      case '/friends/suggest': {
        const ff = state.friendFinder;
        const view = (x: FriendSuggestion & { email: string }): FriendSuggestion => {
          const { email: _e, ...rest } = x;
          return ff.requests.includes(x.userId) ? { ...rest, state: 'requested' } : rest;
        };
        // batches like the server's: 30 on Orbit, 24 to invite, after the ones already shown
        const skip = (k: string) =>
          Number.isInteger(body[k]) && (body[k] as number) > 0 ? (body[k] as number) : 0;
        const orbit = ff.onOrbit.filter((x) => x.state !== 'incoming').map(view);
        const invite = ff.toInvite.filter((p) => !ff.invitedPeople.includes(p.personId));
        const [so, si] = [skip('onOrbitShown'), skip('toInviteShown')];
        return json(200, {
          onOrbit: orbit.slice(so, so + 30),
          toInvite: invite.slice(si, si + 24),
          moreOnOrbit: orbit.length > so + 30,
          moreToInvite: invite.length > si + 24,
        });
      }
      case '/friends/search': {
        const q = typeof body.q === 'string' ? body.q.trim().toLowerCase() : '';
        if (q.length < 2) return error(400, 'bad_request', 'type at least two letters');
        const ff = state.friendFinder;
        const hits = q.includes('@')
          ? [...ff.onOrbit, ...ff.others].filter((x) => x.email === q)
          : ff.onOrbit.filter((x) => x.name.toLowerCase().includes(q));
        return json(200, {
          results: hits.map(({ email: _e, ...x }) =>
            ff.requests.includes(x.userId) ? { ...x, state: 'requested' } : x,
          ),
        });
      }
      case '/friends/request': {
        const ff = state.friendFinder;
        const who = [...ff.onOrbit, ...ff.others, ...state.groups.flatMap((g) => g.members)].find(
          (x) => x.userId === body.userId,
        );
        if (!who) return error(404, 'not_found', 'no such person on Orbit');
        if (!ff.requests.includes(who.userId)) ff.requests.push(who.userId);
        return json(200, { friendshipId: `fs_${who.userId}`, name: who.name });
      }
      case '/friends/link': {
        const ff = state.friendFinder;
        if (body.reset === true) ff.linkCode = uuid().replace(/-/g, '').slice(0, 22);
        return json(200, {
          code: ff.linkCode,
          link: `https://tryorbit.today/friends/join/${ff.linkCode}`,
          expiresAt: iso(clock + 90 * 24 * 3600_000),
        });
      }
      // school groups
      case '/friends/groups/forum':
      case '/friends/groups/forum/posts':
      case '/friends/groups/forum/thread':
      case '/friends/groups/forum/post':
      case '/friends/groups/forum/vote':
      case '/friends/groups/forum/edit':
      case '/friends/groups/forum/delete':
      case '/friends/groups/forum/report':
      case '/friends/groups/bounties':
      case '/friends/groups/bounty':
      case '/friends/groups/bounty/bio':
      case '/friends/groups/bounty/edit':
      case '/friends/groups/bounty/offer':
      case '/friends/groups/bounty/claim':
      case '/friends/groups/bounty/withdraw':
      case '/friends/groups/bounty/pass':
      case '/friends/groups/bounty/resolve':
      case '/friends/groups/bounty/reopen':
      case '/friends/groups/bounty/extend':
      case '/friends/groups/bounty/cancel':
      case '/friends/groups/bounty/report':
      case '/friends/bounties/mine':
      case '/friends/bounties/chat':
      case '/friends/bounties/chat/send':
      case '/friends/bounties/chat/read':
      case '/friends/block':
      case '/friends/unblock': {
        const r = communityCall(state, clock, route, body);
        return r ? json(r.status, r.body) : error(404, 'not_found', 'no such route');
      }
      case '/friends/groups':
        return json(200, {
          groups: state.groups.map(groupView),
          standing: standingFor(state.community, groupReach(state)),
        });
      case '/friends/groups/join': {
        const g = state.groups.find((x) => x.slug === body.slug);
        if (!g) return error(400, 'bad_request', 'slug is berkeley or stanford');
        if (!g.joined) {
          if (g.refuse) return error(g.refuse.status, g.refuse.code, g.refuse.message);
          if (g.proof === 'none')
            return error(
              403,
              'needs_proof',
              `This group is for ${GROUP_NAMES[g.slug].name} students and alumni. Connect your ${g.slug}.edu Google account, then join.`,
            );
          g.joined = true;
          g.verifiedBy = g.proof;
        }
        return json(200, { group: groupView(g) });
      }
      case '/friends/groups/leave': {
        const g = state.groups.find((x) => x.slug === body.slug);
        if (!g) return error(400, 'bad_request', 'slug is berkeley or stanford');
        if (g.joined) {
          g.joined = false;
          g.verifiedBy = undefined;
          for (const a of state.friendAsks)
            if (a.status === 'asked' && !a.friendshipId && a.group === GROUP_NAMES[g.slug].short)
              a.status = 'expired';
        }
        return json(200, { group: groupView(g) });
      }
      case '/friends/groups/members': {
        const g = state.groups.find((x) => x.slug === body.slug);
        if (!g) return error(400, 'bad_request', 'slug is berkeley or stanford');
        if (!g.joined)
          return error(403, 'not_a_member', `Join ${GROUP_NAMES[g.slug].name} to see who is in it.`);
        const members = [...g.members]
          .sort((a, b) => b.people.length - a.people.length || a.name.localeCompare(b.name))
          .map(({ people, ...m }) => ({ ...m, shares: people.length }));
        // the student's own row, first, with the address they signed in with
        const self = {
          userId: 'u_me',
          name: state.user.fullName || 'You',
          avatarUrl: null,
          gradYear: null,
          shares: 0,
          isFriend: false,
          network: 312,
          ...(state.user.email ? { email: state.user.email } : {}),
          ...(state.linkedin.status === 'active'
            ? { linkedinUrl: 'https://www.linkedin.com/in/maya-lin' }
            : {}),
        };
        return json(200, { slug: g.slug, members, self, total: members.length });
      }
      // friends (plan 29 Part A)
      case '/friends': {
        // a request sent from a suggestion or the search waits on them, with the name and photo the card showed
        const ff = state.friendFinder;
        const friendNames = new Set(state.friends.map((f) => f.name));
        const requested = ff.requests
          .map((id) => [...ff.onOrbit, ...ff.others].find((x) => x.userId === id))
          .filter((x): x is NonNullable<typeof x> => !!x && !friendNames.has(x.name))
          .map(
            (x): FriendInvite => ({
              id: `fs_${x.userId}`,
              direction: 'out',
              email: null,
              name: x.name,
              avatarUrl: x.avatarUrl,
              ...(x.personId ? { personId: x.personId } : {}),
              ...(x.linkedinUrl ? { linkedinUrl: x.linkedinUrl } : {}),
              status: 'pending',
              createdAt: iso(clock),
            }),
          );
        return json(200, {
          friends: state.friends.map((f) => friendView(f, state.targets)),
          pending: [...state.friendInvites.filter((i) => i.status === 'pending'), ...requested],
        });
      }
      case '/friends/invite': {
        const today = state.friendInvites.filter(
          (i) => i.direction === 'out' && clock - Date.parse(i.createdAt) < 24 * 3600_000,
        );
        if (today.length >= 20) return error(429, 'rate_limited', 'at most 20 invites a day');
        const ffPerson =
          typeof body.personId === 'string'
            ? state.friendFinder.toInvite.find((p) => p.personId === body.personId)
            : undefined;
        if (typeof body.personId === 'string' && !ffPerson)
          return error(404, 'not_found', 'Orbit has no address for them');
        if (ffPerson) state.friendFinder.invitedPeople.push(ffPerson.personId);
        // someone with no address is invited on LinkedIn (the server sends it from the student's account)
        const email = ffPerson
          ? ffPerson.via === 'linkedin'
            ? null
            : `${ffPerson.name.split(' ')[0]!.toLowerCase()}@example.org`
          : typeof body.email === 'string' && body.email.trim()
            ? body.email.trim().toLowerCase()
            : null;
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
          return error(400, 'bad_request', 'that is not an email address');
        // one invite an address, like the server: a second ask is the one already waiting
        const waitingOne = email
          ? state.friendInvites.find(
              (i) => i.direction === 'out' && i.status === 'pending' && i.email === email,
            )
          : undefined;
        if (waitingOne)
          return json(200, {
            code: 'code-already-waiting',
            link: 'https://tryorbit.today/friends/join/code-already-waiting',
            status: waitingOne.emailed === false ? 'link' : 'sent',
            already: true,
            invite: waitingOne,
          });
        const inviteCode = uuid().replace(/-/g, '').slice(0, 22);
        const invite: FriendInvite = {
          id: uuid(),
          direction: 'out',
          email,
          name: null,
          status: 'pending',
          createdAt: iso(clock),
          ...(email ? { emailed: true } : {}),
        };
        state.friendInvites.push(invite);
        return json(200, {
          code: inviteCode,
          link: `https://tryorbit.today/friends/join/${inviteCode}`,
          status: ffPerson?.via === 'linkedin' ? 'linkedin' : email ? 'sent' : 'link',
          ...(email ? { via: 'gmail' } : {}),
          invite,
        });
      }
      case '/friends/accept': {
        const invite = state.friendInvites.find(
          (i) =>
            i.direction === 'in' &&
            i.status === 'pending' &&
            (i.id === body.friendshipId || i.id === body.code),
        );
        if (!invite) return error(404, 'not_found', 'no such request');
        const mode = body.mode as FriendShareMode;
        if (!['all', 'companies', 'none'].includes(mode)) return error(400, 'bad_request', 'mode');
        invite.status = 'accepted';
        const f = fakeFriend({
          friendshipId: invite.id,
          userId: uuid(),
          name: invite.name ?? invite.email ?? 'A friend',
          myMode: mode,
          myCompanyDomains: (body.companyDomains as string[]) ?? [],
          since: iso(clock),
        });
        state.friends.push(f);
        return json(200, { friend: friendView(f, state.targets) });
      }
      case '/friends/decline': {
        const invite = state.friendInvites.find(
          (i) => i.status === 'pending' && (i.id === body.friendshipId || i.id === body.code),
        );
        if (!invite) return error(404, 'not_found', 'no such request');
        invite.status = 'declined';
        return json(200, { ok: true });
      }
      case '/friends/end': {
        const n = state.friends.length;
        state.friends = state.friends.filter((f) => f.friendshipId !== body.friendshipId);
        if (state.friends.length === n) return error(404, 'not_found', 'no such friend');
        for (const a of state.friendAsks)
          if (a.friendshipId === body.friendshipId && a.status === 'asked') a.status = 'expired';
        return json(200, { ok: true });
      }
      case '/friends/settings': {
        const mode = body.mode as FriendShareMode;
        if (!['all', 'companies', 'none'].includes(mode)) return error(400, 'bad_request', 'mode');
        const domains = Array.isArray(body.companyDomains) ? (body.companyDomains as string[]) : [];
        if (body.friendshipId) {
          const f = state.friends.find((x) => x.friendshipId === body.friendshipId);
          if (!f) return error(404, 'not_found', 'no such friend');
          f.myMode = mode;
          f.myCompanyDomains = domains;
        } else {
          state.friendShareMode = mode;
          state.friendCompanyDomains = domains;
          for (const f of state.friends) {
            f.myMode = mode;
            f.myCompanyDomains = domains;
          }
        }
        // the count under the mode just set, for that friend or for all (the server counts the same way)
        return json(200, { mode, companyDomains: domains, shares: ownVisible(state, mode, domains).length });
      }
      case '/friends/preview': {
        // one friend's view when a friendship is named, else the default every new friend gets
        const f =
          typeof body.friendshipId === 'string'
            ? state.friends.find((x) => x.friendshipId === body.friendshipId)
            : undefined;
        if (typeof body.friendshipId === 'string' && !f)
          return error(403, 'forbidden', 'not a friend who shares with you');
        const mode = f ? f.myMode : state.friendShareMode;
        const domains = f ? f.myCompanyDomains : state.friendCompanyDomains;
        // a name, a company or a title, any part of it, over everyone, like the server
        const q = typeof body.q === 'string' ? body.q.trim().toLowerCase() : '';
        // and how close, 0 to 100, the score behind the word; the closest first
        const least = typeof body.minScore === 'number' ? body.minScore : 0;
        const most = typeof body.maxScore === 'number' ? body.maxScore : 100;
        const scoreOf = (r: FriendPreviewShare) => r.score ?? { 1: 10, 2: 50, 3: 70 }[r.closeness];
        const rows = ownVisible(state, mode, domains)
          .filter(
            (r) => !q || [r.displayName, r.company, r.title].some((v) => (v ?? '').toLowerCase().includes(q)),
          )
          .map((r) => ({ ...r, score: scoreOf(r) }))
          .filter((r) => r.score >= least && r.score <= most)
          .sort((x, y) => y.score - x.score);
        // a page at a time, like the server; `limit: 0` is the mode and the count alone
        const limit = typeof body.limit === 'number' ? Math.max(0, Math.min(200, body.limit)) : 200;
        const cursor = typeof body.cursor === 'string' && /^c\d+$/.test(body.cursor) ? body.cursor : '';
        const offset = cursor ? Number(cursor.slice(1)) : 0;
        return json(200, {
          mode,
          companyDomains: domains,
          shares: rows.slice(offset, offset + limit),
          total: rows.length,
          nextCursor: limit > 0 && offset + limit < rows.length ? `c${offset + limit}` : null,
        });
      }
      case '/friends/asks': {
        if (req.method === 'GET' || !('friendUserId' in body))
          return json(200, {
            asked: state.friendAsks.filter((a) => a.askerUserId === state.user.id),
            received: state.friendAsks.filter((a) => a.friendUserId === state.user.id),
          });
        const f = sharer(state, String(body.friendUserId));
        if (!f || f.theirMode === 'none')
          return error(403, 'forbidden', 'not a friend or a classmate who shares with you');
        const target = visibleShares(f).find((s) => s.personId === body.targetPersonId);
        if (!target) return error(404, 'not_found', 'that person is not one they share with you');
        const note = typeof body.note === 'string' ? body.note.trim() : '';
        if (!note) return error(400, 'bad_request', 'a note to forward is needed');
        const todays = state.friendAsks.filter(
          (a) =>
            a.friendshipId === f.friendshipId &&
            a.askerUserId === state.user.id &&
            clock - Date.parse(a.createdAt) < 24 * 3600_000,
        );
        if (todays.length >= 10) return error(429, 'rate_limited', 'at most 10 asks a day per friend');
        const ask: FriendIntroAsk = {
          id: uuid(),
          friendshipId: f.friendshipId,
          ...(f.group ? { group: f.group } : {}),
          askerUserId: state.user.id,
          askerName: state.user.fullName ?? state.user.firstName ?? 'You',
          friendUserId: f.userId,
          friendName: f.name,
          targetPersonId: target.personId,
          targetName: target.displayName,
          targetCompany: target.company,
          askerPersonId: target.matchesPersonId ?? null,
          note,
          status: 'asked',
          createdAt: iso(clock),
          answeredAt: null,
          forwardedDraftId: null,
        };
        state.friendAsks.push(ask);
        // the press that asks also sends it on LinkedIn, when the app said it would and the two are connected
        if (body.linkedin === true) {
          if (!state.linkedinFriends.includes(f.userId))
            return json(200, { ask, notSent: 'not_a_connection' });
          ask.sent = { channel: 'linkedin', at: iso(clock) };
          state.linkedinAsks.push({ friendUserId: f.userId, askId: ask.id });
        }
        return json(200, { ask });
      }
      // replies and voice (plan 29 Part B)
      case '/replies/answer': {
        const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
        if (!answer) return error(400, 'bad_request', 'an answer is needed');
        // by draft, or by the reply's message (the Needs you card knows the message, plan 29 §B2.3)
        const reply = body.messageId ? state.replies.find((r) => r.messageId === body.messageId) : undefined;
        const d = body.draftId
          ? state.drafts.get(String(body.draftId))
          : reply?.draftId
            ? state.drafts.get(reply.draftId)
            : undefined;
        if (!d && !reply) return error(404, 'not_found', 'no such draft');
        const draft =
          d ??
          draftRow(
            uuid(),
            reply!.personId ?? '',
            'gmail',
            `Hi ${reply!.personName.split(' ')[0]},\n\nThanks for asking. [ASK USER: ${reply!.question ?? 'their question'}]\n\nBest,\n${state.user.firstName ?? ''}`,
            clock,
          );
        draft.kind = 'reply';
        // a reply goes into the thread it answers, under its subject: it has none of its own (as on the server)
        draft.subject = null;
        draft.body = draft.body.replace(/\[ASK USER:[^\]]*\]/g, answer);
        draft.needsInput = [];
        draft.updatedAt = iso(clock);
        state.drafts.set(draft.id, draft);
        if (reply) {
          reply.answer = answer;
          reply.draftId = draft.id;
        }
        return json(200, { draft });
      }
      case '/voice':
        return json(200, {
          card: state.voice.card ?? null,
          cardProse: state.voice.cardProse,
          notes: state.voice.notes.filter((n) => !n.forgottenAt),
          soundsLikeYou: state.voice.soundsLikeYou,
          relearnedAt: state.voice.relearnedAt,
        });
      case '/voice/notes': {
        const n = state.voice.notes.find((x) => x.id === body.id);
        if (!n) return error(404, 'not_found', 'no such note');
        if (body.action === 'keep') n.keptAt = iso(clock);
        else if (body.action === 'forget') n.forgottenAt = iso(clock);
        else return error(400, 'bad_request', 'action is keep or forget');
        return json(200, { note: n });
      }
      case '/voice/tone': {
        state.voice.notes = setPersonTone(
          state.voice.notes,
          { personId: String(body.personId) },
          { tone: body.tone as never, length: body.length as never },
          { now: new Date(iso(clock)), newId: () => `tone-${body.personId}` },
        );
        return json(200, { notes: state.voice.notes.filter((n) => !n.forgottenAt) });
      }
      case '/voice/relearn':
        state.voice.relearnRequests += 1;
        return json(200, { queued: true });
      case '/chat/feedback': {
        const id = (v: unknown) => typeof v === 'string' && /^[\w:.-]{1,200}$/.test(v);
        const rating = body.rating;
        if (!id(body.conversationId) || !id(body.turnId) || (rating !== -1 && rating !== 0 && rating !== 1))
          return error(400, 'bad_request', 'conversationId, turnId and a rating of -1, 0 or 1 are required');
        if (typeof body.comment === 'string' && body.comment.length > 500)
          return error(400, 'bad_request', 'comment is too long');
        const key = `${body.conversationId}:${body.turnId}`;
        if (rating === 0) state.chatFeedback.delete(key);
        else
          state.chatFeedback.set(key, {
            conversationId: body.conversationId as string,
            turnId: body.turnId as string,
            rating,
            comment: typeof body.comment === 'string' ? body.comment.trim() || null : null,
            context: body.context ?? {},
          });
        return json(200, { saved: true, rating });
      }
      case '/auth/logout':
        state.refresh = undefined;
        return json(200, { ok: true });
      case '/auth/me':
        return json(200, { user: state.user, isOwner: state.isOwner, features: shownFeatures() });
      case '/sync/status':
        return json(200, {
          counts: state.status.counts,
          integrations: [
            {
              id: FAKE_GOOGLE_PRIMARY_ID,
              isPrimary: true,
              ...(state.status.google.via ? { via: state.status.google.via } : {}),
              provider: 'google',
              status: state.status.google.status,
              email: state.user.email,
              scopes: state.status.google.scopes ?? [],
              linked: true,
              lastSyncedAt: null,
              lastError: null,
              watchExpiresAt: null,
              backfill: state.status.google.backfill,
            },
            ...(state.status.googleAccounts ?? []).map((a) => ({
              id: a.id,
              isPrimary: false,
              provider: 'google',
              status: a.status,
              email: a.email,
              scopes: state.status.google.scopes ?? [],
              linked: true,
              lastSyncedAt: a.lastSyncedAt ?? null,
              lastError: null,
              watchExpiresAt: null,
              backfill: a.backfill ?? { phase: 'complete', done: 0, total: null },
            })),
            // a link that was never made has no row; a paused or signed-out one is listed with its status
            ...(state.linkedin.status !== 'not_connected'
              ? [
                  {
                    provider: 'linkedin',
                    status: state.linkedin.status,
                    email: null,
                    scopes: [],
                    linked: true,
                    lastSyncedAt: null,
                    lastError: null,
                    watchExpiresAt: null,
                  },
                ]
              : []),
            ...(state.extension
              ? [
                  {
                    provider: 'linkedin_extension',
                    status: 'active',
                    email: null,
                    scopes: [],
                    linked: true,
                    lastSyncedAt: state.extension.lastImportAt,
                    lastError: null,
                    watchExpiresAt: null,
                    backfill: null,
                  },
                ]
              : []),
          ],
          jobs: { pending: 0 },
          ...(state.status.marks ? { marks: state.status.marks } : {}),
          ...(await (async () => {
            // the first page of what changed comes along when it was asked for and something did
            const ask = body.pull as { cursor?: string; key?: string; tag?: string } | undefined;
            const changed = state.status.marks?.changed;
            if (!ask?.cursor || !changed || ask.key === `m:${changed}`) return {};
            calls.push({ route: '/sync/pull', body: { cursor: ask.cursor }, withStatus: true });
            const page = (await (await handle('/sync/pull', { cursor: ask.cursor }, req)).json()) as object;
            return { pull: { ...page, tag: ask.tag } };
          })()),
        });
      // membership: a test account is a member unless the test says otherwise (state.member = false)
      case '/membership':
        return json(200, {
          member: (state as { member?: boolean }).member !== false,
          payUrl: 'https://buy.stripe.com/test?client_reference_id=fake',
          ...((state as { plans?: unknown }).plans ? { plans: (state as { plans?: unknown }).plans } : {}),
          ...((state as { plan?: unknown }).plan ? { plan: (state as { plan?: unknown }).plan } : {}),
          ...(state.freeTier ? { freeTier: true } : {}),
        });
      case '/membership/checkout':
        return json(200, { url: `https://checkout.stripe.com/c/pay/test-${body.plan}` });
      case '/membership/code': {
        if (
          String(body.code ?? '')
            .trim()
            .toUpperCase() !== 'TESTCODE'
        )
          return json(400, { error: { code: 'bad_code', message: 'That code did not work.' } });
        (state as { member?: boolean }).member = true;
        return json(200, { member: true });
      }
      case '/notify/contact':
      case '/notify/status': {
        const n = state.notify;
        if (route === '/notify/contact') {
          if ('phone' in body) {
            const phone = typeof body.phone === 'string' && body.phone ? body.phone : null;
            if (phone && !/^\+[1-9]\d{6,14}$/.test(phone))
              return json(400, {
                error: { code: 'bad_phone', message: 'That number does not look complete.' },
              });
            n.phone = phone;
            n.country = phone && typeof body.country === 'string' ? body.country : null;
            if (!phone) n.smsOn = false;
            else if (typeof body.smsOn !== 'boolean') n.smsOn = true;
          }
          if (typeof body.emailOn === 'boolean') n.emailOn = body.emailOn;
          if (typeof body.smsOn === 'boolean' && n.phone) n.smsOn = body.smsOn;
        }
        const g = state.status.google;
        return json(200, {
          readiness: readiness({
            google: {
              status: g.status,
              phase: g.backfill?.phase ?? 'recent',
              done: g.backfill?.done,
              total: g.backfill?.total,
              stopped: !!g.backfill?.stopped,
            },
            linkedin:
              state.linkedin.status === 'active'
                ? {
                    status: 'active',
                    stage: n.linkedinStage ?? 'done',
                    syncedAt: n.linkedinStage === 'done' || !n.linkedinStage ? 'x' : null,
                  }
                : undefined,
            pending: n.pending,
            counts: state.status.counts,
          }),
          contact: {
            email: state.user.email,
            phone: n.phone,
            country: n.country,
            emailOn: n.emailOn,
            smsOn: n.smsOn,
          },
          notifiedAt: n.notifiedAt,
          emailAvailable: n.emailAvailable,
          smsAvailable: n.smsAvailable,
        });
      }
      case '/sync/pull': {
        const at = typeof body.cursor === 'string' && body.cursor ? Number(body.cursor.slice(1)) : 0;
        // named tables, from the start: everything of theirs at once
        if (Array.isArray(body.tables) && !body.cursor) {
          const wanted = body.tables as string[];
          const changes = Object.fromEntries(
            wanted.map((t) => [t, state.pages.flatMap((p) => p.changes[t as keyof typeof p.changes] ?? [])]),
          );
          return json(200, { changes, deleted: {}, cursor: `c${state.pages.length}`, hasMore: false });
        }
        const page = state.pages[at];
        if (!page) return json(200, { changes: {}, deleted: {}, cursor: `c${at}`, hasMore: false });
        return json(200, {
          changes: page.changes,
          deleted: page.deleted ?? {},
          cursor: `c${at + 1}`,
          hasMore: at + 1 < state.pages.length,
        });
      }
      case '/sync/push': {
        const changes =
          (body.changes as { table: string; op: string; id: string; row?: Record<string, unknown> }[]) ?? [];
        const results = changes.map((c) => {
          const refused = state.rejectPush.get(c.id);
          if (refused)
            return { table: c.table, id: c.id, ok: false, error: { code: refused, message: 'refused' } };
          const held = state.serverRows;
          if (held && c.op === 'upsert' && c.row) {
            const refs: [string, unknown][] = [
              ['people', c.table === 'chats' ? c.row.personId : undefined],
              ['chats', c.table === 'stage_events' || c.table === 'notes' ? c.row.chatId : undefined],
              ...(c.table === 'notes' && Array.isArray(c.row.personIds)
                ? c.row.personIds.map((p): [string, unknown] => ['people', p])
                : []),
            ];
            const miss = refs.find(([, v]) => typeof v === 'string' && !held.has(v));
            if (miss)
              return {
                table: c.table,
                id: c.id,
                ok: false,
                error: { code: 'missing_ref', message: `a referenced ${miss[0]} row was not found` },
              };
            held.add(c.id);
          }
          state.pushed.push(c);
          if (c.table === 'drafts') {
            const d = state.drafts.get(c.id);
            if (d && c.row) {
              if (typeof c.row.body === 'string') d.body = c.row.body;
              if ('subject' in c.row) d.subject = (c.row.subject as string | null) ?? null;
              if ('starredAt' in c.row)
                (d as { starredAt?: string | null }).starredAt = (c.row.starredAt as string | null) ?? null;
              d.needsInput = /\[ASK USER:/.test(d.body) ? d.needsInput : [];
            }
          }
          return { table: c.table, id: c.id, ok: true };
        });
        return json(200, { results });
      }
      case '/account/export':
        return json(200, {
          exportedAt: iso(clock),
          format: 'orbit-export-v1',
          data: { users: [state.user] },
        });
      case '/account/delete':
        if (body.confirm !== 'DELETE') return error(400, 'bad_request', "send {confirm: 'DELETE'}");
        state.deleted = true;
        return json(200, { deleted: true, cleanup: {} });
      case '/google/sync': {
        // "Try again" on an import that stopped: it goes on from where it stopped (orbit-api routes/integrations.ts)
        const bf = state.status.google.backfill;
        if (body.mode === 'backfill' && bf?.stopped) state.status.google.backfill = { ...bf, stopped: false };
        return json(200, { queued: true });
      }
      // adding a Google account: the consent screen's address (the test reads what was asked in `calls`)
      case '/google/accounts/add/start':
        return json(200, { url: 'https://accounts.google.test/o/oauth2/v2/auth?prompt=select_account' });
      case '/google/accounts/disconnect': {
        const id = typeof body.id === 'string' ? body.id : '';
        if (id === FAKE_GOOGLE_PRIMARY_ID)
          return error(
            409,
            'primary_account',
            'This is the account you signed in with, so it cannot be disconnected.',
          );
        const had = state.status.googleAccounts ?? [];
        if (!had.some((a) => a.id === id)) return error(404, 'not_found', 'No such Google account');
        state.status.googleAccounts = had.filter((a) => a.id !== id);
        return json(200, { ok: true });
      }
      // mail through Composio: the way out, and what the server found once the student was back
      case '/google/connect/start':
        return json(200, {
          url: 'https://connect.composio.test/link/ca_1',
          service: body.group ? 'calendar' : 'mail',
        });
      case '/google/connect/finish': {
        const r = state.googleConnect ?? { status: 'expired' as const };
        const school = r.status === 'joined' ? state.groups.find((g) => g.slug === r.group) : undefined;
        if (school) {
          school.joined = true;
          school.verifiedBy = 'email';
        }
        if (r.status === 'connected')
          Object.assign(state.status.google, {
            via: 'composio',
            status: 'active',
            scopes: [
              'https://www.googleapis.com/auth/gmail.readonly',
              'https://www.googleapis.com/auth/gmail.send',
              ...(r.next ? [] : ['https://www.googleapis.com/auth/calendar.events']),
            ],
          });
        return json(200, r);
      }
      case '/linkedin/connect/start':
        state.linkedin.status = 'active';
        state.linkedin.relations = 120;
        return json(200, { url: 'https://account.unipile.test/link' });
      case '/linkedin/status':
        return json(200, {
          status: state.linkedin.status,
          accountId: state.linkedin.status === 'active' ? 'acc_1' : null,
          lastSyncedAt: null,
          relations: state.linkedin.relations,
          ...(state.extension === undefined ? {} : { extension: state.extension }),
        });
      // the Chrome extension: a one-time code, and taking out what only it brought
      case '/extension/pair':
        return json(200, {
          code: 'pair-code-1',
          expiresAt: iso(clock + 120_000),
        });
      case '/extension/keep':
        return json(200, { kept: (body as { personIds?: string[] })?.personIds?.length ?? 0 });
      case '/extension/remove': {
        const removed = state.extension?.connections ?? 0;
        state.extension = null;
        return json(200, { removed });
      }
      case '/linkedin/sync':
        return json(200, { queued: true });
      // people on LinkedIn a typed name finds, from the account linked on the server
      case '/linkedin/search': {
        if (state.linkedin.status !== 'active') return json(200, { ok: false, reason: 'not_connected' });
        if (state.linkedin.searchReason) return json(200, { ok: false, reason: state.linkedin.searchReason });
        const q = String(body.q ?? '').toLowerCase();
        state.linkedin.searches = [...(state.linkedin.searches ?? []), q];
        // any typed word in the name, in the order given (LinkedIn's own guesses at a spelling come with the
        // name), or words that are all in the name and headline ("stripe recruiter", a company's name); pages of
        // ten: the cursor is where the next page starts
        const all = (state.linkedin.found ?? []).filter(
          (p) =>
            q.split(' ').some((w) => p.name.toLowerCase().includes(w)) ||
            q
              .split(/\s+/)
              .filter(Boolean)
              .every((w) => `${p.name} ${p.headline ?? ''}`.toLowerCase().includes(w)),
        );
        const from = Number(/^fake:(\d+)$/.exec(String(body.cursor ?? ''))?.[1] ?? 0);
        return json(200, {
          ok: true,
          people: all.slice(from, from + 10),
          ...(from + 10 < all.length ? { cursor: `fake:${from + 10}` } : {}),
        });
      }
      // Discover's Refresh: people found for the student's goals, a few at a time, never one sent before
      case '/discover/refresh': {
        const li = state.linkedin;
        li.discoverAsks = [...(li.discoverAsks ?? []), body];
        if (li.status !== 'active') return json(200, { ok: false, reason: 'not_connected' });
        if (li.discoverReason) return json(200, { ok: false, reason: li.discoverReason });
        const queries = (body.queries as { key: string; why?: string }[] | undefined) ?? [];
        const exclude = new Set((body.exclude as string[] | undefined) ?? []);
        const shown = new Set(li.discoverShown ?? []);
        const want = typeof body.want === 'number' ? body.want : 12;
        const q = queries[0];
        const people = (li.discover ?? [])
          .filter((p) => !exclude.has(p.memberId) && !shown.has(p.memberId))
          .slice(0, want);
        li.discoverShown = [...shown, ...people.map((p) => p.memberId)];
        const left = (li.discover ?? []).filter((p) => !li.discoverShown!.includes(p.memberId)).length;
        return json(200, {
          ok: true,
          people: people.map((p) => ({ ...p, queryKey: q?.key ?? '', why: q?.why })),
          searches: q ? 1 : 0,
          // the first search has more pages while anyone is left; with nobody left, every search sent has run out
          progress: Object.fromEntries(
            (left ? queries.slice(0, 1) : queries).map((x) => [
              x.key,
              left ? { cursor: `fake:${left}`, done: false } : { done: true },
            ]),
          ),
          left: 14,
        });
      }
      // everything with one person, for their page
      case '/people/history':
        return json(
          200,
          state.history.get(String(body.personId)) ?? { threads: [], messages: [], events: [] },
        );
      // the student's own LinkedIn account and the proxy's token for it, once LinkedIn is connected
      case '/linkedin/reader':
        return json(
          200,
          state.linkedin.status === 'active'
            ? { ok: true, accountId: 'acc_1', token: 'tok_acc_1' }
            : { ok: false, reason: 'not_connected' },
        );
      // goals
      case '/goals/list':
        return json(200, { goals: state.goals.filter((g) => !g.deletedAt) });
      case '/goals/upsert': {
        const g = body.goal as Partial<Goal> & { kind: Goal['kind']; title: string };
        const existing = g.id ? state.goals.find((x) => x.id === g.id) : undefined;
        const active = state.goals.filter((x) => !x.deletedAt && x.status === 'active' && x.id !== g.id);
        if ((g.status ?? 'active') === 'active' && active.length >= 5)
          return error(409, 'too_many_goals', 'at most 5 active goals');
        const at = iso(clock);
        const next: Goal = {
          targets: { organizations: [], roles: [], geographies: [], people: [] },
          criteria: {},
          priority: 2,
          status: 'active',
          source: 'user',
          ...existing,
          ...g,
          id: existing?.id ?? uuid(),
          userId: state.user.id,
          createdAt: existing?.createdAt ?? at,
          updatedAt: at,
        } as Goal;
        state.goals = [...state.goals.filter((x) => x.id !== next.id), next];
        return json(200, { goal: next });
      }
      case '/goals/archive': {
        const g = state.goals.find((x) => x.id === body.id);
        if (!g) return error(404, 'not_found', 'no such goal');
        g.deletedAt = iso(clock);
        g.status = 'done';
        return json(200, { ok: true });
      }
      // scores
      case '/scores/explain': {
        const s = state.scores.get(String(body.personId)) ?? {
          score: 50,
          band: 'warm',
          explanation: ['12 messages between you (5 from them)'],
        };
        const label = state.labels.get(String(body.personId));
        return json(200, {
          personId: body.personId,
          ...s,
          contributions: {},
          modelVersion: 'tie-v1',
          computedAt: iso(clock),
          ...(label ? { labelled: label } : {}),
        });
      }
      case '/scores/label':
        state.labels.set(String(body.personId), Number(body.closeness));
        return json(200, { ok: true });
      // research
      case '/research/person': {
        const pid = String(body.personId);
        const d = state.dossiers.get(pid);
        if (d && !body.refresh) return json(200, { status: d.status, dossier: d });
        const queued = state.researchQueue.get(pid);
        if (queued) {
          state.dossiers.set(pid, { ...queued, status: 'pending' });
          return json(200, { status: 'queued', dossier: null });
        }
        return json(200, { status: 'queued', dossier: null });
      }
      case '/research/get': {
        const pid = String(body.personId);
        const ready = state.researchQueue.get(pid);
        if (ready && state.dossiers.get(pid)?.status === 'pending') {
          state.dossiers.set(pid, ready);
          state.researchQueue.delete(pid);
        }
        return json(200, { dossier: state.dossiers.get(pid) ?? null });
      }
      case '/research/choose': {
        const pid = String(body.personId);
        const ready = state.researchQueue.get(pid);
        if (ready) state.dossiers.set(pid, ready);
        return json(200, { status: ready ? ready.status : 'queued', dossier: ready ?? null });
      }
      // sourcing
      case '/source/search': {
        state.sourceSearches.push(body);
        // the checks a search asks: a row answers with its own when the test gave it some, else nothing is known
        const asked = (body.criteria as { text: string; need?: 'must' | 'nice' }[] | undefined) ?? [];
        const results = state.sourced
          .map(
            ({ checks, ...c }): SourcedCandidate => ({
              ...c,
              ...(asked.length
                ? {
                    checks: asked.map((k, i) => ({
                      text: k.text,
                      need: k.need ?? 'must',
                      answer: checks?.[i]?.answer ?? ('unknown' as const),
                    })),
                  }
                : {}),
            }),
          )
          // a must-have answered "no" leaves the person out, as on the server
          .filter((c) => !c.checks?.some((k) => k.need === 'must' && k.answer === 'no'));
        return json(200, { batchId: uuid(), results, unconfigured: ['apollo'], relaxed: [] });
      }
      case '/source/email': {
        // plan 35 C3: the on-demand lookup; the fake knows only the address a sourced result already carried
        const c = state.sourced.find((x) => x.id === body.recommendationId);
        return json(
          200,
          c?.email
            ? { email: c.email, emailConfidence: c.emailConfidence ?? 'page', emailStatus: 'found' }
            : { emailStatus: 'not found' },
        );
      }
      case '/source/add': {
        const ids = (body.recommendationIds as string[]) ?? [];
        return json(200, { people: saveSourced(state, ids, iso(clock)) });
      }
      case '/source/connect': {
        // a person already in People (personId), with the note kept for after they accept (`keep`): the card's
        // "Send a request without a note", as the server's connectSourced does it
        if (body.personId) return connectKept(state, body, clock);
        // saved first, as /source/add saves them; then one request, once per recommendation
        const recId = String(body.recommendationId ?? '');
        const c = state.sourced.find((x) => x.id === recId);
        if (!c) return error(404, 'not_found', 'no such recommendation');
        const [person] = saveSourced(state, [recId], iso(clock));
        const no = (code: SourceConnectCode, reason = SOURCE_CONNECT_REASONS[code]) =>
          json(200, { person, sent: false, code, reason });
        if (!c.linkedinUrl) return no('no_profile');
        if (c.degree === 1) return no('already_connected');
        state.linkedin.connects ??= [];
        if (state.linkedin.connects.includes(recId)) return no('already_requested');
        if (state.linkedin.status !== 'active')
          return no(
            'linkedin_not_active',
            state.linkedin.status === 'parked'
              ? 'LinkedIn is paused because you were away. Saved to People instead.'
              : state.linkedin.status === 'needs_reauth'
                ? 'LinkedIn signed Orbit out. Saved to People instead.'
                : undefined,
          );
        if (state.linkedin.connectError) return no(state.linkedin.connectError);
        state.linkedin.connects.push(recId);
        const at = iso(clock);
        // the chat stands where a sent request belongs: Warming up, the request on it (no message has gone)
        state.pages.push({
          changes: {
            chats: [
              {
                id: person!.chatId,
                userId: state.user.id,
                personId: person!.id,
                stage: 'warming',
                stageEnteredAt: at,
                outreachChannel: 'linkedin',
                connectionRequestedAt: at,
                createdAt: at,
                updatedAt: at,
              },
            ],
          },
        });
        return json(200, { person, sent: true });
      }
      // routes
      case '/paths/find': {
        const target = body.target as {
          personId?: string;
          company?: string;
          domain?: string;
          linkedinUrl?: string;
        };
        const own = (target.personId && state.paths.get(target.personId)) || [];
        // plan 29 A4: a hop through a friend who shares the person, ranked with the student's own routes
        const viaFriends = friendPaths(state, target);
        const paths = [...own, ...viaFriends].sort((a, b) => b.p - a.p);
        return json(200, {
          paths,
          sources: viaFriends.length ? ['graph', 'friends'] : ['graph'],
          unconfigured: [],
          ...(target.personId && !paths.length ? { fallback: 'cold' } : {}),
        });
      }
      case '/friends/network': {
        // several networks as one (groupNetwork.ts): a friend's shares, and for one of the student's own people the
        // ones LinkedIn named, plus whoever the test says they know
        const ids = (body.friendUserIds as string[] | undefined) ?? [];
        const own = (body.people as { personId: string; mutualIds?: string[] }[] | undefined) ?? [];
        if (!ids.length && !own.length) return error(400, 'bad_request', 'pick someone to search');
        if (ids.length + own.length > 8) return error(400, 'bad_request', 'at most 8 people at once');
        const found = new Map<string, NetworkPerson>();
        const put = ({ personId, ...s }: FriendShare, via: NetworkVia) => {
          const key = s.linkedinSlug?.toLowerCase() ?? personId;
          const cur = found.get(key);
          if (!cur) return found.set(key, { ...s, via: [via] });
          cur.via = [...cur.via, via].sort((a, b) => b.closeness - a.closeness);
          cur.closeness = cur.via[0]!.closeness;
          return found;
        };
        for (const id of ids) {
          const f = sharer(state, id);
          if (!f || f.theirMode === 'none')
            return error(403, 'forbidden', 'not a friend or a classmate who shares with you');
          for (const s of visibleShares(f))
            put(publicShare(s), { friendUserId: id, targetId: s.personId, closeness: s.closeness });
        }
        for (const p of own)
          for (const { reason, youKnow, ...s } of state.ownNetworks[p.personId] ?? [])
            put(s, { personId: p.personId, targetId: s.personId, closeness: s.closeness, reason, youKnow });
        const words = String(body.q ?? '').toLowerCase();
        const from = /^c\d+$/.test(String(body.cursor)) ? Number(String(body.cursor).slice(1)) : 0;
        const all = [...found.values()]
          .filter(
            (p) =>
              p.closeness >= Number(body.minCloseness ?? 1) &&
              (!words || [p.displayName, p.company, p.title].some((x) => x?.toLowerCase().includes(words))),
          )
          .sort(
            (a, b) =>
              b.closeness - a.closeness ||
              b.via.length - a.via.length ||
              a.displayName.localeCompare(b.displayName),
          );
        return json(200, {
          people: all.slice(from, from + 50),
          total: all.length,
          nextCursor: from + 50 < all.length ? `c${from + 50}` : null,
        });
      }
      case '/friends/find': {
        // everyone any friend or classmate shares (the server's friends/find.ts): the lists ANDed, the words in one ORed
        const lists: Record<'titles' | 'companies' | 'schools', string[]> = {
          titles: [],
          companies: [],
          schools: [],
        };
        for (const key of ['titles', 'companies', 'schools'] as const) {
          const v = body[key] ?? [];
          if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
            return error(400, 'bad_request', `${key} is a list of words`);
          if (v.length > 24) return error(400, 'bad_request', `${key} holds at most 24 words`);
          const terms = (v as string[]).map((x) => x.trim().toLowerCase());
          if (terms.some((x) => x.length < 2 || x.length > 60))
            return error(400, 'bad_request', `each of ${key} is 2 to 60 characters`);
          lists[key] = terms;
        }
        const { titles, companies, schools } = lists;
        if (!titles.length && !companies.length && !schools.length)
          return error(400, 'bad_request', 'name a title, a company or a school');
        const has = (text: string | null, terms: string[]) =>
          !terms.length || terms.some((t) => !!text && hasWordStart(text, t));
        const ids = new Set([
          ...state.friends.map((f) => f.userId),
          ...state.groups.filter((g) => g.joined).flatMap((g) => g.members.map((m) => m.userId)),
        ]);
        const owners = [...ids]
          .map((id) => sharer(state, id))
          .filter((f) => f !== undefined)
          .filter((f) => f.theirMode !== 'none');
        const keyOf = (s: FakeFriendShare) => s.linkedinSlug?.toLowerCase() ?? s.personId;
        // whoever the student already knows on Orbit, sharing or not. The server joins them by account; a friend here has
        // no LinkedIn to join by, so their name stands for it
        const members = state.groups.filter((g) => g.joined).flatMap((g) => g.members);
        const onOrbit = new Set([...state.friends, ...members].map((f) => f.name.toLowerCase()));
        const slugs = new Set(
          members.flatMap((m) => m.linkedinUrl?.toLowerCase().split('/in/')[1]?.split('/')[0] ?? []),
        );
        const known = (s: FakeFriendShare) =>
          s.personId === state.user.id ||
          ids.has(s.personId) ||
          onOrbit.has(s.displayName.toLowerCase()) ||
          slugs.has(s.linkedinSlug?.toLowerCase() ?? '');
        // the student, those, and the people they already have are left out, whoever's row says so
        const theirs = new Set(
          owners.flatMap((f) =>
            visibleShares(f)
              .filter((s) => s.matchesPersonId || known(s))
              .map(keyOf),
          ),
        );
        const fits = (s: FakeFriendShare) =>
          has(s.title, titles) &&
          (has(s.company, companies) || companies.includes(s.companyDomain?.toLowerCase() ?? '')) &&
          has(s.school, schools);
        const found = new Map<string, FriendsFindPerson>();
        const rows = owners.flatMap((f) => visibleShares(f).map((s) => ({ f, s })));
        // whoever matched first; then anyone else who shares them, even under an older title, is a way too
        for (const { s } of rows)
          if (fits(s) && !theirs.has(keyOf(s)) && !found.has(keyOf(s))) {
            const { closeness: _c, ...pub } = publicShare(s);
            found.set(keyOf(s), { ...pub, photoUrl: pub.photoUrl ?? null, via: [] });
          }
        for (const { f, s } of rows)
          found.get(keyOf(s))?.via.push({
            friendUserId: f.userId,
            name: f.name,
            label: f.group ?? 'friend',
            targetId: s.personId,
            closeness: s.closeness,
          });
        const viaFriend = (v: { label: string }) => Number(v.label === 'friend');
        for (const p of found.values()) {
          p.via.sort(
            (a, b) =>
              b.closeness - a.closeness || viaFriend(b) - viaFriend(a) || a.name.localeCompare(b.name),
          );
          p.via = p.via.slice(0, 10);
          p.personId = p.via[0]!.targetId;
        }
        const all = [...found.values()].sort(
          (a, b) =>
            b.via[0]!.closeness - a.via[0]!.closeness ||
            Number(b.via.some(viaFriend)) - Number(a.via.some(viaFriend)) ||
            a.displayName.localeCompare(b.displayName),
        );
        return json(200, {
          people: all.slice(0, Math.max(1, Math.min(400, Number(body.limit ?? 200)))),
          total: all.length,
          owners: owners.length,
        });
      }
      case '/friends/routes': {
        // the friends' routes alone (plan 29 A5): no route search behind them
        const target = (body.target ?? {}) as { personId?: string; company?: string; domain?: string };
        return json(200, {
          paths: friendPaths(state, target).sort((a, b) => b.p - a.p),
          // whoever shares with the student: friends, and classmates in a group they joined
          friends:
            state.friends.filter((f) => f.theirMode !== 'none').length +
            state.groups
              .filter((g) => g.joined)
              .flatMap((g) => g.members)
              .filter((m) => !state.friends.some((f) => f.userId === m.userId)).length,
        });
      }
      case '/intros/ask': {
        const draftId = uuid();
        state.drafts.set(
          draftId,
          draftRow(draftId, String(body.introducerPersonId), 'gmail', 'Hi, would you introduce me?', clock),
        );
        return json(200, { introRequestId: uuid(), draftIds: [draftId] });
      }
      // replies and drafts
      case '/replies/list':
        return json(200, { replies: state.replies });
      case '/inbox/list':
        return json(200, {
          ...state.inbox,
          items: state.inbox.items.filter(
            (x) => !body.channel || body.channel === 'all' || x.channel === body.channel,
          ),
        });
      case '/replies/draft': {
        const r = state.replies.find((x) => x.messageId === body.messageId);
        if (!r) return error(404, 'not_found', 'no such reply');
        const id = uuid();
        const ask = r.replyClass === 'question';
        const d = draftRow(
          id,
          r.personId ?? '',
          r.channel,
          ask
            ? 'Hi, thanks for asking. [ASK USER: What is your start date?] Best, Maya'
            : 'Hi, thanks so much. Any of these work for a quick call? Best, Maya',
          clock,
        );
        d.needsInput = ask ? ['What is your start date?'] : [];
        d.kind = 'reply';
        state.drafts.set(id, d);
        r.draftId = id;
        return json(200, { draft: d });
      }
      case '/drafts/approve': {
        // a message the student wrote in the app (LinkedIn or email): kept under the draft's id with the tap that
        // sends it, as the server's keepWrittenDraft does
        const w = body.write as
          | { personId?: string; kind?: string; channel?: string; to?: string; threadId?: string }
          | undefined;
        if (w && !state.ignoreWrite && !state.drafts.has(String(body.draftId))) {
          if (w.channel !== 'linkedin' && w.channel !== 'gmail')
            return error(400, 'bad_request', 'write.channel is linkedin or gmail');
          if (w.channel === 'linkedin' && body.confirm !== true)
            return error(409, 'needs_confirmation', 'every LinkedIn message needs your tap to send');
          if (typeof body.body !== 'string' || !body.body.trim())
            return error(400, 'bad_request', 'body must be the message');
          if (!/^[0-9a-f-]{36}$/i.test(String(w.personId)))
            return error(404, 'person_not_found', 'Orbit does not have this person on your account yet');
          if (w.channel === 'gmail') {
            if (!w.to) return error(409, 'no_email', 'Orbit has no email address for them yet');
            if (!w.threadId && !(typeof body.subject === 'string' && body.subject.trim()))
              return error(409, 'needs_subject', 'Add a subject line.');
          }
          const made = draftRow(String(body.draftId), String(w.personId), w.channel, body.body.trim(), clock);
          made.kind = w.kind as ServerDraft['kind'];
          if (w.channel === 'gmail')
            made.subject =
              typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim() : null;
          state.drafts.set(made.id, made);
        }
        const d = state.drafts.get(String(body.draftId));
        if (!d) return error(404, 'not_found', 'no such draft');
        if (d.channel === 'linkedin' && body.confirm !== true)
          return error(409, 'needs_confirm', 'LinkedIn messages need a tap to confirm');
        if (/\[ASK USER:/.test(d.body))
          return error(409, 'needs_input', 'answer the question in the draft first');
        // a follow-up for after a connection request: approved by this press to go once they accept, as the server's
        // approveAfterAccept does (nothing is sent now)
        if (body.afterAccept === true) {
          if (d.channel !== 'linkedin') return error(409, 'not_linkedin', 'only a LinkedIn message waits');
          const text = typeof body.body === 'string' ? body.body.trim() : d.body.trim();
          Object.assign(d, {
            status: 'draft',
            body: text,
            sendAt: null,
            error: DRAFT_AFTER_ACCEPT,
            afterAccept: { hash: afterAcceptHash(text), approvedAt: iso(Date.now()) },
          });
          return json(200, { draft: d });
        }
        // as the server answers (plan 29 §B2.1): approved, with the student's words and the undo window kept
        d.status = 'approved';
        if (typeof body.body === 'string') d.body = body.body;
        if (typeof body.subject === 'string') d.subject = body.subject;
        // the student sends (level 0 always): at once after the undo window, or at the time they set
        d.sendAt =
          typeof body.sendAt === 'string'
            ? body.sendAt
            : iso(Date.now() + Math.max(0, Math.min(60, Number(body.undoSec) || 0)) * 1000);
        // Schedule send: a time the student picked is marked as theirs, as the server's ask.send_time is
        if (body.pickedTime === true && typeof body.sendAt === 'string') d.pickedTime = true;
        else delete d.pickedTime;
        // LinkedIn goes on the tap, at once, or fails with the reason (the server's sendDraft). Send to many's one click
        // (`paced`) holds each for its time; the one due at the click goes now. Nothing is sent anywhere: this is a fake
        if (d.channel === 'linkedin') {
          if (body.paced === true && typeof body.sendAt === 'string') {
            const click = typeof body.clickedAt === 'string' ? Date.parse(body.clickedAt) : Date.now();
            if (Date.parse(body.sendAt) - click > 5_000) {
              Object.assign(d, { status: 'approved', sendAt: body.sendAt, error: null });
              return json(200, { draft: d });
            }
          }
          // a message that follows an accepted request goes at least 5 minutes after the accept (the server's
          // afterAcceptEarliest): approved for then, nothing sent now
          const earliest = d.acceptedAt ? afterAcceptEarliest(d.acceptedAt).getTime() : 0;
          if (earliest > Date.now() + 1000) {
            Object.assign(d, { status: 'approved', sendAt: iso(earliest), error: null });
            return json(200, { draft: d });
          }
          const now = iso(Date.now());
          if (state.linkedin.sendError)
            Object.assign(d, { status: 'failed', error: state.linkedin.sendError });
          else Object.assign(d, { status: 'sent', sendAt: now, sentAt: now, error: null });
          return json(200, { draft: d });
        }
        if (state.emailHeld && typeof body.sendAt !== 'string')
          Object.assign(d, { status: 'draft', error: state.emailHeld });
        return json(200, { draft: d });
      }
      case '/drafts/cancel':
      case '/drafts/discard': {
        const d = state.drafts.get(String(body.draftId));
        if (!d) return error(404, 'not_found', 'no such draft');
        // a follow-up waiting for its time after an accept: a ready draft again, as the server's cancelDraft does
        if (
          route === '/drafts/cancel' &&
          d.channel === 'linkedin' &&
          d.status === 'approved' &&
          d.acceptedAt
        ) {
          Object.assign(d, { status: 'draft', error: DRAFT_ACCEPTED, sendAt: null });
          return json(200, { draft: d });
        }
        d.status = route === '/drafts/cancel' ? 'cancelled' : 'discarded';
        return json(200, { draft: d });
      }
      case '/drafts/compose': {
        // the day's writing used up, as the server's own limit answers
        if (state.composeLeft !== undefined && state.composeLeft-- <= 0)
          return error(429, 'rate_limited', 'writing limit reached');
        const id = uuid();
        const d = draftRow(id, String(body.personId), body.channel as 'gmail', 'Hi there.', clock);
        // an outreach is a first message, written by the model until a test says it ran out
        if (body.outreach) Object.assign(d, { kind: body.kind, generatedBy: state.composeBy ?? 'llm' });
        state.drafts.set(id, d);
        return json(200, { draft: d });
      }
      case '/drafts/words': {
        const w = state.words;
        if (w && 'code' in w) return error(w.status ?? 409, w.code, w.message);
        return json(200, {
          draft: {
            kind: body.kind,
            askedKind: body.kind,
            subject: body.channel === 'gmail' ? 'Quick question' : null,
            body: 'Written from your conversation.',
            generatedBy: 'llm',
            briefVersion: 'b1',
            reason: '',
            needsInput: [],
            ...w,
          },
        });
      }
      case '/outreach/split':
        if (typeof state.split === 'function')
          return json(200, state.split(body as unknown as OutreachSplitRequest));
        return state.split === 'budget_exceeded'
          ? error(429, state.split, 'The AI allowance is used up for now.')
          : state.split
            ? error(503, state.split, 'Claude is not set up on this server')
            : error(502, 'upstream', 'These people could not be sorted right now.');
      case '/calendar/slots':
        return json(200, {
          tz: 'America/New_York',
          slots: [
            {
              start: '2026-10-07T14:00:00Z',
              end: '2026-10-07T14:30:00Z',
              label: 'Wed Oct 7, 10:00 to 10:30 ET',
            },
            {
              start: '2026-10-08T15:00:00Z',
              end: '2026-10-08T15:30:00Z',
              label: 'Thu Oct 8, 11:00 to 11:30 ET',
            },
            {
              start: '2026-10-13T18:00:00Z',
              end: '2026-10-13T18:30:00Z',
              label: 'Tue Oct 13, 2:00 to 2:30 PM ET',
            },
          ],
        });
      case '/calendar/book': {
        // the item that offered the slot, or the reply answering it, is booked from here on (plan 29 §B2.3)
        const eventId = `evt_${uuid()}`;
        for (const r of state.replies)
          if (r.offered?.draftId === body.draftId || r.draftId === body.draftId) {
            r.outcome = 'booked';
          }
        return json(200, { eventId });
      }
      // memory
      case '/memory/search': {
        const q = String(body.query ?? '').toLowerCase();
        const words = q.split(/\W+/).filter((w) => w.length > 2);
        const hits = state.memories
          .filter((m) => !body.personId || m.personId === body.personId)
          .map((m) => ({
            ...m,
            score: words.filter((w) => m.text.toLowerCase().includes(w)).length / Math.max(1, words.length),
          }))
          .filter((m) => m.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, Number(body.limit ?? 8));
        return json(200, { memories: hits });
      }
      case '/memory/add':
        return json(200, addMemory(String(body.text), body.kind as MemoryKind, body.personId as string));
      case '/memory/extract': {
        const turns = body.turns as { role: string; text: string }[] | undefined;
        if (!Array.isArray(turns) || !turns.length || turns.length > 6)
          return error(400, 'bad_request', 'turns');
        if (turns.reduce((n, t) => n + t.text.length, 0) > 8000) return error(400, 'bad_request', 'too long');
        const found = state.extractable.splice(0).map((m) => addMemory(m.text, m.kind));
        return json(200, {
          memories: found.map((f) => f.memory),
          added: found.filter((f) => !f.deduped).length,
        });
      }
      case '/goals/infer': {
        const turns = body.turns as { role: string; text: string }[] | undefined;
        if (!Array.isArray(turns) || !turns.length || turns.length > 6)
          return error(400, 'bad_request', 'turns');
        return json(200, { goals: state.proposals });
      }
      case '/memory/list':
        return json(200, { memories: state.memories });
      case '/memory/forget': {
        const before = state.memories.length;
        state.memories = state.memories.filter((m) => m.id !== body.id);
        if (state.memories.length === before) return error(404, 'not_found', 'no such memory');
        return json(200, { ok: true });
      }
      // settings and cadence
      case '/settings/pause':
        state.pausedUntil = (body.until as string | null) ?? null;
        return json(200, { ok: true });
      case '/settings/profile': {
        const link = body.schedulingLink;
        if (typeof link === 'string' && link && !/^https:\/\/[^/\s]+/.test(link))
          return error(400, 'bad_request', 'schedulingLink must be an https link');
        if (typeof body.postalAddress === 'string' && body.postalAddress.length > 500)
          return error(400, 'bad_request', 'postalAddress is at most 500 characters');
        const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
        if ('postalAddress' in body) state.profile.postalAddress = text(body.postalAddress);
        if ('schedulingLink' in body) state.profile.schedulingLink = text(link);
        if (typeof body.timezone === 'string') state.profile.timezone = body.timezone;
        if (body.meetingLink !== undefined) {
          if (!['meet', 'zoom', 'none'].includes(String(body.meetingLink)))
            return error(400, 'bad_request', 'meetingLink is meet, zoom or none');
          state.profile.meetingLink =
            body.meetingLink === 'meet' ? undefined : (body.meetingLink as 'zoom' | 'none');
        }
        if ('about' in body)
          state.profile.about =
            body.about && typeof body.about === 'object' ? (body.about as Record<string, unknown>) : null;
        if (typeof body.warmUpAuto === 'boolean') {
          state.profile.warmUpAuto = body.warmUpAuto ? undefined : false;
          // off stops the warm-ups under way, as the server does
          if (!body.warmUpAuto)
            for (const r of state.warmups.runs.filter((x) => x.status === 'running'))
              advanceWarmup({ state } as FakeOrbitApi, r.id, { stop: 'setting_off', at: iso(clock) });
        }
        if (typeof body.bountyEmails === 'boolean')
          state.profile.bountyEmails = body.bountyEmails ? undefined : false;
        if (typeof body.friendsEmails === 'boolean')
          state.profile.friendsEmails = body.friendsEmails ? undefined : false;
        if (typeof body.emails === 'string')
          state.profile.emails = body.emails === 'all' ? undefined : body.emails;
        return json(200, state.profile);
      }
      case '/cadence/due':
        return json(200, { items: state.due });
      // the automated LinkedIn warm-up (supabase/functions/orbit-api/routes/warmups.ts): /warmups/go and Start
      // share one start, where a comment not sent waits for the student's OK
      case '/warmups/preview':
      case '/warmups/go': {
        const w = state.warmups;
        const personId = String(body.personId ?? '');
        if (w.failOnce) {
          const status = w.failOnce;
          w.failOnce = undefined;
          return error(status, 'unavailable', 'upstream_timeout at warmup.go()');
        }
        if (w.refuseOnce) {
          const reason = w.refuseOnce;
          w.refuseOnce = undefined;
          return json(200, { ok: false, reason });
        }
        if (!w.refuse && state.profile.warmUpAuto === false) return json(200, { ok: false, reason: 'off' });
        if (!w.refuse && state.linkedin.status !== 'active')
          return json(200, {
            ok: false,
            reason: state.linkedin.status === 'needs_reauth' ? 'sign_in' : 'not_connected',
          });
        if (w.refuse) return json(200, { ok: false, reason: w.refuse });
        const running = w.runs.find((r) => r.personId === personId && r.status === 'running');
        if (running)
          return json(
            200,
            route === '/warmups/go'
              ? { ok: true, run: running, already: true }
              : { ok: false, reason: 'running', run: running },
          );
        const id = uuid();
        w.previews.set(id, { personId, hasPost: !!w.post });
        if (route === '/warmups/go') {
          const words = {
            ...('note' in body ? { note: body.note as string | null } : {}),
            ...('followUp' in body ? { followUp: body.followUp as string | null } : {}),
            ...(typeof body.needsRequest === 'boolean' ? { needsRequest: body.needsRequest } : {}),
          };
          w.went.push({
            personId,
            ...(typeof body.source === 'string' ? { source: body.source } : {}),
            ...words,
          });
          return json(200, startFake(id, undefined, words));
        }
        const activity = w.activity ?? (w.post ? 'active' : 'quiet');
        const sched = autoWarmUpSchedule({
          now: new Date(clock),
          tz: state.profile.timezone,
          hasPost: !!w.post && activity === 'active',
          needsRequest: body.needsRequest !== false,
          active: activity === 'active',
          random: () => 0,
        });
        return json(200, {
          ok: true,
          preview: {
            id,
            personId,
            post: w.post,
            comment: w.post ? w.comment : null,
            steps: sched.steps,
            timezone: state.profile.timezone,
          },
        });
      }
      case '/warmups/start': {
        const w = state.warmups;
        let id = String(body.warmupId ?? '');
        const comment = 'comment' in body ? (body.comment as string | null) : undefined;
        if (comment !== undefined && comment !== null && typeof comment !== 'string')
          return error(400, 'bad_request', 'comment is the text to post, or null to leave it out');
        const done = w.runs.find((r) => r.id === id);
        if (done?.status === 'running') return json(200, { ok: true, run: done });
        let pre = w.previews.get(id);
        if (!pre) {
          // the preview is gone: made again for the person, as the server does
          if (typeof body.personId !== 'string')
            return error(404, 'not_found', 'That warm-up plan is gone. Start it again.');
          id = uuid();
          pre = { personId: body.personId, hasPost: !!w.post };
          w.previews.set(id, pre);
          return json(200, startFake(id, undefined));
        }
        if (comment && !pre.hasPost) return error(400, 'bad_request', 'There is no post to comment on.');
        if (comment && approvedCommentError(comment))
          return error(400, 'bad_request', approvedCommentError(comment)!);
        return json(200, startFake(id, comment));
      }
      case '/warmups/comment': {
        const w = state.warmups;
        const run = w.runs.find((r) => r.id === body.warmupId);
        if (!run) return json(200, { ok: false, reason: 'gone' });
        const comment = body.comment as string | null;
        if (comment !== null && typeof comment !== 'string')
          return error(400, 'bad_request', 'comment is the text to post, or null to skip it');
        if (comment !== null && approvedCommentError(comment))
          return error(400, 'bad_request', approvedCommentError(comment)!);
        const step = run.steps.find((x) => x.kind === 'comment_post');
        if (run.status !== 'running' || !step || step.status !== 'pending' || Date.parse(step.dueAt) <= clock)
          return json(200, { ok: false, reason: 'too_late', run });
        if (run.commentApprovedAt)
          return json(
            200,
            run.comment === comment ? { ok: true, run } : { ok: false, reason: 'decided', run },
          );
        run.commentApprovedAt = iso(clock);
        run.comment = comment;
        run.commentDraft = undefined;
        if (comment === null)
          run.steps = run.steps.map((x) =>
            x.id === step.id ? { ...x, status: 'skipped' as const, note: 'left_out', ranAt: iso(clock) } : x,
          );
        run.updatedAt = iso(clock);
        w.approved.push({ warmupId: run.id, comment });
        return json(200, { ok: true, run });
      }
      case '/warmups/words': {
        const w = state.warmups;
        const run = w.runs.find((r) =>
          body.warmupId ? r.id === body.warmupId : r.personId === body.personId && r.status === 'running',
        );
        if (!run) return json(200, { ok: false, reason: 'gone' });
        const send = run.steps.find((x) => x.kind === 'connect' || x.kind === 'message');
        if (run.status !== 'running' || !send || send.status !== 'pending')
          return json(200, { ok: false, reason: 'too_late', run });
        if (typeof body.note === 'string' && body.note.trim().length > 200)
          return json(200, { ok: false, reason: 'too_long', run });
        const tidy = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
        if ('note' in body) run.note = tidy(body.note);
        if ('followUp' in body) run.followUp = tidy(body.followUp);
        run.updatedAt = iso(clock);
        w.words.push({
          warmupId: run.id,
          ...('note' in body ? { note: run.note } : {}),
          ...('followUp' in body ? { followUp: run.followUp } : {}),
        });
        return json(200, { ok: true, run });
      }
      case '/warmups/now': {
        const w = state.warmups;
        const run = w.runs.find((r) =>
          body.warmupId ? r.id === body.warmupId : r.personId === body.personId && r.status === 'running',
        );
        if (!run) return json(200, { ok: false, reason: 'gone' });
        const send = run.steps.find((x) => x.kind === 'connect' || x.kind === 'message');
        if (run.status !== 'running' || !send || send.status !== 'pending')
          return json(200, { ok: false, reason: 'too_late', run });
        const at = iso(clock);
        run.steps = run.steps.map((x) =>
          x.status !== 'pending'
            ? x
            : x === send
              ? { ...x, dueAt: x.dueAt < at ? x.dueAt : at }
              : { ...x, status: 'skipped' as const, note: 'sent_sooner', ranAt: at },
        );
        run.readyAt = run.readyAt < at ? run.readyAt : at;
        run.updatedAt = at;
        w.nows.push(run.id);
        return json(200, { ok: true, run });
      }
      case '/warmups/stop': {
        const w = state.warmups;
        const run = w.runs.find(
          (r) =>
            (body.warmupId ? r.id === body.warmupId : r.personId === body.personId) && r.status === 'running',
        );
        if (!run) return json(200, { stopped: false });
        run.status = 'stopped';
        run.stopReason = 'cancelled';
        run.finishedAt = iso(clock);
        run.steps = run.steps.map((x) =>
          x.status === 'pending' ? { ...x, status: 'skipped' as const, note: 'stopped' } : x,
        );
        w.stopped.push(run.id);
        return json(200, { stopped: true, run });
      }
      case '/warmups/told': {
        const run = state.warmups.runs.find((r) => r.id === body.warmupId);
        if (!run || run.toldAt) return json(200, { ok: false });
        run.toldAt = iso(clock);
        state.warmups.told.push(run.id);
        return json(200, { ok: true });
      }
      default:
        return error(404, 'not_found', 'no such route');
    }
  };

  const fakeFetch: typeof fetch = async (input, init) => {
    // under jsdom the client's AbortSignal is jsdom's, which undici's Request refuses: the fake never aborts anyway
    const req = new Request(input as RequestInfo, init ? { ...init, signal: undefined } : init);
    const url = new URL(req.url);
    if (!url.href.startsWith(base)) throw new TypeError('fake orbit-api: unexpected host');
    const route = url.pathname.replace(new URL(base).pathname, '');
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const text = await req.text();
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    }
    // a crash or a stuck change reported by the browser: kept on its own, so the routes the app called read as before
    if (route === '/client-error') {
      state.clientErrors.push(body);
      return new Response(null, { status: 204 });
    }
    const auth = req.headers.get('authorization') ?? undefined;
    // the reads of an opening in one request: each is answered, and listed, as if it had been asked by itself
    if (route === '/open') {
      if (state.noOpen) return error(404, 'not_found', 'no such route');
      if (!auth) return error(401, 'unauthorized', 'sign in again');
      state.opens++;
      const answers: Record<string, { status: number; body: unknown }> = {};
      for (const [r, b] of Object.entries((body.asks ?? {}) as Record<string, Record<string, unknown>>)) {
        calls.push({ route: r, body: b, auth, opening: true });
        const res = await handle(r, b, req);
        answers[r] = { status: res.status, body: await res.json() };
      }
      return json(200, { answers });
    }
    calls.push({ route, body, auth });
    return handle(route, body, req);
  };

  return {
    base,
    fetch: fakeFetch,
    calls,
    state,
    code,
    routes: () => calls.map((c) => c.route),
    advance(ms: number) {
      clock += ms;
    },
  };
}

/**
 * /source/connect with personId and keep: one request with no note to someone already in People, the note kept as
 * their draft marked to wait (DRAFT_AFTER_ACCEPT). No second request while one is out (the person's id in
 * `state.linkedin.connects`); already connected keeps it ready (DRAFT_ACCEPTED). Nothing is sent anywhere.
 */
function connectKept(state: FakeState, body: Record<string, unknown>, clock: number): Response {
  const json = (status: number, out: unknown) =>
    new Response(JSON.stringify(out), { status, headers: { 'content-type': 'application/json' } });
  const error = (status: number, code: string, message: string) => json(status, { error: { code, message } });
  const personId = String(body.personId);
  const keep = body.keep as { draftId: string; body: string; kind: ServerDraft['kind'] } | undefined;
  let row: Record<string, unknown> | undefined;
  let chat: Record<string, unknown> | undefined;
  for (const page of state.pages) {
    row = (page.changes.people ?? []).find((x) => x.id === personId) ?? row;
    chat = (page.changes.chats ?? []).find((x) => x.personId === personId) ?? chat;
  }
  if (!row) return error(404, 'person_not_found', 'Orbit does not have this person on your account yet');
  const person = { id: personId, displayName: String(row.displayName ?? ''), chatId: String(chat?.id ?? '') };
  const keepAs = (mark: string): boolean => {
    if (!keep) return false;
    const d =
      state.drafts.get(keep.draftId) ?? draftRow(keep.draftId, personId, 'linkedin', keep.body, clock);
    d.kind = keep.kind;
    Object.assign(d, { status: 'draft', error: mark, body: keep.body.trim(), sendAt: null });
    // the press that sends the request approves the kept words for after they accept (the server's keepAs)
    if (mark === DRAFT_AFTER_ACCEPT)
      d.afterAccept = { hash: afterAcceptHash(keep.body), approvedAt: iso(Date.now()) };
    state.drafts.set(d.id, d);
    return true;
  };
  const no = (code: SourceConnectCode, mark?: string) => {
    const kept = mark ? keepAs(mark) : false;
    return json(200, {
      person,
      sent: false,
      code,
      reason: SOURCE_CONNECT_REASONS[code],
      ...(kept ? { kept } : {}),
    });
  };
  if (row.linkedinConnectedOn) return no('already_connected', DRAFT_ACCEPTED);
  state.linkedin.connects ??= [];
  if (state.linkedin.connects.includes(personId)) return no('already_requested', DRAFT_AFTER_ACCEPT);
  if (state.linkedin.status !== 'active') return no('linkedin_not_active');
  if (state.linkedin.connectError)
    return no(
      state.linkedin.connectError,
      state.linkedin.connectError === 'already_requested' ? DRAFT_AFTER_ACCEPT : undefined,
    );
  state.linkedin.connects.push(personId);
  const at = iso(clock);
  if (chat)
    state.pages.push({
      changes: {
        chats: [
          {
            ...chat,
            stage: chat.stage === 'identified' ? 'warming' : chat.stage,
            stageEnteredAt: chat.stage === 'identified' ? at : chat.stageEnteredAt,
            outreachChannel: chat.outreachChannel ?? 'linkedin',
            connectionRequestedAt: chat.connectionRequestedAt ?? at,
            updatedAt: at,
          },
        ],
      },
    });
  const kept = keepAs(DRAFT_AFTER_ACCEPT);
  return json(200, { person, sent: true, ...(kept ? { kept } : {}) });
}

function draftRow(
  id: string,
  personId: string,
  channel: 'gmail' | 'linkedin',
  body: string,
  clock: number,
): ServerDraft {
  return {
    id,
    personId,
    chatId: null,
    goalId: null,
    channel,
    kind: 'intro_request',
    subject: channel === 'gmail' ? 'Quick question' : null,
    body,
    status: 'draft',
    sendAt: null,
    sentAt: null,
    validator: { ok: true, issues: [], words: 10, grade: 5 },
    generatedBy: 'template',
    hooks: [],
    needsInput: [],
    createdAt: iso(clock),
    updatedAt: iso(clock),
  };
}

/**
 * Stand in for the worker: run the next `n` steps of a warm-up (or skip them with a note, or stop the run) and send
 * the run down the next /sync/pull, with the "changed" mark moved so the browser pulls. Returns the run as it now is.
 */
export function advanceWarmup(
  api: FakeOrbitApi,
  runId: string,
  o: { steps?: number; skip?: string; stop?: string; at?: string } = {},
): WarmUpRun {
  const run = api.state.warmups.runs.find((r) => r.id === runId);
  if (!run) throw new Error(`no warm-up ${runId} in the fake`);
  const at = o.at ?? new Date().toISOString();
  let keptDraft: ServerDraft | undefined;
  if (o.stop) {
    run.status = 'stopped';
    run.stopReason = o.stop;
    run.finishedAt = at;
    run.steps = run.steps.map((x) =>
      x.status === 'pending' ? { ...x, status: 'skipped' as const, note: 'stopped' } : x,
    );
  } else {
    let left = o.steps ?? 1;
    run.steps = run.steps.map((x) => {
      if (x.status !== 'pending' || left <= 0) return x;
      left--;
      // the comment goes only with the student's OK of its words: none by its time, and it is skipped
      if (x.kind === 'comment_post' && !run.comment && !o.skip)
        return {
          ...x,
          status: 'skipped' as const,
          note: run.commentApprovedAt ? 'left_out' : 'not_approved',
          ranAt: at,
        };
      return o.skip
        ? { ...x, status: 'skipped' as const, note: o.skip, ranAt: at, attempts: 2 }
        : x.kind === 'message'
          ? { ...x, status: 'done' as const, ranAt: at, attempts: 0, note: 'message_ready' }
          : { ...x, status: 'done' as const, ranAt: at, attempts: 1 };
    });
    if (run.steps.every((x) => x.status !== 'pending')) {
      run.status = 'done';
      run.finishedAt = at;
    }
    // the request went: the server keeps the run's follow-up as the draft that waits for their accept, approved by
    // the press of Warm up (request.ts keepFollowUp)
    const sent = run.steps.some((x) => x.kind === 'connect' && x.status === 'done');
    const kept = [...api.state.drafts.values()].some(
      (d) => d.personId === run.personId && d.channel === 'linkedin' && d.error === DRAFT_AFTER_ACCEPT,
    );
    if (sent && run.followUp?.trim() && !kept) {
      const d = draftRow(crypto.randomUUID(), run.personId, 'linkedin', run.followUp.trim(), Date.parse(at));
      Object.assign(d, {
        kind: 'outreach',
        error: DRAFT_AFTER_ACCEPT,
        afterAccept: { hash: afterAcceptHash(run.followUp.trim()), approvedAt: run.startedAt },
      });
      api.state.drafts.set(d.id, d);
      keptDraft = d;
    }
  }
  run.updatedAt = at;
  api.state.pages.push({
    changes: {
      warmups: [JSON.parse(JSON.stringify(run))],
      // the kept follow-up reaches the browser with the next pull, as any draft of the server's does
      ...(keptDraft ? { drafts: [JSON.parse(JSON.stringify(keptDraft))] } : {}),
    },
  });
  const marks = api.state.status.marks ?? { changed: null, linkedin: null };
  api.state.status.marks = { ...marks, changed: `${at}#${api.state.pages.length}` };
  return run;
}

/** A ready dossier for a person, with two sources. */
export function fakeDossier(userId: string, personId: string, over: Partial<Dossier> = {}): Dossier {
  return {
    id: crypto.randomUUID(),
    userId,
    personId,
    status: 'ready',
    content: {
      who: 'Product lead for payments at Stripe.',
      now: { role: 'Product Lead', org: 'Stripe', since: '2024', source_ids: ['S1'] },
      recently: [{ date: '2026-09', text: 'Spoke about fraud models at Money20/20.', source_ids: ['S2'] }],
      in_common: [{ text: 'Both studied at Cornell.', kind: 'school', source_ids: ['S1'] }],
      history: {
        first_contact: '2025-03-02',
        last_contact: '2026-08-14',
        summary: 'Two emails about internships.',
      },
      openers: [{ text: 'Your talk on fraud models stuck with me.', source_ids: ['S2'] }],
      careful: ['Two people with this name work in fintech.'],
      confidence: 'high',
    },
    sources: [
      { id: 'S1', url: 'https://example.com/profile', title: 'Profile' },
      { id: 'S2', url: 'https://example.com/talk', title: 'Money20/20 talk' },
    ],
    costUsd: 0.12,
    createdAt: '2026-10-06T12:00:00.000Z',
    updatedAt: '2026-10-06T12:00:00.000Z',
    expiresAt: '2026-11-05T12:00:00.000Z',
    ...over,
  };
}

// ---- friends and replies (plan 29), what the fake keeps and the seeds the bench uses ---------------------------------

const GROUP_NAMES: Record<SchoolGroupSlug, { name: string; short: string }> = {
  berkeley: { name: 'UC Berkeley', short: 'Berkeley' },
  stanford: { name: 'Stanford', short: 'Stanford' },
  hustlers: { name: 'Hustlers University', short: 'Hustlers' },
};

/** A school group as the server would send it to the student. */
/** The people the other members of the student's joined groups share. */
function groupReach(state: FakeState): number {
  return state.groups
    .filter((g) => g.joined)
    .reduce((n, g) => n + g.members.reduce((m, x) => m + x.people.length, 0), 0);
}

function groupView(g: FakeGroup): SchoolGroup {
  return {
    slug: g.slug,
    ...GROUP_NAMES[g.slug],
    joined: g.joined,
    ...(g.joined && g.verifiedBy ? { verifiedBy: g.verifiedBy } : {}),
    members: g.members.length + (g.joined ? 1 : 0),
    people: g.members.reduce((n, m) => n + m.people.length, 0),
    connections: g.connections ?? g.members.reduce((n, m) => n + m.people.length, 0),
    faces:
      g.yours || g.joined
        ? g.members.slice(0, 5).map((m) => ({ userId: m.userId, name: m.name, avatarUrl: m.avatarUrl }))
        : [],
    proof: g.proof,
    yours: g.yours || g.joined,
    ...(g.proof === 'open' ? { open: true } : {}),
  };
}

/** Whoever shares with the student by that id: a friend, or a classmate in a group the student joined. */
function sharer(
  state: FakeState,
  userId: string,
):
  | (Pick<FakeFriend, 'userId' | 'name' | 'people' | 'theirMode' | 'theirCompanyDomains'> & {
      friendshipId: string;
      group?: string;
    })
  | undefined {
  const f = state.friends.find((x) => x.userId === userId);
  const g = state.groups.find((x) => x.joined && x.members.some((m) => m.userId === userId));
  const m = g?.members.find((x) => x.userId === userId);
  // a classmate shares everyone with the group, friend or not
  if (f) return m ? { ...f, people: m.people.length ? m.people : f.people, theirMode: 'all' } : f;
  if (!g || !m) return undefined;
  return {
    userId: m.userId,
    name: m.name,
    people: m.people,
    theirMode: 'all',
    theirCompanyDomains: [],
    friendshipId: '',
    group: GROUP_NAMES[g.slug].short,
  };
}

/** A community route, made by the student or (the bounty ones) by another member. */
function communityCall(
  state: FakeState,
  clock: number,
  route: string,
  body: Record<string, unknown>,
  as?: CommunityMember,
) {
  state.community.onLine = (row) => sendLines(state, [row], clock);
  return handleCommunity(
    state.community,
    route,
    body,
    {
      joined: (slug) => !!state.groups.find((g) => g.slug === slug)?.joined,
      reach: groupReach(state),
      now: new Date(clock),
      ownerId: state.user.id,
      friend: (userId) => {
        const m = state.groups.flatMap((g) => g.members).find((x) => x.userId === userId);
        return {
          isFriend: !!m?.isFriend || state.friends.some((f) => f.userId === userId),
          requested: state.friendFinder.requests.includes(userId),
          shares: m?.people.length ?? 0,
        };
      },
    },
    as,
  );
}

/** The student's lines for their bounty chats, waiting in the next pull, and the mark that says there is one. */
function sendLines(state: FakeState, rows: BountyChat[], clock: number): void {
  if (!rows.length) return;
  state.pages.push({ changes: { bounty_chats: JSON.parse(JSON.stringify(rows)) } });
  const marks = state.status.marks ?? { changed: null, linkedin: null };
  state.status.marks = { ...marks, changed: `${iso(clock)}#${state.pages.length}` };
}

/** Every bounty chat a test seeded, put in the pull. */
export function pullBountyChats(api: FakeOrbitApi, now = Date.now()): void {
  sendLines(api.state, chatRows(api.state.community, api.state.user.id), now);
}

/** Another member's move on a bounty or in a chat, by the same rules as the student's. Throws when it is refused. */
export function actAs(
  api: FakeOrbitApi,
  who: CommunityMember,
  route: string,
  body: Record<string, unknown>,
  now = Date.now(),
): unknown {
  const r = communityCall(api.state, now, route, body, who);
  if (r?.status !== 200) throw new Error(`${route} as ${who.name}: ${JSON.stringify(r?.body)}`);
  return r.body;
}

/** What the friend shares with the student, under the friend's mode. */
function visibleShares(
  f: Pick<FakeFriend, 'people' | 'theirMode' | 'theirCompanyDomains'>,
): FakeFriendShare[] {
  if (f.theirMode === 'none') return [];
  if (f.theirMode === 'companies')
    return f.people.filter((p) => p.companyDomain && f.theirCompanyDomains.includes(p.companyDomain));
  return f.people;
}

/** The server's rule for a word of /friends/find: where a word starts, after anything but a letter or a digit. */
export function hasWordStart(text: string, term: string): boolean {
  const plain = term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${plain}`, 'u').test(text.toLowerCase());
}

/** The projection row as the server would send it: never the fake's own join hint. */
function publicShare(s: FakeFriendShare): FriendShare {
  const { matchesPersonId: _m, ...pub } = s;
  return pub;
}

/** What the student shares under a mode: their default, or one friend's when given (the server's underMode). */
function ownVisible(
  state: FakeState,
  mode: FriendShareMode = state.friendShareMode,
  domains: string[] = state.friendCompanyDomains,
): FriendPreviewShare[] {
  if (mode === 'none') return [];
  if (mode === 'companies')
    return state.ownShares.filter((p) => p.companyDomain && domains.includes(p.companyDomain));
  return state.ownShares;
}

/** The row the Friends tab shows, with the counts computed from the people behind it. */
function friendView(f: FakeFriend, targets: string[]): Friend {
  const vis = visibleShares(f);
  const lower = targets.map((t) => t.toLowerCase());
  const at = vis.filter((p) => p.company && lower.includes(p.company.toLowerCase()));
  const knowsAt = targets
    .map((company) => ({
      company,
      count: vis.filter((p) => p.company?.toLowerCase() === company.toLowerCase()).length,
    }))
    .filter((k) => k.count > 0);
  const { people: _p, theirMode: _t, theirCompanyDomains: _d, syncing, ...row } = f;
  // the server's networkState: not sharing first, a running import next, then whether anyone is visible
  const network =
    f.theirMode === 'none' ? 'not_sharing' : syncing ? 'syncing' : vis.length ? 'ready' : 'empty';
  return {
    ...row,
    shares: vis.length,
    close: vis.filter((p) => p.closeness === 3).length,
    atTargets: at.length,
    knowsAt,
    network,
  };
}

/** The friend layer of /paths/find (plan 29 A4): p from the closeness word, 1: 0.35, 2: 0.6, 3: 0.85. */
const CLOSENESS_P: Record<FriendCloseness, number> = { 1: 0.35, 2: 0.6, 3: 0.85 };
/** "knows Dan", "knows Dan well", "is close to Dan": the phrase the server puts on a friend's hop. */
const closenessPhrase = (c: FriendCloseness, first: string) =>
  c === 3 ? `is close to ${first}` : c === 2 ? `knows ${first} well` : `knows ${first}`;

type FakeFriendPath = WarmPath & {
  id: string;
  names: Record<string, string>;
  links?: Record<string, string>;
};

function friendPaths(
  state: FakeState,
  target: { personId?: string; company?: string; domain?: string; linkedinUrl?: string },
): FakeFriendPath[] {
  const out: FakeFriendPath[] = [];
  const company = target.company?.toLowerCase();
  const domain = target.domain?.toLowerCase();
  const slug = target.linkedinUrl?.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1]?.toLowerCase();
  // friends first, then classmates from a group the student joined who are not friends: the server's sharingFriends
  const friendIds = new Set(state.friends.map((f) => f.userId));
  const classmates = state.groups
    .filter((g) => g.joined)
    .flatMap((g) => g.members.filter((m) => !friendIds.has(m.userId)).map((m) => sharer(state, m.userId)!));
  for (const f of [...state.friends.map((x) => sharer(state, x.userId)!), ...classmates]) {
    // a friend is asked at 0.9, a classmate the student has never met at 0.6
    const pAsk = f.group ? 0.6 : 0.9;
    const label = f.group ?? 'friend';
    for (const s of visibleShares(f)) {
      const hit =
        (target.personId && s.matchesPersonId === target.personId) ||
        (slug && s.linkedinSlug?.toLowerCase() === slug) ||
        (company && s.company?.toLowerCase() === company) ||
        (domain && s.companyDomain?.toLowerCase() === domain);
      if (!hit) continue;
      const friendNode = `friend:${f.userId}`;
      const targetNode = s.matchesPersonId ?? `friend_person:${s.personId}`;
      const via = {
        kind: 'friend' as const,
        userId: f.userId,
        name: f.name,
        ...(f.group ? { group: f.group } : {}),
      };
      const p2 = CLOSENESS_P[s.closeness];
      const hops: WarmHop[] = [
        { fromId: 'user', toId: friendNode, p: pAsk, kind: 'strength', via },
        {
          fromId: friendNode,
          toId: targetNode,
          p: p2,
          kind: s.closeness === 1 ? 'linkedin_mutual' : 'student_says_close',
          band: p2 >= 0.65 ? 'close' : p2 >= 0.5 ? 'know' : 'connected',
          phrase: closenessPhrase(s.closeness, s.displayName.split(' ')[0]!),
          // the friend's own row for the person: what an ask to the friend names
          via: { ...via, personId: s.personId },
        },
      ];
      const p = pAsk * p2;
      out.push({
        id: `path_friend_${f.userId}_${s.personId}`,
        nodes: ['user', friendNode, targetNode],
        hops,
        p,
        band: p >= 0.35 ? 'high' : p >= 0.15 ? 'medium' : 'low',
        firstHopId: friendNode,
        otherWays: 0,
        reasonText: `${f.name.split(' ')[0]} (${label}) ${closenessPhrase(s.closeness, s.displayName.split(' ')[0]!)}${s.company ? ` at ${s.company}` : ''}.`,
        names: { [friendNode]: f.name, [targetNode]: s.displayName },
        ...(!s.matchesPersonId && s.linkedinSlug
          ? { links: { [targetNode]: `https://www.linkedin.com/in/${s.linkedinSlug}` } }
          : {}),
      });
    }
  }
  return out;
}

/** A friend with nothing shared yet; the seeds fill in the people. */
export function fakeFriend(over: Partial<FakeFriend> & Pick<FakeFriend, 'userId' | 'name'>): FakeFriend {
  return {
    friendshipId: uuid(),
    school: null,
    gradYear: null,
    avatarUrl: null,
    myMode: 'all',
    myCompanyDomains: [],
    since: '2026-09-28T15:00:00.000Z',
    people: [],
    theirMode: 'all',
    theirCompanyDomains: [],
    ...over,
  };
}

/** Ana Okafor's user id in the fake, so a test can address her shares and asks. */
export const ANA_USER_ID = '2f4b9c1e-5d6a-4e7b-8c9d-0a1b2c3d4e5f';

/** The demo student's target companies, which the friend seed counts against when the fake has none set. */
const DEMO_TARGETS = ['Stripe', 'Figma', 'Anthropic', 'Ramp', 'Notion', 'Linear'];

/** Who Ana knows at the student's targets: six people, one of whom the student already has (Maya Chen). */
const ANA_AT_TARGETS: Omit<FakeFriendShare, 'personId' | 'school' | 'isAlumni'>[] = [
  {
    displayName: 'Dan Lee',
    title: 'Staff Engineer, Payments',
    company: 'Stripe',
    companyDomain: 'stripe.com',
    linkedinSlug: 'dan-lee-stripe',
    closeness: 3,
  },
  {
    displayName: 'Maya Chen',
    title: 'Software Engineer',
    company: 'Stripe',
    companyDomain: 'stripe.com',
    linkedinSlug: 'maya-chen-eng',
    closeness: 2,
  },
  {
    displayName: 'Priya Raman',
    title: 'Product Manager',
    company: 'Figma',
    companyDomain: 'figma.com',
    linkedinSlug: 'priya-raman',
    closeness: 2,
  },
  {
    displayName: 'Theo Lindqvist',
    title: 'Research Engineer',
    company: 'Anthropic',
    companyDomain: 'anthropic.com',
    linkedinSlug: 'theo-lindqvist',
    closeness: 1,
  },
  {
    displayName: 'Nina Kowalski',
    title: 'Product Manager, Bill Pay',
    company: 'Ramp',
    companyDomain: 'ramp.com',
    linkedinSlug: 'nina-kowalski',
    closeness: 2,
  },
  {
    displayName: 'Isabel Moreno',
    title: 'Product Designer',
    company: 'Notion',
    companyDomain: 'notion.so',
    linkedinSlug: 'isabel-moreno-design',
    closeness: 1,
  },
];

const FILLER_FIRST = [
  'Omar',
  'Grace',
  'Felix',
  'Amara',
  'Diego',
  'Yuki',
  'Caleb',
  'Ines',
  'Sana',
  'Victor',
  'Jonah',
  'Rhea',
];
const FILLER_LAST = [
  'Haddad',
  'Liu',
  'Weber',
  'Nwosu',
  'Alvarez',
  'Sato',
  'Brennan',
  'Moreau',
  'Qureshi',
  'Castro',
];
const FILLER_FIRMS: [string, string][] = [
  ['Cornell University', 'cornell.edu'],
  ['Deloitte', 'deloitte.com'],
  ['Google', 'google.com'],
  ['Microsoft', 'microsoft.com'],
  ['Capital One', 'capitalone.com'],
  ['Bloomberg', 'bloomberg.com'],
  ['Spotify', 'spotify.com'],
  ['Datadog', 'datadoghq.com'],
  ['Meta', 'meta.com'],
  ['Shopify', 'shopify.com'],
  ['Palantir', 'palantir.com'],
  ['Amazon', 'amazon.com'],
];

/**
 * The bench's friend (plan 29 C2): Ana Okafor, Cornell 2025, shares 120 people, six of them at the student's target
 * companies, closeness 1 to 3. When the student's own people are given, Ana's Maya Chen joins to the student's row for
 * the same human (A2.6) and Ana's open ask is for an intro to the student's Lena Novak. The student shares everyone
 * back, as a preview a friend would see: names, titles, companies, a closeness word, never an address.
 */
export function withFriend(
  api: FakeOrbitApi,
  user: { id: string; school?: string; firstName?: string },
  people: { id: string; displayName: string; currentTitle?: string; currentOrganizationRaw?: string }[] = [],
): FakeFriend {
  const { state } = api;
  if (!state.targets.length) state.targets = [...DEMO_TARGETS];
  const own = new Map(people.map((p) => [p.displayName, p]));
  const shares: FakeFriendShare[] = ANA_AT_TARGETS.map((s, i) => ({
    ...s,
    personId: `ana_p_${i + 1}`,
    school: null,
    isAlumni: false,
    ...(own.get(s.displayName) ? { matchesPersonId: own.get(s.displayName)!.id } : {}),
  }));
  let n = shares.length;
  for (let i = 0; n < 120; i++) {
    const first = FILLER_FIRST[i % FILLER_FIRST.length]!;
    const last = FILLER_LAST[Math.floor(i / FILLER_FIRST.length) % FILLER_LAST.length]!;
    const [company, companyDomain] = FILLER_FIRMS[i % FILLER_FIRMS.length]!;
    const cornell = company === 'Cornell University';
    shares.push({
      personId: `ana_p_${n + 1}`,
      displayName: `${first} ${last}${i >= FILLER_FIRST.length * FILLER_LAST.length ? ` ${i}` : ''}`,
      title: cornell
        ? 'Senior, Information Science'
        : ['Analyst', 'Software Engineer', 'Associate', 'Product Manager'][i % 4]!,
      company,
      companyDomain,
      linkedinSlug: `${first.toLowerCase()}-${last.toLowerCase()}-${i}`,
      school: cornell ? 'Cornell University' : null,
      isAlumni: cornell,
      closeness: ([1, 1, 2, 1, 3, 2, 1, 2] as FriendCloseness[])[i % 8]!,
    });
    n++;
  }
  const ana = fakeFriend({
    friendshipId: 'fr_ana',
    userId: ANA_USER_ID,
    name: 'Ana Okafor',
    school: 'Cornell University',
    gradYear: 2025,
    people: shares,
    theirMode: 'all',
    myMode: 'all',
  });
  state.friends.push(ana);
  // what Ana sees of the student: the projection rules of A1, no address, no score, a closeness word only
  state.friendShareMode = 'all';
  state.ownShares = people.map((p, i) => ({
    personId: p.id,
    displayName: p.displayName,
    title: p.currentTitle ?? null,
    company: p.currentOrganizationRaw ?? null,
    // the company's web domain, as the server carries it from the organization ("Ramp" is ramp.com)
    companyDomain: p.currentOrganizationRaw
      ? `${p.currentOrganizationRaw.toLowerCase().replace(/[^a-z0-9]+/g, '')}.com`
      : null,
    linkedinSlug: null,
    school: null,
    isAlumni: false,
    closeness: ([2, 1, 3, 1, 2] as FriendCloseness[])[i % 5]!,
  }));
  // Ana's open ask of the student: an intro to Lena Novak at Ramp, whom the student knows
  const lena = own.get('Lena Novak');
  state.friendAsks.push({
    id: 'ask_ana_lena',
    friendshipId: ana.friendshipId,
    askerUserId: ANA_USER_ID,
    askerName: 'Ana Okafor',
    friendUserId: user.id,
    friendName: user.firstName ?? 'You',
    targetPersonId: lena?.id ?? 'lena_novak',
    targetName: 'Lena Novak',
    targetCompany: 'Ramp',
    askerPersonId: null,
    note: "I'm a Cornell 2025 grad on the payments team at Plaid and I'm looking at bill pay engineering roles. Lena's post on matching bills to payments is the closest thing to what I built last year. Would love 15 minutes on how her team decides what to automate, and no worries at all if now is a bad time.",
    status: 'asked',
    createdAt: '2026-10-05T16:20:00.000Z',
    answeredAt: null,
    forwardedDraftId: null,
  });
  return ana;
}

/** The replies the bench needs: one of every class the classifier knows, except other. */
const REPLY_SEEDS: {
  cls: ReplyClass;
  name: string;
  company: string;
  snippet: string;
  minutesAgo: number;
}[] = [
  {
    cls: 'interested',
    name: 'Maya Chen',
    company: 'Stripe',
    snippet:
      'This sounds great, happy to help however I can. Tell me a bit more about what you are looking for.',
    minutesAgo: 70,
  },
  // the time names an offered slot (Thu Oct 8, 11:00 to 11:30 ET), which the student confirms and books
  {
    cls: 'scheduling',
    name: 'Lena Novak',
    company: 'Ramp',
    snippet: 'Thu Oct 8 at 11 works for me. Send a calendar invite and I will be there.',
    minutesAgo: 95,
  },
  {
    cls: 'question',
    name: 'Daniel Okafor',
    company: 'Goldman Sachs',
    snippet: 'Happy to. Quick one first: have you applied through the portal yet? It changes what I can do.',
    minutesAgo: 140,
  },
  {
    cls: 'objection',
    name: 'Victor Castro',
    company: 'Datadog',
    snippet:
      "I'm not sure a referral makes sense before you've applied. Most people go through the portal first.",
    minutesAgo: 200,
  },
  {
    cls: 'referral',
    name: 'Sofia Bennett',
    company: 'Figma',
    snippet: 'Not really my area, but my colleague Raj runs that team. Want me to connect you?',
    minutesAgo: 260,
  },
  {
    cls: 'not_now',
    name: 'Ethan Park',
    company: 'Anthropic',
    snippet: 'Swamped until after the launch. Ping me in November and I will make time.',
    minutesAgo: 330,
  },
  {
    cls: 'out_of_office',
    name: 'Caleb Weber',
    company: 'Notion',
    snippet: 'I am out of the office until October 12 with limited access to email.',
    minutesAgo: 400,
  },
  {
    cls: 'decline',
    name: 'Jonah Reyes',
    company: 'Linear',
    snippet: "I'll pass on this one. Best of luck with the search.",
    minutesAgo: 470,
  },
  {
    cls: 'unsubscribe',
    name: 'Chloe Dubois',
    company: 'Ramp',
    snippet: 'Please stop emailing me.',
    minutesAgo: 540,
  },
  {
    cls: 'thanks',
    name: 'Priya Shah',
    company: 'Figma',
    snippet: 'Thanks for the note, appreciate you reaching out. Good luck with the rest of the process.',
    minutesAgo: 610,
  },
];

/**
 * The replies bench (plan 29 C2): an inbound reply of every class, one reply that needs the student (Daniel's question,
 * with its draft), and three voice notes.
 */
export function withReplies(
  api: FakeOrbitApi,
  user: { id: string; firstName?: string },
  people: { id: string; displayName: string; currentOrganizationRaw?: string }[] = [],
  now = Date.parse('2026-10-06T14:00:00.000Z'),
): void {
  const { state } = api;
  const first = user.firstName ?? 'Alex';
  const own = new Map(people.map((p) => [p.displayName, p]));
  const at = (minutesAgo: number) => iso(now - minutesAgo * 60_000);
  state.replies = REPLY_SEEDS.map((r, i) => ({
    messageId: `msg_${r.cls}_${i}`,
    threadId: `thr_${r.cls}_${i}`,
    personId: own.get(r.name)?.id ?? null,
    personName: r.name,
    company: own.get(r.name)?.currentOrganizationRaw ?? r.company,
    channel: 'gmail' as const,
    replyClass: r.cls,
    confidence: 0.9,
    receivedAt: at(r.minutesAgo),
    snippet: r.snippet,
    draftId: null,
    ...(r.cls === 'question' ? { question: 'Have you applied through the portal yet?' } : {}),
    // Lena answers the slots reply Orbit sent (plan 29 §B2.3): the slot she names is one of them
    ...(r.cls === 'scheduling'
      ? {
          offered: {
            draftId: 'draft_lena_slots',
            slots: ['2026-10-07T14:00:00Z', '2026-10-08T15:00:00Z', '2026-10-13T18:00:00Z'],
          },
        }
      : {}),
  }));
  // the goal the breaker pauses, when the student has none of their own yet
  if (!state.goals.length)
    state.goals.push({
      id: 'goal_internships',
      userId: user.id,
      kind: 'recruiting',
      title: 'Summer 2027 internships',
      targets: {
        organizations: ['Ramp', 'Figma', 'Linear', 'Notion'],
        roles: ['PM intern'],
        geographies: [],
        people: [],
      },
      criteria: {},
      priority: 2,
      status: 'active',
      source: 'user',
      createdAt: '2026-09-20T12:00:00.000Z',
      updatedAt: '2026-09-20T12:00:00.000Z',
    });
  // Daniel's question waits on the student: the draft carries the gap, Needs you carries the question
  const question = state.replies.find((r) => r.replyClass === 'question')!;
  const qDraft = draftRow(
    DANIEL_QUESTION_DRAFT,
    question.personId ?? '',
    'gmail',
    `Hi Daniel,\n\nThanks for getting back to me. [ASK USER: Have you applied through the portal yet?]\n\nBest,\n${first}`,
    now,
  );
  qDraft.kind = 'reply';
  qDraft.needsInput = ['Have you applied through the portal yet?'];
  state.drafts.set(qDraft.id, qDraft);
  question.draftId = qDraft.id;
  // what Orbit learned from the student's edits (B2.4), in their words, each with the edits behind it
  state.voice = {
    cardProse: [
      `You greet with Hi and sign off with Thanks, ${first}.`,
      'You write short, with contractions and no exclamation marks.',
      'You get to the ask by the second sentence.',
    ],
    notes: [
      {
        id: 'vn_thanks_either_way',
        text: "You cut 'Thanks either way' every time",
        evidence: ['edit_1', 'edit_4', 'edit_9'],
        createdAt: '2026-10-05T03:10:00.000Z',
        keptAt: null,
        forgottenAt: null,
      },
      {
        id: 'vn_connection_once',
        text: 'You never open with the connection line twice in one thread',
        evidence: ['edit_2', 'edit_7'],
        createdAt: '2026-10-05T03:10:00.000Z',
        keptAt: '2026-10-05T14:00:00.000Z',
        forgottenAt: null,
      },
      {
        id: 'vn_first_name',
        text: 'You sign with your first name only',
        evidence: ['edit_3', 'edit_5', 'edit_6', 'edit_8'],
        createdAt: '2026-10-05T03:10:00.000Z',
        keptAt: null,
        forgottenAt: null,
      },
    ],
    soundsLikeYou: 2.6,
    relearnedAt: '2026-10-01T03:00:00.000Z',
    relearnRequests: 0,
  };
}

/**
 * A school group with members, for the bench and the tests: `n` classmates who each share a few people, the first
 * ones with the names given. The student can join it by `proof`.
 */
export function withSchoolGroup(
  api: FakeOrbitApi,
  slug: SchoolGroupSlug,
  opts: {
    members?: {
      name: string;
      gradYear?: number;
      shares?: number;
      isFriend?: boolean;
      avatarUrl?: string;
      network?: number;
      email?: string;
      linkedinUrl?: string;
    }[];
    proof?: SchoolGroup['proof'];
    yours?: boolean;
    joined?: boolean;
    connections?: number;
  } = {},
): FakeGroup {
  const g = api.state.groups.find((x) => x.slug === slug)!;
  g.proof = opts.proof ?? 'email';
  g.yours = opts.yours ?? true;
  g.joined = opts.joined ?? false;
  g.connections = opts.connections;
  g.verifiedBy = g.joined && g.proof !== 'none' ? g.proof : undefined;
  g.members = (opts.members ?? []).map((m, i) => {
    const userId = `u_${slug}_${i + 1}`;
    const people: FakeFriendShare[] = [];
    for (let k = 0; k < (m.shares ?? 0); k++) {
      const first = FILLER_FIRST[(i * 7 + k) % FILLER_FIRST.length]!;
      const last = FILLER_LAST[(i * 3 + Math.floor(k / FILLER_FIRST.length)) % FILLER_LAST.length]!;
      const [company, companyDomain] = FILLER_FIRMS[(i + k) % FILLER_FIRMS.length]!;
      people.push({
        personId: `${userId}_p_${k + 1}`,
        displayName: `${first} ${last}`,
        title: ['Software Engineer', 'Product Manager', 'Analyst', 'Associate'][k % 4]!,
        company,
        companyDomain,
        linkedinSlug: `${first.toLowerCase()}-${last.toLowerCase()}-${i}-${k}`,
        school: null,
        isAlumni: false,
        photoUrl: null,
        closeness: (k < 3 ? 3 : k < 12 ? 2 : 1) as FriendCloseness,
      });
    }
    return {
      userId,
      name: m.name,
      avatarUrl: m.avatarUrl ?? null,
      gradYear: m.gradYear ?? null,
      shares: people.length,
      isFriend: m.isFriend ?? false,
      ...(m.network !== undefined ? { network: m.network } : {}),
      ...(m.email ? { email: m.email } : {}),
      ...(m.linkedinUrl ? { linkedinUrl: m.linkedinUrl } : {}),
      people,
    };
  });
  return g;
}
