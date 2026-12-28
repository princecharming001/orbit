import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { useAgeTerms } from '../components/onboarding/useAgeTerms';
import { db } from '../db/schema';
import { pairExtension } from '../engine/linkedinExtension';
import { NO_SERVER, startGoogleSignIn } from '../integrations/orbitApi';
import { connectExtension, EXTENSION_STORE_URL, useExtension } from '../lib/extension';
import { useAccount } from '../state/useAccount';
import { Button, Spinner } from '../ui';
import { ConnectFrame, ConnectSignIn, ConnectTitle, hereInOrbit, useInFront } from './Connect';

const WRONG = {
  bad_code: 'That took too long.',
  offline: 'Orbit could not be reached. Check your internet connection.',
  failed: 'That did not work.',
} as const;

/**
 * Orbit's Chrome extension signs in here (core extension/api.ts): it opens this page from LinkedIn, the student presses
 * Connect, and the extension gets a one-time code and takes them back. Always a press, on a page that is in front and
 * not inside another site's, so nothing can link an extension to an account without the student.
 */
export function ExtensionPage() {
  const { mode, signedIn, user } = useAccount();
  return (
    <ConnectFrame>
      {!mode ? (
        <ConnectTitle note={NO_SERVER}>This did not open</ConnectTitle>
      ) : !signedIn || !user ? (
        <ConnectSignIn title="Sign in to connect Orbit" />
      ) : (
        <Pair key={user.id} userId={user.id} name={user.fullName?.trim() || user.email} />
      )}
    </ConnectFrame>
  );
}

function Pair({ userId, name }: { userId: string; name: string }) {
  const ext = useExtension();
  const inFront = useInFront();
  // someone who came from LinkedIn before setting Orbit up has not agreed to the terms yet; setup asks nobody twice
  const terms = useAgeTerms(userId);
  const isNew = useLiveQuery(async () => !(await db.users.get(userId))?.onboardingCompletedAt, [userId]);
  const [busy, setBusy] = useState(false);
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<string>();

  if (ext.state === 'checking') return <Spinner />;
  if (ext.state === 'absent')
    return (
      <>
        <ConnectTitle note={EXTENSION_STORE_URL ? undefined : 'It is not in the Chrome Web Store yet.'}>
          The Orbit extension is not in this browser
        </ConnectTitle>
        <div className="mt-6 flex gap-2">
          {EXTENSION_STORE_URL && (
            <Button
              size="lg"
              variant="dark"
              onClick={() => window.open(EXTENSION_STORE_URL, '_blank', 'noopener')}
            >
              Get the extension
            </Button>
          )}
          <Button
            size="lg"
            loading={looking}
            onClick={async () => {
              setLooking(true);
              await ext.look();
              setLooking(false);
            }}
          >
            Try again
          </Button>
        </div>
      </>
    );
  if (ext.signedIn && ext.userId === userId)
    return <ConnectTitle note="You can go back to LinkedIn.">Orbit is connected to LinkedIn</ConnectTitle>;

  const connect = async () => {
    setBusy(true);
    setProblem(undefined);
    if (isNew) await terms.confirm();
    const code = await pairExtension();
    if (!code.ok) setProblem(code.reason === 'network' ? WRONG.offline : code.message);
    else {
      const r = await connectExtension(code.value.code);
      if (!r) setProblem('The extension did not answer.');
      else if (!r.ok) setProblem(WRONG[r.error] ?? WRONG.failed);
      // it says whose it is now; an answer that does not is asked for
      else if (r.userId !== userId) await ext.look();
    }
    setBusy(false);
  };
  return (
    <>
      <ConnectTitle>Connect Orbit to LinkedIn</ConnectTitle>
      <div
        className="mt-6 flex items-start justify-between gap-4 text-[14.5px]"
        data-testid="extension-account"
      >
        <p className="min-w-0 truncate font-medium">{name}</p>
        <button
          type="button"
          disabled={busy}
          onClick={() => startGoogleSignIn({ backTo: hereInOrbit() })}
          className="inline-flex min-h-8 shrink-0 items-start text-[13.5px] font-medium underline-offset-4 hover:underline"
        >
          Use another account
        </button>
      </div>
      {ext.signedIn && (
        <p className="mt-4 text-[14.5px] text-ink-2" data-testid="extension-other">
          The extension is signed in as someone else. Connecting switches it to you.
        </p>
      )}
      {problem && (
        <p className="mt-4 text-[14px] text-bad" role="alert">
          {problem}
        </p>
      )}
      {isNew && terms.box && <div className="mt-5">{terms.box}</div>}
      <Button
        size="lg"
        variant="dark"
        className="mt-6"
        loading={busy}
        disabled={!inFront || isNew === undefined || (isNew && !terms.ok)}
        onClick={() => void connect()}
      >
        {problem ? 'Try again' : 'Connect'}
      </Button>
    </>
  );
}
