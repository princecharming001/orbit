/**
 * The bounty card (plan 52): what each side sees in each state, that a press is true on the card before the server has
 * answered, and that a refusal comes back in place with what was typed. An answer from an older server still reads.
 */
import type { Bounty, User } from '@orbit/core';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { bountyState, loadGroupBounties, loadMyBounties, resetBountiesForTests } from '../../engine/bounties';
import { resetBountyChatsForTests } from '../../engine/bountyChats';
import { flushQueue } from '../../engine/serverSync';
import { useLive } from '../../state/useLive';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { seedBounty } from '../../test/fakeBounties';
import { ME, member } from '../../test/fakeCommunity';
import { type FakeOrbitApi, withSchoolGroup } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { BountyCard, namesOf } from './BountyCard';
import { readOnlyLine } from './BountyThread';
import { UrgencyPicker } from './Urgency';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const slug = 'stanford' as const;
const LEO = member('u_stanford_1', 'Leo Marchetti');
const DANA = member('u_stanford_2', 'Dana Whitfield');
const people = { onAsk: async () => true, onAdd: async () => true, onOpenAsks: () => undefined };
let host: HTMLDivElement;
let root: Root;
let api: FakeOrbitApi;
let user: User;

beforeEach(async () => {
  await wipeDatabase();
  resetBountiesForTests();
  resetBountyChatsForTests();
  ({ api, user } = await signInToFakeApi());
  withSchoolGroup(api, slug, { joined: true, members: [{ name: LEO.name, shares: 5 }, { name: DANA.name }] });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  await flushQueue().catch(() => undefined);
  await leaveFakeApi();
});

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (id: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: HTMLElement | null) => act(async () => el!.click());
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 60 && !ok(); i++)
    await act(async () => void (await new Promise((r) => setTimeout(r, 15))));
  expect(ok()).toBe(true);
};
const type = (id: string, value: string) =>
  act(async () => {
    const el = q(id) as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const mount = (card: React.ReactNode) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <ul>{card}</ul>
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
function Live({ id }: { id: string }) {
  const b = useLive(bountyState).byId[id];
  return b ? <BountyCard user={user} b={b} lines={new Map()} people={people} /> : null;
}
const show = async (id: string) => {
  await Promise.all([loadGroupBounties(user, slug), loadMyBounties(user)]);
  await mount(<Live id={id} />);
};
const world = () => api.state.community;

describe('someone else’s bounty', () => {
  it('counts the ones helping without naming them, and an offer reads as made before the answer', async () => {
    const b = seedBounty(world(), { slug, ask: 'A designer at Figma', author: LEO }, [
      { helper: DANA, note: 'secret' },
    ]);
    await show(b.id);
    expect(q('bounty-status')!.textContent).toBe('1 helping');
    expect(host.textContent).not.toMatch(/Dana|secret/);
    await click(q('bounty-help'));
    await type('bounty-offer-note', 'I know one');
    world().refuseOnce = {
      route: '/claim',
      status: 409,
      code: 'full',
      message: 'Eight people are already helping.',
    };
    act(() => q('bounty-offer-send')!.click());
    expect(q('bounty-status')!.textContent).toBe('You offered');
    await until(() => !!q('bounty-problem'));
    expect(q('bounty-problem')!.textContent).toBe('Eight people are already helping.');
    expect((q('bounty-offer-note') as HTMLTextAreaElement).value).toBe('I know one');
  });

  it('is full at eight, and says so instead of a button', async () => {
    const b = seedBounty(
      world(),
      { slug, ask: 'A designer at Figma', author: LEO },
      Array.from({ length: 8 }, (_, i) => ({ helper: member(`h${i}`, `H ${i}`), note: 'x' })),
    );
    await show(b.id);
    expect(q('bounty-status')!.textContent).toBe('Eight people are already helping');
    expect(q('bounty-help')).toBeNull();
  });

  it('passed: the chat’s line says it, and there is nothing to press', async () => {
    const b = seedBounty(world(), { slug, ask: 'A designer at Figma', author: LEO }, [
      { helper: ME, note: 'x', status: 'passed' },
    ]);
    await show(b.id);
    expect(q('bounty-chat-preview')!.textContent).toBe('Leo went another way');
    expect(q('bounty-help')).toBeNull();
    expect(q('bounty-foot')).toBeNull();
  });

  it('an older answer, with one helper picked and no count, still reads', async () => {
    const old = {
      id: 'old',
      ask: 'A designer at Figma',
      reward: 5,
      status: 'claimed',
      author: LEO,
      mine: false,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 9e8).toISOString(),
      offerCount: 1,
      offered: true,
      helper: DANA,
      groupSlug: slug,
    } as unknown as Bounty;
    await mount(<BountyCard user={user} b={old} lines={new Map()} people={people} />);
    expect(q('bounty-status')!.textContent).toBe('You offered');
    await mount(
      <BountyCard
        user={user}
        b={{ ...old, status: 'done', offered: false }}
        lines={new Map()}
        people={people}
      />,
    );
    expect(q('bounty-status')!.textContent).toBe('Dana helped');
  });
});

it('shows the bio only on its own, never in a list', async () => {
  const b = seedBounty(world(), { slug, ask: 'A PM at Stripe', author: LEO, bio: 'Junior in CS' }, []);
  await show(b.id);
  expect(q('bounty-bio')!.textContent).toBe('Junior in CS');
  const shown = bountyState.get().byId[b.id]!;
  let opened = 0;
  await mount(
    <BountyCard user={user} b={shown} lines={new Map()} people={people} onOpen={() => void opened++} />,
  );
  expect(host.textContent).not.toContain('Junior in CS');
  await click(q('bounty-open'));
  expect(opened).toBe(1);
});

describe('urgency', () => {
  it('is the level the asker set, whatever the price, and is gone once the bounty is over', async () => {
    const b = seedBounty(world(), { slug, ask: 'A PM at Stripe', author: LEO, reward: 5, urgency: 5 }, []);
    await show(b.id);
    expect(q('bounty-urgency')!.dataset.level).toBe('5');
    expect(q('bounty-urgency')!.getAttribute('aria-label')).toBe('Urgency: Urgent');
    // the steps reached are all in the color of the level: red at the top
    const colors = () => [...q('bounty-urgency')!.children].map((e) => (e as HTMLElement).style.background);
    expect(colors()).toEqual(Array(5).fill('var(--color-bad)'));
    const low = seedBounty(world(), { slug, ask: 'A PM at Notion', author: LEO, reward: 50, urgency: 2 }, []);
    await show(low.id);
    expect(new Set(colors().slice(0, 2)).size).toBe(1);
    expect(colors().slice(2)).toEqual(['', '', '']);
    const done = seedBounty(
      world(),
      { slug, ask: 'A PM at Ramp', author: ME, urgency: 5, status: 'done' },
      [],
    );
    await show(done.id);
    expect(q('bounty-urgency')).toBeNull();
  });

  it('is set by a press, a slide or the arrow keys, and stops at both ends', async () => {
    const set: number[] = [];
    function Picker() {
      const [level, setLevel] = useState(3);
      return (
        <UrgencyPicker
          value={level}
          onChange={(n) => {
            set.push(n);
            setLevel(n);
          }}
        />
      );
    }
    await mount(<Picker />);
    const bar = q('bounty-urgency-pick')!;
    bar.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    const point = (type: string, clientX: number, buttons = 1) =>
      act(async () => void bar.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, buttons })));
    const key = (k: string) =>
      act(async () => void bar.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: k })));
    expect(q('bounty-urgency-word')!.textContent).toBe('Medium');
    await point('pointerdown', 95);
    expect(bar.getAttribute('aria-valuetext')).toBe('Urgent');
    await point('pointermove', 30);
    await point('pointermove', -20);
    // passing over without pressing changes nothing
    await point('pointermove', 90, 0);
    expect(set).toEqual([5, 2, 1]);
    for (const k of ['ArrowLeft', 'ArrowRight', 'End', 'ArrowUp', 'Home']) await key(k);
    expect(set).toEqual([5, 2, 1, 2, 5, 1]);
    expect(q('bounty-urgency-word')!.textContent).toBe('No rush');
  });
});

