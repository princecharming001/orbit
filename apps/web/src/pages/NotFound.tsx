import { useSession } from '../state/session';
import { NotFound } from '../ui';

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
