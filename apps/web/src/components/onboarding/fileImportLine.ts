/**
 * What a LinkedIn file import did, in one sentence ("8 added, 1 skipped (no name)."). The number of people added is
 * the number of people the student will find in People, never the number of rows in the file.
 */
export function fileImportLine(r: { imported: number; updated: number; skipped: number }): string {
  const parts = [`${r.imported} added`];
  if (r.updated) parts.push(`${r.updated} already in Orbit`);
  if (r.skipped) parts.push(`${r.skipped} skipped (no name)`);
  return `${parts.join(', ')}.`;
}

/** The same count on the last screen of setup, where the file's own numbers are gone: "8 added, 1 skipped (no name)." */
export function readyImportLine(people: number, skipped = 0): string {
  return fileImportLine({ imported: people, updated: 0, skipped });
}

/**
 * The line shown while a file is being read: how far it got, and a reason to leave the tab alone. After the last
 * person is in, Orbit still works out how close everyone is, which takes a moment.
 */
export function importProgressLine(done: number, total: number, phase?: 'adding' | 'finishing'): string {
  if (phase === 'finishing' || done >= total) return 'Almost done. Keep this tab open.';
  return `Adding ${done} of ${total}. Keep this tab open.`;
}

/** The three steps that get the connections file out of LinkedIn: in setup and in Settings, Integrations alike. */
export const LINKEDIN_EXPORT_STEPS = [
  'On LinkedIn, open Settings, Data privacy, Get a copy of your data.',
  'Choose Connections and request the archive. It arrives by email, usually within ten minutes.',
  'Upload the ZIP as it is, or Connections.csv from inside it.',
] as const;
