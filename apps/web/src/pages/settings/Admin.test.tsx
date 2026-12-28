/** Settings, Admin: the numbers and how they are drawn, what needs the owner, and ticking a "/fb" note off. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { resetLastAnswersForTests } from '../../lib/lastAnswer';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { type FakeOrbitApi, sampleOverview } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { AdminSection } from './Admin';
import { moved, needs, onPace, pageWords, spendByTask, taskOf, topOf, totals } from './adminData';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let api: FakeOrbitApi;
let unmount: (() => void) | undefined;
const settle = async (n = 20) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
async function mount(path = '/settings/admin') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider>
          <AdminSection />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await settle();
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const q = (id: string) => all(id)[0];
const text = (id: string) => q(id)?.textContent ?? '';
const click = async (el: HTMLElement | undefined) => {
  await act(async () => el!.click());
  await settle();
};

beforeEach(async () => {
  await wipeDatabase();
  resetLastAnswersForTests();
  ({ api } = await signInToFakeApi());
  api.state.isOwner = true;
});
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  await leaveFakeApi();
});

describe('the sums', () => {
  const o = sampleOverview(7);
  it('compares a period with the one before it', () => {
    expect(totals(o, 'active')).toEqual({ now: 9, before: 6 });
    expect(totals(o, 'sent').now).toBe(o.daily.slice(7).reduce((n, d) => n + d.sent, 0));
    expect(moved({ now: 9, before: 6 })).toBe('+50%');
    expect(moved({ now: 3, before: 6 })).toBe('−50%');
    expect(moved({ now: 3, before: 0 })).toBeUndefined();
    expect(moved({ now: 3, before: 3 })).toBeUndefined();
  });
  it('names what money went on, and adds a day up by itself', () => {
    expect(taskOf('comment_write:batch')).toBe('Comments');
    expect(taskOf('compose_known')).toBe('Drafts');
    expect(pageWords('/people/abc-1')).toBe('People');
    expect(pageWords('/')).toBe('Chat');
    expect(taskOf('something_new')).toBe('Something new');
    const day = o.daily.at(-1)!;
    expect(spendByTask(o, day.day).reduce((n, b) => n + b.value, 0)).toBeCloseTo(day.usd);
  });
  it('carries the month on at the same rate, and rounds the side of the chart up', () => {
    expect(onPace(10, '2026-12-10')).toBeCloseTo(31);
    expect(onPace(28, '2027-02-28')).toBeCloseTo(28);
    expect(topOf(3.3, false)).toBe(4);
    expect(topOf(0, true)).toBe(2);
    expect(topOf(17, true)).toBe(20);
  });
  it('lists what needs the owner, a stop first, and nothing on a quiet day', () => {
    const quiet = {
      ...o,
      daily: o.daily.map((d) => ({ ...d, usd: 1 })),
      jobs: { runs: 400, failing: [{ kind: 'x', errors: 2, last: '' }] },
      reconnect: [],
      openFeedback: 0,
    };
    expect(needs(quiet, [{ name: 'sends', label: 'Sending', on: true, held: 0 }])).toEqual([]);
    const busy = {
      ...quiet,
      openFeedback: 1,
      daily: quiet.daily.map((d, i, l) => (i === l.length - 2 ? { ...d, usd: 6 } : d)),
    };
    const got = needs(busy, [{ name: 'sends', label: 'Sending', on: false, held: 3 }]);
    expect(got.map((n) => n.id)).toEqual(['stop', 'feedback', 'spend']);
    expect(got[0]!.text).toBe('Sending is off, 3 messages waiting');
    expect(got[1]!.text).toBe('1 note from students to read');
    for (const n of got) expect(n.text).not.toMatch(/[—–!]/);
  });
});

describe('the page', () => {
  it('draws the number that is pressed, a bar a day, and shows one day when it is pressed', async () => {
    await mount();
    expect(all('admin-day')).toHaveLength(30);
    expect(q('admin-metric-usd')!.getAttribute('aria-pressed')).toBe('true');
    expect(text('admin-money')).toContain('$31.40');
    expect(text('admin-money')).toContain('$85.00 a month');
    expect(text('admin-bars')).toContain('Chat');
    await click(all('admin-day').at(-1));
    expect(q('admin-day-clear')).toBeDefined();
    expect(q('admin-money')).toBeUndefined();
    await click(q('admin-metric-signups'));
    expect(q('admin-day-clear')).toBeUndefined();
    expect(text('admin-bars')).toContain('Got a reply25%6');
    await click(q('admin-metric-active'));
    expect(text('admin-students')).toContain('Alex Kim');
  });

  it('asks again for another period, and without the owner', async () => {
    await mount();
    await click(q('admin-days-7'));
    expect(all('admin-day')).toHaveLength(7);
    await click(q('admin-who-others'));
    const asked = api.calls.filter((c) => c.route === '/admin/overview').map((c) => c.body);
    expect(asked).toEqual([{ days: 30 }, { days: 7 }, { days: 7, others: true }]);
  });

  it('a line that needs the owner opens what is behind it', async () => {
    api.state.stops = { off: ['sends'], held: { sends: 2 } };
    await mount();
    expect(text('admin-need-stop')).toContain('Sending is off, 2 messages waiting');
    await click(q('admin-need-jobs')!.querySelector('button')!);
    expect(text('admin-need-jobs')).toContain('sync.calendar never finished');
    await click(q('admin-need-stop')!.querySelector('button')!);
    expect(q('launch-stop-sends-switch')).toBeDefined();
  });

  it('lists the "/fb" notes, and ticks one off and back on', async () => {
    const at = new Date().toISOString();
    api.state.notes = [
      { id: 'a', text: 'the map is slow', page: '/map', at, name: 'Alex Kim', email: 'alex@example.edu' },
      { id: 'b', text: 'love it', at, name: 'Sam Lee', doneAt: at },
    ];
    await mount();
    expect(text('admin-tab-feedback')).toBe('Feedback1');
    await click(q('admin-tab-feedback'));
    expect(all('admin-note')).toHaveLength(1);
    expect(text('admin-note')).toContain('the map is slow');
    expect(q('admin-note')!.querySelector('a')!.getAttribute('href')).toMatch(/^mailto:alex@example\.edu/);
    await click(q('admin-note-tick'));
    expect(all('admin-note')).toHaveLength(0);
    expect(api.state.notes[0]!.doneAt).toBeTruthy();
    expect(text('admin-tab-feedback')).toBe('Feedback');
    await click(q('admin-fb-done'));
    expect(all('admin-note')).toHaveLength(2);
  });
});
