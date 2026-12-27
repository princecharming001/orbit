/**
 * Connecting Gmail and Calendar through Composio, for a student the owner's switch shows it to (the feature
 * `google_via_composio`). The student leaves for Google's screen and comes back to the same page with `?connect=…`; the
 * server is then asked how it went (orbit-api routes/googleConnect.ts). Onboarding and Settings both use this hook.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { callApi, type SyncIntegration } from '../integrations/orbitApi';
import { primaryGoogleStatus, refreshSyncStatus, subscribeSyncStatus, syncStatusNow } from './serverSync';

type Service = 'google' | 'mail' | 'calendar';

/** Said before the student leaves: Google's screen names Composio, not Orbit. */
export const COMPOSIO_LINE = 'Google will show Composio, the service Orbit uses to connect your mail.';

const PROBLEMS: Record<string, string> = {
  denied: 'Google did not give access, so nothing was connected.',
  expired: 'That took too long. Try again.',
  missing_permission: 'Orbit needs both boxes for Gmail ticked, to read and to send. Try again.',
  failed: 'That did not go through. Try again.',
  waiting: 'Google has not confirmed it yet. Try again in a minute.',
};

/** What is still to connect. An account that gave its mail to Orbit's own app needs nothing. */
export function missingService(g: SyncIntegration | undefined): Service | undefined {
  const has = (end: string) => !!g?.scopes.some((s) => s.endsWith(end));
  if (!g || g.status !== 'active' || !has('gmail.readonly') || !has('gmail.send')) return 'mail';
  return g.via === 'composio' && !has('calendar.events') ? 'calendar' : undefined;
}

const ASK_EVERY_MS = 2000;
const ASKS = 8;
/** One question for each return, however often the page is drawn. */
const asked = new Map<string, Promise<string | undefined>>();

async function finish(state: string): Promise<string | undefined> {
  for (let i = 0; i < ASKS; i++) {
    if (i) await new Promise((r) => setTimeout(r, ASK_EVERY_MS));
    const r = await callApi('/google/connect/finish', { state });
    if (!r.ok) return r.message;
    if (r.value.status === 'waiting') continue;
    await refreshSyncStatus().catch(() => undefined);
    if (r.value.status === 'connected') return undefined;
    if (r.value.status === 'wrong_account')
      return r.value.email
        ? `Pick ${r.value.email}, the account you signed in to Orbit with.`
        : 'Pick the account you signed in to Orbit with.';
    return PROBLEMS[r.value.status] ?? PROBLEMS.failed;
  }
  return PROBLEMS.waiting;
}

export function useGoogleConnect(from: 'onboarding' | 'settings') {
  const [status, setStatus] = useState(() => syncStatusNow());
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const state = params.get('connect');
  useEffect(() => subscribeSyncStatus(setStatus), []);
  useEffect(() => {
    void refreshSyncStatus().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!state) return;
    setBusy(true);
    let run = asked.get(state);
    if (!run) {
      run = finish(state).catch(() => PROBLEMS.failed);
      asked.set(state, run);
    }
    void run.then((why) => {
      setProblem(why);
      setBusy(false);
    });
    // out of the address with what Composio adds to it, so a reload does not ask again
    const rest = new URLSearchParams(params);
    for (const k of ['connect', 'status', 'connected_account_id']) rest.delete(k);
    setParams(rest, { replace: true });
  }, [state]);
  const start = async () => {
    setBusy(true);
    setProblem(undefined);
    const r = await callApi('/google/connect/start', { from });
    if (r.ok) {
      window.location.assign(r.value.url);
      return;
    }
    setProblem(r.message);
    setBusy(false);
  };
  const account = primaryGoogleStatus(status);
  const next = missingService(account);
  return {
    /** the server has said where the account stands */
    known: !!status,
    account,
    next,
    /** working mail through Orbit's own app: it can be moved, and nothing asks the student to */
    mayMove: !!status && !next && account?.via !== 'composio',
    busy,
    problem,
    start,
  };
}
