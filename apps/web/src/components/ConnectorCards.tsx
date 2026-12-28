/**
 * Settings, Integrations rows: live LinkedIn (Unipile) and warm intros (Village). Both use the same engine functions the
 * chat does (engine/linkedinLive.ts, engine/warmIntros.ts); the sample student's run on the mock connector.
 */
import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { db } from '../db/schema';
import {
  checkLinkedInAccount,
  connectLinkedInLive,
  disconnectLinkedInLive,
  LINKEDIN_PARKED,
  LIVE_SOON,
  linkedInLiveStatus,
  refreshLinkedInFromServer,
  syncLinkedInLive,
} from '../engine/linkedinLive';
import { setWarmIntros, villageAvailable, villageOffered } from '../engine/warmIntros';
import { usesMockConnectors } from '../integrations/mockFlag';
import { subscribePrefs } from '../integrations/prefs';
import { checkVillage, subscribeVillageHealth, villageHealth, villageRefused } from '../integrations/village';
import { useMyExtension } from '../lib/extension';
import { useStatusMark } from '../state/account';
import { Button, Modal, relDate, Spinner, Switch, useToast } from '../ui';
import { ExtensionImportButton } from './ExtensionImport';
import { AppMark, IntegrationRow, RowStatus } from './IntegrationRow';
import { LinkedInImportButton } from './LinkedInImport';
import { hiddenNames, LINKEDIN_EXPORT_STEPS } from './onboarding/fileImportLine';
import {
  ConnectorRow,
  type ConnectorState,
  PanelBody,
  TextAction,
  useConnectorPanel,
  useConnectorReport,
} from './settings/Connector';

