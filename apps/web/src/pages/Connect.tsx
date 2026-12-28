import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { useBecomeMember } from '../components/useBecomeMember';
import {
  type ApiFailure,
  type ConnectRequest,
  type ConnectScope,
  callApi,
  startGoogleSignIn,
} from '../integrations/orbitApi';
import { useAccount } from '../state/useAccount';
import { Button, Spinner } from '../ui';

const MAY: Record<ConnectScope, string> = {
  read: 'See your people, messages, goals and free times',
  draft: 'Save drafts, people, notes and reminders',
  send: 'Get messages ready to send. Nothing goes out until you press Send',
};

/** The frame both of the assistant pages use. Never drawn inside another site's page, where a press could be tricked. */
export function ConnectFrame({ children }: { children: ReactNode }) {
  const framed = window.top !== window.self;
  return (
    <div className="min-h-full bg-page text-ink">
      <main className="mx-auto max-w-[520px] px-5 pb-16 pt-12" data-testid="connect">
        <Link to="/" className="inline-flex items-center gap-2 text-ink">
          <Logo size={22} />
          <span className="text-[16px] font-medium tracking-[-0.01em]">Orbit</span>
        </Link>
        <div className="mt-10">
          {framed ? (
            <a href={window.location.href} target="_blank" rel="noreferrer" className="underline">
              Open this page in Orbit
            </a>
          ) : (
            children
          )}
        </div>
      </main>
    </div>
  );
}

export function ConnectTitle({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <>
      <h1 className="text-balance text-[26px] font-medium leading-tight tracking-[-0.02em]">{children}</h1>
      {note && <p className="mt-2 text-[14.5px] text-ink-2">{note}</p>}
    </>
  );
}

/** This page's own address inside Orbit, to come back to. */
export function hereInOrbit(): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return window.location.pathname.slice(base.length) + window.location.search;
}

/** Signed out: Google, then back to this same page. */
export function ConnectSignIn({ title }: { title: string }) {
  return (
    <>
      <ConnectTitle>{title}</ConnectTitle>
      <Button
        size="lg"
        variant="dark"
        className="mt-6 w-full"
        onClick={() => startGoogleSignIn({ backTo: hereInOrbit() })}
      >
        Continue with Google
      </Button>
    </>
  );
}

/**
 * True once this page has been in front of the student for a moment. A page that opens this one under a double click
 * would otherwise have the second click land on Connect.
 */
export function useInFront(ms = 1000): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(t);
      const here = document.visibilityState === 'visible' && document.hasFocus();
      if (here) t = setTimeout(() => setReady(true), ms);
      else setReady(false);
    };
    look();
    window.addEventListener('focus', look);
    window.addEventListener('blur', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearTimeout(t);
      window.removeEventListener('focus', look);
      window.removeEventListener('blur', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [ms]);
  return ready;
}

/**
 * An assistant (Claude, ChatGPT, another app) asks to use this student's Orbit: who is asking, which account it would
 * get, what it may do, and one press. It needs a membership; someone without one becomes a member and comes back here. The connector started this (apps/mcp) and is told the answer through the browser that began it.
 */
export function ConnectPage() {
  const [params] = useSearchParams();
  const request = params.get('request') ?? '';
  const { user } = useAccount();
  const becomeMember = useBecomeMember();
  const [asked, setAsked] = useState<ConnectRequest>();
  const [failure, setFailure] = useState<ApiFailure>();
  const [busy, setBusy] = useState<'yes' | 'no'>();
  const inFront = useInFront();

  const ask = useCallback(() => callApi('/connect/request', { request }), [request]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again for each account signed in here
  useEffect(() => {
    let gone = false;
    setFailure(undefined);
    void ask().then((r) => {
      if (gone) return;
      if (r.ok) setAsked(r.value);
      else setFailure(r);
    });
    return () => {
      gone = true;
    };
  }, [ask, user?.id]);
  // paid in another tab: this one knows when the student is back
  const waiting = asked?.member === false;
  useEffect(() => {
    if (!waiting) return;
    const back = () => {
      if (document.visibilityState === 'visible') void ask().then((r) => r.ok && setAsked(r.value));
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [waiting, ask]);

  const answer = async (allow: boolean) => {
    setBusy(allow ? 'yes' : 'no');
    setFailure(undefined);
    const r = await callApi('/connect/decide', { request, allow, account: asked?.account });
    if (r.ok) return window.location.assign(r.value.url);
    // another account by now, or no longer a member: the page shows it as it is
    if (r.code === 'account_changed' || r.code === 'membership_required') {
      const now = await ask();
      if (now.ok) setAsked(now.value);
    }
    setBusy(undefined);
    setFailure(r);
  };

  if (failure?.reason === 'signed_out')
    return (
      <ConnectFrame>
        <ConnectSignIn title="Sign in to connect Orbit" />
      </ConnectFrame>
    );
  if (!asked)
    return (
      <ConnectFrame>
        {failure ? <ConnectTitle note={failure.message}>This did not open</ConnectTitle> : <Spinner />}
      </ConnectFrame>
    );
  return (
    <ConnectFrame>
      <ConnectTitle>Connect Orbit to {asked.app}</ConnectTitle>
      <div
        className="mt-6 flex items-start justify-between gap-4 text-[14.5px]"
        data-testid="connect-account"
      >
        <div className="min-w-0">
          <p className="truncate font-medium">{asked.email}</p>
          <p className="text-[13px] text-ink-3">{asked.member ? 'Orbit member' : 'Not a member yet'}</p>
        </div>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => startGoogleSignIn({ backTo: hereInOrbit() })}
          className="inline-flex min-h-8 shrink-0 items-start text-[13.5px] font-medium underline-offset-4 hover:underline"
        >
          Use another account
        </button>
      </div>
      {asked.host === 'other' && (
        <p className="mt-4 text-[14px] text-bad" role="alert" data-testid="connect-unknown">
          Orbit does not know this app. It says it is “{asked.app}” and runs at {asked.returnsTo}. Connect it
          only if you set it up yourself.
        </p>
      )}
      {asked.member ? (
        <>
          <ul className="mt-4 divide-y divide-line-2 text-[14.5px]" data-testid="connect-scopes">
            {asked.scopes.map((s) => (
              <li key={s} className="py-3">
                {MAY[s]}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[13px] text-ink-3">
            What {asked.app} reads here, email included, goes to {asked.app}. Disconnect any time in Settings.
          </p>
        </>
      ) : (
        <p className="mt-6 text-[14.5px] text-ink-2">
          Connecting apps is part of the Orbit membership. Join and you come straight back here.
        </p>
      )}
      {failure && (
        <p className="mt-4 text-[14px] text-bad" role="alert">
          {failure.message}
        </p>
      )}
      <div className="mt-6 flex gap-2">
        {asked.member ? (
          <Button
            size="lg"
            variant="dark"
            loading={busy === 'yes'}
            disabled={!!busy || !inFront}
            onClick={() => void answer(true)}
          >
            Connect
          </Button>
        ) : (
          <Button size="lg" variant="dark" disabled={!!busy} onClick={() => becomeMember(hereInOrbit())}>
            Become a member
          </Button>
        )}
        <Button size="lg" variant="ghost" disabled={!!busy} onClick={() => void answer(false)}>
          Cancel
        </Button>
      </div>
    </ConnectFrame>
  );
}
