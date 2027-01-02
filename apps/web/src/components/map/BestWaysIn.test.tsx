import type { Person, ReachPath } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanyPerson, WarmReachPath } from '../../engine/graph';
import { knownThere, strongestWaysIn, type WaysIn } from '../../engine/waysIn';
import { BestWaysIn } from './BestWaysIn';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person = (id: string, displayName: string, currentTitle?: string) =>
  ({
    id,
    displayName,
    firstName: displayName.split(' ')[0],
    strength: 0.1,
    currentTitle,
  }) as unknown as Person;

const yash = person('p_yash', 'Yash Mehta');
const ines = person('p_ines', 'Ines Rahman');
// the people the Map has on it; the people at the company come with their ways in
const people = new Map([yash, ines].map((p) => [p.id, p]));

const hop = (from: Person | 'user', to: Person, weight: number) => ({
  fromId: from === 'user' ? 'user' : from.id,
  toId: to.id,
  weight,
  type: 'linkedin_mutual',
  text:
    from === 'user'
      ? `You and ${to.firstName} emailed 14 times`
      : `${from.firstName} is connected to ${to.firstName} on LinkedIn`,
});

/** Someone at the company with the route the Map shows for them: through `via`, or the student's own tie. */
const at = (target: Person, via: Person[], score: number): CompanyPerson => {
  const stops = [...via, target];
  const path = {
    score,
    band: score >= 0.5 ? 'strong' : score >= 0.25 ? 'possible' : 'long_shot',
    hops: stops.map((p, i) => hop(i === 0 ? 'user' : stops[i - 1]!, p, i === 0 ? Math.max(score, 0.6) : 0.6)),
  } as ReachPath as WarmReachPath;
  if (!via.length) path.hops[0]!.weight = score;
  return {
    person: target,
    team: 'engineering',
    alum: false,
    route: {
      kind: via.length ? 'warm' : 'direct',
      path,
      score,
      band: path.band,
      line: '',
      via: via[0] ? { id: via[0].id, name: via[0].firstName } : undefined,
    },
    action: via.length ? 'ask' : 'write',
  };
};

const nishita = at({ ...person('p_nishita', 'Nishita Rao', 'Software Engineer'), strength: 0.55 }, [], 0.55);
const sree = at(person('p_sree', 'Sree Iyer', 'Product Manager'), [], 0.44);
const shrey = at(person('p_shrey', 'Shrey Katyal', 'Software Engineer'), [yash], 0.22);
const faint = (n: number) => at(person(`p_f${n}`, `Faint ${n} Stone`), [], 0.12);

