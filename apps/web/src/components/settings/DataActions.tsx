/**
 * Settings, Data & privacy, for a profile that lives in this browser: one line for each thing it can do, and a
 * confirmation in the page's own dialog (never the browser's) that names what will be lost. "Reset to demo" is only
 * here inside the demo, where it starts the made-up student again; for a real student it would replace their own
 * people with a made-up one, so it is not offered.
 */
import { type ReactNode, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePeople } from '../../db/rows';
import { db } from '../../db/schema';
import { deleteAllData, exportAllData, exportFilename } from '../../engine/account';
import { loadDemo } from '../../engine/demo';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { useSession } from '../../state/session';
import { Button, Modal, useToast, useWorking } from '../../ui';
import { TextAction } from './Connector';
import { SettingsCard, SettingsRow } from './kit';

/** What deleting would remove, in words: "214 people, and every chat, note, draft and setting" */
export function lossLine(people: number): string {
  const who = people > 0 ? `${people} ${people === 1 ? 'person' : 'people'}, and ` : '';
  return `${who}every chat, note, draft and setting.`;
}

export function DataActions({
  policy,
  showEmail,
  signedOut,
}: {
  policy: ReactNode;
  showEmail?: boolean;
  /** an Orbit account whose session is over: this browser holds a copy, and the account keeps its own */
  signedOut?: boolean;
}) {
  const { user, signOut } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const working = useWorking();
  const [asking, setAsking] = useState<'delete' | 'demo'>();
  const everyone = usePeople(user?.id);
  const people = everyone?.list.filter((p) => p.isHuman && !p.hiddenAt).length ?? 0;
  if (!user) return null;
  const isDemo = user.id === DEMO_USER_ID;
  const downloadAll = async () => {
    const out = await exportAllData();
    const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFilename();
      a.click();
    } finally {
      // the click has started the download; release the blob on the next tick
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
    toast.push({ text: 'Export downloaded.', tone: 'good' });
  };
  const close = () => setAsking(undefined);
  const del = () => {
    close();
    void working.run('delete', 'Deleting your data…', async () => {
      await deleteAllData();
      await signOut();
      nav('/');
    });
  };
  const resetDemo = () => {
    close();
    void working.run('demo', 'Loading the demo…', async () => {
      await loadDemo({ reset: true });
      location.assign(`${import.meta.env.BASE_URL}today`);
    });
  };
  return (
    <>
      <SettingsCard>
        {showEmail && (
          <SettingsRow
            label={<span data-testid="settings-account-email">{user.email}</span>}
            control={
              signedOut ? (
                <TextAction onClick={() => nav('/login')} testId="settings-log-in">
                  Log in
                </TextAction>
              ) : (
                <span className="text-[13px] text-ink-3">Kept in this browser</span>
              )
            }
          />
        )}
        <SettingsRow
          label={
            <TextAction
              onClick={() => void working.run('export', 'Gathering your data…', downloadAll)}
              disabled={!!working.busy}
              testId="settings-export"
            >
              {working.isBusy('export') ? 'Gathering your data…' : 'Download my data'}
            </TextAction>
          }
          description={
            isDemo
              ? 'One file with the demo people, chats, notes and drafts.'
              : 'One file with your people, chats, notes and drafts. It has no passwords.'
          }
        />
        {isDemo && (
          <SettingsRow
            label={
              <TextAction
                tone="quiet"
                disabled={!!working.busy}
                onClick={() => setAsking('demo')}
                testId="settings-reset-demo"
              >
                {working.isBusy('demo') ? 'Loading demo…' : 'Reset to demo'}
              </TextAction>
            }
            description="Start the made-up student again. Changes you made to the demo are lost."
          />
        )}
        <div id="danger-zone">
          <SettingsRow
            label={
              <TextAction
                tone="bad"
                disabled={!!working.busy}
                onClick={() => setAsking('delete')}
                testId="settings-delete-data"
              >
                {working.isBusy('delete') ? 'Deleting…' : 'Delete all data'}
              </TextAction>
            }
            description={
              signedOut
                ? 'Clears this browser only. Your account stays.'
                : 'Clears everything Orbit keeps in this browser. It is kept nowhere else.'
            }
          />
        </div>
      </SettingsCard>
      {policy}
      <Modal
        open={asking === 'delete'}
        onClose={close}
        title="Delete everything in this browser?"
        width={440}
      >
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="settings-delete-data-dialog">
          <p>
            {signedOut
              ? 'This clears Orbit from this browser. Your account stays, and what it holds comes back when you log in.'
              : `This removes ${lossLine(isDemo ? 0 : people)} Orbit has no other copy, so it cannot be undone. Download your data first if you want to keep it.`}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="danger" onClick={del} data-testid="settings-delete-data-confirm">
              Delete everything
            </Button>
          </div>
        </div>
      </Modal>
      <Modal open={asking === 'demo'} onClose={close} title="Start the demo over?" width={440}>
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="settings-reset-demo-dialog">
          <p>The demo goes back to how it started. Anything you changed in it is lost.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" onClick={resetDemo} data-testid="settings-reset-demo-confirm">
              Start over
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
