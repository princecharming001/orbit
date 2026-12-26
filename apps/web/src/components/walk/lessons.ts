/**
 * What the walkthrough teaches: six short parts, played on Orbit's own pages with a made-up student's people. Each one
 * is something the student does (a question, a route, a message), and what the page answered is then explained. Every
 * place is found on the page when it is needed; nothing here knows where anything is.
 */
import { visible } from '../mascot/find';

export interface WalkStep {
  /** where this step starts from; none when it goes on from what the last press opened */
  at?: string;
  /** what is lit */
  on: () => HTMLElement | undefined;
  title: string;
  /** a function when the words depend on how the page is laid out (read once what is lit is there) */
  say: string | (() => string);
  /** typed for the student once the field is there */
  type?: { into: string; text: string };
  /** the one control this step asks for: the step ends by itself when `until` is true */
  press?: { on: () => HTMLElement | undefined; until: () => boolean };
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
const inside = (box: () => HTMLElement | undefined, sel: string) => () =>
  [...(box()?.querySelectorAll<HTMLElement>(sel) ?? [])].find(visible);
const open = (name: string) => () => !!one(name)();
const asked = (key: string) => new URLSearchParams(window.location.search).get(key);

/** a written message with its buttons, wherever it opened */
const draft = () => {
  const sheet = one('draft-sheet')();
  let box = sheet;
  while (box?.parentElement && !box.querySelector(id('draft-send')) && box.parentElement !== document.body)
    box = box.parentElement;
  return box?.querySelector(id('draft-send')) ? box : sheet;
};
const STRIPE = '/map?reach=1&company=Stripe';
const omar = saying('[data-testid^="chat-card-"]:not([data-testid="chat-card-move"])', 'Omar Haddad');
// a narrow window shows the calls first and one call after a press
const ethan = saying(id('chats-row'), 'Ethan Park');
const lena = saying(id('chats-row'), 'Lena Novak');

export const LESSONS: Lesson[] = [
  {
    id: 'ask',
    name: 'Ask Orbit',
    gain: 'Find who you know anywhere',
    steps: [
      {
        at: '/',
        on: one('composer'),
        type: {
          into: `${id('composer')} textarea, ${id('composer')} [contenteditable]`,
          text: 'Who do I know at Stripe?',
        },
        title: 'Ask in your own words',
        say: 'I typed one for you. Press the arrow and Orbit looks through everyone you know.',
        press: {
          on: () =>
            all(`${id('composer')} button`).find((b) => /send/i.test(b.getAttribute('aria-label') ?? '')),
          until: open('result-company'),
        },
      },
      {
        on: one('result-company'),
        title: 'Closest first',
        say: 'You know 11 people there. The ones you know best come first, so Maya is on top.',
      },
      {
        on: one('next-step'),
        title: 'Then a next step',
        say: 'Answers end with something Orbit can do for you. Press Write to Maya.',
        press: {
          // the next step is itself the button, or holds it
          on: () => {
            const n = one('next-step')();
            return n?.matches('button, a') ? n : (n?.querySelector<HTMLElement>('button, a') ?? undefined);
          },
          // in a chat the draft opens in the side panel
          until: () => open('result-draft')() || open('draft-sheet')(),
        },
      },
      {
        on: () => one('panel')() ?? one('result-draft')() ?? draft(),
        title: 'Written for you',
        say: 'Orbit wrote to Maya from what you two talked about. Sending comes later, in Send a message.',
      },
    ],
  },
  {
    id: 'way',
    name: 'Find a way in',
    gain: 'See who can get you there',
    steps: [
      {
        at: '/map',
        on: one('orbit-stage'),
        title: 'Everyone you know',
        say: 'You are in the middle. The closer a face is, the better you know them.',
      },
      {
        at: '/map?reach=1',
        on: one('reach-search'),
        type: { into: `${id('reach-search')} input`, text: 'Stripe' },
        title: 'Pick where you want to go',
        say: 'Say you want to work at Stripe. Press Stripe.',
        press: { on: one('map-suggestion'), until: () => asked('company') === 'Stripe' && open('way-in')() },
      },
      {
        at: STRIPE,
        on: one('way-in'),
        title: 'Your best way in',
        say: 'It is Maya, and the lines under the name say why.',
      },
      {
        at: STRIPE,
        on: saying(`${id('route-chain')}, ${id('best-ways-list')} > *`, 'Felix'),
        title: 'Or through someone',
        say: 'You know Ines, Ines knows Yuki, Yuki knows Felix. So you know who to ask for an introduction.',
      },
    ],
  },
  {
    id: 'write',
    name: 'Send a message',
    gain: 'Write to someone in a minute',
    steps: [
      {
        at: STRIPE,
        on: one('way-in-action'),
        title: 'Start with one press',
        say: 'Press Write to Maya.',
        press: { on: one('way-in-action'), until: open('draft-sheet') },
      },
      {
        on: draft,
        title: 'It remembers for you',
        say: 'It already has the call you had, the work you talked about and the referral you were offered. You can change any word before you send.',
      },
      {
        on: one('draft-send'),
        title: 'You send it',
        say: 'Press Send to Maya. This is practice, so nobody gets it.',
        press: { on: one('draft-send'), until: () => !!saying(`${id('toasts')} > *`, 'Sent to')() },
      },
      {
        on: saying(`${id('toasts')} > *`, 'Sent to'),
        title: 'And you can take it back',
        say: 'For ten seconds you can still undo it. Orbit writes the drafts, you decide what goes out.',
      },
    ],
  },
  {
    id: 'keep',
    name: 'Keep it moving',
    gain: 'Never lose track of a reply',
    steps: [
      {
        at: '/people',
        on: one('pipeline-board'),
        title: 'Everyone you are talking to',
        say: 'Each person sits in a stage, from To contact to Completed. Cards move along as replies come in.',
      },
      {
        at: '/people',
        on: saying('[data-testid^="chat-card-"]', 'Daniel Okafor'),
        title: 'It notices silence',
        say: 'Daniel has not answered, so the card says quiet. You never have to count the days.',
      },
      {
        at: '/people',
        on: omar,
        title: 'Omar wrote back',
        say: 'Omar offered a time to talk. Press Confirm time.',
        press: { on: inside(omar, id('chat-next')), until: open('draft-sheet') },
      },
      {
        on: draft,
        title: 'Your yes is ready',
        say: 'The day and the time are already in it. Press Send to Omar.',
        press: { on: one('draft-send'), until: () => !!saying(`${id('toasts')} > *`, 'Sent to')() },
      },
      {
        on: saying(`${id('toasts')} > *`, 'Sent to'),
        title: 'Booked',
        say: 'Omar gets your yes. Like every message, it waits a few seconds so you can still undo it.',
      },
    ],
  },
  {
    id: 'call',
    name: 'Before and after a call',
    gain: 'Walk in ready, follow up well',
    steps: [
      {
        at: '/chats',
        on: () => one('chats-detail')() ?? ethan(),
        title: 'A call is coming up',
        // a wide window has his call open already; a narrow one shows the calls first
        say: () =>
          one('chats-prep')() ? 'Ethan is next. Press Prep.' : 'Ethan is next. Press Ethan Park, then Prep.',
        press: { on: () => one('chats-prep')() ?? inside(ethan, 'button, a')(), until: open('prep-deck') },
      },
      {
        on: one('prep-deck'),
        title: 'Two minutes and you are ready',
        say: 'Who you are meeting, what you share, what to ask. One thing per card. Press Next.',
        press: { on: one('prep-next'), until: () => !!asked('step') && asked('step') !== 'call' },
      },
      {
        at: '/chats',
        on: lena,
        title: 'Then the call happens',
        say: 'You talked to Lena earlier today. Press Lena Novak.',
        press: { on: inside(lena, 'button, a'), until: open('chats-thank-you') },
      },
      {
        on: one('chats-lines'),
        title: 'What you learned is kept',
        say: 'Lena offered to pass your name to a recruiter. Orbit wrote that down.',
      },
      {
        on: one('chats-thank-you'),
        title: 'Say thank you today',
        say: 'It is already written. Press Thank-you to read it.',
        press: { on: one('chats-thank-you'), until: open('draft-sheet') },
      },
      {
        on: draft,
        title: 'It sounds like you listened',
        say: 'It brings up what Lena told you and what you promised to send.',
      },
    ],
  },
  {
    id: 'new',
    name: 'Meet someone new',
    gain: 'Reach people you do not know yet',
    steps: [
      {
        at: '/discover',
        on: one('suggest-card'),
        title: 'Someone worth meeting',
        say: 'Ravi went to your school and works with Ines, who you know. Orbit always says why.',
      },
      {
        at: '/discover',
        on: one('suggest-action'),
        title: 'Say hello',
        say: 'Press Write first message.',
        press: { on: one('suggest-action'), until: open('draft-sheet') },
      },
      {
        on: draft,
        title: 'Short, with one clear ask',
        say: 'What you share, why them, and twenty minutes of their time. That is a message people answer.',
      },
    ],
  },
];
