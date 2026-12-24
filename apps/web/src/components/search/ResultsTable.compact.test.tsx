/**
 * The people a search found, drawn twice. In a chat card (CompactResults): a quiet list on a fixed grid, the way in
 * as a mark and a word or two, closeness as bars, the match on the photo, one button. In Discover (ResultsTable):
 * the full sheet with every column. On a narrow card the way in moves under the name.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newCriterion, type ResultRow } from '../../engine/peopleSearch';
import { tieWords } from '../../engine/roles';
import { CompactResults } from './CompactResults';
import { pathTieWords, ResultsTable } from './ResultsTable';
import { shortWay } from './wayWords';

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
  vi.restoreAllMocks();
});

/** The room the card gives the table (the test page has no layout, so every box is 0 wide until told). */
const roomIs = (px: number) => vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(px);

async function draw(
  compact: boolean,
  over: { rows?: ResultRow[]; criteria?: (typeof works)[]; canConnect?: boolean } = {},
) {
  const props = {
    rows: over.rows ?? rows,
    criteria: over.criteria ?? [works, went],
    picked: new Set<string>(),
    onPick: () => {},
    onPickAll: () => {},
    added: {},
    onAdd: () => {},
    canConnect: over.canConnect ?? true,
    onEmail: () => {},
  };
  await act(async () => {
    root.render(
      <MemoryRouter>{compact ? <CompactResults {...props} /> : <ResultsTable {...props} />}</MemoryRouter>,
    );
  });
}

const $ = (sel: string, from: ParentNode = host) => from.querySelector<HTMLElement>(sel);
const $$ = (sel: string, from: ParentNode = host) => [...from.querySelectorAll<HTMLElement>(sel)];
const heads = () => $$('thead th').map((th) => th.textContent?.trim());

describe('the list in a chat card', () => {
  it('has who, the way in, closeness, and puts the job and company under the name', async () => {
    await draw(true);
    const box = $('[data-testid="find-results"]')!;
    expect(box.textContent).toContain('Person');
    expect(box.textContent).toContain('Way in');
    expect(box.textContent).toContain('Closeness');
    const first = $$('[data-testid="find-result"]')[0]!;
    expect($('[data-testid="find-name"]', first)?.getAttribute('href')).toBe('/people/p1');
    expect($('[data-testid="find-role"]', first)?.textContent).toBe('Partner at Accel');
    expect($('[data-testid="find-company"]', first)?.getAttribute('href')).toBe('/companies/o1');
    expect($('[data-testid="find-linkedin"]', first)?.getAttribute('href')).toBe(
      'https://www.linkedin.com/in/ana',
    );
    const second = $$('[data-testid="find-result"]')[1]!;
    expect($('[data-testid="find-company"]', second)?.getAttribute('href')).toBe(
      '/map?reach=1&company=Seed%20Fund',
    );
    expect($('[data-testid="result-path-none"]', second)?.textContent).toBe('No one yet');
  });

  it('keeps the match on the photo, not in a column, and shows no number beside the bars', async () => {
    await draw(true);
    expect($$('[data-testid="find-match"]').map((m) => m.textContent)).toEqual(['100%', '82%']);
    expect($('[data-testid="find-match"]')!.className).toContain('opacity-0');
    expect($('button[aria-label="Ana Own: 100% match"]')).not.toBeNull();
    const cell = $('[data-testid="result-closeness"]')!;
    expect(cell.textContent).toBe($('[data-testid="tie-detail"]', cell)!.textContent);
    expect($('[data-testid="tie-detail"]', cell)!.textContent).toContain('Strong tie');
  });

  it('ends a row with one button, a symbol that says what it does', async () => {
    await draw(true);
    // someone new with no LinkedIn page is saved, not connected
    const add = $('[data-testid="find-add"]', $$('[data-testid="find-result"]')[1]!)!;
    expect(add.dataset.action).toBe('save');
    expect(add.getAttribute('aria-label')).toBe('Save Maya Chen to People');
  });

  it('gives someone already in People a saved mark in the same place, never an empty end', async () => {
    // no LinkedIn linked, so there is no request to offer: the end of the row says they are saved
    await draw(true, { canConnect: false });
    const first = $$('[data-testid="find-result"]')[0]!;
    expect($('[data-testid="find-open"]', first)?.getAttribute('href')).toBe('/people/p1');
  });

  it('shows each check as a small answer, and counts the ones past four', async () => {
    const six = Array.from({ length: 6 }, (_, i) => newCriterion(`Check ${i + 1}`, 'nice'));
    const row: ResultRow = { ...rows[0]!, checks: six.map((c) => ({ id: c.id, answer: 'yes' as const })) };
    await draw(true, { rows: [row], criteria: six });
    const cell = $('[data-testid="find-checks"]')!;
    expect($$('[data-testid="find-thumb"]', cell)).toHaveLength(4);
    expect(cell.textContent).toContain('+2');
  });

  it('on a narrow card the way in sits under the name', async () => {
    roomIs(330);
    await draw(true, { criteria: [works] });
    expect($('[data-testid="find-results"]')!.dataset.layout).toBe('under');
    const first = $$('[data-testid="find-result"]')[0]!;
    expect($('[data-testid="find-path-under"] [data-testid="result-path"]', first)).not.toBeNull();
    expect($$('[data-testid="find-checks"]')).toHaveLength(0);
  });
});

describe('a reason said in a word or two', () => {
  it('reads what each sentence is about', () => {
    expect(shortWay('Also from Cornell')).toEqual({ mark: 'logo', of: 'Cornell', words: 'Alum' });
    expect(shortWay('You both went to Cornell University and worked at Stripe')).toEqual({
      mark: 'logo',
      of: 'Cornell University',
      words: 'Alum',
    });
    expect(shortWay('Also worked at Stripe')).toEqual({ mark: 'logo', of: 'Stripe', words: 'Worked there' });
    expect(shortWay('You both work at Ramp.')).toEqual({ mark: 'logo', of: 'Ramp', words: 'Same company' });
    expect(shortWay('Same student club: Cornell Venture Capital')).toEqual({
      mark: 'logo',
      of: 'Cornell Venture Capital',
      words: 'Cornell Venture Capital',
    });
    expect(shortWay('Also worked at Michigan Investment Club').words).toBe('Michigan Investment Club');
    expect(shortWay('Based in Austin, your hometown').words).toBe('Hometown');
    expect(shortWay('Their page invites students to reach out').words).toBe('Open to students');
    expect(shortWay('Graduated recently, so likely to remember being a student').words).toBe('Recent grad');
    // anything else is cut at its first clause
    expect(shortWay('Works on payments, which is on your resume')).toEqual({
      mark: 'other',
      words: 'Works on payments',
    });
  });
});

describe('the full sheet', () => {
  it('keeps every column and a column for each check', async () => {
    await draw(false);
    expect($$('thead th').map((th) => th.textContent?.trim())).toEqual([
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
    await draw(false);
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
