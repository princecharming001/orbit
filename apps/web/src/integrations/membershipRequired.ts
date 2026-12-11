/**
 * The server refused a paid feature to someone without a membership (402 `membership_required`, orbit-api's
 * FREE_ROUTES). callApi says so here; the app's MembershipRedirect sends the student to the pay step. Kept apart
 * from orbitApi.ts so the router's shell can listen without pulling the API client in.
 */
export const MEMBERSHIP_REQUIRED_EVENT = 'orbit:membership-required';

/** What a refused paid feature says, when the server's own words are missing. */
export const MEMBERSHIP_REQUIRED_TEXT = 'Orbit needs a membership to do this.';

export function announceMembershipRequired(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(MEMBERSHIP_REQUIRED_EVENT));
}

/** Call `fn` each time a paid feature is refused; returns the way to stop. */
export function onMembershipRequired(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(MEMBERSHIP_REQUIRED_EVENT, fn);
  return () => window.removeEventListener(MEMBERSHIP_REQUIRED_EVENT, fn);
}
