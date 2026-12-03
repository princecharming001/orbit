import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { forgetAccountLinkedInReader } from '../../engine/enrichment/sources';
import type { ReachCandidate } from '../../engine/graph';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { ReachSearch } from './ReachSearch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PRIYAS: ReachCandidate[] = [
  { kind: 'person', id: 'p_raman', label: 'Priya Raman', sub: 'Partner at Northwind', score: 70 },
  { kind: 'person', id: 'p_hassan', label: 'Priya Hassan', sub: 'Engineer at Stripe', score: 60 },
];

/**
 * The Map's box reads more than names: "engineer at Stripe" is a row of its own (the people it finds), Enter lists
 * them, and a pointer resting on a name never decides what Enter opens.
 */
describe('the Map search box with an ask and a mouse', () => {
  let user: User;
  let host: HTMLDivElement;
  let root: Root;
  let submitted: string[];
  let picked: string[];

  const show = async (query: string, o: { network?: ReachCandidate[]; reading?: string } = {}) => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReachSearch
            user={user}
            query={query}
            onQuery={() => undefined}
            network={o.network ?? []}
            byId={new Map()}
            onPick={(c) => picked.push(c.id)}
            onPickLinkedIn={() => undefined}
            onSubmit={(q) => submitted.push(q)}
            autoFocus={false}
            ask={o.reading ? { reading: o.reading } : undefined}
          />
        </MemoryRouter>,
      ),
    );
    // let the LinkedIn readiness check settle
    for (let i = 0; i < 6; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  };
  const submit = () =>
    act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  const text = () => host.textContent ?? '';

  beforeEach(async () => {
    await wipeDatabase();
    ({ user } = await signInToFakeApi());
    submitted = [];
    picked = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    act(() => root.unmount());
    host.remove();
    forgetAccountLinkedInReader();
    await leaveFakeApi();
  });

  it('shows the ask as the first row, in plain words, and picking it lists the people', async () => {
    await show('software engineer at Stripe', { reading: 'software engineer at Stripe' });
    const row = host.querySelector('[data-testid="map-ask-row"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain('People in your network');
    expect(row!.textContent).toContain('software engineer at Stripe');
    expect(row!.textContent).toContain('People');
    await act(async () => {
      row!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(submitted).toEqual(['software engineer at Stripe']);
    expect(picked).toEqual([]);
  });

  it('Enter with the ask showing lists the people, not the first name', async () => {
    await show('engineer at Stripe', { network: PRIYAS.slice(1), reading: 'engineer at Stripe' });
    await submit();
    expect(submitted).toEqual(['engineer at Stripe']);
    expect(picked).toEqual([]);
  });

  it('a pointer resting on a name does not decide Enter: Priya + Enter is the pick list, not Priya Hassan', async () => {
    await show('Priya', { network: PRIYAS });
    const rows = [...host.querySelectorAll('[data-testid="map-suggestion"]')];
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Priya Raman'),
      expect.stringContaining('Priya Hassan'),
    ]);
    await act(async () => {
      for (const type of ['mouseover', 'mouseenter', 'mousemove'])
        rows[1]!.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    });
    expect(rows[1]!.getAttribute('aria-selected')).toBe('false');
    await submit();
    expect(picked).toEqual([]);
    expect(submitted).toEqual(['Priya']);
  });

  it('with nothing in the network yet, says so once, in one short line', async () => {
    await show('Zra Fischer');
    const empty = host.querySelector('[data-testid="map-suggestions-empty"]');
    expect(empty?.textContent).toBe('No match in your network yet. Press Enter.');
    expect(text()).not.toMatch(/[—–!]/);
  });
});