describe('the student’s own', () => {
  it('asks before it is deleted, whether or not anyone helps', async () => {
    const b = seedBounty(world(), { slug, ask: 'A PM at Stripe', author: ME }, [
      { helper: LEO, note: 'I can ask' },
    ]);
    await show(b.id);
    await click(q('bounty-delete'));
    expect(q('bounty-foot')!.textContent).toContain('Delete this bounty? Its chat closes too.');
    expect(b.status).toBe('open');
    await click(q('bounty-delete-yes'));
    await until(() => b.status === 'cancelled');
    const alone = seedBounty(world(), { slug, ask: 'Anyone at Ramp', author: ME }, []);
    await show(alone.id);
    expect(q('bounty-found')).toBeNull();
    await click(q('bounty-delete'));
    expect(q('bounty-foot')!.textContent).toContain('You can’t get it back.');
    // what is last on the foot now keeps it: a double press on Delete deletes nothing
    expect([...q('bounty-foot')!.querySelectorAll('button')].pop()!.dataset.testid).toBe('bounty-delete-no');
    await click(q('bounty-delete-no'));
    expect(q('bounty-delete')).not.toBeNull();
    expect(alone.status).toBe('open');
    await click(q('bounty-delete'));
    await click(q('bounty-delete-yes'));
    await until(() => alone.status === 'cancelled');
  });

  it('found with nobody ticked closes it; the names are the ones ticked', async () => {
    const b = seedBounty(world(), { slug, ask: 'A PM at Stripe', author: ME }, [
      { helper: LEO, note: 'a' },
      { helper: DANA, note: 'b' },
    ]);
    await show(b.id);
    await click(q('bounty-found'));
    expect(q('bounty-thanks')).toBeNull();
    await click(q('bounty-resolve-done'));
    await until(() => b.status === 'done');
    expect(q('bounty-status')!.textContent).toBe('Found');
    await click(q('bounty-reopen'));
    await until(() => b.status === 'open');
    await click(q('bounty-found'));
    await click(all('bounty-tick')[0]!);
    expect(q('bounty-thanks')).not.toBeNull();
    await click(q('bounty-resolve-done'));
    await until(() => b.status === 'done');
    expect(q('bounty-status')!.textContent).toMatch(/^(Dana|Leo) helped$/);
  });

  it('a refused edit comes back open with the words and the reason', async () => {
    const b = seedBounty(world(), { slug, ask: 'A PM at Stripe', bio: 'old', author: ME }, [
      { helper: LEO, note: 'a' },
    ]);
    await show(b.id);
    await click(q('bounty-edit'));
    expect(q('bounty-locked')).not.toBeNull();
    await type('bounty-bio-new', 'new words');
    world().refuseOnce = { route: '/edit', status: 409, code: 'closed', message: 'This one is closed.' };
    act(() => q('bounty-save')!.click());
    await until(() => !!host.textContent?.includes('This one is closed.'));
    expect((q('bounty-bio-new') as HTMLTextAreaElement).value).toBe('new words');
  });
});

describe('words', () => {
  it('names people the way they are said', () => {
    expect(namesOf(['You'])).toBe('You');
    expect(namesOf(['Maya', 'Leo'])).toBe('Maya and Leo');
    expect(namesOf(['Maya', 'Leo', 'Sam'])).toBe('Maya, Leo and Sam');
  });
  it('says why a chat is closed, from each side, without a dash or a shout', () => {
    const whys = [
      'withdrawn',
      'passed',
      'resolved',
      'cancelled',
      'expired',
      'left',
      'blocked',
      'reported',
      'former_member',
    ] as const;
    for (const role of ['asker', 'helper'] as const) {
      const said = whys.map((w) => readOnlyLine(w, role, 'Leo Marchetti'));
      expect(new Set(said).size).toBe(whys.length);
      expect(said.join(' ')).not.toMatch(/[—–!]/);
    }
  });
});