export function LinkedInLiveCard({ user, settings }: { user: User; settings?: ReactNode }) {
  const toast = useToast();
  const status = useLiveQuery(() => linkedInLiveStatus(user), [user.id]);
  // without live LinkedIn in this build, the connections come from LinkedIn's export file instead
  const csv = useLiveQuery(
    async () =>
      (await db.integrations.where('userId').equals(user.id).toArray()).find(
        (a) => a.provider === 'linkedin_csv',
      ) ?? null,
    [user.id],
  );
  const panel = useConnectorPanel('linkedin');
  const [busy, setBusy] = useState<string>();
  const [soon, setSoon] = useState(false);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const ext = useMyExtension();
  // the switch says what Unipile says: signed out by LinkedIn, or gone, is shown as such (the row updates itself)
  useEffect(() => {
    void checkLinkedInAccount(user).catch(() => undefined);
  }, [user.id]);
  // an account's LinkedIn lives on Orbit's server: its count and last sync are read when the card opens, then again
  // only when the sync status's LinkedIn mark moves (plan 35 B3), with no timer of its own
  const mark = useStatusMark('linkedin');
  const lastMark = useRef<{ user: string; mark: string | undefined }>(undefined);
  useEffect(() => {
    const prev = lastMark.current;
    lastMark.current = { user: user.id, mark };
    // the first status after opening (prev.mark undefined) or the same mark: what the card read is still current
    if (prev && prev.user === user.id && (prev.mark === undefined || prev.mark === mark)) return;
    void refreshLinkedInFromServer(user).catch(() => false);
  }, [user.id, mark]);
  const csvRows = csv ? Number((csv.syncState as { rows?: number }).rows ?? 0) : 0;
  // people the file brought that People leaves out, for want of a usable name
  const csvHidden = csv ? Number((csv.syncState as { hidden?: number }).hidden ?? 0) : 0;
  useConnectorReport(
    'linkedin',
    status && csv !== undefined
      ? status.available
        ? { name: 'LinkedIn', connected: status.connected, lastSyncedAt: status.lastSyncedAt }
        : { name: 'LinkedIn', connected: !!csv, lastSyncedAt: csv?.lastSyncedAt }
      : undefined,
  );
  if (!status) return null;
  const connect = async () => {
    setError(undefined);
    setBusy('Opening LinkedIn…');
    try {
      const r = await connectLinkedInLive(user, {
        onProgress: (n) => setBusy(`Reading your connections… ${n}`),
      });
      if (r.ok)
        toast.push({
          text: `LinkedIn connected: ${r.added} new, ${r.rows} in all.`,
          tone: 'good',
        });
      else {
        // what went wrong is said in the panel
        if (r.reason === 'unconfigured') setSoon(true);
        else setError(r.message);
        panel.show();
      }
    } finally {
      setBusy(undefined);
    }
  };
  const sync = async () => {
    setError(undefined);
    setBusy('Syncing…');
    try {
      const r = await syncLinkedInLive(user, {
        onProgress: (n) => setBusy(`Syncing… ${n}`),
      });
      if (r.ok)
        toast.push({
          text: `LinkedIn synced: ${r.added} new, ${r.updated} updated.`,
          tone: 'good',
        });
      else if (r.reason === 'unconfigured') setSoon(true);
      else setError(r.message);
    } finally {
      setBusy(undefined);
    }
  };
  // the dialog stays open with a spinner on its button until the server answers, then says how it went
  const disconnect = async () => {
    setBusy('disconnect');
    try {
      const r = await disconnectLinkedInLive(user);
      setConfirming(false);
      if (r.ok)
        toast.push({
          text: 'LinkedIn disconnected. Everyone already imported stays.',
        });
      else toast.push({ text: r.message || "LinkedIn couldn't be disconnected. Try again.", tone: 'bad' });
    } catch {
      toast.push({ text: "LinkedIn couldn't be disconnected. Try again.", tone: 'bad' });
    } finally {
      setBusy(undefined);
    }
  };
  const working = busy && busy !== 'disconnect' ? busy : undefined;
  const failed = error ?? (status.connected ? status.error : undefined);
  const state: ConnectorState | undefined = !status.available
    ? csv
      ? { tone: 'good', label: 'Imported' }
      : undefined
    : status.connected
      ? status.signedOut
        ? { tone: 'warn', label: 'Signed out' }
        : status.error
          ? { tone: 'warn', label: 'Sync failed' }
          : { tone: 'good', label: 'Connected' }
      : status.parked
        ? { tone: 'warn', label: 'Paused' }
        : undefined;
  let where: ReactNode;
  if (status.connected)
    where = status.signedOut ? (
      <RowStatus tone="bad" testId="settings-linkedin-live-status">
        Signed out by LinkedIn · last synced {status.lastSyncedAt ? relDate(status.lastSyncedAt) : 'never'}
      </RowStatus>
    ) : (
      <RowStatus tone={status.error ? 'bad' : 'good'} testId="settings-linkedin-live-status">
        <Check size={12} /> Connected
        {status.rows !== undefined ? ` · ${status.rows} connections` : ''} · last synced{' '}
        {status.lastSyncedAt ? relDate(status.lastSyncedAt) : 'never'}
        {status.error && ' · the last sync did not go through'}
      </RowStatus>
    );
  else if (working)
    where = (
      <RowStatus testId="settings-linkedin-live-status">
        <Spinner /> {working}
      </RowStatus>
    );
  else if (status.parked)
    where = (
      <RowStatus tone="muted" testId="settings-linkedin-live-status">
        {LINKEDIN_PARKED}
      </RowStatus>
    );
  else if (!status.available)
    where = (
      <RowStatus tone="muted" testId="settings-linkedin-live-unavailable">
        Live LinkedIn is not part of this version of Orbit yet. Upload your connections instead.
      </RowStatus>
    );
  return (
    <>
      <ConnectorRow
        testId="settings-linkedin-live"
        mark={
          <AppMark logo="linkedin.com" tone="linkedin">
            in
          </AppMark>
        }
        name="LinkedIn"
        line="Your connections, so Orbit knows who you know."
        panelLine="Orbit reads your first-degree connections and your LinkedIn messages, so it knows who you know and how well."
        panel={panel}
        state={state}
        busy={working}
        // without live LinkedIn the export file is the way in, and its upload is in the panel
        onConnect={!status.available ? panel.show : soon ? undefined : connect}
        unavailable={status.available && soon ? 'Not ready yet' : undefined}
      >
        <PanelBody
          status={where}
          actions={
            !status.available ? undefined : (
              <>
                {status.signedOut && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={connect}
                    disabled={!!busy}
                    data-testid="settings-linkedin-live-signin"
                  >
                    {working ? (
                      <>
                        <Spinner /> {working}
                      </>
                    ) : (
                      'Sign in again'
                    )}
                  </Button>
                )}
                {status.connected && !status.signedOut && (
                  <Button
                    size="sm"
                    onClick={sync}
                    disabled={!!busy}
                    data-testid="settings-linkedin-live-sync"
                  >
                    {working ? (
                      <>
                        <Spinner /> {working}
                      </>
                    ) : (
                      'Sync now'
                    )}
                  </Button>
                )}
                {status.parked && !status.connected && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={connect}
                    disabled={!!busy}
                    data-testid="settings-linkedin-live-reconnect"
                  >
                    Reconnect LinkedIn
                  </Button>
                )}
                {!status.connected && !status.parked && !soon && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={connect}
                    loading={!!working}
                    data-testid="settings-linkedin-live-panel-connect"
                  >
                    Connect LinkedIn
                  </Button>
                )}
                {!status.connected && ext.mine && <ExtensionImportButton size="sm" />}
              </>
            )
          }
          foot={
            status.connected ? (
              <TextAction
                tone="bad"
                onClick={() => setConfirming(true)}
                disabled={!!busy}
                testId="settings-linkedin-live-disconnect"
              >
                Disconnect
              </TextAction>
            ) : undefined
          }
        >
          {soon && (
            <p className="text-[12.5px] text-ink-2" role="status" data-testid="settings-linkedin-live-soon">
              {LIVE_SOON}
            </p>
          )}
          {failed && (
            <p className="text-[12.5px] text-bad" role="alert" data-testid="settings-linkedin-live-error">
              {failed}
            </p>
          )}
          {!status.available && (
            <div className="space-y-2" data-testid="settings-linkedin-export">
              {csv && (
                <RowStatus>
                  <Check size={12} /> {csvRows} connections
                  {csvHidden ? `, ${hiddenNames(csvHidden)}` : ''}
                  {csv.lastSyncedAt ? ` · imported ${relDate(csv.lastSyncedAt)}` : ''}
                </RowStatus>
              )}
              <LinkedInImportButton
                label="Upload your LinkedIn connections file"
                testId="settings-linkedin"
              />
              <ol
                className="list-decimal space-y-1 pl-5 text-[12.5px] leading-[1.5] text-ink-3"
                data-testid="settings-linkedin-steps"
              >
                {LINKEDIN_EXPORT_STEPS.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            </div>
          )}
          {settings}
        </PanelBody>
      </ConnectorRow>
      <Modal open={confirming} onClose={() => setConfirming(false)} title="Disconnect LinkedIn?" width={440}>
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="settings-linkedin-live-confirm">
          <p>
            Orbit stops syncing your LinkedIn connections and Unipile unlinks the account. Everyone already in
            Orbit stays, with their notes and chats.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={disconnect}
              loading={busy === 'disconnect'}
              data-testid="settings-linkedin-live-confirm-disconnect"
            >
              Disconnect
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/**
 * Warm intros from Village: what it does, and on or off. Turned on, Orbit asks its server whether Village is set up
 * there (a key and the account email), and says "Village isn't set up" rather than "On" when it is not.
 */
export function WarmIntrosCard({ user }: { user: User }) {
  const [, setTick] = useState(0);
  // the choice lives in this browser's prefs, which Dexie does not watch; Village's health is kept in memory
  useEffect(() => subscribePrefs(() => setTick((t) => t + 1)), []);
  useEffect(() => subscribeVillageHealth(() => setTick((t) => t + 1)), []);
  const offered = villageOffered(user);
  const on = villageAvailable(user);
  const mock = usesMockConnectors(user.id);
  useEffect(() => {
    if (on && !mock) void checkVillage();
  }, [on, mock]);
  const notSetUp = on && !mock && villageHealth() === 'unconfigured';
  const refused = on && !mock && villageRefused();
  return (
    <IntegrationRow
      testId="settings-warm-intros"
      mark={<AppMark logo="village.do">V</AppMark>}
      name="Warm-intro service"
      status={
        <RowStatus tone={on && !notSetUp && !refused ? 'good' : 'muted'} testId="settings-warm-intros-status">
          {notSetUp ? (
            'Not set up'
          ) : refused ? (
            'Key refused'
          ) : on ? (
            <>
              <Check size={12} /> On
            </>
          ) : (
            'Off'
          )}
        </RowStatus>
      }
      line={
        !offered
          ? 'Not available yet'
          : mock
            ? 'Sample intro paths in the demo'
            : notSetUp
              ? "Orbit's server has no key for it yet"
              : refused
                ? 'Orbit tries again tomorrow'
                : 'Intro paths. The service sees the names you look up'
      }
      actions={
        offered ? (
          <Switch
            checked={on}
            label="Warm-intro service"
            // the demo has sample paths and keeps them on
            disabled={usesMockConnectors(user.id)}
            title={
              usesMockConnectors(user.id)
                ? 'On for the demo'
                : on
                  ? 'Turn warm intros off'
                  : 'Turn warm intros on'
            }
            onChange={(next) => setWarmIntros(next)}
            data-testid="settings-warm-intros-toggle"
          />
        ) : undefined
      }
    />
  );
}
