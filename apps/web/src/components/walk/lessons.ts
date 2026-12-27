/**
 * What the walkthrough teaches: three short parts (the pipeline, the map, the chat), played on Orbit's own pages with
 * a made-up student's people. What the student does there is the real thing, and what the page answered is then explained. Every
 * place is found on the page when it is needed; nothing here knows where anything is.
 */
import { visible } from '../mascot/find';
import { closeTiesOnly, everyoneOnMap, jonahReplies } from './play';

export interface WalkStep {
  /** where this step starts from; none when it goes on from what the last press opened */
  at?: string;
  /** what is lit */
  on: () => HTMLElement | undefined;
  title: string;
  /** a function when the words depend on how the page is laid out (read once what is lit is there) */
  say: string | (() => string);
  /** typed for the student once the field is there */
  type?: { into: string; text: string /** how much may open under it as it is typed */; room?: number };
  /** something that happens on the page by itself once the step is there to be watched */
  play?: () => unknown;
  /** the one control this step asks for: the step ends by itself when `until` is true */
  press?: { on: () => HTMLElement | undefined; until: () => boolean };
  /** puts back what the press did, for someone who comes back to this step */
  undo?: () => unknown;
  /** what the step before it did cannot be taken back (messages sent), so there is no going back from here */
  after?: boolean;
  /** closes what the step was about, whichever way the student leaves it */
  leave?: () => unknown;
}
export interface Lesson {
  id: string;
  name: string;
  /** what the student can do afterwards */
  gain: string;
  steps: WalkStep[];
}

const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].filter(visible);
const id = (name: string) => `[data-testid="${name}"]`;
const one = (name: string) => () => all(id(name))[0];
/** the first of these that says `words` */
const saying = (sel: string, words: string) => () => all(sel).find((e) => e.textContent?.includes(words));
const open = (name: string) => () => !!one(name)();
const asked = (key: string) => new URLSearchParams(window.location.search).get(key);

const STRIPE = '/map?reach=1&company=Stripe';
const JANE_STREET = '/map?reach=1&company=Jane%20Street';
const send = () =>
  all(`${id('composer')} button`).find((b) => /send/i.test(b.getAttribute('aria-label') ?? ''));
const chosen = (name: string) => () => {
  const e = one(name)();
  return e?.getAttribute('aria-pressed') === 'true' || e?.getAttribute('aria-checked') === 'true';
};
const COMPOSER = `${id('composer')} textarea, ${id('composer')} [contenteditable]`;
const jonah = saying('[data-testid^="chat-card-"]:not([data-testid="chat-card-move"])', 'Jonah Reyes');
/** the newest answer in the chat of this kind */
const last = (name: string) => () => all(id(name)).at(-1);
const LOOKING_FOR = 'Software engineers in New York who went to Cornell';
/** someone in the answer the student has not written to: the row with a mail icon this lesson writes from */
const writable = saying(id('find-result'), 'Arjun Cohen');
const mailOf = (row: HTMLElement | undefined) =>
  row?.querySelector<HTMLElement>(id('find-email')) ?? undefined;
/** the circle drawn round a checkbox, which is there but not seen */
const pickAll = () =>
  [...document.querySelectorAll<HTMLElement>(id('find-pick-all'))].at(-1)?.parentElement ?? undefined;
const closeDraft = () =>
  one('draft-panel')()?.querySelector<HTMLElement>('button[aria-label^="Close"]')?.click();
/** the button that sends them all, once every one is written; then the one that says yes to it */
const sendAll = () => one('send-many-confirm-send')() ?? all(`${id('send-many-schedule')}:not(:disabled)`)[0];
const touch = () => window.matchMedia('(hover: none)').matches;

