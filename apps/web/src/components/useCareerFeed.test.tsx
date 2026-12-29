import type { Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { feedPool, stepRank } from '../engine/careerFeed';
import type { DiscoverCard } from '../engine/discoverFeed';
import { ToastProvider } from '../ui';

const h = vi.hoisted(() => ({
  view: vi.fn(),
  more: vi.fn(),
  dismiss: vi.fn(async () => true),
  intro: vi.fn(),
  compose: vi.fn(),
  go: vi.fn(),
}));
vi.mock('../engine/drafts', () => ({ requestIntro: h.intro, composeDraft: h.compose }));
vi.mock('react-intersection-observer', () => ({
  useInView: () => ({ ref: () => undefined, inView: true }),
}));
vi.mock('../engine/discoverFeed', () => ({
  discoverView: h.view,
  loadMoreDiscover: h.more,
  actOnFound: vi.fn(),
  dismissFound: vi.fn(async () => true),
  restoreFound: vi.fn(async () => true),
}));
vi.mock('../engine/recommend', async (orig) => ({
  ...(await orig<typeof import('../engine/recommend')>()),
  dismissRecommendation: h.dismiss,
  restoreRecommendation: vi.fn(async () => true),
}));

import { SuggestionStrip } from './SuggestionStrip';
import { useCareerFeed } from './useCareerFeed';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const user = { id: 'u1' } as User;
const NAMES = [
  'Ada Lovelace',
  'Grace Hopper',
  'Alan Turing',
  'Mary Jackson',
  'Linus Torvalds',
  'Margaret Hamilton',
  'Dennis Ritchie',
];
const card = (i: number, over: Partial<DiscoverCard> = {}): DiscoverCard => {
  const name = NAMES[i]!;
  const [first] = name.split(' ');
  return {
    kind: 'network',
    id: `p${i}`,
    rec: { id: `r${i}`, status: 'new' },
    person: {
      id: `p${i}`,
      displayName: name,
      firstName: first,
      currentTitle: 'Engineer',
      currentOrganizationRaw: 'Stripe',
    } as Person,
    name,
    why: [{ kind: 'goal', text: 'Works at Stripe, a company you want.', strength: 80, anchor: 'goal' }],
    points: [],
    metrics: { match: 0.5, reach: 0.5, odds: 0.5, score: 1 - i / 10 },
    action: 'write',
    ...over,
  } as unknown as DiscoverCard;
};

function Harness() {
  const career = useCareerFeed(user, h.go);
  const at = useLocation();
  return (
    <>
      <SuggestionStrip label="Next steps" items={career.items} more={career.more} testId="strip" />
      <output data-testid="at">{`${at.pathname}${at.search}`}</output>
    </>
  );
}

let unmount: (() => void) | undefined;
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
async function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <Harness />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle(30);
}

