/**
 * The product emails that have no better home: the friend invite (orbit-api, routes/friends.ts), the Needs you nudge
 * (replies/cards.ts) and a bounty chat's (orbit-api, routes/bountyInbox.ts). "Your Orbit is ready" is built in
 * orbit-notify beside its numbers, the spend digest in the worker's cost handler. Each returns the subject, the HTML
 * part and the plain part, in the picture layout. No em dashes or exclamation marks, and they name the person, never
 * what they wrote.
 */
import { type RenderedEmail, SITE_URL } from './layout.ts';
import { renderPictureEmail } from './picture.ts';
import type { Picture } from './pictures.ts';

const SETTINGS_URL = `${SITE_URL}/settings`;

/** A friend invite: who asked, what sharing networks means, and the link to accept. */
export function friendInviteEmail(o: {
  /** the inviter's full name, as the app shows it */
  name: string;
  firstName: string;
  link: string;
  /** days until the link stops working */
  days: number;
  picture: Picture;
}): RenderedEmail {
  const said = 'You\u2019ll see who each other knows. Messages and notes stay private.';
  return renderPictureEmail({
    subject: `${o.firstName} wants to share networks with you`,
    preheader: said,
    headline: `${o.firstName} wants to share networks with you`,
    picture: { ...o.picture, alt: `${o.firstName} and the people they know, beside an open place for you` },
    said,
    cta: { label: 'Accept', url: o.link },
    why: `${o.name} invited you to Orbit. The link works for ${o.days} days. If you do not know them, ignore this email.`,
  });
}

export const INBOX_URL = `${SITE_URL}/inbox`;

/**
 * The Needs you nudge (plan 29 §B2.6): a reply asked the student something. It names the person and nothing of what
 * they wrote.
 */
export function needsYouEmail(o: { personFirstName: string; picture: Picture }): RenderedEmail {
  const said = `${o.personFirstName} asked one thing. Answer it in a line and Orbit writes the reply.`;
  return renderPictureEmail({
    subject: `${o.personFirstName} wrote back`,
    preheader: said,
    headline: `${o.personFirstName} wrote back`,
    picture: { ...o.picture, alt: `A line from you to ${o.personFirstName} and back` },
    said,
    cta: { label: 'Answer', url: INBOX_URL },
    settingsUrl: SETTINGS_URL,
  });
}

/**
 * Someone wrote in a bounty chat while Orbit was closed (plan 52 section 4): who, and the way to the chat. Never what
 * they wrote.
 */
export function bountyEmail(o: {
  what: 'claim' | 'message' | 'thanked';
  /** the first name of the one who wrote */
  firstName: string;
  /** the company the student's own bounty is about */
  company?: string | null;
  /** the chat itself */
  link: string;
  picture: Picture;
}): RenderedEmail {
  const { headline, said, alt } = {
    claim: {
      headline: `${o.firstName} can help you with ${o.company || 'your bounty'}`,
      said: `${o.firstName} answered your bounty and is waiting in the chat.`,
      alt: `${o.firstName} linking you to ${o.company || 'who you need'}`,
    },
    message: {
      headline: `${o.firstName} wrote to you`,
      said: 'There is a message waiting in your bounty chat.',
      alt: `A line from you to ${o.firstName} and back`,
    },
    thanked: {
      headline: `${o.firstName} says thanks`,
      said: `Your help got ${o.firstName} what they needed.`,
      alt: 'The word thanks, written in one line that ends at you',
    },
  }[o.what];
  return renderPictureEmail({
    subject: headline,
    preheader: said,
    headline,
    picture: { ...o.picture, alt },
    said,
    cta: { label: 'Open the chat', url: o.link },
    settingsUrl: SETTINGS_URL,
  });
}
