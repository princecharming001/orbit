/**
 * Connecting Gmail and Calendar through Composio, for a student the owner's switch shows it to (the feature
 * `google_via_composio`). The student leaves for Google's screen and comes back to the same page with `?connect=…`; the
 * server is then asked how it went (orbit-api routes/googleConnect.ts). Onboarding and Settings both use this hook.
 */
import { type GoogleConnectFinishResponse, type SchoolGroupSlug, schoolGroup } from '@orbit/core';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { callApi, type SyncIntegration } from '../integrations/orbitApi';
import { primaryGoogleStatus, refreshSyncStatus, subscribeSyncStatus, syncStatusNow } from './serverSync';

type Service = 'google' | 'mail' | 'calendar';

/** Said before the student leaves: Google's screen names Composio, not Orbit. */
export const COMPOSIO_LINE = 'Google will show Composio, the service Orbit connects through.';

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

/** What the server found once the student was back, asked until it knows. A string: it could not be asked. */
async function answer(state: string): Promise<GoogleConnectFinishResponse | string> {
  for (let i = 0; i < ASKS; i++) {
    if (i) await new Promise((r) => setTimeout(r, ASK_EVERY_MS));
    const r = await callApi('/google/connect/finish', { state });
    if (!r.ok) return r.message;
    if (r.value.status !== 'waiting') return r.value;
  }
  return { status: 'waiting' };
}

async function finish(state: string): Promise<string | undefined> {
  const r = await answer(state);
  if (typeof r === 'string') return r;
  if (r.status === 'waiting') return PROBLEMS.waiting;
  await refreshSyncStatus().catch(() => undefined);
  if (r.status === 'connected') return undefined;
  if (r.status === 'wrong_account')
    return r.email
      ? `Pick ${r.email}, the account you signed in to Orbit with.`
      : 'Pick the account you signed in to Orbit with.';
  return PROBLEMS[r.status] ?? PROBLEMS.failed;
}

/** What Google's screen and Composio leave in the address on the way back. */
export const CONNECT_PARAMS = ['connect', 'status', 'connected_account_id'];

const SCHOOL_KEY = 'orbit:school-check';
const checks = new Map<string, Promise<{ group?: SchoolGroupSlug; problem?: string }>>();

/** The group whose school is being checked, from before the student left for Google. */
export function schoolBeingChecked(): SchoolGroupSlug | undefined {
  try {
    return schoolGroup(sessionStorage.getItem(SCHOOL_KEY))?.slug;
  } catch {
    return undefined;
  }
}

/**
 * Google's screen, to show an address at the group's school with any account there. Leaves the page; the reason in
 * plain words when it could not open.
 */
export async function startSchoolCheck(group: SchoolGroupSlug): Promise<string | undefined> {
  const r = await callApi('/google/connect/start', { group });
  if (!r.ok) return r.message;
  try {
    sessionStorage.setItem(SCHOOL_KEY, group);
  } catch {
    // private browsing: the server's answer names the group anyway
  }
  window.location.assign(r.value.url);
  return undefined;
}

/** How a school check went, once for each return. No `problem`: the student is in. */
export function finishSchoolCheck(state: string): Promise<{ group?: SchoolGroupSlug; problem?: string }> {
  const known = checks.get(state);
  if (known) return known;
  const from = schoolBeingChecked();
  const run = answer(state)
    .catch(() => PROBLEMS.failed!)
    .then((r) => {
      try {
        sessionStorage.removeItem(SCHOOL_KEY);
      } catch {
        // nothing was kept
      }
      if (typeof r === 'string') return { group: from, problem: r };
      const group = r.group ?? from;
      if (r.status === 'joined') return { group };
      const domain = schoolGroup(group)?.emailDomains[0] ?? 'school';
      if (r.status === 'wrong_school')
        return {
          group,
          problem: `${r.email ?? 'That account'} is not a ${domain} address. Pick your school one.`,
        };
      if (r.status === 'in_use')
        return { group, problem: 'That school address belongs to another Orbit account.' };
      if (r.status === 'denied') return { group, problem: 'Google did not confirm your school. Try again.' };
      return { group, problem: PROBLEMS[r.status] ?? PROBLEMS.failed };
    });
  checks.set(state, run);
  return run;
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
    for (const k of CONNECT_PARAMS) rest.delete(k);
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
