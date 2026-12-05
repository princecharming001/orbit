/**
 * CA-17: the table in a chat card has about 700px, so it drops the columns that say again what the name's second line
 * says (Profiles, Title, Company) and folds the checks into one small answer each. The full sheet in Discover keeps
 * every column. Match and the Connect or Save button are in both.
 *
 * The card's table is laid out for the room it has (`compactLayout`): nothing is pushed out of the card at 1280, in
 * a chat beside a panel, or on a phone. The name cuts with an ellipsis, the path keeps a set width or moves under the
 * name, the small answers go first when room runs short, and the match and the button always show.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newCriterion, type ResultRow } from '../../engine/peopleSearch';
import { tieWords } from '../../engine/roles';
import { compactLayout, pathTieWords, ResultsTable } from './ResultsTable';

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
          onEmail={() => {}}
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
    // (changed on purpose: nobody on this list has a button or a link at the end of their row, and a column of a set
    // width with nothing in it only took room from the names, so the card leaves it out too)
    expect(heads()).toEqual(['Name', 'Paths']);
    expect($$('[data-testid="find-match"]')).toHaveLength(0);
    expect($$('[data-testid="result-path"]').map((p) => p.textContent)).toEqual(['Strong tie', 'Light tie']);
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

describe('the card lays its table out for the room it has', () => {
  const all = { checks: 1, match: true, action: true };
  const shown = (l: ReturnType<typeof compactLayout>) =>
    (l.paths === 'column' ? l.widths.paths : 0) +
    l.widths.match +
    (l.checks ? l.widths.checks : 0) +
    l.widths.action;

  it('before it is measured, everything has its column', () => {
    const l = compactLayout(undefined, all);
    expect(l).toMatchObject({ paths: 'column', checks: true, tight: false });
    expect(l.widths.paths).toBeGreaterThan(0);
  });

  it('at 1280 (a 732px table) and at 700 (624px): every column, the path a set width, room left for the name', () => {
    for (const width of [732, 624]) {
      const l = compactLayout(width, all);
      expect(l, `${width}`).toMatchObject({ paths: 'column', checks: true, tight: false });
      expect(l.widths.paths, `${width}`).toBeGreaterThanOrEqual(150);
      expect(l.widths.paths, `${width}`).toBeLessThanOrEqual(280);
      expect(width - shown(l), `${width}`).toBeGreaterThanOrEqual(226);
    }
    // more room gives the path more of it, up to a most
    expect(compactLayout(732, all).widths.paths).toBeGreaterThan(compactLayout(624, all).widths.paths);
    expect(compactLayout(2000, all).widths.paths).toBe(280);
  });

  it('room running short: the small answers go first, then the path moves under the name', () => {
    // with six criteria the answers take 188px: at 624 they go and the path keeps its column
    const many = compactLayout(624, { ...all, checks: 6 });
    expect(many).toMatchObject({ paths: 'column', checks: false });
    expect(624 - shown(many)).toBeGreaterThanOrEqual(226);
    // a chat beside a panel (410px): the path sits under the name; the match and the button keep their columns
    const beside = compactLayout(410, all);
    expect(beside).toMatchObject({ paths: 'under', checks: false, tight: false });
    expect(beside.widths.match).toBeGreaterThan(0);
    expect(beside.widths.action).toBeGreaterThan(0);
    expect(410 - shown(beside)).toBeGreaterThanOrEqual(226);
  });

  it('a phone (330px): the same, with tighter cells, and the name still has most of the row', () => {
    const l = compactLayout(330, all);
    expect(l).toMatchObject({ paths: 'under', checks: false, tight: true });
    expect(l.widths.match).toBeGreaterThan(0);
    expect(l.widths.action).toBeGreaterThan(0);
    expect(330 - shown(l)).toBeGreaterThanOrEqual(170);
  });

  it('at any width, with any columns, what is shown fits inside the card with room for the name', () => {
    for (let width = 300; width <= 1400; width += 7)
      for (const checks of [0, 1, 3, 6, 12])
        for (const match of [true, false])
          for (const action of [true, false]) {
            const l = compactLayout(width, { checks, match, action });
            const at = `${width} ${checks} ${match} ${action}`;
            expect(width - shown(l), at).toBeGreaterThanOrEqual(l.paths === 'column' ? 226 : 140);
            expect(l.widths.match > 0, at).toBe(match);
            expect(l.widths.action > 0, at).toBe(action);
            if (l.paths === 'column') {
              expect(l.widths.paths, at).toBeGreaterThanOrEqual(150);
              expect(l.widths.paths, at).toBeLessThanOrEqual(280);
            }
            if (!checks) expect(l.checks, at).toBe(false);
          }
  });

  it('drawn at 732: columns of a set width, every cell cut rather than pushed out, nothing under the name', async () => {
    roomIs(732);
    await draw(true, { criteria: [works] });
    const box = $('[data-testid="find-results"]')!;
    expect(box.dataset.layout).toBe('column checks');
    expect($('table')!.className).toContain('table-fixed');
    expect(heads()).toEqual(['Name', 'Paths', 'Match', 'Checks', 'Connect or save']);
    const [name, paths, match, checks, action] = $$('thead th');
    // the name takes what is left; every other column says how wide it is
    expect(name!.style.width).toBe('');
    expect(Number.parseInt(paths!.style.width, 10)).toBeGreaterThanOrEqual(150);
    for (const th of [match!, checks!, action!])
      expect(Number.parseInt(th.style.width, 10)).toBeGreaterThan(0);
    const widths = [paths!, match!, checks!, action!].reduce(
      (n, th) => n + Number.parseInt(th.style.width, 10),
      0,
    );
    expect(732 - widths).toBeGreaterThanOrEqual(226);
    for (const td of $$('tbody tr:first-child td')) expect(td.className).toContain('overflow-hidden');
    expect($('[data-testid="find-name"]')!.className).toContain('truncate');
    expect($('[data-testid="find-path-under"]')).toBeNull();
  });

  it('drawn on a phone: the path is under the name, the answers are left out, the match and the button stay', async () => {
    roomIs(330);
    await draw(true, { criteria: [works] });
    const box = $('[data-testid="find-results"]')!;
    expect(box.dataset.layout).toBe('under');
    // the path's column is taken out of the table, and each row says its path under the job
    const pathHead = $$('thead th').find((th) => th.textContent?.trim() === 'Paths')!;
    expect(pathHead.className).toContain('hidden');
    const first = $$('[data-testid="find-result"]')[0]!;
    expect($('[data-testid="find-path-under"] [data-testid="result-path"]', first)).not.toBeNull();
    expect($$('td', first).filter((td) => td.className.split(' ').includes('hidden'))).toHaveLength(1);
    expect($$('[data-testid="find-checks"]')).toHaveLength(0);
    expect(heads()).not.toContain('Checks');
    expect($$('[data-testid="find-match"]').map((m) => m.textContent)).toEqual(['100%', '82%']);
    expect($('[data-testid="find-add"]', $$('[data-testid="find-result"]')[1]!)).not.toBeNull();
  });

  it('more answers than fit are counted, never spilled into the next column', async () => {
    const eight = Array.from({ length: 8 }, (_, i) => newCriterion(`Check ${i + 1}`, 'nice'));
    const row: ResultRow = { ...rows[0]!, checks: eight.map((c) => ({ id: c.id, answer: 'yes' as const })) };
    roomIs(900);
    await draw(true, { rows: [row], criteria: eight });
    const cell = $('[data-testid="find-checks"]')!;
    expect($$('[data-testid="find-thumb"]', cell)).toHaveLength(5);
    expect(cell.textContent).toContain('+3');
  });
});