describe('BestWaysIn', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const handlers = () => ({ onAsk: vi.fn(), onWrite: vi.fn(), onOpen: vi.fn() });
  const show = async (
    ways: WaysIn,
    h = handlers(),
    extra: Partial<Parameters<typeof BestWaysIn>[0]> = {},
  ) => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <BestWaysIn
            ways={ways}
            named={(id) => people.get(id)}
            reasons={false}
            fallback={<div data-testid="people-found">People at Google</div>}
            {...h}
            {...extra}
          />
        </MemoryRouter>,
      ),
    );
    return h;
  };
  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const cards = () => [...host.querySelectorAll('[data-testid="way-in"]')] as HTMLElement[];
  const names = (card: HTMLElement) =>
    [...card.querySelectorAll('[data-testid="reach-hop-name"]')] as HTMLAnchorElement[];
  const who = () => cards().map((c) => c.getAttribute('data-person'));

  it('lists the three strongest paths, a direct tie and an intro in one list, strongest first', async () => {
    await show(strongestWaysIn([shrey, sree, nishita, faint(1), faint(2)]));
    expect(q('best-ways')!.textContent).toContain('Best ways in');
    expect(who()).toEqual(['p_nishita', 'p_sree', 'p_shrey']);
    expect(cards().map((c) => c.getAttribute('data-kind'))).toEqual(['direct', 'direct', 'intro']);
    // each is the Map's own route card, with the ring and its number
    expect(cards().every((c) => !!c.querySelector('[data-testid="reach-path"]'))).toBe(true);
    expect(
      [...host.querySelectorAll('[data-route-pick] [data-score]')].map((r) => r.getAttribute('data-score')),
    ).toEqual(['55', '44', '22']);
    expect(host.textContent).not.toMatch(/[!—–]/);
  });

  it('the first card is open: who she is, what she does there, how the student knows her, and Write', async () => {
    const h = await show(strongestWaysIn([shrey, nishita]));
    const [first, second] = cards();
    expect(first!.querySelector('[data-testid="reach-timeline"]')).not.toBeNull();
    expect(names(first!).map((n) => [n.textContent, n.getAttribute('href')])).toEqual([
      ['Nishita Rao', '/people/p_nishita'],
    ]);
    expect(first!.querySelector('[data-testid="reach-target-line"]')!.textContent).toBe('Software Engineer');
    expect(first!.querySelector('[data-testid="reach-hop-tie"]')!.textContent).toBe('Your warm tie');
    expect(first!.querySelector('[data-testid="reach-hop-text"]')!.textContent).toBe(
      'You and Nishita emailed 14 times',
    );
    const write = first!.querySelector('[data-testid="way-in-action"]') as HTMLElement;
    expect(write.textContent).toBe('Write to Nishita');
    act(() => write.click());
    expect(h.onWrite).toHaveBeenCalledTimes(1);
    expect(h.onWrite.mock.calls[0]![0].entry.person.id).toBe('p_nishita');
    // the intro under it is always two lines: the people in order, all but the last as photos (named for a screen
    // reader), then their title there and who is asked
    expect(second!.querySelector('[data-testid="reach-timeline"]')).toBeNull();
    expect(names(second!).map((n) => n.dataset.name)).toEqual(['Yash Mehta', 'Shrey Katyal']);
    expect(names(second!)[1]!.textContent).toBe('Shrey Katyal');
    expect(names(second!)[0]!.querySelector('.sr-only')!.textContent).toBe('Yash Mehta');
    expect(names(second!)[1]!.querySelector('.sr-only')).toBeNull();
    expect(second!.querySelector('[data-testid="route-chain"]')!.className).not.toContain('flex-wrap');
    expect(names(second!).map((n) => n.getAttribute('href'))).toEqual(['/people/p_yash', '/people/p_shrey']);
    expect(second!.querySelector('[data-testid="reach-target-line"]')!.textContent).toBe(
      'Software Engineer · through Yash',
    );
  });

  it('an intro card opens on a click, with Ask for the intro and a way to see it on the map', async () => {
    const h = await show(strongestWaysIn([shrey, nishita]), handlers(), {
      askState: () => undefined,
    });
    act(() => (cards()[1]!.querySelector('[data-route-pick]') as HTMLElement).click());
    const [first, second] = cards();
    expect(first!.querySelector('[data-testid="reach-timeline"]')).toBeNull();
    expect(second!.querySelector('[data-testid="reach-timeline"]')).not.toBeNull();
    const ask = second!.querySelector('[data-testid="way-in-action"]') as HTMLElement;
    expect(ask.textContent).toBe('Ask Yash for an intro');
    act(() => ask.click());
    expect(h.onAsk.mock.calls[0]![0].entry.person.id).toBe('p_shrey');
    act(() => (second!.querySelector('[data-testid="way-in-open"]') as HTMLElement).click());
    expect(h.onOpen).toHaveBeenLastCalledWith('p_shrey');
  });

  it('says where an intro request stands on its button', async () => {
    await show(strongestWaysIn([shrey]), handlers(), { askState: () => 'asked' });
    expect(q('way-in-action')!.textContent).toBe('Asked Yash');
  });

  it('"Show more ways in" brings three more each press, then says there are no more', async () => {
    const warm = Array.from({ length: 8 }, (_, i) =>
      at(person(`p_w${i}`, `Warm ${i} Stone`), [], 0.9 - i * 0.05),
    );
    await show(strongestWaysIn(warm));
    expect(cards()).toHaveLength(3);
    expect(q('ways-done')).toBeNull();
    expect(q('ways-more')!.textContent).toBe('Show more ways in');
    act(() => q('ways-more')!.click());
    expect(cards()).toHaveLength(6);
    expect(who().slice(3)).toEqual(['p_w3', 'p_w4', 'p_w5']);
    act(() => q('ways-more')!.click());
    expect(cards()).toHaveLength(8);
    expect(q('ways-more')).toBeNull();
    expect(q('ways-done')!.textContent).toBe('That is every way in Orbit found.');
  });

  it('a faint tie is not one of the three, and comes only with "Show more ways in"', async () => {
    await show(strongestWaysIn([nishita, faint(1), faint(2)]));
    expect(who()).toEqual(['p_nishita']);
    act(() => q('ways-more')!.click());
    expect(who()).toEqual(['p_nishita', 'p_f1', 'p_f2']);
    expect(cards()[1]!.getAttribute('data-slight')).toBe('true');
    expect(q('ways-done')).not.toBeNull();
  });

  it('with three ways or fewer and no more, nothing stands under the cards', async () => {
    await show(strongestWaysIn([nishita, shrey]));
    expect(cards()).toHaveLength(2);
    expect(q('ways-more')).toBeNull();
    expect(q('ways-done')).toBeNull();
  });

  it('nothing warm: the heading says so once, over the people to write to directly', async () => {
    await show(strongestWaysIn([faint(1), faint(2)]));
    expect(cards()).toHaveLength(0);
    expect(q('ways-none')!.textContent).toBe('No warm way in yet');
    expect(q('best-ways')!.textContent).not.toContain('Best ways in');
    expect(q('people-found')).not.toBeNull();
    expect(q('ways-more')).toBeNull();
    expect(q('ways-done')).toBeNull();
  });

  const inside = (id: string) => [...q(id)!.querySelectorAll('[data-testid="way-in"]')] as HTMLElement[];
  const ids = (id: string) => inside(id).map((c) => c.getAttribute('data-person'));

  it('on the Map, who the student knows there comes first, then the ways to a referral, one card open', async () => {
    const marcus = { ...person('p_marcus', 'Marcus Alvarez', 'Founder'), isAlumni: true } as Person;
    const there = [nishita, shrey, faint(1)];
    const known = knownThere(there, [
      { person: marcus, strength: 0.05, path: at(marcus, [], 0.3).route.path },
      // never connected: not someone the student knows there
      { person: person('p_old', 'Old Timer'), strength: 0 },
    ]);
    await show(strongestWaysIn(there), handlers(), { known });
    expect([...host.querySelectorAll('h3')].map((h) => h.textContent)).toEqual([
      'People you know there',
      'Ways to a referral',
    ]);
    // by how well they are known, whether they still work there or not
    expect(ids('ways-known')).toEqual(['p_nishita', 'p_marcus', 'p_f1']);
    expect(ids('best-ways-list')).toEqual(['p_shrey']);
    expect(inside('ways-known')[1]!.querySelector('[data-testid="reach-target-line"]')!.textContent).toBe(
      'Used to work there · Alum',
    );
    const open = () => cards().filter((c) => c.querySelector('[data-testid="reach-timeline"]'));
    expect(open().map((c) => c.getAttribute('data-person'))).toEqual(['p_nishita']);
    act(() => (cards()[3]!.querySelector('[data-route-pick]') as HTMLElement).click());
    expect(open().map((c) => c.getAttribute('data-person'))).toEqual(['p_shrey']);
  });

  it('someone known slightly with a stronger route is in both sections, each by its own path', async () => {
    const own = at(person('p_shrey', 'Shrey Katyal', 'Software Engineer'), [], 0.12).route.path!;
    const there = [{ ...shrey, own }];
    await show(strongestWaysIn(there), handlers(), { known: knownThere(there) });
    expect(ids('ways-known')).toEqual(['p_shrey']);
    expect(ids('best-ways-list')).toEqual(['p_shrey']);
    expect(cards().map((c) => c.getAttribute('data-kind'))).toEqual(['direct', 'intro']);
    expect(cards().filter((c) => c.querySelector('[data-testid="reach-timeline"]'))).toHaveLength(1);
  });

  it('known people show three at first and more on a press; with no intro the second heading says so', async () => {
    const there = [1, 2, 3, 4, 5, 6, 7].map(faint);
    await show(strongestWaysIn(there), handlers(), {
      known: knownThere(there),
      toggle: <span data-testid="the-toggle" />,
    });
    expect(inside('ways-known')).toHaveLength(3);
    expect(q('ways-none')!.textContent).toBe('No way to a referral yet');
    expect(q('the-toggle')).not.toBeNull();
    expect(q('people-found')).toBeNull();
    // with no title, the line says how well the student knows them: never a card of one line
    expect(cards()[1]!.querySelector('[data-testid="reach-target-line"]')!.textContent).toBe(
      'Your faint tie',
    );
    act(() => q('known-more')!.click());
    expect(inside('ways-known')).toHaveLength(7);
    expect(q('known-more')).toBeNull();
  });

  it('with only intros there is one section, and with neither the people to write to', async () => {
    await show(strongestWaysIn([shrey]), handlers(), { known: [] });
    expect(q('ways-known')).toBeNull();
    expect([...host.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Ways to a referral']);
    await show(strongestWaysIn([]), handlers(), { known: [] });
    expect(q('ways-none')!.textContent).toBe('No warm way in yet');
    expect(q('people-found')).not.toBeNull();
  });

  it('the people with no way to them yet follow the last way in, when asked for', async () => {
    await show(strongestWaysIn([shrey]), handlers(), {
      known: [],
      others: <p data-testid="the-others" />,
    });
    expect(q('the-others')).toBeNull();
    act(() => q('ways-others')!.click());
    expect(q('the-others')).not.toBeNull();
    expect(q('ways-others')).toBeNull();
  });

  it('at the end of the list, with people not looked at yet, the button looks further with the loader in place', async () => {
    let done: () => void = () => {};
    const run = vi.fn(() => new Promise<void>((r) => (done = r)));
    const ways = strongestWaysIn([nishita, shrey]);
    await show(ways, handlers(), { deeper: { left: 40, run } });
    expect(q('ways-done')).toBeNull();
    act(() => q('ways-more')!.click());
    expect(run).toHaveBeenCalledTimes(1);
    expect(q('ways-looking')!.textContent).toBe('Looking for more ways in');
    expect(q('ways-looking')!.querySelector('svg.comet-loader')).not.toBeNull();
    expect(q('ways-more')).toBeNull();
    // it found one more way in, and nobody is left to look at
    await act(async () => done());
    await show(strongestWaysIn([nishita, shrey, sree]), handlers(), { deeper: { left: 0, run } });
    expect(q('ways-looking')).toBeNull();
    expect(who()).toEqual(['p_nishita', 'p_sree', 'p_shrey']);
  });

  it('holds the small Close ties and All connections choice beside its heading', async () => {
    await show(strongestWaysIn([nishita]), handlers(), { toggle: <span data-testid="the-toggle" /> });
    expect(q('best-ways')!.firstElementChild!.contains(q('the-toggle'))).toBe(true);
  });
});
