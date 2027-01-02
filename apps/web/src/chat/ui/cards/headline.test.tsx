/**
 * A search result row says who the person is (their headline), not the match every row shares: "people who went to my
 * high school" listed "LinkedIn: went to Washington High School" under every name, which tells the student nothing.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { sharedByAll, taglineOf } from '../../../engine/tagline';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';
import { readKeptPeopleTable } from './shapes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

async function render(env: ResultEnvelope, toolName: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const block: ToolBlock = { type: 'tool', toolUseId: 't1', toolName, envelope: env, status: 'done' };
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <ResultCard
          block={block}
          actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {} }}
        />
      </MemoryRouter>,
    );
  });
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
});

const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const SCHOOL = 'LinkedIn: went to Washington High School';

describe('taglineOf', () => {
  it('is the headline when there is one', () => {
    expect(
      taglineOf(
        {
          headline: 'SWE Intern at Stripe | CS at Cornell',
          title: 'Intern',
          company: 'Stripe',
          school: 'Washington High School',
        },
        SCHOOL,
      ),
    ).toBe('SWE Intern at Stripe | CS at Cornell');
  });

  it('falls back to the job and company, then the school, never the school the search matched on', () => {
    expect(taglineOf({ title: 'Analyst', company: 'Ramp' }, SCHOOL)).toBe('Analyst at Ramp');
    expect(taglineOf({ title: 'Analyst' })).toBe('Analyst');
    expect(taglineOf({ school: 'Cornell University' }, SCHOOL)).toBe('Cornell University');
    expect(taglineOf({ school: 'Washington High School' }, SCHOOL)).toBeUndefined();
    // a search for people at Stripe: the title alone, not "at Stripe" again
    expect(taglineOf({ title: 'Engineer', company: 'Stripe' }, 'LinkedIn: works at Stripe')).toBe('Engineer');
    // LinkedIn's placeholder says nothing
    expect(taglineOf({ headline: 'LinkedIn Member', title: 'Founder', company: 'Acme' })).toBe(
      'Founder at Acme',
    );
  });

  it('sharedByAll: a line every row gives', () => {
    expect(sharedByAll(['Invests in climate', 'invests in  climate'])).toBe(true);
    expect(sharedByAll(['Invests in climate', 'Runs a lab'])).toBe(false);
    expect(sharedByAll(['Invests in climate'])).toBe(false);
    expect(sharedByAll([undefined, undefined])).toBe(false);
  });
});

describe('a network search card (search_network)', () => {
  const row = (
    id: string,
    name: string,
    person: { headline?: string; currentTitle?: string; currentOrganizationRaw?: string; school?: string },
    evidence = SCHOOL,
  ) => ({
    person: { id, displayName: name, ...person },
    band: 'strong',
    evidence,
    warmth: 'warm',
  });
  const env = (rows: unknown[], extra: Record<string, unknown> = {}): ResultEnvelope => ({
    kind: 'people_table',
    data: {
      ui: {
        setId: 's1',
        ask: 'indian males who went to my high school',
        askHash: 'h',
        counts: { strong: rows.length, likely: 0, uncheckedListed: 0, uncheckedSilent: 0 },
        notes: [],
        unknownBy: [],
        remaining: 0,
        judgeFailed: 0,
        judgeUnavailable: false,
        unsupported: [],
        rows,
        ...extra,
      },
      forModel: {},
    },
    summary: `${rows.length} people match.`,
  });

  it('a kept search is read as the table: who fits, each with their job, and the match only on hover', () => {
    const t = readKeptPeopleTable(
      env([
        row('p1', 'Arjun Patel', {
          headline: 'SWE Intern at Stripe | CS at Cornell',
          currentTitle: 'SWE Intern',
          currentOrganizationRaw: 'Stripe',
          school: 'Washington High School',
        }),
        row('p2', 'Rohan Mehta', { headline: 'Pre-med at Rutgers. EMT on weekends' }),
        {
          ...row('p3', 'Dev Shah', { currentTitle: 'Analyst', currentOrganizationRaw: 'Ramp' }),
          band: 'likely',
        },
        // someone the search could not check is not listed
        { ...row('p4', 'Vik Rao', {}), band: 'unchecked' },
      ]).data,
    )!;
    expect(t.query).toBe('indian males who went to my high school');
    expect(t.result.rows.map((r) => [r.key, r.name, r.title, r.company, r.match])).toEqual([
      ['p:p1', 'Arjun Patel', 'SWE Intern', 'Stripe', 100],
      // no job on file: the headline is the line under the name
      ['p:p2', 'Rohan Mehta', 'Pre-med at Rutgers. EMT on weekends', undefined, 100],
      ['p:p3', 'Dev Shah', 'Analyst', 'Ramp', 85],
    ]);
    // the match every row shares is for the hover, never a line of its own
    expect(t.result.rows.every((r) => r.evidence === SCHOOL && !r.aside)).toBe(true);
    expect(t.result.form.filters.reach).toBe('mine');
  });

  it('when nobody fits, the closest people are rows of the same table, each with why it is there', () => {
    const t = readKeptPeopleTable(
      env([], {
        topic: 'climate',
        fallback: [
          {
            tier: 'related',
            label: 'In a related field',
            rows: [
              {
                person: { id: 'p9', displayName: 'Sam Lee', headline: 'Energy analyst at Orsted' },
                band: 'related',
                evidence: 'Works in energy',
                warmth: 'warm',
              },
            ],
          },
          {
            tier: 'connector',
            label: 'Could know someone',
            rows: [
              {
                person: { id: 'p10', displayName: 'Ida Moss', currentTitle: 'Recruiter' },
                band: 'connector',
                evidence: 'You are close, so they may know someone in climate',
                warmth: 'close',
              },
              // the same person in two tiers is one row
              {
                person: { id: 'p9', displayName: 'Sam Lee' },
                band: 'connector',
                evidence: 'x',
                warmth: 'warm',
              },
            ],
          },
        ],
      }).data,
    )!;
    expect(t.result.rows.map((r) => [r.name, r.aside, r.match])).toEqual([
      ['Sam Lee', 'Works in energy', 0],
      ['Ida Moss', 'You are close, so they may know someone in climate', 0],
    ]);
  });

  it('nobody to list: no table, and the card is the one sentence (never a list card of its own)', async () => {
    expect(readKeptPeopleTable(env([]).data)).toBeUndefined();
    await render({ ...env([]), summary: 'No exact match in your network yet.' }, 'search_network');
    expect(host.textContent).toBe('No exact match in your network yet.');
    expect($$('[data-testid="people-fallback"]')).toHaveLength(0);
  });
});

describe('other people searches', () => {
  it('find_people: the line is the headline, and a reason every row shares is left off', async () => {
    const person = (name: string, headline: string) => ({
      id: `r:${name}`,
      text: name,
      person: { name, role: headline, why: 'Invests in climate software companies' },
    });
    await render(
      {
        kind: 'list',
        data: {
          ui: {
            title: 'People for fundraising',
            items: [
              person('Maya Chen', 'Partner at Seed Fund | climate, energy'),
              person('Kai Ito', 'Angel. Ex-Tesla'),
            ],
          },
          forModel: {},
        },
        summary: 'Found 2 people.',
      },
      'find_people',
    );
    const rows = $$('[data-testid="find-result"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Partner at Seed Fund | climate, energy');
    expect(host.textContent).not.toContain('Invests in climate software companies');
  });

  it('search_people: each row says who the person says they are', async () => {
    await render(
      {
        kind: 'people',
        data: {
          ui: {
            people: [
              {
                id: 'p1',
                name: 'Lena Novak',
                title: 'Engineer',
                company: 'Stripe',
                headline: 'Payments infra at Stripe. Cornell 24',
              },
              { id: 'p2', name: 'Omar Haddad', title: 'Analyst', company: 'Ramp' },
            ],
            filter: 'alumni',
          },
          forModel: {},
        },
        summary: '2 people match.',
      },
      'search_people',
    );
    expect($$('[data-testid="known-person-line"]').map((l) => l.textContent)).toEqual([
      'Payments infra at Stripe. Cornell 24',
      'Analyst at Ramp',
    ]);
  });
});
