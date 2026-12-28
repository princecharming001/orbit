/**
 * Settings, Integrations: Orbit's Chrome extension, under LinkedIn. Whether it is connected, how many connections it
 * brought and when, and Remove. Not drawn for someone who has never had it while there is nowhere to get it.
 */
import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Puzzle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  broughtByExtension,
  extensionAccount,
  extensionRows,
  removeExtension,
} from '../../engine/linkedinExtension';
import { refreshLinkedInFromServer } from '../../engine/linkedinLive';
import {
  canInstallExtension,
  EXTENSION_STORE_URL,
  extensionSignedOut,
  useMyExtension,
} from '../../lib/extension';
import { useAccount } from '../../state/useAccount';
import { Button, Modal, relDate, useToast } from '../../ui';
import { ExtensionImportButton } from '../ExtensionImport';
import { AppMark } from '../IntegrationRow';
import { ConnectorRow, PanelBody, TextAction, useConnectorPanel, useConnectorReport } from './Connector';

export function ExtensionRow({ user }: { user: User }) {
  const toast = useToast();
  const account = useAccount();
  const panel = useConnectorPanel('extension');
  const { mine, importing } = useMyExtension();
  const row = useLiveQuery(async () => (await extensionAccount(user.id)) ?? null, [user.id]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // an import that just ended here: read what it brought
  const was = useRef(importing);
  useEffect(() => {
    if (was.current && !importing) void refreshLinkedInFromServer(user).catch(() => false);
    was.current = importing;
  }, [importing, user]);
  const connected = mine || !!row;
  useConnectorReport(
    'extension',
    row === undefined ? undefined : { name: 'Orbit extension', connected, lastSyncedAt: row?.lastSyncedAt },
  );
  const offered = !!EXTENSION_STORE_URL && canInstallExtension();
  if (row === undefined || !account.signedIn || account.user?.id !== user.id || (!connected && !offered))
    return null;
  const count = row ? extensionRows(row) : 0;
  const brought = row && broughtByExtension(row);
  const line = brought
    ? [
        count ? `${count.toLocaleString('en-US')} ${count === 1 ? 'connection' : 'connections'}` : '',
        row.lastSyncedAt ? `updated ${relDate(row.lastSyncedAt)}` : '',
      ]
        .filter(Boolean)
        .join(', ')
    : connected
      ? 'No connections imported yet'
      : 'Your connections, and who can introduce you, on LinkedIn.';
  const remove = async () => {
    setBusy(true);
    const r = await removeExtension(user);
    setBusy(false);
    setConfirming(false);
    if (!r.ok) return toast.push({ text: r.message, tone: 'bad' });
    panel.hide();
    extensionSignedOut();
    const people = `${r.removed.toLocaleString('en-US')} ${r.removed === 1 ? 'connection' : 'connections'}`;
    toast.push({ text: r.removed ? `Extension removed, with ${people}.` : 'Extension removed.' });
  };
  return (
    <>
      <ConnectorRow
        testId="settings-extension"
        mark={
          <AppMark>
            <Puzzle size={16} aria-hidden />
          </AppMark>
        }
        name="Orbit extension"
        line={line}
        panel={panel}
        state={connected ? { tone: 'good', label: 'Connected' } : undefined}
        busy={importing ? 'Importing' : undefined}
        onConnect={() => window.open(EXTENSION_STORE_URL, '_blank', 'noopener')}
        connectLabel="Get it"
      >
        <PanelBody
          actions={
            mine ? <ExtensionImportButton size="sm" label={brought ? 'Update' : 'Import'} /> : undefined
          }
          foot={
            connected ? (
              <TextAction tone="bad" onClick={() => setConfirming(true)} testId="settings-extension-remove">
                Remove
              </TextAction>
            ) : undefined
          }
        />
      </ConnectorRow>
      <Modal open={confirming} onClose={() => setConfirming(false)} title="Remove the extension?" width={440}>
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="settings-extension-confirm">
          <p>
            This signs it out, and the connections only it brought in leave Orbit. Anyone Orbit also knows
            another way, or you have a note, message or meeting with, stays.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => void remove()}
              loading={busy}
              data-testid="settings-extension-confirm-remove"
            >
              Remove
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
