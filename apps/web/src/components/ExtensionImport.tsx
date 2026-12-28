import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { broughtByExtension, extensionAccount } from '../engine/linkedinExtension';
import { importWithExtension, useMyExtension } from '../lib/extension';
import { useAccount } from '../state/useAccount';
import { Button, Modal, useToast } from '../ui';

export const IMPORT_WITH_EXTENSION = 'Import with the Orbit extension';
/** It was here a moment ago and did not take the import. */
export const EXTENSION_SILENT =
  'The Orbit extension did not answer. Open it on LinkedIn and import from there.';

/**
 * Starting an import. The first time, `notice` says what is read, who can see it and that LinkedIn does not allow it,
 * as the extension's own sidebar does before a first run there; it starts only on the press after that.
 */
export function useExtensionImport(on: (started: boolean) => void) {
  const { user } = useAccount();
  const [asking, setAsking] = useState(false);
  const before = useLiveQuery(async () => {
    const row = user && (await extensionAccount(user.id));
    return !!row && broughtByExtension(row);
  }, [user?.id]);
  const start = async () => {
    setAsking(false);
    on(await importWithExtension());
  };
  const notice = (
    <Modal open={asking} onClose={() => setAsking(false)} title="Add your LinkedIn connections" width={440}>
      <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="extension-import-notice">
        <p>
          Orbit reads your own connections list from LinkedIn, slowly. Keep a LinkedIn tab open until it is
          done. Friends you add on Orbit can see who you know.
        </p>
        <p>LinkedIn's rules do not allow tools like this, and it can limit accounts that use them.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void start()} data-testid="extension-import-start">
            Add my connections
          </Button>
        </div>
      </div>
    </Modal>
  );
  return { press: () => (before ? void start() : setAsking(true)), notice };
}

/**
 * Bring the student's connections in through Orbit's Chrome extension, which opens LinkedIn and reads them there. Drawn
 * only where the extension is installed and signed in as this student.
 */
export function ExtensionImportButton({
  size = 'md',
  label = IMPORT_WITH_EXTENSION,
  testId = 'extension-import',
}: {
  size?: 'sm' | 'md';
  label?: string;
  testId?: string;
}) {
  const { mine, importing } = useMyExtension();
  const toast = useToast();
  const { press, notice } = useExtensionImport((started) => {
    if (!started) toast.push({ text: EXTENSION_SILENT, tone: 'bad' });
  });
  if (!mine) return null;
  return (
    <>
      <Button size={size} loading={importing} onClick={press} data-testid={testId}>
        {importing ? 'Importing from LinkedIn' : label}
      </Button>
      {notice}
    </>
  );
}