describe('the career feed after the next actions', () => {
  beforeEach(() => {
    h.view.mockReset();
    h.more.mockReset();
    h.dismiss.mockClear();
    h.go.mockClear();
    h.compose.mockReset();
    h.compose.mockResolvedValue({ kind: 'draft', draft: { id: 'o1' }, reopened: false });
  });
  afterEach(() => unmount?.());

  it('keeps the pool strongest first, each person once, with no half names and no save-only strangers', () => {
    const dup = card(0, { id: 'p0' });
    const partial = card(1, { name: 'Grace H.' });
    const far = { ...card(2), kind: 'found', action: 'save', entry: {} } as unknown as DiscoverCard;
    const pool = feedPool(
      { suggestions: [card(3)], feed: [card(0), dup, partial, far, card(4)] },
      new Set(['p4']),
    );
    expect(pool.map((c) => c.id)).toEqual(['p0', 'p3']);
  });

  it('shows six at a time as the end comes into view, then asks for more, then says so plainly', async () => {
    h.view.mockResolvedValue({ suggestions: [], feed: NAMES.map((_, i) => card(i)) });
    h.more.mockResolvedValue({ status: 'budget' });
    await mount();
    expect(document.body.querySelectorAll('[data-testid="strip-card"]').length).toBe(7);
    expect(h.more).toHaveBeenCalledTimes(1);
    expect(q('strip-end')?.textContent).toBe('That is all for today. More people come in tomorrow.');
    expect(document.body.textContent).not.toMatch(/[–—!]/);
  });

  it('leads with people who match the goals and know many of the same people, both at once', () => {
    const c = (match: number, n: number | undefined, kind = 'found') =>
      ({
        ...card(0),
        kind,
        ...(kind === 'found' ? { entry: { mutualCount: n } } : { shared: n }),
        metrics: { match, reach: 0, odds: 0, score: 0 },
      }) as unknown as DiscoverCard;
    const best = stepRank(c(0.8, 40));
    // a great match nobody shares, and a crowd in common with a poor match, both come after
    expect(best).toBeGreaterThan(stepRank(c(0.95, 0)));
    expect(best).toBeGreaterThan(stepRank(c(0.3, 200)));
    // no count known: the match decides, between many shared and none
    expect(stepRank(c(0.8, undefined))).toBeGreaterThan(stepRank(c(0.8, 0)));
    expect(stepRank(c(0.8, undefined))).toBeLessThan(best);
    expect(stepRank(c(0.8, undefined))).toBeGreaterThan(stepRank(c(0.6, undefined)));
    // two friends who know them well count for more than two of LinkedIn's
    expect(stepRank(c(0.8, 2, 'network'))).toBeGreaterThan(stepRank(c(0.8, 2)));
  });

  it('a card that would have started a warm-up opens the message to read, and starts nothing', async () => {
    h.view.mockResolvedValue({ suggestions: [], feed: [card(1, { action: 'warm_up' } as never)] });
    h.more.mockResolvedValue({ status: 'exhausted' });
    await mount();
    const go = document.body.querySelector<HTMLElement>('[data-testid="strip-do"]')!;
    expect(go.getAttribute('aria-label')).toBe('Write to Grace Hopper');
    await act(async () => go.click());
    await settle(5);
    expect(h.compose).toHaveBeenCalledWith(user, 'p1', 'outreach', { channel: 'linkedin' });
    expect(h.go).toHaveBeenCalledWith({ row: 'o1' });
    // no page opens, and they leave the strip: their draft is in the list now
    expect(q('at')?.textContent).toBe('/');
    expect(document.body.querySelector('[data-testid="strip-card"]')).toBeNull();
  });

  it('puts a person away from their tile and teaches Orbit why', async () => {
    h.view.mockResolvedValue({ suggestions: [], feed: NAMES.slice(0, 2).map((_, i) => card(i)) });
    h.more.mockResolvedValue({ status: 'exhausted' });
    await mount();
    const dismiss = document.body.querySelector<HTMLElement>('[data-testid="strip-dismiss"]')!;
    await act(async () => dismiss.click());
    await settle(5);
    expect(h.dismiss).toHaveBeenCalledWith('u1', 'r0', 'not_now');
    expect(document.body.querySelectorAll('[data-testid="strip-card"]').length).toBe(1);
  });

  it('an intro to someone in the network is drafted at once and opens on its card, never the map', async () => {
    const ines = { id: 'f1', firstName: 'Ines', displayName: 'Ines Diaz' } as Person;
    h.view.mockResolvedValue({
      suggestions: [],
      feed: [card(0, { action: 'intro', introducer: ines } as never)],
    });
    h.more.mockResolvedValue({ status: 'exhausted' });
    h.intro.mockResolvedValue({ suggestion: { id: 's9' }, existed: false });
    await mount();
    const go = document.body.querySelector<HTMLElement>('[data-testid="strip-do"]')!;
    await act(async () => go.click());
    await settle(5);
    expect(h.intro).toHaveBeenCalledWith(user, 'f1', 'p0', { path: { score: 0.5 } });
    expect(h.go).toHaveBeenCalledWith({ row: 's9' });
    expect(q('at')?.textContent).toBe('/');
  });

  it('a first message to someone in the network is written and opens on this page', async () => {
    h.view.mockResolvedValue({ suggestions: [], feed: [card(1)] });
    h.more.mockResolvedValue({ status: 'exhausted' });
    await mount();
    const go = document.body.querySelector<HTMLElement>('[data-testid="strip-do"]')!;
    await act(async () => go.click());
    await settle(5);
    expect(h.compose).toHaveBeenCalledWith(user, 'p1', 'outreach', { channel: 'linkedin' });
    expect(h.go).toHaveBeenCalledWith({ row: 'o1' });
    // no page opens, and they leave the strip: their draft is in the list now
    expect(q('at')?.textContent).toBe('/');
    expect(document.body.querySelector('[data-testid="strip-card"]')).toBeNull();
  });

  it('someone with no way to reach them has no draft: their page asks for one', async () => {
    h.view.mockResolvedValue({ suggestions: [], feed: [card(1)] });
    h.more.mockResolvedValue({ status: 'exhausted' });
    h.compose.mockResolvedValue({ kind: 'no_way_to_reach' });
    await mount();
    await act(async () => document.body.querySelector<HTMLElement>('[data-testid="strip-do"]')!.click());
    await settle(5);
    expect(h.go).toHaveBeenCalledWith({ page: '/people/p1?draft=outreach' });
  });

  it('shows nothing at all when there is no one and nothing more to find', async () => {
    h.view.mockResolvedValue({ suggestions: [], feed: [] });
    h.more.mockResolvedValue({ status: 'not_connected' });
    await mount();
    expect(q('strip')).toBeNull();
  });
});
