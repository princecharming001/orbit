import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixturePerson } from '../chat/testing/fixtures';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { MapPage } from './MapPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// the map measures itself and draws on a canvas: jsdom has neither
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
HTMLCanvasElement.prototype.getContext = (() =>
  null) as unknown as typeof HTMLCanvasElement.prototype.getContext;

let host: HTMLDivElement;
let root: Root | undefined;
let userId: string;

const settle = async (n = 60) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};

async function search(q: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  // the Map searches words carried in its link at once, as if typed
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[`/map?reach=1&q=${encodeURIComponent(q)}`]}>
        <SessionProvider>
          <ToastProvider>
            <MapPage />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}
const panel = () => host.querySelector('[data-testid="map-panel"]')?.textContent ?? '';
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);

const person = (i: number, name: string, over: Record<string, unknown> = {}) => {
  const [firstName, lastName] = name.split(' ');
  return fixturePerson(i, {
    id: `s_${firstName!.toLowerCase()}`,
    userId,
    displayName: name,
    firstName,
    lastName,
    nameNormalized: name.toLowerCase(),
    lastInteractionAt: new Date().toISOString(),
    ...over,
  });
};
const school = (personId: string, nameRaw: string, field?: string) => ({
  id: `edu_${personId}`,
  userId,
  personId,
  kind: 'education' as const,
  nameRaw,
  field,
  isCurrent: false,
  source: 'linkedin_profile' as const,
});

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  const u = await createLocalUser({
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    onboardingCompletedAt: new Date().toISOString(),
  });
  userId = u.id;
  await setCurrentUserId(u.id);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  document.body.innerHTML = '';
});

describe('the Map search reads a description, not a name', () => {
  it('"math majors at berkeley" lists the Berkeley math majors, read as such', async () => {
    await db.people.bulkPut([
      person(1, 'Ada Lovelace', { currentTitle: 'Quant', currentOrganizationRaw: 'Jane Street' }),
      person(2, 'Cy Young', { currentTitle: 'Analyst', currentOrganizationRaw: 'Evercore' }),
      person(3, 'Ben Okafor', { headline: 'Math @ UC Berkeley', currentOrganizationRaw: 'UC Berkeley' }),
    ]);
    await db.affiliations.bulkPut([
      school('s_ada', 'University of California, Berkeley', 'Applied Mathematics'),
      school('s_cy', 'UC Berkeley', 'Economics'),
    ]);
    await search('math majors at berkeley');
    const found = q('map-ask-found');
    expect(found).not.toBeNull();
    expect(found!.textContent).toContain('Read as Berkeley math majors.');
    expect(found!.textContent).toContain('Ada Lovelace');
    expect(found!.textContent).toContain('Ben Okafor');
    expect(found!.textContent).not.toContain('Cy Young');
    expect(q('map-no-match')).toBeNull();
  });

  it('nobody matching says what it looked for, and who it could not settle', async () => {
    await db.people.bulkPut([
      person(1, 'Eve Park', { headline: 'Student at UC Berkeley' }),
      person(2, 'Cy Young', { currentTitle: 'Analyst', currentOrganizationRaw: 'Evercore' }),
    ]);
    await db.affiliations.bulkPut([school('s_cy', 'UC Berkeley', 'Economics')]);
    await search('math majors at berkeley');
    const card = q('map-no-match')!;
    expect(card.textContent).toContain('No Berkeley math majors in your people yet');
    expect(card.textContent).not.toContain('No one you know matches');
    expect(card.textContent).not.toContain('anyone at Berkeley');
    expect(q('map-no-match-unsure')!.textContent).toContain(
      '1 person went to Berkeley, but their major is not on file.',
    );
    // listed on request, apart from the matches
    await act(async () => (q('map-no-match-show-unsure') as HTMLButtonElement).click());
    await settle(5);
    const list = q('map-ask-unsure-list')!;
    expect(list.textContent).toContain('Major not on file');
    expect(list.textContent).toContain('Eve Park');
    expect(list.textContent).not.toContain('Cy Young');
    expect(q('map-no-match')).toBeNull();
  });

  it('a name is still a name', async () => {
    await db.people.bulkPut([person(1, 'Matthew Kwong', { currentOrganizationRaw: 'Stripe' })]);
    await search('Matthew Kwong');
    expect(q('map-ask-found')).toBeNull();
    expect(panel()).not.toContain('Read as');
    expect(panel()).toContain('Matthew Kwong');
  });
});
