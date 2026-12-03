import type { TargetCompany } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Guess } from '../../engine/mapSearch';

const h = vi.hoisted(() => ({
  add: vi.fn(async () => ({ added: ['Airbnb'], duplicates: [] })),
  ready: true,
}));
vi.mock('../../engine/targets', () => ({ addTargetCompanies: h.add }));
vi.mock('../../engine/linkedinSearch', () => ({ linkedInLookupReady: async () => h.ready }));
vi.mock('../CompanyPeopleFound', async () => {
  const { createElement } = await import('react');
  return {
    CompanyPeopleFound: (p: { company: string; search?: boolean }) =>
      createElement('div', { 'data-testid': 'people-found', 'data-search': String(p.search) }, p.company),
  };
});

import { NoMatch, SEARCH_HINT } from './NoMatch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const user = { id: 'u1' };
const tc = (nameRaw: string): TargetCompany =>
  ({ id: 't1', userId: 'u1', nameRaw, priority: 2, status: 'researching' }) as TargetCompany;

/**
 * The one answer to a search that found no one: a company the student knows no one at (what can be done about it), a
 * name that is not in the network, a role search with no match, and a misspelling close to someone.
 */
describe('the Map no-match card', () => {
  let host: HTMLDivElement;
  let root: Root;
  let guessed: Guess[];
  let dropped: TargetCompany[];

  const show = async (
    view: Parameters<typeof NoMatch>[0]['view'],
    o: { roles?: boolean; tcs?: TargetCompany[] } = {},
  ) => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <NoMatch
            view={view}
            user={user}
            tcs={o.tcs ?? []}
            roles={o.roles ?? false}
            onGuess={(g) => guessed.push(g)}
            onDropTarget={(t) => dropped.push(t)}
          />
        </MemoryRouter>,
      ),
    );
    for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  };
  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
  const text = () => host.textContent ?? '';

  beforeEach(() => {
    guessed = [];
    dropped = [];
    h.add.mockClear();
    h.ready = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('a company with no one known is one message, with what can be done about it', async () => {
    await show({ kind: 'company', q: 'airbnb', guesses: [] });
    expect(host.querySelectorAll('[data-testid="map-no-match"]')).toHaveLength(1);
    expect(text()).toContain('You do not know anyone at Airbnb yet');
    expect(q('map-no-match-target')?.textContent).toContain('Add to targets');
    expect(q('map-no-match-alumni')?.textContent).toContain('Find alumni there');
    expect(q('map-no-match-alumni')?.getAttribute('href')).toBe('/discover?q=Airbnb%20alumni');
    // the lookup of who works there is the student's to start
    expect(q('people-found')?.getAttribute('data-search')).toBe('false');
    expect(text()).not.toMatch(/[—–!]/);
  });

  it('See roles shows only when Roles is on for the student', async () => {
    await show({ kind: 'company', q: 'Airbnb', guesses: [] }, { roles: false });
    expect(q('map-no-match-roles')).toBeNull();
    await show({ kind: 'company', q: 'Airbnb', guesses: [] }, { roles: true });
    expect(q('map-no-match-roles')?.textContent).toBe('See roles at Airbnb');
    expect(q('map-no-match-roles')?.getAttribute('href')).toBe('/roles?q=Airbnb');
  });

  it('Add to targets adds the company', async () => {
    await show({ kind: 'company', q: 'Airbnb', guesses: [] });
    await act(async () => {
      (q('map-no-match-target') as HTMLButtonElement).click();
    });
    expect(h.add).toHaveBeenCalledWith('u1', 'Airbnb');
  });

  it('a company already on the targets says so, and the button takes it off', async () => {
    await show({ kind: 'company', q: 'Airbnb', guesses: [] }, { tcs: [tc('Airbnb')] });
    expect(q('map-no-match-target')?.textContent).toContain('On your targets');
    expect(q('map-no-match-target')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      (q('map-no-match-target') as HTMLButtonElement).click();
    });
    expect(dropped.map((t) => t.id)).toEqual(['t1']);
    expect(h.add).not.toHaveBeenCalled();
  });

  it('a name not in the network says so and what the box takes, with no Connect LinkedIn when it is connected', async () => {
    await show({ kind: 'person', q: 'Zra Fischer', guesses: [] });
    expect(text()).toContain('No one named “Zra Fischer” in your network yet');
    expect(text()).toContain(SEARCH_HINT);
    expect(q('map-no-match-connect')).toBeNull();
    expect(text()).not.toMatch(/[—–!]/);
  });

  it('Connect LinkedIn shows only when LinkedIn is not connected', async () => {
    h.ready = false;
    await show({ kind: 'person', q: 'Zra Fischer', guesses: [] });
    expect(q('map-no-match-connect')?.textContent).toBe('Connect LinkedIn to search everyone.');
    expect(q('map-no-match-connect')?.querySelector('a')?.getAttribute('href')).toBe(
      '/settings/integrations',
    );
  });

  it('a misspelling close to someone asks "Did you mean", and picking the name goes there', async () => {
    const g: Guess = { kind: 'person', id: 'p_maya', label: 'Maya Chen' };
    await show({ kind: 'person', q: 'Maya Chn', guesses: [g] });
    expect(q('map-did-you-mean')?.textContent).toBe('Did you mean Maya Chen?');
    await act(async () => {
      (q('map-guess') as HTMLButtonElement).click();
    });
    expect(guessed).toEqual([g]);
  });

  it('several guesses are a short list, each a button', async () => {
    const gs: Guess[] = [
      { kind: 'person', id: 'p1', label: 'Maya Chen' },
      { kind: 'person', id: 'p2', label: 'Maya Chu' },
    ];
    await show({ kind: 'company', q: 'Maya Chn', guesses: gs });
    expect(host.querySelectorAll('[data-testid="map-guess"]')).toHaveLength(2);
    expect(text()).not.toContain('You do not know anyone');
  });

  it('a role search that matched no one says how it was read', async () => {
    await show({ kind: 'ask', q: 'designer at Zzqx', reading: 'designer at Zzqx' });
    expect(text()).toContain('No one you know matches “designer at Zzqx”');
    expect(text()).toContain('Read as designer at Zzqx.');
    expect(text()).not.toMatch(/[—–!]/);
  });
});
