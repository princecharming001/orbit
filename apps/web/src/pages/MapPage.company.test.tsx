import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixturePerson } from '../chat/testing/fixtures';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { MapPage } from './MapPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// the map measures itself: jsdom has neither of these
class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= NoResize;
if (!window.matchMedia)
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;

// and it draws on a canvas, which jsdom only complains about
HTMLCanvasElement.prototype.getContext = (() =>
  null) as unknown as typeof HTMLCanvasElement.prototype.getContext;

let host: HTMLDivElement;
let root: Root | undefined;
let userId: string;

const settle = async (n = 40) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};

function Where() {
  const loc = useLocation();
  return <span data-testid="where">{loc.pathname + loc.search}</span>;
}

async function mount(path: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <ToastProvider>
            <MapPage />
            <Where />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  const u = await createLocalUser({
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    onboardingCompletedAt: new Date().toISOString(),
  });
  userId = u.id;
  await setCurrentUserId(u.id);
  await db.people.put(fixturePerson(1, { userId, lastInteractionAt: new Date().toISOString() }));
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  document.body.innerHTML = '';
});

describe('a Map link with a company and no reach (F-17)', () => {
  it('is completed in place and the company is asked about, not ignored', async () => {
    await mount('/map?company=Nonexistent');
    const where = host.querySelector('[data-testid="where"]')!.textContent!;
    expect(where).toContain('reach=1');
    expect(where).toContain('company=Nonexistent');
    // the company the link names is what the panel is about (found or not)
    const panel = host.querySelector('[data-testid="map-panel"]')!;
    expect(panel.textContent).toMatch(/No one you know works there yet/);
    expect(panel.textContent).toContain('Nonexistent');
  });

  it('leaves a plain Map alone', async () => {
    await mount('/map');
    expect(host.querySelector('[data-testid="where"]')!.textContent).toBe('/map');
  });
});

describe('the company panel leads with the best ways in', () => {
  const NOW = new Date().toISOString();
  const there = (i: number, name: string, over: Record<string, unknown> = {}) => {
    const [firstName, lastName] = name.split(' ');
    return fixturePerson(i, {
      id: `g_${firstName!.toLowerCase()}`,
      userId,
      displayName: name,
      firstName,
      lastName,
      nameNormalized: name.toLowerCase(),
      currentOrganizationRaw: 'Google',
      currentTitle: 'Software Engineer',
      strength: 0.05,
      linkedinConnectedOn: '2026-01-10',
      lastInteractionAt: NOW,
      ...over,
    });
  };
  // someone the student really knows: the stored warm-connector pool, the only people a route may start with
  const close = { connectorReason: 'email', connectorStrength: 0.75 } as const;

  beforeEach(async () => {
    await db.people.bulkPut([
      there(10, 'Nishita Rao', { strength: 0.88, currentTitle: 'Product Manager', ...close }),
      there(11, 'Yash Mehta', { strength: 0.8, currentOrganizationRaw: 'Ramp', ...close }),
      there(12, 'Shrey Katyal', { strength: 0, linkedinConnectedOn: undefined }),
      ...['Ana Stone', 'Ben Stone', 'Cam Stone', 'Dee Stone', 'Eli Stone'].map((n, i) => there(20 + i, n)),
    ]);
    await db.edges.put({
      id: 'g_yash|g_shrey',
      userId,
      personAId: 'g_yash',
      personBId: 'g_shrey',
      type: 'co_tenure',
      weight: 0.8,
      confidence: 0.9,
      kinds: ['co_tenure'],
      evidence: {},
    });
  });

  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const comesBefore = (a: Element, b: Element) =>
    !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('under the company name: the strongest paths, then the people lists, then Plan my way in', async () => {
    await mount('/map?reach=1&company=Google');
    await settle(60);
    const body = q('map-panel-body')!;
    const ways = q('best-ways')!;
    expect(ways).not.toBeNull();
    // the first thing in the panel's answer after the company's name
    const name = [...body.querySelectorAll('span')].find((el) => el.textContent === 'Google')!;
    expect(comesBefore(name, ways)).toBe(true);
    expect(body.children[1]).toBe(ways);
    // writing to Nishita, whom the student knows, then the intro to Shrey through Yash: one list, strongest first
    const cards = [...ways.querySelectorAll('[data-testid="way-in"]')];
    expect(cards.map((c) => [c.getAttribute('data-person'), c.getAttribute('data-kind')])).toEqual([
      ['g_nishita', 'direct'],
      ['g_shrey', 'intro'],
    ]);
    expect(cards[1]!.textContent).toContain('Yash');
    // nobody the student is only connected to is a best way in
    expect(ways.textContent).not.toMatch(/Stone/);
    // the lists and the foot come after, in this order
    const lists = [...body.querySelectorAll('[data-testid="company-list"]')];
    expect(lists.map((l) => l.textContent!.match(/^[A-Za-z ]+/)![0])).toEqual([
      'People you know there',
      'Saved to contact',
    ]);
    expect(comesBefore(ways, lists[0]!)).toBe(true);
    const plan = q('company-plan')!;
    expect(plan.textContent).toBe('Plan my way in');
    expect(comesBefore(lists.at(-1)!, plan)).toBe(true);
    // the old section is gone: its routes are the cards above
    expect(body.textContent).not.toContain('Routes through people you know');
  });

  it('who a card shows does not lead the list under it, and the list is short', async () => {
    await mount('/map?reach=1&company=Google');
    await settle(60);
    const known = [...host.querySelectorAll('[data-testid="company-list"]')].find((l) =>
      l.textContent!.startsWith('People you know there'),
    )!;
    expect(known.getAttribute('data-count')).toBe('6');
    const rows = [...known.querySelectorAll('li')].map((li) => li.textContent);
    // four names, none of them Nishita (she is the first card); the rest behind "Show all"
    expect(rows).toHaveLength(4);
    expect(rows.join(' ')).not.toContain('Nishita');
    expect(known.querySelector('[data-testid="company-show-all"]')!.textContent).toBe('Show all 6');
    // the count of warm people is still said, from the same rule as the map's legend
    expect(known.querySelector('[data-testid="panel-label-note"]')!.textContent).toBe('1 warm');
  });

  it('the Close ties and All connections choice sits small beside the heading, not at the top', async () => {
    await mount('/map?reach=1&company=Google');
    await settle(60);
    const toggles = host.querySelectorAll('[data-testid="map-pool"]');
    expect(toggles).toHaveLength(1);
    expect(q('best-ways')!.contains(toggles[0]!)).toBe(true);
    expect(q('map-pool-close')!.getAttribute('aria-checked')).toBe('true');
    expect(q('map-pool-close')!.getAttribute('title')).toMatch(
      /^Routes start with people you have talked with/,
    );
  });

  it('with only people the student never talked with: one calm line, no cards', async () => {
    await db.people.bulkDelete(['g_nishita', 'g_yash', 'g_shrey']);
    await db.edges.clear();
    await mount('/map?reach=1&company=Google');
    await settle(60);
    expect(q('ways-none')!.textContent).toBe('No warm way in yet.');
    expect(host.querySelectorAll('[data-testid="way-in"]')).toHaveLength(0);
    expect(q('map-panel')!.textContent).not.toMatch(/[!—–]/);
  });
});
