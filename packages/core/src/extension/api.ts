/**
 * What the Orbit Chrome extension, the web app and the server say to each other. The three are built apart, so every
 * shape and address they share is here.
 *
 * The extension signs in through the web app: it opens CONNECT_PATH, the student presses Connect there, the page asks
 * for a one-time code (POST /extension/pair, with the student's session) and hands it to the extension
 * (chrome.runtime.sendMessage, ExtensionPageMessage). The extension trades it for a token of its own
 * (POST /extension/token), which opens the /extension/* routes and nothing else in Orbit.
 *
 * What never leaves the browser: LinkedIn cookies and tokens, messages, and which profiles the student looks at. A
 * profile is sent only when the student opens Orbit's sidebar on it.
 */
import type { ReachPath } from '../types';

/** The page of the web app that connects the extension, and what the extension puts after it. */
export const CONNECT_PATH = '/extension';
/** The extension's id, fixed by the public `key` in its manifest. The store's own id joins the list when it is known. */
export const EXTENSION_IDS: readonly string[] = ['pdmhkehonjlgilmpbggnljkhoihmific'];
/** Every token the extension is given starts with this, so it can never be read as a session. */
export const EXTENSION_TOKEN_PREFIX = 'oext_';
export const EXTENSION_CODE_TTL_SEC = 120;
/** A token not used for this long stops working. */
export const EXTENSION_TOKEN_DAYS = 90;
/** The most connections one post carries. */
export const EXTENSION_BATCH_MAX = 100;
export const EXTENSION_NOTE_MAX = 600;

// ---- web app → extension (externally_connectable) -----------------------------------------------------------------

export type ExtensionPageMessage =
  /** is the extension here, and who is it signed in as? */
  | { type: 'orbit:hello' }
  /** the one-time code from POST /extension/pair */
  | { type: 'orbit:connect'; code: string }
  /** the student pressed Import on the web app: the extension opens LinkedIn and its sidebar's import screen */
  | { type: 'orbit:import' }
  /** the student removed the extension in Settings: it forgets its sign-in and any import it had stopped */
  | { type: 'orbit:signout' };

export type ExtensionPageReply =
  /** `importing`: an import is running now, or is about to. In every answer */
  | { ok: true; version: string; signedIn: boolean; userId?: string; importing?: boolean }
  | { ok: false; error: 'bad_code' | 'offline' | 'failed' };

// ---- the server's routes --------------------------------------------------------------------------------------------

/** POST /extension/pair (the student's session) */
export interface ExtensionPairResponse {
  code: string;
  expiresAt: string;
}
/** POST /extension/token (no session: the code is the proof) */
export interface ExtensionTokenRequest {
  code: string;
  version: string;
}
export interface ExtensionTokenResponse {
  token: string;
  userId: string;
}

/** How the reader paces itself. The extension clamps every value to its own safe limits, whatever the server says. */
export interface ExtensionReaderSettings {
  /** false stops every import, without a new version of the extension */
  on: boolean;
  /** milliseconds between two requests, picked at random in this range (never under 2000) */
  gapMs: [number, number];
  /** connections asked for at a time (never over 40) */
  batch: number;
  /** the most connections one run reads (never over 10000) */
  max: number;
}
export const READER_DEFAULTS: ExtensionReaderSettings = {
  on: true,
  gapMs: [3000, 9000],
  batch: 40,
  max: 10_000,
};

/** GET /extension/state: who is signed in and where their network stands. */
export interface ExtensionStateResponse {
  user: { id: string; name: string; firstName: string; photoUrl?: string };
  network: {
    /** first-degree LinkedIn connections Orbit has for them */
    connections: number;
    /** where they came from; null when there are none yet */
    from: 'extension' | 'linkedin' | 'file' | null;
    lastImportAt?: string;
    /** connections posted and not yet saved */
    waiting: number;
    /**
     * Orbit holds an import this extension made. False after "Remove": a stopped import then starts over rather than
     * going on from its place, and an update reads the whole list. Absent from an older server: not known.
     */
    imported?: boolean;
  };
  friends: number;
  reader: ExtensionReaderSettings;
}

