/**
 * What the sidebar asks of the rest of the extension. The sidebar draws and nothing else: it never calls Orbit or
 * LinkedIn itself. background/ implements this over chrome.runtime messages; the sidebar's tests and gallery use a
 * stand-in (panel/fakeBridge.ts).
 */
import type {
  ExtensionAskRequest,
  ExtensionAskResponse,
  ExtensionLookupResponse,
  ExtensionProfile,
  ExtensionStateResponse,
} from '@orbit/core/extension';

export type Failure =
  /** the token no longer works: the sidebar shows Sign in */
  | 'signed_out'
  | 'offline'
  /** Orbit did not answer, or answered with an error of its own: what was asked may have been done */
  | 'no_answer'
  /** too many in a short while; the server's `message` says more when it has something to say */
  | 'rate_limited'
  /** the same, for the rest of the day */
  | 'day_limit'
  /** an ask for this person already waits on the friend */
  | 'already_asked'
  | 'failed';
export type Result<T> = { ok: true; value: T } | { ok: false; error: Failure; message?: string };

/** The import, as it stands. Kept by the background, so closing the sidebar never loses it. */
export type ImportState =
  | { phase: 'idle' }
  | { phase: 'running'; read: number; total?: number }
  /** stopped with a place to go on from */
  | {
      phase: 'paused';
      read: number;
      total?: number;
      why:
        | 'stopped'
        | 'no_linkedin_tab'
        | 'linkedin_signed_out'
        | 'linkedin_said_no'
        | 'offline'
        | 'orbit_down'
        | 'changed'
        | 'off'
        | 'other_linkedin'
        | 'orbit_limit';
    }
  | { phase: 'done'; read: number; at: string };

export interface PanelState {
  /** false until the background has read its storage */
  ready: boolean;
  signedIn: boolean;
  /** known as soon as they are signed in, before `account` arrives */
  userId?: string;
  account?: ExtensionStateResponse;
  import: ImportState;
  /** the profile in the tab beside the sidebar; undefined on any other page */
  profile?: ExtensionProfile;
  /** the tab beside the sidebar is the student's own profile */
  ownProfile?: boolean;
  onLinkedIn: boolean;
}

export interface OrbitBridge {
  state(): Promise<PanelState>;
  /** called with every change; returns its own off switch */
  subscribe(on: (s: PanelState) => void): () => void;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  /** who can introduce the student to this person; `fresh` skips the few minutes an answer is kept;
   * `deep` asks LinkedIn too, when the quick answer said there is `more` */
  lookup(
    profile: ExtensionProfile,
    opts?: { fresh?: boolean; deep?: boolean },
  ): Promise<Result<ExtensionLookupResponse>>;
  ask(req: ExtensionAskRequest): Promise<Result<ExtensionAskResponse>>;
  /** LinkedIn's message box to someone, with the words in it, in the tab beside the sidebar: the student presses Send */
  openMessage(to: { linkedinUrl?: string; memberId?: string }, text?: string): Promise<void>;
  startImport(): Promise<void>;
  stopImport(): Promise<void>;
  /** a page of the web app, in a new tab ("/people/…") */
  openOrbit(path: string): Promise<void>;
}
