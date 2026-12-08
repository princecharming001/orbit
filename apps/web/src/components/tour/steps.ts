/**
 * The guided tour: what each stop says and where it points. A stop with an `anchor` lights up the sidebar item (or the
 * phone's tab) marked `data-tour="<anchor>"`; one without it, or whose item is not on screen (the phone's More sheet),
 * is a card in the middle of the page. Words are plain, short, and name what the student can do, never how Orbit works
 * inside. Kept apart from the component so the order and the copy can be read, and tested, on their own.
 */

export type TourIcon =
  | 'sparkles'
  | 'chat'
  | 'search'
  | 'people'
  | 'friends'
  | 'drafts'
  | 'conversations'
  | 'map'
  | 'discover'
  | 'roles'
  | 'settings';

export interface TourStep {
  id: string;
  /** the page behind the card for this stop: the tour opens it so what is described is on screen */
  route?: string;
  /** the `data-tour` value of the item to light up */
  anchor?: string;
  /** a card in the middle of the page, with the larger layout (the welcome and the last stop) */
  kind?: 'welcome' | 'process';
  icon: TourIcon;
  /** the small label on the card, usually the tab's name */
  eyebrow: string;
  title: string;
  body: string;
}

export interface TourOptions {
  /** an Orbit account: Friends needs one */
  account: boolean;
  /** the owner's switch for Roles is on for this student */
  roles: boolean;
  /** how Search is typed on this machine ("Ctrl K"), for its stop */
  shortcut: string;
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

export function tourSteps({ account, roles, shortcut }: TourOptions): TourStep[] {
  return [
    {
      id: 'welcome',
      kind: 'welcome',
      route: '/',
      icon: 'sparkles',
      eyebrow: 'Welcome',
      title: 'Welcome to Orbit',
      body: 'A one minute look around. Orbit finds the people worth talking to, drafts the messages, and keeps every conversation in one place.',
    },
    {
      id: 'chat',
      route: '/',
      anchor: 'new-chat',
      icon: 'chat',
      eyebrow: 'Orbit',
      title: 'Ask for what you need',
      body: 'Type it the way you would say it: "who do I know at Stripe" or "write to Priya". Orbit finds people, writes messages and sets things up.',
    },
    {
      id: 'search',
      anchor: 'search-button',
      icon: 'search',
      eyebrow: 'Search',
      title: 'Jump anywhere',
      body: `Press ${shortcut} to find a person, a page or an action. It is the fastest way around.`,
    },
    {
      id: 'people',
      route: '/people',
      anchor: '/people',
      icon: 'people',
      eyebrow: 'People',
      title: 'Everyone in one place',
      body: 'A board of who you are talking to and how far along each conversation is. Add people from LinkedIn, a file, or one at a time.',
    },
    ...(account
      ? [
          {
            id: 'friends',
            route: '/friends',
            anchor: '/friends',
            icon: 'friends',
            eyebrow: 'Friends',
            title: 'Borrow a friend’s network',
            body: 'Invite a friend and see who each of you can introduce. A warm introduction beats a cold message.',
          } satisfies TourStep,
        ]
      : []),
    {
      id: 'drafts',
      route: '/inbox',
      anchor: '/inbox',
      icon: 'drafts',
      eyebrow: 'Drafts',
      title: 'Read it, then send it',
      body: 'Messages Orbit writes wait here. Change any words you like. Sent shows who has answered.',
    },
    {
      id: 'conversations',
      route: '/chats',
      anchor: '/chats',
      icon: 'conversations',
      eyebrow: 'Conversations',
      title: 'Calls and coffee chats',
      body: 'Your upcoming calls, with a short prep before and a place for notes after.',
    },
    {
      id: 'map',
      route: '/map',
      anchor: '/map',
      icon: 'map',
      eyebrow: 'Map',
      title: 'Find the best way in',
      body: 'Pick a company and see who you know there, or who can introduce you.',
    },
    {
      id: 'discover',
      route: '/discover',
      anchor: '/discover',
      icon: 'discover',
      eyebrow: 'Discover',
      title: 'Meet new people',
      body: 'Search for people at the companies and in the roles you want, then add the ones worth writing to.',
    },
    ...(roles
      ? [
          {
            id: 'roles',
            route: '/roles',
            anchor: '/roles',
            icon: 'roles',
            eyebrow: 'Roles',
            title: 'Open roles, with a way in',
            body: 'Jobs that fit you, next to the people who can help you get them.',
          } satisfies TourStep,
        ]
      : []),
    {
      id: 'settings',
      route: '/settings',
      anchor: '/settings',
      icon: 'settings',
      eyebrow: 'Settings',
      title: 'Connect your accounts',
      body: 'Connect LinkedIn and Gmail here, set how much Orbit sends, and replay this tour any time.',
    },
    {
      id: 'process',
      kind: 'process',
      route: '/people',
      icon: 'sparkles',
      eyebrow: 'How it works',
      title: 'From stranger to conversation',
      body: 'This is the path every person takes through Orbit.',
    },
  ];
}

// ---- where the card goes ------------------------------------------------------------------------------------------

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export type Side = 'right' | 'left' | 'bottom' | 'top';

export interface Placement {
  left: number;
  top: number;
  side: Side;
  /** how far along the card's edge the pointer sits, in px from the card's own left or top */
  nub: number;
}

const GAP = 14;
const EDGE = 12;

/**
 * Beside the lit item, on the side that has room (the side asked for first), kept inside the window. The pointer
 * follows the item's centre, so it still points at it when the card has been pushed along by the edge.
 */
export function placeCard(
  anchor: Box,
  card: { width: number; height: number },
  view: { width: number; height: number },
  prefer: Side = 'right',
): Placement {
  const room: Record<Side, number> = {
    right: view.width - (anchor.left + anchor.width) - GAP - EDGE,
    left: anchor.left - GAP - EDGE,
    bottom: view.height - (anchor.top + anchor.height) - GAP - EDGE,
    top: anchor.top - GAP - EDGE,
  };
  const need = (s: Side) => (s === 'left' || s === 'right' ? card.width : card.height);
  const order: Side[] = [
    prefer,
    ...(['right', 'bottom', 'top', 'left'] as Side[]).filter((s) => s !== prefer),
  ];
  const side = order.find((s) => room[s] >= need(s)) ?? order.reduce((a, b) => (room[a] >= room[b] ? a : b));
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  const cx = anchor.left + anchor.width / 2;
  const cy = anchor.top + anchor.height / 2;
  if (side === 'right' || side === 'left') {
    const top = clamp(cy - card.height / 2, EDGE, view.height - card.height - EDGE);
    const left = side === 'right' ? anchor.left + anchor.width + GAP : anchor.left - GAP - card.width;
    return { left: clamp(left, EDGE, view.width - card.width - EDGE), top, side, nub: cy - top };
  }
  const left = clamp(cx - card.width / 2, EDGE, view.width - card.width - EDGE);
  const top = side === 'bottom' ? anchor.top + anchor.height + GAP : anchor.top - GAP - card.height;
  return { left, top: clamp(top, EDGE, view.height - card.height - EDGE), side, nub: cx - left };
}
