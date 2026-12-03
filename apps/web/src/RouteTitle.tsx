/**
 * The tab's title, kept to the page: "People, Orbit", "Goals, Settings, Orbit", "Maya Chen, Orbit". History, tabs and
 * a screen reader can then tell the pages apart (every page used to be "Orbit"). The landing page keeps plain "Orbit".
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { db } from './db/schema';
import { isAccountMode } from './integrations/orbitApi';
import { STEP_TITLES, stepFromAddress } from './pages/onboardingSteps';
import { useSession } from './state/session';

export const SITE_TITLE = 'Orbit';

/** Pages that only pass the student on: they keep the title they have until the page they lead to is shown. */
const PASS_THROUGH = new Set(['/today', '/pipeline', '/drafts', '/privacy', '/terms', '/about']);

const PAGES: [RegExp, string][] = [
  [/^\/people\/[^/]+$/, 'Person'],
  [/^\/people$/, 'People'],
  [/^\/companies\/[^/]+$/, 'Company'],
  [/^\/map$/, 'Map'],
  [/^\/discover$/, 'Discover'],
  [/^\/roles$/, 'Roles'],
  [/^\/friends(\/join\/[^/]+)?$/, 'Friends'],
  // the nav calls this page Drafts
  [/^\/inbox$/, 'Drafts'],
  // the nav calls this page Conversations (the address is still /chats)
  [/^\/chats$/, 'Conversations'],
  [/^\/notes\/new$/, 'Add note'],
  [/^\/send$/, 'Send to many'],
  [/^\/login$/, 'Log in'],
  [/^\/remove-me$/, 'Remove me'],
  [/^\/auth\/(done|app)$/, 'Signing in'],
];

/** What each Settings address is called in the page's own menu. */
function settingsSection(section: string | undefined): string | undefined {
  switch (section ?? 'profile') {
    case 'profile':
      return 'Profile';
    case 'goals':
      return 'Goals';
    case 'limits':
      return 'Sending limits';
    case 'integrations':
      return 'Integrations';
    case 'style':
      return 'Writing style';
    case 'privacy':
      return isAccountMode() ? 'Account' : 'Data & privacy';
    case 'costs':
      return 'Costs';
    default:
      // an old address: the page sends it on to the section that holds it, and the title follows
      return undefined;
  }
}

/** The title of the page at `pathname`; `signedIn` tells the landing page from Home at "/". `person`: who a profile is. */
export function routeTitle(pathname: string, signedIn: boolean, person?: string): string {
  const path = pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const named = (...parts: string[]) => [...parts, SITE_TITLE].join(', ');
  if (path === '/') return signedIn ? named('Home') : SITE_TITLE;
  if (path === '/welcome' || PASS_THROUGH.has(path)) return SITE_TITLE;
  const settings = path.match(/^\/settings(?:\/([^/]+))?$/);
  if (settings) {
    const section = settingsSection(settings[1]);
    return section ? named(section, 'Settings') : named('Settings');
  }
  const step = path.match(/^\/onboarding\/([^/]+)$/);
  if (step) {
    const title = STEP_TITLES[stepFromAddress(step[1])];
    return title ? named(title, 'Set up') : named('Set up');
  }
  // a profile is titled with the name on it, so two profile tabs can be told apart
  if (person && /^\/people\/[^/]+$/.test(path)) return named(person.replace(/[\u2013\u2014!]/g, ' ').trim());
  for (const [pattern, title] of PAGES) if (pattern.test(path)) return named(title);
  return named('Page not found');
}

/** Sets the document title as the student moves between pages. Draws nothing. */
export function RouteTitle() {
  const { pathname } = useLocation();
  const { userId } = useSession();
  const signedIn = !!userId;
  const personId = /^\/people\/([^/]+)\/?$/i.exec(pathname)?.[1];
  const person = useLiveQuery(async () => {
    if (!personId) return undefined;
    return (await db.people.get(personId))?.displayName;
  }, [personId]);
  useEffect(() => {
    document.title = routeTitle(pathname, signedIn, person);
  }, [pathname, signedIn, person]);
  return null;
}
