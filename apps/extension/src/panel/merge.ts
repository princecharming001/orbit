/**
 * A newer answer about someone whose routes are already on screen. As on the Map, routes never move under the
 * student's hand: the ones shown stay where they are and take in what is new about them, new ones come in under them,
 * and an order that is no longer the best one waits behind "Order changed" until the student asks for it.
 */
import type { ExtensionLookupResponse, ExtensionRoute } from '@orbit/core/extension';

/** Who an answer is about. One address can stand for two people while LinkedIn's page changes from one to the next. */
export interface Who {
  /** tells this person's drafts from another's */
  key: string;
  memberId?: string;
  name: string;
  /** their id in Orbit's answer, which changes when they become one of the student's own people */
  id: string;
}

/** LinkedIn's member id settles it; without one on both sides, the same id in Orbit or the same name does. */
export function samePerson(a: Omit<Who, 'key'>, b: Omit<Who, 'key'>): boolean {
  if (a.memberId && b.memberId) return a.memberId === b.memberId;
  return a.id === b.id || a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
}

/** Who gets a route's message: the same person through a second look at the same routes. */
export function routeKey(r: ExtensionRoute): string {
  return r.ask.kind === 'friend'
    ? `friend:${r.ask.friendUserId}`
    : r.ask.kind === 'person'
      ? `person:${r.ask.personId}`
      : 'write';
}

/** The route with everyone on it; the person at the end may have another id in the next answer. */
const chain = (r: ExtensionRoute) => [routeKey(r), ...r.hops.slice(0, -1).map((h) => h.toId)].join('>');

/** After a tie of the student's own the first route through others opens "Other ways in", wherever it now stands. */
function headed(routes: ExtensionRoute[]): ExtensionRoute[] {
  const split = routes[0]?.hops.length === 1 && routes.some((r) => r.other);
  const first = split ? routes.findIndex((r) => r.hops.length > 1) : -1;
  return routes.map((r, i) => {
    const other = first < 0 || i < first ? undefined : i === first ? 'first' : 'more';
    return r.other === other ? r : { ...r, other };
  });
}

/** What to show now, and whether the newer answer's own order differs from it. */
export function merge(
  shown: ExtensionLookupResponse | undefined,
  next: ExtensionLookupResponse,
): { value: ExtensionLookupResponse; moved: boolean } {
  if (!shown?.routes.length || next.self) return { value: next, moved: false };
  const byKey = new Map(next.routes.map((r) => [routeKey(r), r]));
  const kept = shown.routes.map((r) => {
    const now = byKey.get(routeKey(r));
    // the same first person by another way is another card: it waits with the new order
    return now && chain(now) === chain(r) ? now : r;
  });
  const had = new Set(shown.routes.map(routeKey));
  const routes = [...kept, ...next.routes.filter((r) => !had.has(routeKey(r)))];
  const order = (rs: ExtensionRoute[]) => rs.map(chain).join('|');
  return {
    value: { ...next, people: { ...shown.people, ...next.people }, routes: headed(routes) },
    moved: order(routes.filter((r) => byKey.has(routeKey(r)))) !== order(next.routes),
  };
}

/** The newer order, once the student asks for it. A route they have written on or asked through stays, at the end. */
export function reorder(
  shown: ExtensionLookupResponse,
  next: ExtensionLookupResponse,
  keep: (key: string) => boolean,
): ExtensionLookupResponse {
  const has = new Set(next.routes.map(routeKey));
  const left = shown.routes.filter((r) => !has.has(routeKey(r)) && keep(routeKey(r)));
  return {
    ...next,
    people: { ...shown.people, ...next.people },
    routes: left.length ? headed([...next.routes, ...left]) : next.routes,
  };
}
