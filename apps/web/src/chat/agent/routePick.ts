/**
 * What the suggestion chips that need the student's data say and do, shared with the same words typed so a chip and its
 * label give the same answer. "Find a route to a company" with no company named offers the open target companies as
 * choices, or runs the one there is.
 */

/** Said above the brief when the student asks who to write to today (the chip and the typed words). */
export const WHO_TODAY_LEAD = "Here is today's list: who to write to first, and what else is waiting.";

/** A target company as the pick reads it. */
export interface RouteTarget {
  name: string;
  /** 1 is the top priority */
  priority?: number;
  closed?: boolean;
}

/** The names of the open target companies, top priority first, then by name. */
export function openTargets(all: readonly RouteTarget[]): string[] {
  return all
    .filter((t) => !t.closed)
    .sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9) || a.name.localeCompare(b.name))
    .map((t) => t.name);
}

export interface RoutePick {
  tool: string;
  input: Record<string, unknown>;
  lead?: string;
}

export function routePick(all: readonly RouteTarget[]): RoutePick {
  const names = openTargets(all);
  // the chip names no company: with several targets the student picks one, instead of Orbit picking the first
  if (names.length > 1)
    return {
      tool: 'offer_choices',
      input: {
        options: names.slice(0, 3).map((name) => ({
          label: name.slice(0, 28),
          message: `Find a route to ${name}`,
        })),
      },
      lead: 'Which company? Or name another one, like: who do I know at Stripe.',
    };
  if (names[0]) return { tool: 'find_routes', input: { company: names[0] } };
  return {
    tool: 'open_page',
    input: { page: 'reach' },
    lead: 'Name a company, like: who do I know at Stripe. Or add target companies in Settings, Goals.',
  };
}
