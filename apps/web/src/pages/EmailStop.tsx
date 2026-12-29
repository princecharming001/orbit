import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { stopEmails } from '../integrations/emailStop';
import { Spinner } from '../ui';

/**
 * Where Unsubscribe in an email lands (orbit-notify/friendsEmail.ts, letters/run.ts). Opening it is the whole thing: no
 * sign-in, no question, and it says so when it is done. The signed code leaves the address bar as it is read.
 */
export function EmailStopPage() {
  const [state, setState] = useState<'going' | 'friends' | 'emails' | 'failed'>('going');
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const token = new URLSearchParams(window.location.search).get('t') ?? '';
    window.history.replaceState(window.history.state, '', window.location.pathname);
    void stopEmails(token).then((what) => setState(what || 'failed'));
  }, []);
  return (
    <main className="min-h-full bg-canvas text-ink" data-testid="email-stop">
      <div className="mx-auto max-w-[560px] px-5 py-12">
        <Link to="/" className="inline-flex items-center gap-2 text-ink">
          <Logo size={20} />
          <span className="font-medium">Orbit</span>
        </Link>
        <div className="mt-8" aria-live="polite">
          {state === 'going' ? (
            <Spinner />
          ) : (
            <>
              <h1 className="text-[26px] font-semibold tracking-[-0.01em]">
                {state === 'failed' ? 'That didn’t work' : 'You’re unsubscribed'}
              </h1>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
                {state === 'friends' ? (
                  'Orbit won’t email you about inviting friends.'
                ) : state === 'emails' ? (
                  <>
                    Orbit won’t email you. To get some back, go to{' '}
                    <Link to="/settings/profile#emails" className="underline underline-offset-2">
                      Settings
                    </Link>
                    .
                  </>
                ) : (
                  <>
                    You can turn these emails off in{' '}
                    <Link to="/settings" className="underline underline-offset-2">
                      Settings
                    </Link>
                    .
                  </>
                )}
              </p>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
