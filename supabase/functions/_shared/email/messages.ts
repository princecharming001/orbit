/**
 * The product emails that have no better home: the friend invite (orbit-api, routes/friends.ts), the Needs you
 * nudge (replies/cards.ts) and a bounty chat's (orbit-api, routes/bountyInbox.ts). "Your Orbit is ready" is built in orbit-notify and the spend digest in the worker's cost
 * handler, beside the numbers they print. Each returns the subject, the HTML part and the plain part from layout.ts.
 * No em dashes or exclamation marks, and nothing of the student's beyond what the plain email already said.
 */
import { type EmailSpec, initialsOf, type RenderedEmail, renderEmail } from './layout.ts';

/** A friend invite: who asked, what pooling networks shares and what it never does, and the link to accept. */
export function friendInviteEmail(o: {
  /** the inviter's full name, as the app shows it */
  name: string;
  firstName: string;
  link: string;
  /** days until the link stops working */
  days: number;
}): RenderedEmail {
  const spec: EmailSpec = {
    subject: `${o.firstName} wants to pool networks with you on Orbit`,
    preheader: 'See who they know and how well. Your messages, notes and contact details never cross.',
    initials: initialsOf(o.name),
    pairedWith: 'You',
    headline: `${o.firstName} wants to pool networks with you`,
    paragraphs: [
      `${o.name} invited you to be friends on Orbit. Friends pool their networks: you see who they know and how well, they see yours, and intros happen in one tap.`,
    ],
    columns: [
      { title: 'What crosses', tone: 'yes', items: ['Who you know', 'How well', 'One-tap intros'] },
      { title: 'What never does', tone: 'no', items: ['Your messages', 'Your notes', 'Contact details'] },
    ],
    cta: { label: 'Sign in and accept', url: o.link },
    note: `The link stops working in ${o.days} days.`,
    footer: [`${o.name} invited you from Orbit.`, 'If you do not know them, you can ignore this email.'],
    text: [
      `${o.name} invited you to be friends on Orbit.`,
      'Friends pool their networks: you see who they know and how well, they see yours, and intros happen in one tap. Nothing else crosses: not your messages, notes or contact details.',
      `Open this link to sign in and accept: ${o.link}`,
      `It stops working in ${o.days} days.`,
    ].join('\n\n'),
  };
  return renderEmail(spec);
}

export const INBOX_URL = 'https://tryorbit.today/inbox';

/**
 * The Needs you nudge (plan 29 §B2.6): a reply asked the student something. It names the person and nothing of what
 * they wrote.
 */
export function needsYouEmail(o: { personFirstName: string }): RenderedEmail {
  return renderEmail({
    subject: `${o.personFirstName} asked one thing`,
    preheader: 'Answer it in one line and Orbit drafts the reply.',
    headline: `${o.personFirstName} asked one thing`,
    paragraphs: ['Answer it in one line and Orbit drafts the reply.'],
    cta: { label: 'Reply in Orbit', url: INBOX_URL },
    footer: 'You get this when a reply needs you and Orbit has been closed for a few hours.',
    text: `${o.personFirstName} asked one thing. Reply in Orbit.\n\n${INBOX_URL}`,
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
  /** the chat itself */
  link: string;
}): RenderedEmail {
  const { subject, said } = {
    claim: {
      subject: `${o.firstName} can help with your bounty`,
      said: `${o.firstName} offered to help with your bounty. Read it in Orbit.`,
    },
    message: {
      subject: `${o.firstName} wrote to you on Orbit`,
      said: `${o.firstName} wrote to you about a bounty. Read it in Orbit.`,
    },
    thanked: {
      subject: `${o.firstName} thanked you for the intro`,
      said: `${o.firstName} found what they needed and thanked you. Read it in Orbit.`,
    },
  }[o.what];
  return renderEmail({
    subject,
    preheader: said,
    headline: subject,
    paragraphs: [said],
    cta: { label: 'Open the chat', url: o.link },
    footer: [
      'You get this when someone writes to you about a bounty and Orbit has been closed for a few hours.',
      'You can turn these off in Settings.',
    ],
    text: `${said}\n\n${o.link}`,
  });
}
