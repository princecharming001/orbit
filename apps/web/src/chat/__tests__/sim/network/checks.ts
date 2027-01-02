/** What must hold for every ask on any network, whatever the search learns to do next. */
import { expect } from 'vitest';
import type { AskRecord } from './runAsks';

/** Each broken rule in words (the ask's id and the counts, never a person), so one run shows all of them. */
export function broken(records: readonly AskRecord[], people: number): string[] {
  const out: string[] = [];
  for (const r of records) {
    const say = (what: string) => out.push(`${r.id}: ${what}`);
    const beyond = Object.values(r.beyond).reduce((n, x) => n + x, 0);
    if (r.kind === 'error') {
      say(`the tool refused (${r.error})`);
      continue;
    }
    const c = r.counts;
    if (!c) {
      say(`no search ran (${r.kind})`);
      continue;
    }
    // one person is an answer in a sentence, never a table of one row
    if (r.kind === 'people_table' && (r.listed || r.fallback.rows) + beyond === 1)
      say('a table of one person');
    const fits = c.strong + c.likely;
    if (!fits && !r.nextStep && !r.fallback.rows && !beyond) say('nobody found and no way on');
    const sum = c.strong + c.likely + c.uncheckedListed + c.uncheckedSilent + c.no;
    if (sum !== c.total) say(`the bands add to ${sum} of ${c.total} people`);
    if (c.total !== people) say(`${c.total} people searched, ${people} in the network`);
    // the card may also list near misses it could not check (an engineer with no city on file, asked for SF)
    if (r.listed + r.named > fits + c.uncheckedListed + beyond)
      say(`${r.listed + r.named} listed, ${fits} fit and ${c.uncheckedListed} could not be checked`);
    if (r.found > fits || r.found < 0) say(`${r.found} found of ${fits} who fit`);
    if (r.found && !r.listed && !r.named) say(`${r.found} found, nobody shown`);
  }
  return out;
}

export function expectSound(records: readonly AskRecord[], people: number): void {
  expect(broken(records, people)).toEqual([]);
}
