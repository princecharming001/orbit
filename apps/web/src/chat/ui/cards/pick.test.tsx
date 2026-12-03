import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let sent: string[] = [];

async function render(env: ResultEnvelope, toolName = 'find_people') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const block: ToolBlock = { type: 'tool', toolUseId: 't1', toolName, envelope: env, status: 'done' };
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <ResultCard
          block={block}
          actions={{
            approve: async () => undefined,
            cancel: async () => {},
            send: (text) => {
              sent.push(text);
            },
          }}
        />
      </MemoryRouter>,
    );
  });
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  sent = [];
});

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const click = (el: HTMLElement | null) => act(async () => el?.click());

describe('picking people on a list of search results', () => {
  const ui = {
    title: 'On LinkedIn: recruiting',
    items: [
      { id: 'li:1', text: 'Dana Lee', sub: 'Engineer at Stripe', avatar: { name: 'Dana Lee' } },
      { id: 'li:2', text: 'Kai Ito', sub: 'PM at Stripe', avatar: { name: 'Kai Ito' } },
      {
        id: 'li:3',
        known: 'p7',
        text: 'Maya Chen',
        chip: 'You know them',
        href: '/people/p7',
        avatar: { name: 'Maya Chen' },
      },
    ],
  };
  const env: ResultEnvelope = {
    kind: 'list',
    data: { ui, forModel: {} },
    summary: 'Found 3 people on LinkedIn.',
  };

  it('each row has a checkbox; picked rows become one message naming them with their ids', async () => {
    await render(env);
    const boxes = $$('[data-testid="pick-person"]');
    expect(boxes).toHaveLength(3);
    expect($('[data-testid="selection-count"]')).toBeNull();
    // nothing picked: the usual next steps stay
    expect($('[data-testid="next-steps"]')).not.toBeNull();
    await click(boxes[0]!);
    await click(boxes[2]!);
    expect($('[data-testid="selection-count"]')?.textContent).toBe('2 picked');
    const steps = $$('[data-testid="selection-step"]');
    expect(steps.map((s) => s.textContent)).toEqual([
      'Add and find routes',
      'Add to People',
      'Add and write to them',
    ]);
    await click(steps[0]!);
    // someone Orbit already has is named plainly; a stranger carries the id add_sourced needs
    expect(sent).toEqual([
      'Add to People and find warm routes to each of: Dana Lee [rec li:1] and Maya Chen',
    ]);
    await click(steps[2]!);
    expect(sent[1]).toBe('Add to People and draft a message to each of: Dana Lee [rec li:1] and Maya Chen');
  });

  it('only people Orbit already has picked: nothing to add, so no button says Add', async () => {
    await render(env);
    await click($$('[data-testid="pick-person"]')[2]!);
    const steps = $$('[data-testid="selection-step"]');
    expect(steps.map((s) => s.textContent)).toEqual(['Find warm routes', 'Write to them']);
  });

  it('All picks every row shown, None clears them', async () => {
    await render(env);
    await click($('[data-testid="selection-all"]'));
    expect($('[data-testid="selection-count"]')?.textContent).toBe('3 picked');
    expect($('[data-testid="selection-all"]')?.textContent).toBe('None');
    await click($('[data-testid="selection-all"]'));
    expect($('[data-testid="selection-count"]')).toBeNull();
  });
});

describe('picking people on a people card', () => {
  it('offers routes to each and a draft to each', async () => {
    const people = [
      { person: { id: 'p1', name: 'Priya Ahmed', title: 'PM', company: 'Stripe' } },
      { person: { id: 'p2', name: 'Elena Garcia', title: 'Engineer', company: 'Figma' } },
    ];
    await render(
      { kind: 'people', data: { ui: { people }, forModel: {} }, summary: '2 people at target companies.' },
      'search_people',
    );
    const boxes = $$('[data-testid="pick-person"]');
    expect(boxes).toHaveLength(2);
    await click(boxes[0]!);
    await click(boxes[1]!);
    const steps = $$('[data-testid="selection-step"]');
    expect(steps.map((s) => s.textContent)).toEqual(['Find warm routes', 'Draft a message to both']);
    await click(steps[0]!);
    expect(sent).toEqual(['Find warm routes to each of: Priya Ahmed and Elena Garcia']);
  });
});

