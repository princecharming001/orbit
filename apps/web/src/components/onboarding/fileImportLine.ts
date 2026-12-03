const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a LinkedIn file import did, in one sentence ("1 person added, 3 rows skipped."). */
export function fileImportLine(r: { imported: number; updated: number; skipped: number }): string {
  const parts = [`${counted(r.imported, 'person', 'people')} added`];
  if (r.updated) parts.push(`${r.updated} updated`);
  if (r.skipped) parts.push(`${counted(r.skipped, 'row', 'rows')} skipped`);
  return `${parts.join(', ')}.`;
}
