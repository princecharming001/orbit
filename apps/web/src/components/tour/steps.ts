/**
 * The guided tour: what Orbi says at each stop and what it stands by. A stop with an `anchor` lights up the sidebar item
 * (or the phone's tab) marked `data-tour="<anchor>"`, or a part of the page by selector; one without it, or whose item
 * is not on screen (the phone's More sheet), is said from the middle of the page. Words are plain, short, and name what
 * the student can do, never how Orbit works inside. Kept apart from the component so the order and the copy can be
 * read, and tested, on their own.
 */

export interface TourStep {
  id: string;
  /** the page behind it for this stop: the tour opens it so what is described is on screen */
  route?: string;
  /** what to stand by: the `data-tour` value of a sidebar item (or phone tab), or a CSS selector (starts with "[")
   * for a part of the page itself, such as the Add a person button */
  anchor?: string;
  /** the first and the last stop, in the middle of the page with a title */
  kind?: 'welcome' | 'process';
  title?: string;
  say: string;
}

export interface TourOptions {
  /** an Orbit account: Friends needs one */
  account: boolean;
  /** the owner's switch for Roles is on for this student */
  roles: boolean;
  /** Orbi stays afterwards, asleep in its corner, and is how this student finds things */
  stays: boolean;
  /** how Search is typed on this machine ("Ctrl K"), for its stop */
  shortcut: string;
  /** the student's first name, for hello */
  name?: string;
}

/** The four things Orbit does for a student, in order: the last stop of the tour lays them out. */
export const PROCESS = [
  { title: 'Add people', body: 'Import your LinkedIn connections, or add someone you met.' },
  {
    title: 'Warm up',
    body: 'Orbit views their profile and likes a post, then sends a short request on the second day.',
  },
  { title: 'Review drafts', body: 'Every message waits in Drafts. Read it, change the words, send it.' },
  { title: 'Follow up', body: 'When they accept, your follow up goes. Replies and calls land in one place.' },
] as const;

export function tourSteps({ account, roles, stays, shortcut, name }: TourOptions): TourStep[] {
  const steps: (TourStep | false)[] = [
    {
      id: 'welcome',
      kind: 'welcome',
      route: '/',
      title: `Hi${name ? ` ${name}` : ''}, I'm Orbi`,
      say: 'I will show you where everything is. It takes about two minutes.',
    },
    {
      id: 'chat',
      route: '/',
      anchor: 'new-chat',
      say: 'This is the chat. Ask for people, a message, or anything you want set up.',
    },
    {
      id: 'chat-box',
      route: '/',
      anchor: '[data-testid="composer"]',
      say: 'Type it the way you would say it, like "who do I know at Stripe".',
    },
    {
      id: 'search',
      anchor: 'search-button',
      say: stays
        ? `This is where I nap. Click me or press ${shortcut}, and I will take you anywhere or do it for you.`
        : `Press ${shortcut} to jump to any person or page.`,
    },
    {
      id: 'people',
      route: '/people',
      anchor: '/people',
      say: 'Everyone you are talking to is here, and how far along you are with each.',
    },
    {
      id: 'people-add',
      route: '/people',
      anchor: '[data-testid="add-person"]',
      say: 'Met someone? Add them here with a name or a LinkedIn link.',
    },
    {
      id: 'people-filters',
      route: '/people',
      anchor: '[data-testid="people-filters"]',
      say: 'Use these to find who has gone quiet, or just the people you want.',
    },
    account && {
      id: 'friends',
      route: '/friends',
      anchor: '/friends',
      say: 'Invite a friend, and you each see who the other could introduce.',
    },
    {
      id: 'drafts',
      route: '/inbox',
      anchor: '/inbox',
      say: 'Messages wait here until you have read them. Nothing goes out without you.',
    },
    {
      id: 'drafts-card',
      route: '/inbox',
      anchor: '[data-testid="drafts-to-send"] > :first-child, [data-testid="drafts-row"]',
      say: 'Open one, change any words, then send it or dismiss it.',
    },
    {
      id: 'conversations',
      route: '/chats',
      anchor: '/chats',
      say: 'Your calls and coffee chats, with a short prep before and your notes after.',
    },
    {
      id: 'map',
      route: '/map',
      anchor: '/map',
      say: 'Pick a company here and see who can get you in.',
    },
    {
      id: 'map-stage',
      route: '/map',
      anchor: '[data-testid="orbit-stage"]',
      say: 'Click anyone to see how you know them and the best way to reach them.',
    },
    {
      id: 'map-try',
      route: '/map',
      anchor: '[data-testid="reach-search"]',
      say: 'Try the name of someone you know. You will see the warmest way to them.',
    },
    {
      id: 'discover',
      route: '/discover',
      anchor: '/discover',
      say: 'This one is for meeting new people, at the places you want to work.',
    },
    {
      id: 'discover-search',
      route: '/discover',
      anchor: '[data-testid="discover-search"]',
      say: 'Search a name, a company or a role, then add the ones worth writing to.',
    },
    roles && {
      id: 'roles',
      route: '/roles',
      anchor: '/roles',
      say: 'Jobs that fit you, next to the people who can help you get them.',
    },
    {
      id: 'settings',
      route: '/settings',
      anchor: '/settings',
      say: 'Connect LinkedIn and Gmail here. You can take this walk again from here too.',
    },
    {
      id: 'process',
      kind: 'process',
      route: '/people',
      title: 'And this is how it goes',
      say: 'Everyone you add takes the same four steps.',
    },
  ];
  return steps.filter((x) => !!x);
}
