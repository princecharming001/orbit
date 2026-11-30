import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  CLEARED_MESSAGE,
  QUOTA_MESSAGE,
  storageProblem,
  subscribeStorageProblem,
  UPDATED_MESSAGE,
} from '../db/storageHealth';
import { Button, useToast } from '../ui';

/**
 * Says what the browser's storage did, when it did something the student has to know about (db/storageHealth.ts).
 * Out of space: one toast, once. The database changed under this tab from another one (a newer Orbit, a reset): this
 * tab can no longer read or write it, so the page is covered by one calm line and a Reload button.
 */
export function StorageNotice() {
  const problem = useSyncExternalStore(subscribeStorageProblem, storageProblem, () => undefined);
  const toast = useToast();
  const said = useRef(false);
  useEffect(() => {
    if (problem !== 'quota' || said.current) return;
    said.current = true;
    toast.push({
      text: QUOTA_MESSAGE,
      tone: 'bad',
      sticky: true,
      ttl: 30_000,
      action: { label: 'Reload', onClick: () => window.location.reload() },
    });
  }, [problem, toast]);
  if (problem !== 'updated' && problem !== 'cleared') return null;
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="Reload Orbit"
      className="fixed inset-0 z-[200] bg-page flex flex-col items-center justify-center gap-3 p-6 text-center"
      data-testid="storage-reload"
    >
      <p className="text-[14px] text-ink-2">{problem === 'updated' ? UPDATED_MESSAGE : CLEARED_MESSAGE}</p>
      <Button autoFocus onClick={() => window.location.reload()} data-testid="storage-reload-button">
        Reload
      </Button>
    </div>
  );
}
