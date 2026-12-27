import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { refreshSyncStatus } from '../engine/serverSync';
import { callApi, type SyncIntegration } from '../integrations/orbitApi';
import { track } from '../lib/analytics';
import { Button, relDate, Spinner, useToast } from '../ui';
import { RowStatus } from './IntegrationRow';
import { TextAction } from './settings/Connector';

/** What Settings says when the student comes back from Google's window: `?google=<outcome>` on the Integrations page. */
export const GOOGLE_RETURN_TEXT: Record<string, { text: string; tone: 'good' | 'bad' }> = {
  added: { text: 'Google account added. Orbit is reading its mail now.', tone: 'good' },
  reconnected: { text: 'Google account signed in again.', tone: 'good' },
  in_use: { text: 'That Google account already belongs to another Orbit account.', tone: 'bad' },
  already_connected: { text: 'That Google account is already connected.', tone: 'bad' },
  too_many: { text: 'You can connect up to 5 Google accounts. Disconnect one to add another.', tone: 'bad' },
  denied: { text: 'Google did not give Orbit access, so nothing was added.', tone: 'bad' },
  unverified: {
    text: 'Google says that address is not verified yet. Verify it, then try again.',
    tone: 'bad',
  },
  failed: { text: 'That Google account could not be added. Try again.', tone: 'bad' },
};

const SIGNED_OUT = ['needs_reauth', 'revoked', 'error'];

/** One account's line: where it stands, in plain words. */
export function accountLine(a: SyncIntegration): { tone: 'good' | 'bad'; text: string } {
  const synced = a.lastSyncedAt ? ` · synced ${relDate(a.lastSyncedAt)}` : '';
  if (a.status === 'error') return { tone: 'bad', text: `The last sync did not go through${synced}` };
  if (SIGNED_OUT.includes(a.status)) return { tone: 'bad', text: `Signed out by Google${synced}` };
  return { tone: 'good', text: `Connected${synced}` };
}

/**
 * Back from Google's window: says how adding an account went, once, and drops `?google=` from the address. Called by the
 * Google row itself, so it runs whether or not its panel is open.
 */
export function useGoogleReturn(): void {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const back = params.get('google');
  useEffect(() => {
    if (!back) return;
    const say = GOOGLE_RETURN_TEXT[back] ?? GOOGLE_RETURN_TEXT.failed!;
    toast.push({ text: say.text, tone: say.tone, ttl: say.tone === 'bad' ? 8000 : undefined });
    if (back === 'added') track('google_account_added');
    void refreshSyncStatus().catch(() => undefined);
    params.delete('google');
    setParams(params, { replace: true });
  }, [back]);
}

/**
 * The Google accounts of an Orbit account, under Google's row in Settings, Integrations. With one account this is only
 * the way to add another; with several it lists them: the address, a quiet Primary on the one signed in with (the only
 * one Orbit sends from), and for each other one Sync now and Disconnect (Reconnect when Google signed it out). Adding
 * opens Google's account chooser in this window and comes back here with `?google=added`, or the reason it did not.
 * Only for an Orbit account; the browser's own Google connection (no server) has one account and no button.
 */
