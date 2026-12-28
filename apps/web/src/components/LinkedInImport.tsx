import { Upload } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { connectionsText, importLinkedInExport } from '../engine/linkedin';
import { useMyExtension } from '../lib/extension';
import { useSession } from '../state/session';
import { cx, Spinner, useToast } from '../ui';
import { ExtensionImportButton } from './ExtensionImport';
import { fileImportLine, importProgressLine, NO_EMPLOYERS_LINE } from './onboarding/fileImportLine';

const VARIANTS = {
  primary: 'bg-accent text-white hover:bg-accent-2',
  secondary: 'bg-canvas text-ink border border-line hover:bg-canvas-2',
  ghost: 'bg-transparent text-ink-2 hover:bg-canvas-2 hover:text-ink',
} as const;

/**
 * Upload LinkedIn's Connections.csv right where the student is (an empty Today, People or Discover, or Settings):
 * the button opens the file picker itself, the file input is reachable with the keyboard, and when the import is
 * done the toast says who is worth meeting and links to them.
 */
export function LinkedInImportButton({
  label = 'Import LinkedIn connections',
  variant = 'secondary',
  testId = 'linkedin-import',
  className,
}: {
  label?: string;
  variant?: keyof typeof VARIANTS;
  testId?: string;
  className?: string;
}) {
  const { user } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState<string>();
  // with Orbit's extension here, it is offered first and the file stays the other way
  const ext = useMyExtension();
  if (!user) return null;
  const onFile = async (f: File) => {
    setBusy('Importing…');
    try {
      const r = await importLinkedInExport(user, await connectionsText(f), (d, t, phase) =>
        setBusy(importProgressLine(d, t, phase)),
      );
      const added = fileImportLine(r);
      if (r.imported + r.updated === 0)
        toast.push({
          text: 'Orbit found nobody in that file. Upload Connections.csv from the LinkedIn export.',
          tone: 'bad',
          ttl: 8000,
        });
      else
        toast.push({
          text: r.recommended
            ? `${added} ${r.recommended} worth a coffee chat are on Discover.`
            : r.noEmployers
              ? `${added} ${NO_EMPLOYERS_LINE}`
              : `${added} Add your target companies in Settings so Orbit can say who to meet first.`,
          tone: 'good',
          ttl: 9000,
          sticky: true,
          action: r.recommended
            ? { label: 'See who to meet', onClick: () => nav('/discover') }
            : r.noEmployers
              ? { label: 'Connect LinkedIn', onClick: () => nav('/settings/integrations') }
              : { label: 'Set goals', onClick: () => nav('/settings/goals') },
        });
    } catch (e) {
      toast.push({ text: String((e as Error).message ?? e), tone: 'bad', ttl: 9000 });
    } finally {
      setBusy(undefined);
    }
  };
  const file = (
    <label
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-full font-medium h-9 px-4 text-[14px] cursor-pointer whitespace-nowrap focus-within:ring-2 focus-within:ring-accent/40',
        VARIANTS[variant],
        busy && 'opacity-60 pointer-events-none',
        className,
      )}
    >
      <input
        type="file"
        accept=".csv,.zip"
        className="sr-only"
        data-testid={testId}
        disabled={!!busy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void onFile(f);
        }}
      />
      {busy ? <Spinner /> : <Upload size={14} />} {busy ?? (ext.mine ? 'Upload a file' : label)}
    </label>
  );
  if (!ext.mine) return file;
  return (
    <>
      <ExtensionImportButton testId={`${testId}-extension`} />
      {file}
    </>
  );
}
