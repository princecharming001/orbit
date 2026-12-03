/**
 * The tab's title, kept to the page: "People, Orbit", "Goals, Settings, Orbit". History, tabs and a screen reader can
 * then tell the pages apart (every page used to be "Orbit"). The landing page keeps plain "Orbit".
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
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
  [/^\/chats$/, 'Chats'],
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

/** The title of the page at `pathname`; `signedIn` tells the landing page from the chat at "/". */
export function routeTitle(pathname: string, signedIn: boolean): string {
  const path = pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const named = (...parts: string[]) => [...parts, SITE_TITLE].join(', ');
  if (path === '/') return signedIn ? named('Chat') : SITE_TITLE;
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
  for (const [pattern, title] of PAGES) if (pattern.test(path)) return named(title);
  return named('Page not found');
}

/** Sets the document title as the student moves between pages. Draws nothing. */
export function RouteTitle() {
  const { pathname } = useLocation();
  const { userId } = useSession();
  const signedIn = !!userId;
  useEffect(() => {
    document.title = routeTitle(pathname, signedIn);
  }, [pathname, signedIn]);
  return null;
}