describe('the routes to several people card', () => {
  it('shows each person with their best way in and the step to take', async () => {
    const route = (toId: string, to: string, via: string, viaId: string) => ({
      band: 'possible',
      bandLabel: 'possible',
      score: 0.4,
      hops: [
        { from: 'you', to: via, toId: viaId, how: 'Worked together' },
        { from: via, to, toId, how: 'Same team' },
      ],
    });
    const people = [
      {
        target: { id: 'p1', name: 'Daniel Okafor', href: '/people/p1' },
        routes: [route('p1', 'Daniel Okafor', 'Maya Chen', 'p9')],
      },
      { target: { id: 'p2', name: 'Elena Garcia', href: '/people/p2' }, routes: [] },
    ];
    await render(
      {
        kind: 'routes_many',
        data: { ui: { people }, forModel: {} },
        summary:
          'Routes to 2 people. Daniel Okafor: through Maya Chen (possible). Elena Garcia: no route yet.',
        href: '/map?reach=p1',
      },
      'find_routes',
    );
    const rows = $$('[data-testid="routes-many-person"]');
    expect(rows).toHaveLength(2);
    // the person once, linked to their profile; the way in plainly, through whom
    const names = rows[0]!.querySelectorAll('[data-testid="routes-person-name"]');
    expect(names).toHaveLength(1);
    expect(names[0]!.textContent).toBe('Daniel Okafor');
    expect(names[0]!.getAttribute('href')).toBe('/people/p1');
    expect(rows[0]!.querySelector('[data-testid="route-way"]')?.textContent).toContain(
      'Through Maya Chen, a possible route',
    );
    expect(rows[0]!.querySelector('[data-testid="route-via"]')?.getAttribute('href')).toBe('/people/p9');
    // one clear button, and writing directly as the quiet second choice; no "Next steps" header
    expect(rows[0]!.querySelector('[data-testid="routes-primary"]')?.textContent).toBe(
      'Ask Maya for an intro',
    );
    expect(rows[0]!.querySelector('[data-testid="routes-write-direct"]')?.textContent).toBe(
      'Write to Daniel directly',
    );
    expect(host.textContent).not.toMatch(/next steps/i);
    expect(rows[1]!.textContent).toContain('No warm route yet');
    expect(rows[1]!.querySelector('[data-testid="routes-primary"]')?.textContent).toBe('Draft message');
    // no runner here (a preview): the button says it as a message
    await click(rows[0]!.querySelector<HTMLElement>('[data-testid="routes-primary"]'));
    expect(sent).toEqual(['Draft an intro request to Maya Chen for Daniel Okafor']);
  });
});

describe('people found in a search, in the people card look', () => {
  const ui = {
    title: 'People for fundraising',
    items: [
      {
        id: 'r1',
        text: 'Harris Stolzenberg, Partner at Pear VC',
        chip: 'Intro via Maya',
        person: {
          name: 'Harris Stolzenberg',
          role: 'Partner at Pear VC',
          email: 'harris@pear.vc',
          emailConfidence: 'verified',
          why: 'Maya Chen worked with him at Pear',
          tier: 2,
          url: 'https://pear.vc/team',
        },
      },
      {
        id: 'r2',
        text: 'Ajay Kamat',
        person: {
          name: 'Ajay Kamat',
          role: 'Partner at Pear VC',
          email: 'ajay@pear.vc',
          emailConfidence: 'guess',
        },
      },
      {
        id: 'r3',
        known: 'p7',
        text: 'Maya Chen',
        chip: 'You know them',
        person: { name: 'Maya Chen', role: 'Designer at Stripe', email: 'not an email' },
      },
    ],
  };
  const env: ResultEnvelope = {
    kind: 'list',
    data: { ui, forModel: {} },
    summary: 'Found 3 people. No place was named, so it searched the web by topic alone.',
  };

  it('shows the email and how sure Orbit is, counts them, and says what the search assumed', async () => {
    await render(env);
    const rows = $$('[data-testid="found-person"]');
    expect(rows).toHaveLength(3);
    const card = $('[data-testid="result-list"]')!;
    expect(card.textContent).toContain('3 people');
    // the title alone says what the card is: how many of them the student already knows (here one), no count lines
    // under it; a list of only strangers says "outside your network" instead
    expect(card.textContent).toContain('3 people: 1 you know');
    expect(card.textContent).not.toContain('2 emails, 1 verified');
    expect(card.textContent).not.toContain('No place was named');
    expect(rows[0]!.querySelector('[data-testid="email-sureness"]')?.textContent).toBe('Verified');
    expect(rows[1]!.querySelector('[data-testid="email-sureness"]')?.textContent).toBe('Unconfirmed');
    // something that is not an address is never shown as one
    expect(rows[2]!.querySelector('[data-testid="person-email"]')).toBeNull();
    // someone known opens the warm path; a stranger opens the page they were found on
    expect(rows[2]!.querySelector('a[href="/map?reach=p7"]')).not.toBeNull();
    expect(rows[0]!.querySelector('a[href="https://pear.vc/team"]')?.getAttribute('target')).toBe('_blank');
  });

  it('picked people are added with their ids, then routes, People or a draft', async () => {
    await render(env);
    expect($('[data-testid="next-steps"]')).not.toBeNull();
    const boxes = $$('[data-testid="pick-person"]');
    expect(boxes).toHaveLength(3);
    await click(boxes[0]!);
    await click(boxes[2]!);
    expect($('[data-testid="selection-count"]')?.textContent).toBe('2 picked');
    const steps = $$('[data-testid="selection-step"]');
    expect(steps.map((s) => s.textContent)).toEqual([
      'Add and find routes',
      'Add to People',
      'Add and write to them',
    ]);
    await click(steps[2]!);
    expect(sent).toEqual([
      'Add to People and draft a message to each of: Harris Stolzenberg [rec r1] and Maya Chen',
    ]);
    await click($('[data-testid="selection-all"]'));
    expect($('[data-testid="selection-count"]')).toBeNull();
  });
});
