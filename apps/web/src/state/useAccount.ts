import { useEffect, useState } from 'react';
import {
  type AccountUser,
  accountUser,
  isAccountMode,
  isSignedIn,
  subscribeSession,
} from '../integrations/orbitApi';

export interface AccountState {
  /** this build talks to an Orbit server */
  mode: boolean;
  signedIn: boolean;
  user?: AccountUser;
}

function read(): AccountState {
  return { mode: isAccountMode(), signedIn: isSignedIn(), user: accountUser() };
}

/**
 * The Orbit account in this browser, kept current across sign-in, sign-out and other tabs. It has a file of its own
 * (no sync engine behind it) so the landing page, which loads before the app does, can read it.
 */
export function useAccount(): AccountState {
  const [s, setS] = useState(read);
  useEffect(() => subscribeSession(() => setS(read())), []);
  return s;
}
