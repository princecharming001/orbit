/**
 * The words for a LinkedIn message Orbit could not send itself: why the server's send did not go, and why Orbit cannot
 * send from here at all (LinkedIn not connected, paused, signed out), each with the fix where there is one. Kept
 * apart from the engines so the sender, the sync and the screens all say the same thing.
 */
import {
  ALREADY_INVITED_CODE,
  ALREADY_INVITED_TEXT,
  LINKEDIN_NOT_CONNECTED_TEXT,
  NOTE_LIMIT_CODE,
  NOTE_LIMIT_TEXT,
} from '@orbit/core';

export {
  ALREADY_INVITED_CODE,
  ALREADY_INVITED_TEXT,
  emailSendError,
  linkedinSendError,
  NOT_CONNECTED_CODE,
  NOT_SENT_LATER,
  NOT_SENT_LATER_TEXT,
  NOTE_LIMIT_CODE,
  NOTE_LIMIT_TEXT,
} from '@orbit/core';

/** Why Orbit cannot send a LinkedIn message itself right now. */
export type LinkedInBlock =
  /** no LinkedIn linked on the account */
  | 'not_connected'
  /** Orbit's server parked the link while the student was away */
  | 'paused'
  /** LinkedIn signed the account out */
  | 'signed_out'
  /** the sign-in is still going */
  | 'connecting'
  /** the link stopped on an error */
  | 'stopped'
  /** a draft or a person this browser cannot name to the server */
  | 'not_saved'
  /** the server could not be asked, or does not know this draft */
  | 'unavailable';

/** Where the student fixes it. */
export interface LinkedInFix {
  label: string;
  to: string;
}

const SETTINGS = '/settings/integrations';
const RECONNECT: LinkedInFix = { label: 'Reconnect LinkedIn', to: SETTINGS };

export const LINKEDIN_BLOCKS: Record<LinkedInBlock, { text: string; fix?: LinkedInFix }> = {
  not_connected: { text: LINKEDIN_NOT_CONNECTED_TEXT, fix: RECONNECT },
  paused: {
    text: 'LinkedIn is paused because you were away. Reconnect it to send from Orbit.',
    fix: RECONNECT,
  },
  signed_out: { text: 'LinkedIn signed Orbit out. Reconnect it to send from Orbit.', fix: RECONNECT },
  connecting: { text: 'LinkedIn is still connecting. Try again in a minute.' },
  stopped: {
    text: 'LinkedIn stopped working with Orbit. Check it in Settings, Integrations to send from Orbit.',
    fix: { label: 'Open Integrations', to: SETTINGS },
  },
  not_saved: { text: 'Orbit has not saved this to your account yet, so it cannot send it itself.' },
  unavailable: { text: 'Orbit could not send this itself just now. Try again in a moment.' },
};

/** The block a LinkedIn link's status on the server means; undefined when it is active. */
export function blockForStatus(status: string | undefined): LinkedInBlock | undefined {
  switch (status) {
    case 'active':
      return undefined;
    case 'parked':
      return 'paused';
    case 'needs_reauth':
      return 'signed_out';
    case 'connecting':
      return 'connecting';
    case 'error':
      return 'stopped';
    default:
      return 'not_connected';
  }
}

/**
 * What a kept send error says about the request, read from the server's code or from the sentence this browser kept
 * for it: the note limit, a request already waiting, or neither.
 */
export function requestTrouble(
  error: string | null | undefined,
): 'note_limit' | 'already_invited' | undefined {
  if (error === NOTE_LIMIT_CODE || error === NOTE_LIMIT_TEXT) return 'note_limit';
  if (error === ALREADY_INVITED_CODE || error === ALREADY_INVITED_TEXT) return 'already_invited';
  return undefined;
}
