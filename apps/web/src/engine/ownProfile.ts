import { DEMO_USER_ID } from './demoUser';

/**
 * A profile made in this browser alone, before anyone signed in (`createLocalUser`'s own ids start with "u_"; an Orbit
 * account's is the server's). Where Orbit has accounts such a profile is only the start of signing up: nothing can be
 * paid for or read on the server without an account, so setup and the app wait for Google. In a file of its own, small
 * enough for the app's entry.
 */
export function isBrowserOnly(userId: string): boolean {
  return userId !== DEMO_USER_ID && userId.startsWith('u_');
}
