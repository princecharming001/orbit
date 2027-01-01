/**
 * What the walkthrough says: eight pages of Orbit with a made-up student's people, and the notes written on each, in the
 * order they are read. Moving on does on the page whatever gets to the next one, for real.
 */
import type { Box } from '../mascot/geometry';
import { tap, typeInto, wipe } from './act';
import {
  all,
  COMPOSER,
  closeDraft,
  id,
  jonah,
  LOOKING_FOR,
  mailOf,
  one,
  pickAll,
  STRIPE,
  send,
  sendAll,
  writable,
} from './places';
import { everyoneOnMap, jonahReplies } from './play';
import { until, wait } from './run';

export interface Note {
  on: () => HTMLElement | undefined;
  text: string;
  /** better written under it on a wide screen: there is something to press on either side */
  under?: boolean;
  /** only the part of it that is meant */
  part?: (whole: Box) => Box;
  /** not written until this is so */
  when?: () => boolean;
  /** a small thing is circled as well */
  circle?: boolean;
}
export interface Scene {
  part: string;
  at?: string;
  /** what gets the page there, and what happens on it before the notes are written */
  enter?: (live: () => boolean) => Promise<unknown>;
  /** something that happens on the page by itself once the first note has been read */
  play?: () => unknown;
  notes: Note[];
  leave?: () => unknown;
}

const press = async (on: () => HTMLElement | undefined, done: () => unknown, live: () => boolean) => {
  if (done()) return;
  await until(on, live);
  // pressed in the instant it appears, the page may not hear it yet: once more when nothing came of it
  for (let n = 0; n < 6 && live() && !done(); n++) {
    const el = on();
    if (el) tap(el);
    if (await until(done, live, 3500)) return;
  }
};
/** the smallest thing on the board that starts with `words` */
const heading = (words: string) => () =>
  all(`${id('pipeline-board')} *`)
    .filter((e) => e.textContent?.trim().startsWith(words))
    .at(-1);
/** the student, in the middle of the map: it is one drawing, so this is where they are in it */
const middle = (b: Box): Box => ({ x: b.x + b.w / 2 - 15, y: b.y + b.h / 2 - 15, w: 30, h: 30 });
/** the name and the subject of an email, not the empty rest of its row */
const subject = (b: Box): Box => ({ ...b, w: Math.min(b.w, 250), h: Math.min(b.h, 60) });
/** the message in an open draft, and what it says above the name it is signed with */
const message = () =>
  all(`${id('started-draft-editor')} :is(textarea, [contenteditable="true"])`).at(-1) ??
  one('started-draft-editor')();
const body = (b: Box): Box => ({ ...b, h: Math.max(40, b.h - 86) });
const inReplied = () => !!jonah()?.closest(id('board-column-replied'));

export const SCENES: Scene[] = [
  {
    part: 'Pipeline',
    at: '/people',
    // he answers once the first note has been read: the card moves, and the note about it comes with it
    play: jonahReplies,
    notes: [
      {
        on: heading('First message sent'),
        text: 'Everyone you’re talking to, from the first message to the thank you',
      },
      {
        on: jonah,
        when: inReplied,
        text: 'Jonah just replied on LinkedIn, so his card moved here by itself',
      },
    ],
  },
  {
    part: 'Map',
    at: '/map',
    enter: async () => everyoneOnMap(),
    notes: [
      {
        on: one('orbit-stage'),
        part: middle,
        text: 'You’re in the middle. The closer a face, the better you know them',
        circle: true,
      },
      { on: one('map-filter-alumni'), text: 'See just one group, like your school', circle: true },
      {
        on: () => all(`${id('reach-search')} input`)[0]?.parentElement ?? undefined,
        text: 'Search a company to find your way in',
      },
    ],
  },
  {
    part: 'Map',
    at: STRIPE,
    notes: [
      { on: one('way-in'), text: 'Your warmest tie at Stripe. Start with Maya' },
      {
        // (not by name: who leads there changes with the date; one with somebody in between)
        on: () => all(id('route-chain')).find((r) => r.querySelectorAll(id('reach-hop')).length > 1),
        text: 'Or go through people you know to reach someone new',
      },
      { on: one('map-pool-all'), text: 'No close tie? Look at everyone', circle: true },
    ],
  },
  {
    part: 'Chat',
    at: '/',
    enter: async (live) => {
      await until(one('composer'), live);
      await wait(300);
      if (live()) await typeInto(COMPOSER, LOOKING_FOR, live);
    },
    notes: [{ on: one('composer'), text: 'Say who you want to meet: a job, a city, a school' }],
  },
  {
    part: 'Chat',
    enter: async (live) => {
      // gone on from before it was all typed: the rest is put in first, so never half a question is asked
      await wait(60);
      if (!one('find-result')()) await typeInto(COMPOSER, LOOKING_FOR, () => false);
      await press(send, () => one('find-result')() && !one('composer-stop')(), live);
    },
    notes: [
      { on: () => all(id('result-closeness'))[0], text: 'How well you know them', circle: true },
      { on: () => mailOf(writable()), text: 'Write to one person', circle: true },
      { on: pickAll, text: 'Or pick everyone at once', circle: true },
    ],
  },
  {
    part: 'Chat',
    enter: (live) => press(() => mailOf(writable()), one('draft-panel'), live),
    notes: [
      { on: message, part: body, text: 'Written from what you two share. Change anything you like' },
      { on: one('draft-send'), text: 'Then send it from here', under: true },
    ],
    leave: closeDraft,
  },
  {
    part: 'Chat',
    enter: async (live) => {
      closeDraft();
      await until(() => !one('draft-panel')(), live, 2000);
      await press(pickAll, one('find-bar'), live);
      await press(one('find-email-picked'), sendAll, live);
    },
    notes: [
      {
        on: () => all(`${id('send-many-row')} span`).find((e) => !e.children.length),
        part: subject,
        text: 'One email each, written for that person',
      },
      { on: sendAll, text: 'Nothing goes out until you press this' },
    ],
  },
  {
    part: 'Shortcuts',
    at: '/',
    enter: async (live) => {
      await until(one('composer'), live);
      await wait(300);
      await typeInto(COMPOSER, '/', live);
      await until(one('command-menu'), live);
    },
    notes: [
      { on: one('composer'), text: 'Type / to see these' },
      { on: one('command-row-email'), text: 'Find new people and email them all' },
      { on: one('command-row-linkedin'), text: 'The same, on LinkedIn' },
    ],
    leave: () => wipe(COMPOSER),
  },
];