export const LESSONS: Lesson[] = [
  {
    id: 'pipeline',
    name: 'Pipeline',
    gain: 'Everyone you talk to, tracked',
    steps: [
      {
        at: '/people',
        on: one('pipeline-board'),
        title: 'Everyone you are talking to',
        say: 'Orbit keeps track of each person and where things stand, from the first message to the thank you.',
      },
      {
        at: '/people',
        on: jonah,
        play: jonahReplies,
        title: 'Cards move by themselves',
        say: 'Orbit follows your LinkedIn. Jonah just replied there, so the card moves to Replied.',
      },
    ],
  },
  {
    id: 'map',
    name: 'Map',
    gain: 'Find your warmest way in',
    steps: [
      {
        at: '/map',
        on: one('orbit-stage'),
        play: everyoneOnMap,
        title: 'Everyone you know',
        say: () =>
          touch()
            ? 'You are in the middle. The closer a face is, the better you know them. Tap one to see who it is.'
            : 'You are in the middle. The closer a face is, the better you know them. Point at one to see who it is, or drag to turn the map.',
      },
      {
        at: '/map',
        on: one('map-filter-alumni'),
        title: 'Look at one group',
        say: 'Press Your school.',
        press: { on: one('map-filter-alumni'), until: chosen('map-filter-alumni') },
        undo: everyoneOnMap,
      },
      {
        at: '/map',
        on: one('orbit-stage'),
        title: 'Only people from Cornell',
        say: 'Everyone else fades. The other buttons do the same for your target companies and your pipeline.',
      },
      {
        at: '/map?reach=1',
        on: one('reach-search'),
        type: { into: `${id('reach-search')} input`, text: 'Stripe', room: 280 },
        title: 'Pick where you want to go',
        say: 'Say you want to work at Stripe. Press Stripe.',
        press: { on: one('map-suggestion'), until: () => asked('company') === 'Stripe' && open('way-in')() },
      },
      {
        at: STRIPE,
        on: one('way-in'),
        title: 'Your warmest tie',
        say: 'Start with Maya. The ring shows how close you are, and the line under the name says why.',
      },
      {
        at: STRIPE,
        on: saying(`${id('route-chain')}, ${id('best-ways-list')} > *`, 'Felix'),
        title: 'Or through someone',
        say: 'You know Ines, Ines knows Yuki, Yuki knows Felix. So you know who to ask for an introduction.',
      },
      {
        at: JANE_STREET,
        on: one('map-pool'),
        title: 'Close ties or everyone',
        say: 'At Jane Street, no close tie can get you in. Press All connections.',
        press: {
          on: one('map-pool-all'),
          until: () => chosen('map-pool-all')() && open('best-ways-list')(),
        },
        undo: closeTiesOnly,
      },
      {
        at: JANE_STREET,
        on: one('best-ways-list'),
        title: 'Now there is a way',
        say: 'These routes start with people you barely know. They are a longer shot, so try close ties first.',
      },
    ],
  },
  {
    id: 'chat',
    name: 'Chat',
    gain: 'Find people and write to them all',
    steps: [
      {
        at: '/',
        on: one('composer'),
        type: { into: COMPOSER, text: LOOKING_FOR },
        title: 'Describe who you want to meet',
        say: 'A job, a city, a school. I typed one for you. Press the arrow.',
        press: { on: send, until: () => open('find-result')() && !open('composer-stop')() },
      },
      {
        on: last('find-people'),
        title: 'Everyone who fits',
        say: 'Each person, how you can reach them and how close you are. You can do everything from here.',
      },
      {
        on: writable,
        title: 'Write to one person',
        say: 'Press the mail icon next to Arjun.',
        press: { on: () => mailOf(writable()), until: open('draft-panel') },
      },
      {
        on: one('draft-panel'),
        title: 'The draft opens right here',
        say: 'Written from what you two share. You can change it and send it from here, and the chat stays where it was.',
        leave: closeDraft,
      },
      {
        on: () => pickAll()?.parentElement ?? undefined,
        title: 'Or write to everyone',
        say: 'Press the circle at the top to pick them all.',
        press: {
          on: pickAll,
          until: () => !!pickAll()?.querySelector<HTMLInputElement>('input:checked') && open('find-bar')(),
        },
      },
      {
        on: one('find-bar'),
        title: 'One email each',
        say: 'Press Email.',
        press: { on: one('find-email-picked'), until: () => !!sendAll() },
      },
      {
        on: one('send-many-row'),
        title: 'Written for each person',
        say: 'Each one fits who it goes to. You can change any of them, or take someone off, before it goes.',
      },
      {
        on: one('send-many-bar'),
        title: 'Send them together',
        say: 'Press Send all. This is practice, so nobody gets it.',
        press: { on: sendAll, until: open('send-many-done') },
      },
      {
        on: one('send-many-done'),
        after: true,
        title: 'All sent',
        say: 'They are in your pipeline now. When someone replies, the card moves by itself.',
      },
      {
        at: '/',
        on: one('composer'),
        after: true,
        title: 'One more thing',
        say: 'Type / to see the shortcuts. /email and /linkedin find new people and write to many at once.',
      },
    ],
  },
];
