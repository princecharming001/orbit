/**
 * CA-17: the table in a chat card has about 700px, so it drops the columns that say again what the name's second line
 * says (Profiles, Title, Company) and folds the checks into one small answer each. The full sheet in Discover keeps
 * every column. Match and the Connect or Save button are in both.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newCriterion, type ResultRow } from '../../engine/peopleSearch';
import { tieWords } from '../../engine/roles';
import { pathTieWords, ResultsTable } from './ResultsTable';

vi.mock('../CompanyLogo', () => ({ CompanyLogo: () => null }));

const works = newCriterion('Works at a venture capital firm', 'must');
const went = newCriterion('Went to Cornell', 'nice');

const rows: ResultRow[] = [
  {
    key: 'p:p1',
    personId: 'p1',
    name: 'Ana Own',
    title: 'Partner',
    company: 'Accel',
    companyId: 'o1',
    linkedinUrl: 'https://www.linkedin.com/in/ana',
    path: { kind: 'direct', label: 'You know them', level: 3 },
    match: 100,
    checks: [
      { id: works.id, answer: 'yes', evidence: 'Partner at Accel' },
      { id: went.id, answer: 'unknown' },
    ],
  },
  {
    key: 'r:r1',
    recommendationId: 'r1',
    name: 'Maya Chen',
    title: 'Principal',
    company: 'Seed Fund',
    path: undefined,
    match: 82,
    checks: [
      { id: works.id, answer: 'likely' },
      { id: went.id, answer: 'no' },
    ],
    emailStatus: 'not looked up',
  },
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function draw(compact: boolean, over: { rows?: ResultRow[]; criteria?: (typeof works)[] } = {}) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ResultsTable
          rows={over.rows ?? rows}
          criteria={over.criteria ?? [works, went]}
          picked={new Set()}
          onPick={() => {}}
          onPickAll={() => {}}
          added={{}}
          onAdd={() => {}}
          canConnect
          onFindEmail={() => {}}
          compact={compact}
        />
      </MemoryRouter>,
    );
  });
}

const $ = (sel: string, from: ParentNode = host) => from.querySelector<HTMLElement>(sel);
const $$ = (sel: string, from: ParentNode = host) => [...from.querySelectorAll<HTMLElement>(sel)];
const heads = () => $$('thead th').map((th) => th.textContent?.trim());

describe('the table in a chat card', () => {
  it('has the name, the path, the match, one column of checks and the button', async () => {
    await draw(true);
    expect(heads()).toEqual(['Name', 'Paths', 'Match', 'Checks', 'Connect or save']);
  });

  it('puts the job and company under the name, the company a link, the links beside the name', async () => {
    await draw(true);
    const first = $$('[data-testid="find-result"]')[0]!;
    expect($('[data-testid="find-name"]', first)?.getAttribute('href')).toBe('/people/p1');
    expect($('[data-testid="find-role"]', first)?.textContent).toBe('Partner at Accel');
    expect($('[data-testid="find-company"]', first)?.getAttribute('href')).toBe('/companies/o1');
    expect($('[data-testid="find-linkedin"]', first)?.getAttribute('href')).toBe(
      'https://www.linkedin.com/in/ana',
    );
    // someone new has no page yet: the company opens the map
    const second = $$('[data-testid="find-result"]')[1]!;
    expect($('[data-testid="find-company"]', second)?.getAttribute('href')).toBe(
      '/map?reach=1&company=Seed%20Fund',
    );
  });

  it('shows each check as a small answer that says which check it is on hover', async () => {
    await draw(true);
    const first = $$('[data-testid="find-result"]')[0]!;
    const thumbs = $$('[data-testid="find-thumb"]', first);
    expect(thumbs.map((t) => t.dataset.answer)).toEqual(['yes', 'unknown']);
    expect(thumbs[0]!.getAttribute('aria-label')).toBe(
      'Works at a venture capital firm: Yes: Partner at Accel',
    );
    expect(thumbs[1]!.getAttribute('aria-label')).toBe('Went to Cornell: Not known');
  });

  it('keeps the match and the button on every row', async () => {
    await draw(true);
    expect($$('[data-testid="find-match"]').map((m) => m.textContent)).toEqual(['100%', '82%']);
    // someone new has Save (no LinkedIn page to connect to)
    const second = $$('[data-testid="find-result"]')[1]!;
    expect($('[data-testid="find-add"]', second)?.textContent?.trim()).toBe('Save');
  });
});

describe('V-15: no column that says the same thing on every row', () => {
  const known = (key: string, name: string, level: number): ResultRow => ({
    key,
    personId: key,
    name,
    title: 'Analyst',
    company: 'Goldman Sachs',
    path: { kind: 'direct', label: 'You know them', level },
    match: 100,
    checks: [],
  });
  const people = [known('p:a', 'Ana Own', 3), known('p:b', 'Ben Own', 1)];

  it('a list of people you know, with nothing checked, has no Match column and says how well you know each', async () => {
    await draw(true, { rows: people, criteria: [] });
    expect(heads()).toEqual(['Name', 'Paths', 'Connect or save']);
    expect($$('[data-testid="find-match"]')).toHaveLength(0);
    expect($$('[data-testid="result-path"]').map((p) => p.textContent)).toEqual([
      'A strong tie',
      'A light tie',
    ]);
    expect(host.textContent).not.toContain('You know them');
  });

  it('keeps Match when something was checked, or when the matches differ', async () => {
    await draw(true, { rows: people, criteria: [works] });
    expect(heads()).toContain('Match');
    await draw(true, { rows: [people[0]!, { ...people[1]!, match: 70 }], criteria: [] });
    expect(heads()).toContain('Match');
  });

  it('a mix of people you know and new people keeps the path words that tell them apart', async () => {
    await draw(true, { rows: [people[0]!, rows[1]!], criteria: [] });
    expect(host.textContent).toContain('You know them');
  });

  it('the full sheet in Discover keeps Match whatever it says', async () => {
    await draw(false, { rows: people, criteria: [] });
    expect(heads()).toContain('Match');
  });
});

describe('the full sheet', () => {
  it('keeps every column and a column for each check', async () => {
    await draw(false);
    expect(heads()).toEqual([
      'Name',
      'Profiles',
      'Paths',
      'Title',
      'Company',
      'Match',
      'Works at a venture capital firm',
      'Went to CornellNice to have',
      'Connect or save',
    ]);
    expect($('[data-testid="find-role"]')).toBeNull();
    expect($$('[data-testid="find-check"]')).toHaveLength(4);
  });
});

describe('how close a path is, in the words the rest of Orbit uses', () => {
  it('says "Strong tie with you", not "A strong tie", and matches the Roles words at every level', async () => {
    await draw(true);
    const first = $$('[data-testid="find-result"]')[0]!;
    expect($('[data-testid="result-path"] [title]', first)?.getAttribute('title')).toBe(
      'Strong tie with you',
    );
    for (const level of [0, 1, 2, 3, 4]) {
      expect(pathTieWords(level), `level ${level}`).toBe(tieWords({ level }));
      expect(pathTieWords(level), `level ${level}`).not.toMatch(/^A |No tie yet/);
    }
    expect(pathTieWords(1)).toBe('Light tie');
    expect(pathTieWords(99)).toBe('Light tie');
  });
});
