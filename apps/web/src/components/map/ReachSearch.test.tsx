import type { Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { forgetAccountLinkedInReader } from '../../engine/enrichment/sources';
import type { ReachCandidate } from '../../engine/graph';
import type { FoundView } from '../../engine/linkedinSearch';
import { setUnipileUrlForTests } from '../../integrations/unipile';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ReachSearch } from './ReachSearch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The Map's search with an Orbit account: LinkedIn is linked on Orbit's server, not in the browser, and the box must
 * still search everyone on LinkedIn. It used to read only a browser-side link, so a signed-in student with LinkedIn
 * connected was told to connect LinkedIn and was never shown anyone outside their network.
 */
describe('the Map search with an Orbit account', () => {
  let api: FakeOrbitApi;
  let user: User;
  let host: HTMLDivElement;
  let root: Root;
  let picked: FoundView[];
  let pickedMine: ReachCandidate[];
  let submitted: string[];

  const settle = async (ms = 60) => {
    for (let i = 0; i < ms / 5; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  };
  const show = async (query: string, compact = false) => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReachSearch
            user={user}
            query={query}
            onQuery={() => undefined}
            network={[]}
            byId={new Map()}
            onPick={(c) => pickedMine.push(c)}
            onPickLinkedIn={(f) => picked.push(f)}
            onSubmit={(q) => submitted.push(q)}
            autoFocus={false}
            compact={compact}
          />
        </MemoryRouter>,
      ),
    );
  };
  const text = () => host.textContent ?? '';

  beforeEach(async () => {
    await wipeDatabase();
    ({ api, user } = await signInToFakeApi());
    picked = [];
    pickedMine = [];
    submitted = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    setUnipileUrlForTests(undefined);
    forgetAccountLinkedInReader();
    await leaveFakeApi();
  });

  it('with LinkedIn linked on the server: no "Connect LinkedIn", and a typed name finds people outside the network', async () => {
    api.state.linkedin = {
      status: 'active',
      relations: 120,
      found: [
        { memberId: 'm_far', name: 'Priya Raman', headline: 'Partner at Northwind Capital', distance: 3 },
        { memberId: 'm_out', name: 'Priya Desai', headline: 'Founder at Kiln' },
      ],
    };
    await show('');
    await settle();
    expect(text()).not.toContain('Connect LinkedIn');
    await show('Priya');
    // the search waits for a pause in typing
    await settle(900);
    const results = [...host.querySelectorAll('[data-testid="map-linkedin-result"]')];
    expect(results.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Priya Raman'),
      expect.stringContaining('Priya Desai'),
    ]);
    expect(results[0]!.textContent).toContain('3rd');
    expect(results[0]!.textContent).not.toContain('Add');
    expect(api.state.linkedin.searches).toEqual(['priya']);
    // picking one hands it to the Map, which adds them to People
    await act(async () => {
      results[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(picked.map((p) => p.name)).toEqual(['Priya Desai']);
  });

  it('with no LinkedIn linked anywhere: says to connect it', async () => {
    await show('');
    await settle();
    expect(text()).toContain('Connect LinkedIn to search everyone.');
  });

  it("says so when today's searches are used up, without telling a connected student to connect", async () => {
    api.state.linkedin = { status: 'active', relations: 120, searchReason: 'limit' };
    // (another name than the test above: one answer per name is kept for the session)
    await show('Marcus');
    await settle(900);
    expect(host.querySelector('[data-testid="map-linkedin-note"]')?.textContent).toBe(
      "That's today's LinkedIn searches. They come back tomorrow.",
    );
    expect(text()).not.toContain('Connect LinkedIn');
    expect(text()).not.toMatch(/[—–!]/);
  });

  /** Fourteen Reddys, LinkedIn's spelling guesses first, as LinkedIn lists them for "sanya reddy". */
  const REDDYS: { memberId: string; name: string; headline?: string; distance?: number }[] = [
    { memberId: 'r_sasya', name: 'Sasya Reddy', headline: 'Data Analyst at Deloitte', distance: 2 },
    { memberId: 'r_bxp', name: 'Sanya Reddy', headline: 'Accounting Co-op at BXP', distance: 2 },
    { memberId: 'r_satya', name: 'Satya Reddy', headline: 'Software Engineer at Microsoft', distance: 3 },
    ...['Saniya', 'Sonia', 'Sanjana', 'Surya', 'Sania', 'Shreya', 'Sandhya', 'Sahana'].map((first, i) => ({
      memberId: `r_${first.toLowerCase()}`,
      name: `${first} Reddy`,
      distance: i === 3 ? 1 : 3,
    })),
    { memberId: 'r_build', name: 'Sanya Reddy', headline: 'exploring + building', distance: 2 },
    { memberId: 'r_sathvik', name: 'Sathvik Reddy', distance: 3 },
    { memberId: 'r_sneha', name: 'Sneha Reddy', distance: 2 },
  ];
  const rows = () =>
    [...host.querySelectorAll('[data-testid="map-linkedin-result"]')].map((r) => r.textContent ?? '');
  const submit = () =>
    act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

  it('shows ten, the exact name first with each degree, and See more pages on in place with one more search', async () => {
    api.state.linkedin = { status: 'active', relations: 120, found: REDDYS };
    await show('sanya reddy');
    await settle(900);
    expect(rows()).toHaveLength(10);
    expect(rows()[0]).toContain('Sanya Reddy');
    expect(rows()[0]).toContain('Accounting Co-op at BXP');
    expect(rows()[0]).toContain('2nd');
    expect(rows()[1]).toContain('Sasya Reddy');
    expect(rows()[2]).toContain('3rd');
    expect(rows().some((r) => r.includes('Surya Reddy') && r.includes('1st'))).toBe(true);
    // the first look is one search
    expect(api.state.linkedin.searches).toEqual(['sanya reddy']);
    const more = host.querySelector<HTMLButtonElement>('[data-testid="map-linkedin-more"]');
    expect(more?.textContent).toBe('See more');
    await act(async () => more!.click());
    await settle(200);
    // the rest, below, with the other Sanya Reddy up with the first: one more search, nothing else
    expect(rows()).toHaveLength(14);
    expect(rows()[1]).toContain('exploring + building');
    expect(api.state.linkedin.searches).toEqual(['sanya reddy', 'sanya reddy']);
    expect(host.querySelector('[data-testid="map-linkedin-more"]')).toBeNull();
    expect(submitted).toEqual([]);
    expect(text()).not.toMatch(/[—–!]/);
  });

  it('a pasted profile of someone in People shows them, LinkedIn or not, and Enter opens their routes', async () => {
    await db.people.put({
      id: 'p_sanya',
      userId: user.id,
      displayName: 'Sanya Reddy',
      firstName: 'Sanya',
      lastName: 'Reddy',
      isHuman: true,
      strength: 40,
      currentTitle: 'Accounting Co-op',
      currentOrganizationRaw: 'BXP',
      linkedinUrl: 'https://www.linkedin.com/in/sanya-reddy-bxp',
      linkedinSlug: 'sanya-reddy-bxp',
    } as Person);
    await show('https://m.linkedin.com/in/Sanya-Reddy-BXP/?utm_source=share');
    await settle(600);
    const mine = [...host.querySelectorAll('[data-testid="map-suggestion"]')];
    expect(mine.map((r) => r.textContent)).toEqual([expect.stringContaining('Accounting Co-op at BXP')]);
    expect(text()).not.toContain("couldn't open");
    expect(api.state.linkedin.searches ?? []).toEqual([]);
    await submit();
    expect(pickedMine.map((c) => c.id)).toEqual(['p_sanya']);
    expect(submitted).toEqual([]);
  });

  it('a pasted profile of someone new is looked up on LinkedIn as one row; picking it shows how to reach them', async () => {
    api.state.linkedin = { status: 'active', relations: 120 };
    const PROXY = 'https://proxy.test';
    setUnipileUrlForTests(PROXY);
    const asked: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!String(url).startsWith(PROXY)) throw new Error(`unexpected ${url}`);
      asked.push(JSON.parse(String(init.body ?? '{}')));
      return new Response(
        JSON.stringify({
          ok: true,
          profile: {
            providerId: 'ACoAAreddysanya0000000000000',
            publicIdentifier: 'reddysanya',
            firstName: 'Sanya',
            lastName: 'Reddy',
            headline: 'exploring + building',
            distance: 2,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    await show('www.linkedin.com/in/reddysanya/');
    await settle(900);
    expect(rows()).toEqual([expect.stringContaining('exploring + building')]);
    expect(rows()[0]).toContain('2nd');
    // one profile read, no name search
    expect(asked).toEqual([expect.objectContaining({ identifier: 'reddysanya', sections: [] })]);
    expect(api.state.linkedin.searches ?? []).toEqual([]);
    await act(async () => {
      host
        .querySelector('[data-testid="map-linkedin-result"]')!
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(picked.map((f) => f.memberId)).toEqual(['ACoAAreddysanya0000000000000']);
    // looking adds nobody: the Map's own Add to To contact stays the choice
    expect(await db.people.count()).toBe(0);
    expect(await db.chats.count()).toBe(0);
  });

  it('a pasted profile of someone new without LinkedIn says to connect it, with Connect', async () => {
    await show('https://www.linkedin.com/in/someone-new-here');
    await settle(600);
    expect(host.querySelector('[data-testid="profile-link-note"]')?.textContent).toBe(
      'Connect LinkedIn to look up this profile. Connect',
    );
    expect(host.querySelector('[data-testid="profile-link-connect"]')?.getAttribute('href')).toBe(
      '/settings/integrations',
    );
    // never read as a job posting
    await submit();
    expect(submitted).toEqual([]);
  });

  it('once someone is chosen the matches stay closed: back on the page or the tab, only typing brings them up', async () => {
    api.state.linkedin = { status: 'active', relations: 120, found: REDDYS };
    // the page comes back with the words still in the box, before the choice below has loaded
    await show('sanya reddy');
    await settle(900);
    expect(rows().length).toBeGreaterThan(0);
    // the choice loads: the list goes
    await show('sanya reddy', true);
    await settle(60);
    expect(rows()).toHaveLength(0);
    // the tab takes the box's focus back: still closed
    const input = host.querySelector<HTMLInputElement>('[data-testid="reach-input"]')!;
    await act(async () => input.dispatchEvent(new FocusEvent('focus')));
    await act(async () => input.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await settle(60);
    expect(rows()).toHaveLength(0);
  });
});
