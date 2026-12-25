/**
 * The forward (plan 29 §A4): when a friend says yes to an intro ask, Orbit starts the note the friend sends to their
 * own contact, in the friend's voice, with the asker in cc, so a reply reaches the asker without the contact's address
 * ever crossing. The friend changes and approves it like any draft; it never goes on its own and never on LinkedIn.
 *
 * What the asker wrote is a message to the friend, and it reached them word for word: it is never quoted to the
 * contact.
 */

export interface ForwardInput {
  /** the contact's first name */
  targetFirst: string;
  /** the asker, as the friend knows them */
  askerName: string;
  askerFirst: string;
  /** where the asker studies, as they put it on Orbit */
  askerSchool?: string | null;
  askerYear?: number | null;
  /** the friend's first name, the sign-off */
  meFirst: string;
}

export function forwardSubject(i: Pick<ForwardInput, 'askerFirst' | 'targetFirst'>): string {
  return `Intro: ${i.askerFirst} and ${i.targetFirst}`;
}

export function forwardBody(i: ForwardInput): string {
  const year = i.askerYear ? `'${String(i.askerYear).slice(-2)}` : '';
  const from = i.askerSchool?.trim() ? ` (${[i.askerSchool.trim(), year].filter(Boolean).join(' ')})` : '';
  return [
    `Hi ${i.targetFirst},`,
    `I'd like to introduce you to ${i.askerName}${from}, who asked me for an intro and would love to talk with you.`,
    `Cc'ing ${i.askerFirst} so you two can take it from here. No worries if now isn't a good time.`,
    i.meFirst,
  ].join('\n\n');
}
