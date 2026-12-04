/**
 * The tab's title, kept to the page: "People, Orbit", "Goals, Settings, Orbit", "Maya Chen, Orbit". History, tabs and
 * a screen reader can then tell the pages apart (every page used to be "Orbit"). The landing page keeps plain "Orbit".
 */
import { useEffect, useSyncExternalStore } from 'react';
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

/** The name a page gives itself once it knows it: a person's or a company's, instead of "Person" or "Company". */
let pageName: string | undefined;
const nameListeners = new Set<() => void>();
const setPageName = (name: string | undefined) => {
  if (pageName === name) return;
  pageName = name;
  for (const l of nameListeners) l();
};
const subscribeName = (l: () => void) => {
  nameListeners.add(l);
  return () => void nameListeners.delete(l);
};

/** A page that is about one named thing says the name, so the tab reads "Hannah Brooks, Orbit" (audit V-17). */
export function usePageName(name: string | undefined): void {
  const clean = name?.replace(/\s+/g, ' ').trim() || undefined;
  useEffect(() => {
    setPageName(clean);
    return () => setPageName(undefined);
  }, [clean]);
}

/** The title of the page at `pathname`; `signedIn` tells the landing page from the chat at "/". */
export function routeTitle(pathname: string, signedIn: boolean, name?: string): string {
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
  // a profile or company is titled with the name on it, so two tabs can be told apart (no dash or exclamation mark in a title)
  for (const [pattern, title] of PAGES)
    if (pattern.test(path))
      return named(
        name && (title === 'Person' || title === 'Company')
          ? name
              .replace(/[\u2013\u2014!]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
          : title,
      );
  return named('Page not found');
}

/** Sets the document title as the student moves between pages. Draws nothing. */
export function RouteTitle() {
  const { pathname } = useLocation();
  const { userId } = useSession();
  const signedIn = !!userId;
  const name = useSyncExternalStore(subscribeName, () => pageName);
  useEffect(() => {
    document.title = routeTitle(pathname, signedIn, name);
  }, [pathname, signedIn, name]);
  return null;
}
