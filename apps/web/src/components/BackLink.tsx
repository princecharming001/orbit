import { ArrowLeft } from 'lucide-react';
import { createContext, useContext, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** True inside the chat's side panel, which has its own way back: no back link there. */
export const InPanel = createContext(false);

/** A page the student was on, and where it sits in this tab's history (the router numbers its entries). */
interface Place {
  href: string;
  idx?: number;
}

/** The last page the student was on that is not a person's page, with its query (the map's search and route). */
let lastPlace: Place | undefined;
/** The one before it, for a page that reads its way back after the shell has already counted it. */
let priorPlace: Place | undefined;
/** The last page that is not Settings: where "Back" on Settings returns to. */
let lastOutsideSettings: Place | undefined;
/** The page on screen, and the page before it (any page, a person's included): where a company's page goes back to. */
let current: Place | undefined;
let previous: Place | undefined;

const isPersonPage = (path: string) => /^\/people\/[^/?]+/.test(path);
const isSettings = (path: string) => /^\/settings(\/|$)/.test(path);

/** Where the entry on screen sits in the tab's history, when the router has numbered it. */
function historyIdx(): number | undefined {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : undefined;
}

/** Kept by the app shell as the student moves around, so a person's page knows the way back. */
export function useTrackPlace(): void {
  const { pathname, search } = useLocation();
  useEffect(() => {
    const place = { href: `${pathname}${search}`, idx: historyIdx() };
    if (!isPersonPage(pathname)) {
      if (lastPlace?.href.split('?')[0] !== pathname) priorPlace = lastPlace;
      lastPlace = place;
    }
    if (!isSettings(pathname)) lastOutsideSettings = place;
    // a filter or a tab on the same page is still that page
    if (current?.href.split('?')[0] !== pathname) previous = current;
    current = place;
  }, [pathname, search]);
}

export function setLastPlaceForTests(place: string | undefined): void {
  lastPlace = place ? { href: place } : undefined;
  lastOutsideSettings = lastPlace;
  current = lastPlace;
  previous = undefined;
  priorPlace = undefined;
}

/** "Back to map", "Back to People"…: the page a path belongs to, said the way the nav says it. */
export function backLabel(path: string): string {
  const p = path.split('?')[0] ?? '';
  if (isPersonPage(p)) return 'Back to their page';
  if (p.startsWith('/map')) return 'Back to map';
  if (p.startsWith('/people')) return 'Back to People';
  if (p.startsWith('/discover')) return 'Back to Discover';
  if (p.startsWith('/roles')) return 'Back to Roles';
  if (p.startsWith('/inbox')) return 'Back to Drafts';
  if (p.startsWith('/chats')) return 'Back to Conversations';
  if (p.startsWith('/friends')) return 'Back to Friends';
  if (p.startsWith('/send')) return 'Back to Send to many';
  if (p.startsWith('/companies')) return 'Back to the company';
  if (p.startsWith('/settings')) return 'Back to Settings';
  if (p.startsWith('/notes')) return 'Back to your note';
  if (p === '/' || p === '') return 'Back to the chat';
  return 'Back';
}

/**
 * Go back to a place: the browser's own Back when that place is still behind this page in history (so it opens as
 * it was left, scrolled where it was, and the Back button afterwards keeps going back), a fresh visit otherwise.
 */
function useGoBackTo(): (place: Place) => void {
  const nav = useNavigate();
  return (place) => {
    const here = historyIdx();
    if (here !== undefined && place.idx !== undefined && place.idx < here) nav(place.idx - here);
    else nav(place.href);
  };
}

function BackButton({ place, testId }: { place: Place; testId: string }) {
  const go = useGoBackTo();
  return (
    <button
      type="button"
      onClick={() => go(place)}
      className="inline-flex items-center gap-1.5 -ml-1 mb-3 px-1 h-8 rounded-md text-[13px] text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      data-testid={testId}
    >
      <ArrowLeft size={14} aria-hidden />
      {backLabel(place.href)}
    </button>
  );
}

/**
 * A back link at the top of a person's page, to the page it was opened from, as it was left (the map with its
 * search and route, a list where it was scrolled). Read once when the page opens, so switching tabs on it does not
 * change where it goes. Nothing on a page opened straight from a link.
 */
export function BackLink() {
  const inPanel = useContext(InPanel);
  const [from] = useState(() => lastPlace);
  if (!from || inPanel) return null;
  return <BackButton place={from} testId="back-link" />;
}

/** The same link for Settings: back to the page the student was on before they opened it, whichever section they read. */
export function SettingsBackLink() {
  const inPanel = useContext(InPanel);
  const [from] = useState(() => lastOutsideSettings);
  if (!from || inPanel) return null;
  return <BackButton place={from} testId="settings-back-link" />;
}

/** The same link for a company's page: back to the page it was opened from, a person's page included. */
export function CompanyBackLink() {
  const inPanel = useContext(InPanel);
  const { pathname } = useLocation();
  // read before the shell has counted this page, the page on record is the one before it
  const [from] = useState(() => (current?.href.split('?')[0] === pathname ? previous : current));
  if (!from || inPanel || from.href.split('?')[0] === pathname) return null;
  return <BackButton place={from} testId="company-back-link" />;
}

/** Where the student was before this page (not a person's page), for a page's own "Back to …" button. */
export function usePlaceBefore(): { label: string; go: () => void } | undefined {
  const go = useGoBackTo();
  const { pathname } = useLocation();
  const [from] = useState(() => (lastPlace?.href.split('?')[0] === pathname ? priorPlace : lastPlace));
  if (!from || from.href.split('?')[0] === pathname) return undefined;
  return { label: backLabel(from.href), go: () => go(from) };
}
