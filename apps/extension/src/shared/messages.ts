/**
 * What the extension's own parts say to each other over chrome.runtime. The page of LinkedIn (content/) is the least
 * trusted of them: it is told whether the student is signed in and never sees the token, and what it sends is only
 * "the page changed" and "the button was pressed". A profile leaves the page as an answer to the background's
 * question, and the background asks only while the sidebar is open.
 */
import type { ExtensionConnection, ExtensionProfile } from '@orbit/core/extension';
import type { PanelState } from './bridge';

// ---- LinkedIn's page → background ---------------------------------------------------------------------------------

export type ContentMessage =
  | { type: 'content:hello' }
  /** another page or another profile is on screen; says nothing about which */
  | { type: 'content:page' }
  | { type: 'content:press' };

/** What LinkedIn's page needs to know to draw the button. */
export interface ContentState {
  signedIn: boolean;
  /** the student's own profile, once an import has read it: the button stays off it */
  selfSlug?: string;
}

// ---- background → LinkedIn's page ---------------------------------------------------------------------------------

export type ToContent =
  | ({ type: 'bg:state' } & ContentState)
  | { type: 'bg:ping' }
  | { type: 'bg:view' }
  | { type: 'bg:read-self' }
  | { type: 'bg:read-page'; start: number; count: number };

export type PageView =
  | { kind: 'profile'; profile: ExtensionProfile; own: boolean }
  /** a profile whose card is still drawing */
  | { kind: 'loading' }
  | { kind: 'other' };

/** Why LinkedIn gave no list. */
export type ReadError =
  /** nothing came back */
  | 'network'
  | 'linkedin_signed_out'
  | 'linkedin_said_no'
  /** an answer this version does not know */
  | 'changed'
  /** the LinkedIn session is not the one the run checked: ask who it is before reading on */
  | 'check_self'
  | 'no_tab';

export interface LinkedInSelf {
  memberId: string;
  slug?: string;
  name?: string;
}
export type SelfResult = { ok: true; self: LinkedInSelf } | { ok: false; error: ReadError };

export interface ConnectionsPage {
  /** how many LinkedIn listed, counting the ones without a profile to show */
  listed: number;
  connections: ExtensionConnection[];
  /** when LinkedIn says how many there are in all */
  total?: number;
}
export type PageResult = { ok: true; page: ConnectionsPage } | { ok: false; error: ReadError };

// ---- sidebar → background -----------------------------------------------------------------------------------------

export type PanelOp =
  | 'state'
  | 'signIn'
  | 'signOut'
  | 'lookup'
  | 'ask'
  | 'openMessage'
  | 'startImport'
  | 'stopImport'
  | 'openOrbit';

export interface PanelCall {
  type: 'panel:call';
  op: PanelOp;
  args: unknown[];
  windowId: number;
}
export type PanelReply = { ok: true; value: unknown } | { ok: false };

/** The sidebar holds a port of this name open for as long as it is on screen. */
export const PANEL_PORT = 'panel';
/** `again`: the same sidebar as before, after the background slept: it still shows what it was last told */
export type PanelPortUp = { windowId: number; again: boolean };
export type PanelPortDown = { state: PanelState };