export function GoogleAccounts({
  rows,
  onSignInAgain,
}: {
  rows: SyncIntegration[];
  /** the primary account signed out: signing in with Google again (the sign-in itself, not an added account) */
  onSignInAgain: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const multi = rows.length > 1;

  const start = async (loginHint?: string) => {
    setBusy(loginHint ? `reconnect:${loginHint}` : 'add');
    try {
      const r = await callApi('/google/accounts/add/start', loginHint ? { loginHint } : {});
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'bad', ttl: 8000 });
        return;
      }
      window.location.assign(r.value.url);
    } finally {
      setBusy(undefined);
    }
  };

  const sync = async (a: SyncIntegration) => {
    if (!a.id) return;
    setBusy(`sync:${a.id}`);
    try {
      const r = await callApi('/google/sync', { mode: 'incremental', accountId: a.id });
      if (!r.ok) toast.push({ text: r.message, tone: 'bad', ttl: 8000 });
      else
        toast.push(
          r.value.queued
            ? { text: `Syncing ${a.email ?? 'that account'}.`, tone: 'good' }
            : { text: 'That account is already syncing.', tone: 'good' },
        );
      void refreshSyncStatus().catch(() => undefined);
    } finally {
      setBusy(undefined);
    }
  };

  const disconnect = async (a: SyncIntegration) => {
    if (!a.id) return;
    setBusy(`disconnect:${a.id}`);
    try {
      const r = await callApi('/google/accounts/disconnect', { id: a.id });
      if (!r.ok) toast.push({ text: r.message, tone: 'bad', ttl: 8000 });
      else
        toast.push({
          text: `${a.email ?? 'The account'} is disconnected. Imported mail stays.`,
          tone: 'good',
        });
      setConfirming(undefined);
      await refreshSyncStatus().catch(() => undefined);
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="space-y-4" data-testid="google-accounts">
      {multi && (
        <ul className="divide-y divide-line-2 border-y border-line-2" data-testid="google-account-list">
          {rows.map((a, i) => {
            const key = a.id ?? `row-${i}`;
            const line = accountLine(a);
            const primary = a.isPrimary === true || (i === 0 && !rows.some((x) => x.isPrimary));
            const signedOut = SIGNED_OUT.includes(a.status);
            return (
              <li key={key} className="py-3" data-testid={`google-account-${key}`}>
                <div className="flex flex-wrap items-center gap-x-2">
                  <span
                    className="text-[13.5px] font-medium text-ink"
                    data-testid={`google-account-${key}-email`}
                  >
                    {a.email ?? 'Google account'}
                  </span>
                  {primary && (
                    <span className="text-[12px] text-ink-3" data-testid={`google-account-${key}-primary`}>
                      Primary
                    </span>
                  )}
                </div>
                <div className="mt-0.5">
                  <RowStatus tone={line.tone} testId={`google-account-${key}-status`}>
                    {line.text}
                  </RowStatus>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                  {primary && signedOut && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={onSignInAgain}
                      data-testid="google-via-account-signin"
                    >
                      Sign in again
                    </Button>
                  )}
                  {!primary && signedOut && a.email && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => void start(a.email!)}
                      disabled={!!busy}
                      data-testid={`google-account-${key}-reconnect`}
                    >
                      Reconnect
                    </Button>
                  )}
                  {!signedOut && (
                    <TextAction
                      onClick={() => void sync(a)}
                      disabled={!!busy}
                      testId={`google-account-${key}-sync`}
                    >
                      {busy === `sync:${a.id}` ? 'Syncing…' : 'Sync now'}
                    </TextAction>
                  )}
                  {!primary &&
                    (confirming === a.id ? (
                      <span className="inline-flex flex-wrap items-center gap-x-3 text-[12.5px] text-ink-3">
                        Imported mail stays.
                        <TextAction
                          tone="bad"
                          onClick={() => void disconnect(a)}
                          disabled={!!busy}
                          testId={`google-account-${key}-disconnect-confirm`}
                        >
                          {busy === `disconnect:${a.id}` ? 'Disconnecting…' : 'Disconnect'}
                        </TextAction>
                        <TextAction tone="quiet" onClick={() => setConfirming(undefined)}>
                          Keep it
                        </TextAction>
                      </span>
                    ) : (
                      <TextAction
                        tone="bad"
                        onClick={() => setConfirming(a.id)}
                        disabled={!!busy}
                        testId={`google-account-${key}-disconnect`}
                      >
                        Disconnect
                      </TextAction>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void start()}
          disabled={!!busy}
          data-testid="google-add"
        >
          {busy === 'add' ? (
            <>
              <Spinner /> Opening Google…
            </>
          ) : (
            'Add another Google account'
          )}
        </Button>
        <p className="mt-1.5 text-[12.5px] text-ink-3">
          Mail, calendar and contacts from every account come in. Orbit sends from the account you signed in
          with.
        </p>
      </div>
    </div>
  );
}
