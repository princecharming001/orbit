/**
 * Settings, Launch: the owner's stop buttons (sending, automatic sends, LinkedIn warm-ups, new sign-ups), against the
 * fake orbit-api. Each is on unless turned off; turning one off asks first and says what it does; turning it back on
 * is one tap and says how many waiting messages go out. The source and feature rows are tested in
 * components/SocialRows.test.tsx.
 */
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { signInErrorText } from '../../integrations/orbitApi';
import { measured } from '../../lib/speed';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { LaunchSection, STOPS, stopStateWords } from './Launch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async (n = 15) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};

let api: FakeOrbitApi;
let unmount: (() => void) | undefined;

async function mount(node: ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>{node}</ToastProvider>
      </MemoryRouter>,
    ),
  );
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await settle();
}
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => (q(id)?.textContent ?? '').trim();
const click = async (id: string) => {
  await act(async () => q(id)!.click());
  await settle(30);
};
const bodies = (route: string) => api.calls.filter((c) => c.route === route).map((c) => c.body);

beforeEach(async () => {
  await wipeDatabase();
  ({ api } = await signInToFakeApi());
});
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  await leaveFakeApi();
});

describe('the stop buttons', () => {
  it('are not shown to anyone but the owner', async () => {
    await mount(<LaunchSection />);
    expect(q('launch-stops')).toBeNull();
  });

  it('lists the three, each on, with one line saying what it covers', async () => {
    api.state.isOwner = true;
    await mount(<LaunchSection />);
    // the server's auto_sends switch is not shown: Orbit never sends on its own
    expect(q('launch-stop-auto_sends')).toBeNull();
    for (const name of ['sends', 'warmups', 'signups']) {
      expect(text(`launch-stop-${name}-state`)).toBe('On');
      expect(q(`launch-stop-${name}-switch`)?.getAttribute('aria-checked')).toBe('true');
      expect(text(`launch-stop-${name}-line`)).toBe(STOPS[name]!.line);
    }
    expect(text('launch-stop-sends-line')).toMatch(/Every email and message a student sends/);
    expect(text('launch-stop-signups-line')).toMatch(/New people creating an Orbit account/);
  });

  it('asks before turning one off, says what happens, and does nothing on Cancel', async () => {
    api.state.isOwner = true;
    await mount(<LaunchSection />);
    await click('launch-stop-sends-switch');
    // nothing is sent to the server until the owner confirms
    expect(bodies('/admin/switches/sends')).toEqual([]);
    expect(text('launch-stop-confirm')).toMatch(
      /Nothing goes out for any student\. Emails they approve are kept and go out when you turn this back on/,
    );
    await act(async () => {
      const cancel = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel');
      cancel!.click();
    });
    await settle();
    expect(bodies('/admin/switches/sends')).toEqual([]);
    expect(api.state.stops.off).toEqual([]);
    expect(q('launch-stop-sends-switch')?.getAttribute('aria-checked')).toBe('true');

    // confirmed: it is off, and the row says so
    await click('launch-stop-sends-switch');
    await click('launch-stop-confirm-off');
    expect(bodies('/admin/switches/sends')).toEqual([{ on: false }]);
    expect(api.state.stops.off).toEqual(['sends']);
    expect(text('launch-stop-sends-state')).toBe('Off');
    expect(q('launch-stop-sends-switch')?.getAttribute('aria-checked')).toBe('false');
    // the others are untouched
    expect(text('launch-stop-warmups-state')).toBe('On');
  });

  it('shows how many messages wait behind a send switch, and turns it back on with one tap', async () => {
    api.state.isOwner = true;
    api.state.stops = { off: ['sends', 'signups'], held: { sends: 3 } };
    await mount(<LaunchSection />);
    expect(text('launch-stop-sends-state')).toBe('Off · 3 messages are waiting');
    expect(text('launch-stop-signups-state')).toBe('Off');
    await click('launch-stop-sends-switch');
    // no confirmation to turn something back on
    expect(q('launch-stop-confirm')).toBeNull();
    expect(bodies('/admin/switches/sends')).toEqual([{ on: true }]);
    expect(api.state.stops.off).toEqual(['signups']);
    expect(text('launch-stop-sends-state')).toBe('On');
    expect(document.body.textContent).toMatch(/Sending is back on\. 3 waiting messages go out now\./);
  });

  it('shows how fast Orbit answered in this browser, by kind of use', async () => {
    localStorage.clear();
    for (let i = 0; i < 9; i++) measured('press', 40);
    measured('press', 400);
    measured('page person', 180);
    await mount(<LaunchSection />);
    const rows = [...q('launch-speed')!.querySelectorAll('tbody tr')].map((r) =>
      [...r.children].map((c) => c.textContent),
    );
    expect(rows).toEqual([
      ['Any press or key', '10', '90%', '50 ms', '400 ms'],
      ['Person', '1', '0%', '180 ms', '180 ms'],
    ]);
  });

  it('says the state in plain words', () => {
    expect(stopStateWords({ on: true, held: 0 })).toBe('On');
    expect(stopStateWords({ on: false, held: 0 })).toBe('Off');
    expect(stopStateWords({ on: false, held: 1 })).toBe('Off · 1 message is waiting');
  });

  it('a sign-in refused while sign-ups are off is said in plain words', () => {
    expect(signInErrorText('signups_closed')).toMatch(/^Orbit is not taking new sign-ups right now\./);
  });
});
