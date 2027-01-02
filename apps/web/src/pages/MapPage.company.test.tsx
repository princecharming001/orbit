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
    expect(panel.textContent).toMatch(/No warm way in yet/);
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

  it('under the company name: who you know there, then the ways to a referral, then Plan my way in', async () => {
    await mount('/map?reach=1&company=Google');
    await settle(60);
    const body = q('map-panel-body')!;
    const ways = q('best-ways')!;
    expect(ways).not.toBeNull();
    // the first thing in the panel's answer after the company's name
    const name = [...body.querySelectorAll('span')].find((el) => el.textContent === 'Google')!;
    expect(comesBefore(name, ways)).toBe(true);
    expect(body.children[1]).toBe(ways);
    // who the student knows there, strongest first and three at first, then the intro to Shrey through Yash
    expect([...ways.querySelectorAll('h3')].map((h) => h.textContent)).toEqual([
      'People you know there',
      'Ways to a referral',
    ]);
    const cards = [...ways.querySelectorAll('[data-testid="way-in"]')];
    expect(cards.map((c) => [c.getAttribute('data-person'), c.getAttribute('data-kind')])).toEqual([
      ['g_nishita', 'direct'],
      ['g_ana', 'direct'],
      ['g_ben', 'direct'],
      ['g_shrey', 'intro'],
    ]);
    expect(cards[3]!.textContent).toContain('Yash');
    expect(q('known-more')).not.toBeNull();
    // no older list under them
    expect(
      body.querySelectorAll('[data-testid="company-list"], [data-testid="map-warm-intros"]'),
    ).toHaveLength(0);
    expect(body.textContent).not.toMatch(/Saved to contact|Used to work there/);
    const plan = q('company-plan')!;
    expect(plan.textContent).toBe('Plan my way in');
    expect(comesBefore(ways, plan)).toBe(true);
    expect(body.children).toHaveLength(3);
    // the old section is gone: its routes are the cards above
    expect(body.textContent).not.toContain('Routes through people you know');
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

  it('with only people the student barely knows: they are named as people they know, and no referral is claimed', async () => {
    await db.people.bulkDelete(['g_nishita', 'g_yash', 'g_shrey']);
    await db.edges.clear();
    await mount('/map?reach=1&company=Google');
    await settle(60);
    expect(q('ways-none')!.textContent).toBe('No way to a referral yet');
    expect(q('ways-known')).not.toBeNull();
    const cards = [...host.querySelectorAll('[data-testid="way-in"]')];
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.textContent).join(' ')).toMatch(/Ana Stone.*Ben Stone.*Cam Stone/);
    expect(q('map-panel')!.textContent).not.toMatch(/[!—–]/);
  });

  it('with no way in: the heading says so once, and who is saved there is a card to write to', async () => {
    await db.people.bulkDelete([
      'g_nishita',
      'g_yash',
      ...['ana', 'ben', 'cam', 'dee', 'eli'].map((n) => `g_${n}`),
    ]);
    await db.edges.clear();
    await mount('/map?reach=1&company=Google');
    await settle(60);
    expect(q('ways-none')!.textContent).toBe('No warm way in yet');
    expect(host.querySelectorAll('[data-testid="way-in"]')).toHaveLength(0);
    const card = q('cold-card')!;
    expect(card.textContent).toContain('Shrey Katyal');
    expect(card.getAttribute('data-selected')).toBe('true');
    expect(card.querySelector('[data-testid="cold-write"]')).not.toBeNull();
    expect(q('company-plan')).not.toBeNull();
  });
});

describe('the person panel has the same format', () => {
  const at = (i: number, id: string, name: string, over: Record<string, unknown> = {}) => {
    const [firstName, lastName] = name.split(' ');
    return fixturePerson(i, {
      id,
      userId,
      displayName: name,
      firstName,
      lastName,
      nameNormalized: name.toLowerCase(),
      currentOrganizationRaw: 'Figma',
      currentTitle: 'Design Lead',
      strength: 0,
      linkedinConnectedOn: undefined,
      lastInteractionAt: undefined,
      ...over,
    });
  };
  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

  it('no way to them: one heading, a dashed card to start from, then who can be reached at the same company', async () => {
    await db.people.bulkPut([
      at(40, 'f_theo', 'Theo Larsen'),
      at(41, 'f_omar', 'Omar Aziz', { strength: 0.6, connectorReason: 'email', connectorStrength: 0.6 }),
    ]);
    await mount('/map?reach=f_theo');
    await settle(80);
    expect(q('reach-heading')!.textContent).toBe('No warm way to Theo yet');
    const target = q('cold-target')!;
    expect(target.textContent).toContain('Theo Larsen');
    expect(target.textContent).toContain('Design Lead');
    expect(target.querySelector('[data-testid="cold-write"]')).not.toBeNull();
    const beside = [...host.querySelectorAll('[data-testid="way-beside"]')];
    expect(beside.map((b) => b.getAttribute('data-person'))).toEqual(['f_omar']);
    expect(beside[0]!.textContent).toContain('Also at Figma');
    expect(q('reach-open-page')!.textContent).toBe("Open Theo's page");
    expect(q('reach-open-page')!.getAttribute('href')).toBe('/people/f_theo');
    expect(host.querySelectorAll('[data-testid="map-pool"]')).toHaveLength(1);
    expect(q('map-panel')!.textContent).not.toMatch(/[!—–]|Close to/);
    // the round button adds them, then says they are in
    await act(async () => q('reach-add-pipeline')!.click());
    await settle();
    expect(q('reach-in-pipeline')).not.toBeNull();
  });

  it('with ways: closed cards are about who would be asked, and writing to them yourself is one of them', async () => {
    await db.people.bulkPut([
      at(50, 's_felix', 'Felix Garcia', { strength: 0.05, linkedinConnectedOn: '2026-01-10' }),
      at(51, 's_maya', 'Maya Chen', {
        currentOrganizationRaw: 'Ramp',
        strength: 0.8,
        connectorReason: 'email',
        connectorStrength: 0.8,
      }),
    ]);
    await db.edges.put({
      id: 's_felix|s_maya',
      userId,
      personAId: 's_felix',
      personBId: 's_maya',
      type: 'co_tenure',
      weight: 0.8,
      confidence: 0.9,
      kinds: ['co_tenure'],
      evidence: {},
    });
    await mount('/map?reach=s_felix');
    await settle(80);
    expect(q('reach-heading')!.textContent).toBe('Best ways to Felix');
    const cards = [...host.querySelectorAll<HTMLElement>('[data-testid="reach-path"]')];
    expect(cards).toHaveLength(2);
    expect(cards[0]!.textContent).toContain('Ask Maya for an intro');
    expect(cards[1]!.textContent).toContain('Felix, directly');
    expect(q('no-way-to')).toBeNull();
    act(() => cards[1]!.querySelector<HTMLElement>('[data-route-pick]')!.click());
    expect(cards[0]!.textContent).toContain('Maya Chen');
    expect(cards[0]!.textContent).toMatch(/Your (strong|close) tie/);
  });
});
