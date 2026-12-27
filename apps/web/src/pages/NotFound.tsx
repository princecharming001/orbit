import { useEffect } from 'react';
import { useSession } from '../state/session';
import { NotFound, Spinner } from '../ui';

/**
 * An address Orbit has no page for. It says so, whoever is looking (a visitor or a signed-in student), and offers the
 * way back, instead of quietly showing some other page.
 */
export function NotFoundPage() {
  const { userId } = useSession();
  return (
    <main className="mx-auto max-w-[520px] px-4 pt-12" data-testid="not-found-page">
      <NotFound
        title="We can't find that page"
        body="The address may be mistyped, or the page may have moved."
        to="/"
        linkLabel={userId ? 'Back to Orbit' : 'Go to the start'}
      />
    </main>
  );
}

/**
 * The same answer for someone signed in, drawn inside the app's own shell: the sidebar and the way back stay where they
 * were (F-17), so a mistyped /company/zzz does not throw them out to a bare page.
 */
export function InShellNotFound() {
  return (
    <div className="px-4 md:px-6" data-testid="not-found-page">
      <NotFound
        title="We can't find that page"
        body="The address may be mistyped, or the page may have moved."
        to="/"
        linkLabel="Back to Orbit"
      />
    </div>
  );
}

/** The pages that are plain HTML next to the app (public/privacy, public/terms, public/about), by their names. */
export const STATIC_PAGES = ['privacy', 'terms', 'about', 'claude'] as const;
export type StaticPage = (typeof STATIC_PAGES)[number];

/** The address a static page is served at: a folder with an index.html in it, so the slash at the end is part of it. */
export function staticPagePath(page: StaticPage, base = import.meta.env.BASE_URL): string {
  return `${base.replace(/\/?$/, '/')}${page}/`;
}

/**
 * "/privacy" without the slash at the end. The host sends it to the folder, but the app's own dev and preview servers and
 * hosts that serve the app for every unknown address give the app here instead: this sends it to the page itself, so
 * either way of writing the address works.
 */
export function StaticPageRedirect({ page }: { page: StaticPage }) {
  // the address already ends in a slash and the app was still served: there is no such page here, and going to the
  // same address again would never end
  const lost = window.location.pathname.endsWith('/');
  useEffect(() => {
    if (!lost) window.location.replace(staticPagePath(page));
  }, [page, lost]);
  if (lost) return <NotFoundPage />;
  return (
    <div className="h-full flex items-center justify-center" data-testid="static-page-redirect">
      <Spinner />
    </div>
  );
}
