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

  it('each row shows the headline, not the evidence every row shares', async () => {
    await render(
      env([
        row('p1', 'Arjun Patel', {
          headline: 'SWE Intern at Stripe | CS at Cornell',
          currentTitle: 'SWE Intern',
          currentOrganizationRaw: 'Stripe',
          school: 'Washington High School',
        }),
        row('p2', 'Rohan Mehta', {
          headline: 'Pre-med at Rutgers. EMT on weekends',
          school: 'Washington High School',
        }),
        // no headline: their job and company
        row('p3', 'Dev Shah', {
          currentTitle: 'Analyst',
          currentOrganizationRaw: 'Ramp',
          school: 'Washington High School',
        }),
        // nothing but the school the search matched on: no line, rather than the ask again
        row(
          'p4',
          'Vik Rao',
          { school: 'Washington High School' },
          'High School Diploma, Washington High School',
        ),
      ]),
      'search_network',
    );
    const items = $$('[data-testid="people-table-item"]');
    expect(items).toHaveLength(4);
    const lines = items.map((it) => it.querySelector('[data-testid="people-table-line"]')?.textContent ?? '');
    expect(lines).toEqual([
      'SWE Intern at Stripe | CS at Cornell',
      'Pre-med at Rutgers. EMT on weekends',
      'Analyst at Ramp',
      '',
    ]);
    expect(host.textContent).not.toContain('went to Washington High School');
    // the closeness word stays beside the name
    expect(items[0]!.textContent).toContain('Warm');
    // the match itself is still there on hover
    expect(items[0]!.querySelector('[data-testid="people-table-line"]')?.getAttribute('title')).toBe(SCHOOL);
  });

  it('a YC batch read in the evidence stays a tag beside the headline', async () => {
    await render(
      env([
        row(
          'p1',
          'Ana Ruiz',
          {
            headline: 'Building payroll for clinics',
            currentTitle: 'Founder',
            currentOrganizationRaw: 'Acme',
          },
          'Founder at Acme (YC W24)',
        ),
        row('p2', 'Ben Ode', { headline: 'CTO at Flux' }, 'CTO at Flux (YC S23)'),
      ]),
      'search_network',
    );
    const first = $$('[data-testid="people-table-item"]')[0]!;
    expect(first.textContent).toContain('W24');
    expect(first.querySelector('[data-testid="people-table-line"]')?.textContent).toBe(
      'Building payroll for clinics',
    );
  });

  it('when nobody fits, the next tiers still say why each person is there', async () => {
    await render(
      env([], {
        topic: 'climate',
        fallback: [
          {
            tier: 'related',
            label: 'In a related field',
            rows: [
              {
                person: { id: 'p9', displayName: 'Sam Lee', headline: 'Energy analyst at Ørsted' },
                band: 'related',
                evidence: 'Works in energy',
                warmth: 'warm',
              },
            ],
          },
        ],
      }),
      'search_network',
    );
    expect($$('[data-testid="people-table-line"]').map((l) => l.textContent)).toEqual(['Works in energy']);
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
