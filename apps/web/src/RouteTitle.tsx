/**
 * The tab's title is always "Orbit", on every page, so a pinned or open tab reads the same however far in you are.
 * (It used to follow the page: "People, Orbit", "Writing style, Settings, Orbit".)
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { pageChanged } from './lib/pageChange';

export const SITE_TITLE = 'Orbit';

/** Sets the document title to "Orbit" and puts it back if anything else changes it. Draws nothing. */
export function RouteTitle() {
  const { pathname } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: run again on each page, in case a page or an embed changed the title
  useEffect(() => {
    document.title = SITE_TITLE;
    pageChanged(pathname);
  }, [pathname]);
  return null;
}
