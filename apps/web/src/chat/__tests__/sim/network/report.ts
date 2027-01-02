/**
 * The measured asks as a file to compare later (JSON) and a table to read (plain text). Counts, ask ids and Orbit's
 * own words only, so a report of a real network names nobody.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AskRecord } from './runAsks';

export const ENOUGH = 5;

const beyondOf = (r: AskRecord) => Object.values(r.beyond).reduce((n, x) => n + x, 0);

export interface Totals {
  asks: number;
  /** asks with five or more of the student's own people who fit */
  enough: number;
  /** the same, counting people friends and groups know and people found outside */
  enoughWithBeyond: number;
}

export function totals(records: readonly AskRecord[]): Totals {
  return {
    asks: records.length,
    enough: records.filter((r) => r.found >= ENOUGH).length,
    enoughWithBeyond: records.filter((r) => r.found + beyondOf(r) >= ENOUGH).length,
  };
}

/** One line an ask, then how many asks end with enough people. */
export function table(title: string, records: readonly AskRecord[]): string {
  const head =
    'ask kind strong likely unread unch.list unch.silent listed named fallback next relaxed beyond read'.split(
      ' ',
    );
  const rows = records.map((r) => [
    `${r.plan ? '*' : ' '}${r.id}`,
    r.kind,
    r.counts?.strong ?? '-',
    r.counts?.likely ?? '-',
    r.unread || '-',
    r.counts?.uncheckedListed ?? '-',
    r.counts?.uncheckedSilent ?? '-',
    r.listed,
    r.named,
    r.fallback.shown ? r.fallback.rows : '-',
    r.nextStep ? r.nextTools.join('+') || 'yes' : '-',
    r.relaxed ?? '-',
    beyondOf(r) || '-',
    r.reads.people || '-',
  ]);
  const cells = [head, ...rows].map((r) => r.map(String));
  const width = head.map((_, i) => Math.max(...cells.map((r) => r[i]!.length)));
  const lines = cells.map((r) =>
    r
      .map((c, i) => (i < 2 || i === 10 || i === 11 ? c.padEnd(width[i]!) : c.padStart(width[i]!)))
      .join('  ')
      .trimEnd(),
  );
  const t = totals(records);
  const plan = totals(records.filter((r) => r.plan));
  return [
    title,
    '(* one of the thirteen asks in the plan; likely includes unread, which the totals leave out)',
    ...lines,
    `The thirteen: ${plan.enough} of ${plan.asks} with ${ENOUGH} or more; ${plan.enoughWithBeyond} of ${plan.asks} counting friends and outside groups`,
    `Counting friends and outside groups: ${t.enoughWithBeyond} of ${t.asks}`,
    `${t.enough} of ${t.asks} asks end with five or more people`,
    '',
  ].join('\n');
}

/** Writes `<name>.json` and `<name>.txt` into `dir`; nothing when no folder is given. */
export function writeReport(
  dir: string | undefined,
  name: string,
  about: Record<string, unknown>,
  records: readonly AskRecord[],
): void {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(
    join(dir, `${name}.json`),
    `${JSON.stringify({ name, at, ...about, totals: totals(records), records }, null, 2)}\n`,
  );
  writeFileSync(join(dir, `${name}.txt`), table(`${name}, measured ${at}`, records));
}
