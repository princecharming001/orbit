/**
 * What a LinkedIn file import did, in one sentence ("8 added, 1 skipped (no name)."). The number of people added is
 * the number of people the student will find in People, never the number of rows in the file.
 * Some rows are people Orbit keeps but does not show (a name that is a handle, an initial or has digits in it): they
 * are counted in "added", so the line says how many are hidden and why, and the numbers add up ("499 added, 99 hidden
 * because they have no usable name" is 400 people in People).
 */
export function fileImportLine(r: {
  imported: number;
  updated: number;
  skipped: number;
  hidden?: number;
}): string {
  const parts = [`${r.imported} added`];
  if (r.updated) parts.push(`${r.updated} already in Orbit`);
  if (r.skipped) parts.push(`${r.skipped} skipped (no name)`);
  if (r.hidden) parts.push(hiddenNames(r.hidden));
  return `${parts.join(', ')}.`;
}

/** "99 hidden because they have no usable name": the people a file brought that People leaves out. */
export function hiddenNames(n: number): string {
  return `${n} hidden because ${n === 1 ? 'it has' : 'they have'} no usable name`;
}

/** The same count on the last screen of setup, where the file's own numbers are gone: "8 added, 1 skipped (no name)." */
export function readyImportLine(people: number, skipped = 0, hidden = 0): string {
  return fileImportLine({ imported: people, updated: 0, skipped, hidden });
}

/**
 * The line shown while a file is being read: how far it got, and a reason to leave the tab alone. After the last
 * person is in, Orbit still works out how close everyone is, which takes a moment.
 */
export function importProgressLine(done: number, total: number, phase?: 'adding' | 'finishing'): string {
  if (phase === 'finishing' || done >= total) return 'Almost done. Keep this tab open.';
  return `Adding ${done} of ${total}. Keep this tab open.`;
}

/**
 * What to say after a file that named nobody's employer. Since 20 December 2026 LinkedIn's export carries only each
 * connection's name, profile link and the date: Orbit has the people, but cannot tell who works at a target company
 * from the file, and adding target companies would not change that.
 */
export const NO_EMPLOYERS_LINE =
  "LinkedIn's file no longer says where people work. Connect LinkedIn so Orbit can say who to meet first.";

/** The three steps that get the connections file out of LinkedIn: in setup and in Settings, Integrations alike. */
export const LINKEDIN_EXPORT_STEPS = [
  'On LinkedIn, open Settings, Data privacy, Download your data.',
  'Choose Connections and request the archive. It arrives by email, usually within ten minutes.',
  'Upload the ZIP as it is, or Connections.csv from inside it.',
] as const;