/** One connection as LinkedIn's own connections page lists it. */
export interface ExtensionConnection {
  /** LinkedIn's member id ("ACoAA…") */
  memberId: string;
  slug?: string;
  firstName: string;
  lastName: string;
  headline?: string;
  photoUrl?: string;
  /** ISO time the two connected */
  connectedAt?: string;
}
/** POST /extension/connections */
export interface ExtensionConnectionsRequest {
  runId: string;
  mode: 'full' | 'update';
  /**
   * the student's own LinkedIn, so another account's connections are never mixed into theirs. Sent on every post; the
   * server needs it on the first of a run
   */
  self?: { memberId: string; slug?: string; name?: string };
  connections: ExtensionConnection[];
  /** the last post of the run */
  done?: boolean;
}
export interface ExtensionConnectionsResponse {
  queued: number;
  /** how many of these Orbit already had: an update stops at the first batch it knows whole */
  known: number;
}
/** Error codes of /extension/connections the extension acts on. */
export type ExtensionImportError = 'other_linkedin' | 'import_off' | 'rate_limited';

/** The profile on the student's screen. Sent when they open the sidebar, never while they browse. */
export interface ExtensionProfile {
  slug: string;
  memberId?: string;
  name: string;
  headline?: string;
  company?: string;
  photoUrl?: string;
  /** what LinkedIn's page says about the two of them */
  degree?: 1 | 2 | 3;
  /** the shared connections LinkedIn names on the page itself (the first two or three) */
  mutuals?: { name: string; slug?: string }[];
}

/** Someone on a route, with what the Map's route cards draw. */
export interface ExtensionPerson {
  id: string;
  displayName: string;
  firstName: string;
  photoUrl?: string;
  linkedinUrl?: string;
  title?: string;
  company?: string;
  /** the student's own tie to them, 0 to 1 (Person.strength) */
  strength: number;
  linkedinConnectedOn?: string;
  /** the student's friend on Orbit */
  friend?: boolean;
  /** has a page in Orbit (/people/:id) */
  inOrbit: boolean;
}

/** Why an ask to a friend stays in Orbit alone (core FriendAskNotSent). */
export type ExtensionAskWhy = string;

export type ExtensionAsk =
  /** a friend on Orbit: the ask goes to them there, and on LinkedIn as the student's own message when it can */
  | {
      kind: 'friend';
      friendUserId: string;
      /** the friend's own row for the person: what the ask names */
      targetPersonId: string;
      linkedin: boolean;
      why?: ExtensionAskWhy;
      /** the friend's word for how close they are: 1 to 3 */
      closeness: 1 | 2 | 3;
      asked?: { at: string; sent: boolean };
    }
  /** someone the student knows who is not on Orbit: Orbit opens LinkedIn's message box to them, the student sends */
  | { kind: 'person'; personId: string; linkedinUrl?: string; asked?: { at: string } }
  /** the person themselves: the student already knows them */
  | { kind: 'write' };

/** A route as the Map draws it (web WarmReachPath), with what asking for it takes. */
export interface ExtensionRoute extends ReachPath {
  id: string;
  weak?: boolean;
  via?: 'linkedin_mutual' | 'village_path' | 'friend_path';
  friend?: { userId: string; name: string };
  other?: 'first' | 'more';
  ask: ExtensionAsk;
}

/** POST /extension/lookup */
export interface ExtensionLookupRequest {
  profile: ExtensionProfile;
  /**
   * Ask LinkedIn and the warm-intro service too, as the Map does (members only; seconds, not moments). The sidebar
   * shows the quick answer first and asks this way only when that answer said `more`.
   */
  deep?: boolean;
}
export interface ExtensionLookupResponse {
  /** there is more to find by asking again with `deep`; never set for a student without a membership */
  more?: boolean;
  target: ExtensionPerson;
  /** the profile is the student's own */
  self?: boolean;
  /** best first, the Map's order: a warm tie of their own, then the other ways in */
  routes: ExtensionRoute[];
  /** everyone on the routes by id (never 'user', always the target) */
  people: Record<string, ExtensionPerson>;
}

/** POST /extension/ask */
export type ExtensionAskRequest =
  | { kind: 'friend'; friendUserId: string; targetPersonId: string; note: string; linkedin: boolean }
  | { kind: 'person'; introducerPersonId: string; profile: ExtensionProfile; note: string; route: ReachPath };
export interface ExtensionAskResponse {
  /** friend: whether it went to them on LinkedIn too, and why not */
  sent?: boolean;
  why?: ExtensionAskWhy;
  at: string;
}

/** POST /extension/keep (the session): LinkedIn's own file holds these people too, so a remove leaves them. */
export interface ExtensionKeepRequest {
  /** at most EXTENSION_KEEP_MAX */
  personIds: string[];
}
export const EXTENSION_KEEP_MAX = 2000;

/** POST /extension/remove (the token or the session): everything the extension brought in that nothing else holds. */
export interface ExtensionRemoveResponse {
  removed: number;
}
// POST /extension/signout: the token stops working. 204.
