/**
 * The words for a student's first step: who to start with, and what happens after a first message goes out. Who that is
 * comes from the rules in core (suggestions/firstStep.ts), which the connector reads too.
 */
import { BUMP_AFTER_BUSINESS_DAYS, type Person, type Suggestion } from '@orbit/core';

export * from '@orbit/core/suggestions/firstStep';

// ---- Words ------------------------------------------------------------------------------------------------------

type Named = Pick<Person, 'displayName' | 'currentTitle' | 'currentOrganizationRaw'>;

/** "Chloe Muller, University Recruiter at Google": who they are, from what is known about them. */
export function describePerson(p: Named): string {
  const title = p.currentTitle?.trim();
  const company = p.currentOrganizationRaw?.trim();
  return [
    p.displayName,
    title && company ? `${title} at ${company}` : (title ?? (company ? `at ${company}` : '')),
  ]
    .filter(Boolean)
    .join(', ')
    .replace(', at ', ' at ');
}

/** "Start with Chloe Muller, University Recruiter at Google." ("Next: ..." once a first message has gone out.) */
export function startWithText(p: Named, next = false): string {
  return next ? `Next: ${describePerson(p)}.` : `Start with ${describePerson(p)}.`;
}

/**
 * The line that leads Today when its cards are first messages: who to start with, and how many more wait behind them.
 * Undefined when anything else is on Today (the count of things for today is the better line) or the person is not known.
 */
export function leadText(
  cards: (Pick<Suggestion, 'kind'> & Partial<Pick<Suggestion, 'personId' | 'signals'>>)[],
  people: ReadonlyMap<string, Named>,
  next = false,
): string | undefined {
  const first = cards.find((c) => c.kind === 'new_outreach' && c.signals?.firstStep && c.personId);
  if (!first || cards.some((c) => c.kind !== 'new_outreach')) return undefined;
  const person = people.get(first.personId!);
  if (!person) return undefined;
  const more = cards.length - 1;
  return `${startWithText(person, next)}${more > 0 ? ` ${more} more ${more === 1 ? 'is' : 'are'} ready after that.` : ''}`;
}

/** What happens after a first message goes out: the follow-up Orbit drafts for the student to approve. */
export function afterSendText(name: string, channel: 'gmail' | 'linkedin' = 'gmail'): string {
  const days = BUMP_AFTER_BUSINESS_DAYS[channel === 'linkedin' ? 'linkedin' : 'gmail'][0];
  return `Sent to ${name}. If there is no reply in ${days} business days, Orbit drafts a short follow-up for you to approve.`;
}
