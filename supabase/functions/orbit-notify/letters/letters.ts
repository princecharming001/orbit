/**
 * The words and the picture of each email the hourly run sends (run.ts). facts.ts finds what is true, these say it:
 * a headline, one drawing with the student's own people in it, a sentence, a button.
 *
 * No em dashes or exclamation marks, nobody's pronouns are guessed, and what someone wrote is never repeated.
 */
import type { Drawing, Shown } from '../../_shared/email/pictures.ts';

export interface Letter {
  drawing: Drawing;
  shown: { you?: Shown; them?: Shown; logo?: Shown; p?: Shown[] };
  alt: string;
  subject?: string;
  headline: string | string[];
  /** the headline is one large number, with this under it */
  under?: string;
  said: string;
  cta: { label: string; path: string };
}

export interface Who extends Shown {
  id: string;
  first: string;
}

const NUMBERS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
];
export const inWords = (n: number) => NUMBERS[n] ?? String(n);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const listed = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const count = (n: number, one: string, many: string) => (n === 1 ? `one ${one}` : `${n} ${many}`);
const person = (w: Who) => `/people/${w.id}`;

export const LETTERS = {
  first: (you: Shown, them: Who, o: { sameSchool: boolean; org?: string }): Letter => {
    const facts = [o.sameSchool && 'went to your school too', o.org && `works at ${o.org}`].filter(Boolean);
    return {
      drawing: 'first',
      shown: { you, them },
      alt: `The word hi, written in one line from you to ${them.first}`,
      headline: `Say hi to ${them.first}`,
      said: `${facts.length ? `${them.first} ${facts.join(' and ')}. ` : ''}Your note is written.`,
      cta: { label: 'Read the note', path: person(them) },
    };
  },
  follow: (them: Who[]): Letter => ({
    drawing: `follow-${them.length as 1 | 2 | 3}`,
    shown: { p: them },
    alt: `A line to ${listed(them.map((t) => t.first))}, and nothing after`,
    headline:
      them.length === 1
        ? `${them[0]!.first} hasn’t answered`
        : `${upper(inWords(them.length))} people haven’t answered`,
    said: them.length === 1 ? 'A short follow-up is written.' : 'A follow-up to each one is written.',
    cta:
      them.length === 1
        ? { label: 'Read it', path: person(them[0]!) }
        : { label: 'Read them', path: '/inbox' },
  }),
  cold: (you: Shown, them: Who, months: number): Letter => ({
    drawing: 'cold',
    shown: { you, them },
    alt: `You and ${them.first} side by side, then further and further apart`,
    headline: `You and ${them.first} used to talk`,
    said: `It’s been ${months >= 12 ? 'a year' : `${inWords(months)} months`}. A quick hello is written.`,
    cta: { label: 'Read it', path: person(them) },
  }),
  tomorrow: (them: Who, o: { weekday: number; time: string; minutes: number }): Letter => ({
    drawing: `tomorrow-${o.weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6}`,
    shown: { them },
    alt: `Tomorrow circled in the week, with a line to ${them.first}`,
    headline: `You’re talking to ${them.first} tomorrow`,
    said: `${o.time}${o.minutes > 0 ? `, ${o.minutes} minutes` : ''}.`,
    cta: { label: 'Get ready', path: person(them) },
  }),
  thanks: (them: Who, o: { today: boolean; written: boolean }): Letter => ({
    drawing: 'thanks',
    shown: { them },
    alt: `The word thanks, written in one line that ends at ${them.first}`,
    headline: `Thank ${them.first} while it’s fresh`,
    said: `You talked ${o.today ? 'today' : 'yesterday'}. ${o.written ? 'Your note is written.' : 'Orbit can write the note.'}`,
    cta: { label: o.written ? 'Read the note' : 'Write the note', path: person(them) },
  }),
  broken: (you: Shown): Letter => ({
    drawing: 'broken',
    shown: { you },
    alt: 'The line between Gmail and you, broken in the middle',
    headline: 'Orbit can’t see your Gmail',
    said: 'New replies won’t show up until you sign in again.',
    cta: { label: 'Reconnect Gmail', path: '/settings' },
  }),
  help: (asker: Who, wanted: Who[]): Letter => ({
    drawing: 'help',
    shown: { them: asker, p: wanted.slice(0, 1) },
    alt: `${asker.first} and ${wanted[0]!.first}, with a gap between their lines`,
    headline: `Can you help ${asker.first}?`,
    said:
      wanted.length > 1
        ? `${asker.first} wants to meet ${listed(wanted.slice(0, 3).map((w) => w.first))}. You know them.`
        : `${asker.first} wants to meet ${wanted[0]!.first}, who you know.`,
    cta: { label: 'Introduce them', path: '/friends' },
  }),
  reply: (you: Shown, them: Who): Letter => ({
    drawing: 'reply',
    shown: { you, them },
    alt: `A line from you to ${them.first} and back`,
    headline: `${them.first} wrote back`,
    said: `${them.first} asked one thing. Answer it in a line and Orbit writes the reply.`,
    cta: { label: 'Answer', path: '/inbox' },
  }),
  waiting: (you: Shown, them: { who: Who; note: string }[]): Letter => {
    const some = them.slice(0, 3);
    return {
      drawing: some.length === 2 ? 'waiting-2' : 'waiting-3',
      shown: { you, p: some.map((t) => t.who) },
      alt: `${listed(some.map((t) => t.who.first))}, each with a line to you`,
      headline: `${upper(inWords(them.length))} people are waiting for you`,
      said: some.map((t) => `${t.note}.`).join(' '),
      cta: { label: 'Open Orbit', path: '/inbox' },
    };
  },
  joined: (you: Shown, friend: Who, o: { company: string; total: number; people: Shown[] }): Letter => ({
    drawing: `joined-${o.people.length as 1 | 2 | 3 | 4}`,
    shown: { you, them: friend, p: o.people },
    alt: `You, ${friend.first}, and the people ${friend.first} knows at ${o.company}`,
    headline: `${friend.first} is in`,
    said: `${friend.first} knows ${o.total === 1 ? 'one person' : `${o.total} people`} at ${o.company}. You can ask for an intro.`,
    cta: { label: `See who ${friend.first} knows`, path: '/friends' },
  }),
  quiet: (you: Shown, them: Who[], o: { company: string; logo?: string; sameSchool: boolean }): Letter => ({
    drawing: 'quiet',
    shown: { you, p: them, logo: { name: o.company, photoUrl: o.logo } },
    alt: `Three lines from you to ${o.company}, each through someone you know`,
    headline: `You know three people at ${o.company}`,
    said: o.sameSchool
      ? `${listed(them.map((t) => t.first))} all went to your school.`
      : `${listed(them.map((t) => t.first))}. One hello is enough to start.`,
    cta: { label: 'Say hi to one', path: person(them[0]!) },
  }),
  streak: (days: number, weekday: number, past: (Shown | undefined)[], next: Who): Letter => ({
    drawing: `streak-${weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6}`,
    shown: { p: [...past, next] as Shown[] },
    alt: `Five days each closed with someone you talked to. Today is still open, with ${next.first} in it`,
    headline: `${days} days in a row`,
    said: `Write to ${next.first} today and it’s ${days + 1}.`,
    cta: { label: `Write to ${next.first}`, path: person(next) },
  }),
  recap: (
    you: Shown,
    o: {
      elo: number;
      up: number;
      when: 'this week' | 'last week';
      sent: number;
      replies: number;
      chats: number;
      next?: { name: string; at: number };
      people: Shown[];
    },
  ): Letter => {
    const did = [
      o.sent && count(o.sent, 'message', 'messages'),
      o.replies && count(o.replies, 'reply', 'replies'),
      o.chats && count(o.chats, 'chat', 'chats'),
    ].filter((x): x is string => !!x);
    const more =
      o.next && o.next.at - o.elo <= 100 ? ` ${o.next.at - o.elo} more and you’re a ${o.next.name}.` : '';
    return {
      drawing: `recap-${o.people.length as 0 | 1 | 2 | 3}`,
      shown: { you, p: o.people },
      alt: 'Your score climbing, with the people who moved it',
      subject: `Your ELO is up ${o.up} ${o.when}`,
      headline: String(o.elo),
      under: `Up ${o.up} ${o.when}`,
      said: `${did.length ? `${upper(listed(did))}.` : 'Your ELO keeps climbing.'}${more}`,
      cta: { label: 'See your week', path: '/settings' },
    };
  },
  level: (
    you: Shown,
    o: { index: number; name: string; elo: number; next?: { name: string; at: number } },
  ): Letter => ({
    drawing: `level-${o.index as 1 | 2 | 3 | 4 | 5}`,
    shown: { you },
    alt: `The levels as a road, with you on ${o.name}`,
    headline: `You’re a ${o.name}`,
    said: `Your ELO hit ${o.elo}.${o.next ? ` ${o.next.name} starts at ${o.next.at}.` : ''}`,
    cta: { label: 'See your profile', path: '/settings' },
  }),
  medal: (you: Shown, them: Who, headline: string, said: string): Letter => ({
    drawing: 'chat',
    shown: { you, them },
    alt: `You and ${them.first} talking`,
    headline,
    said,
    cta: { label: `Open ${them.first}`, path: person(them) },
  }),
  often: (): Letter => ({
    drawing: 'often',
    shown: {},
    alt: 'Three choices: when it’s worth it, only when a person is waiting, never',
    headline: 'Too many emails?',
    said: 'The last few didn’t help, so Orbit is stopping. Pick one if you want them back.',
    cta: { label: 'Pick one', path: '/settings/profile#emails' },
  }),
};
