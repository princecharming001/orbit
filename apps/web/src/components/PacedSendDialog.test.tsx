import { planLinkedInPace } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PacedSendDialog } from './PacedSendDialog';

/**
 * The pop-up before Send to many's one click on LinkedIn: a calm title with the count, why they go one at a time,
 * when the first and the last go (worked out from the plan), what rolls to tomorrow under the daily limit, a thin
 * timeline, and "Send them" or "Not now".
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TZ = 'America/New_York';
/** Tuesday 6 October 2026, 10:00 in New York */
const NOW = new Date('2026-10-06T14:00:00Z');
const MIN = 60_000;

function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
});

async function render(
  plan: { at: Date; invite?: boolean }[],
  over: { server?: boolean; onConfirm?: () => void; onClose?: () => void } = {},
) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <PacedSendDialog
        open
        plan={plan}
        now={NOW}
        zone={TZ}
        server={over.server ?? true}
        onConfirm={over.onConfirm ?? (() => {})}
        onClose={over.onClose ?? (() => {})}
      />,
    ),
  );
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  return {
    dialog,
    title: dialog.getAttribute('aria-label'),
    lines: [...dialog.querySelectorAll('[data-testid="paced-line"]')].map((l) => l.textContent),
    days: [...dialog.querySelectorAll('[data-testid="paced-day"]')].map((l) => l.textContent),
    button: (id: string) => dialog.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!,
  };
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));

describe('the pop-up before the one click', () => {
  it('twelve today: the count, the reason, and the real estimate from the plan', async () => {
    // twelve a little over two minutes apart: the last about 25 minutes from now
    const plan = Array.from({ length: 12 }, (_, i) => ({
      at: new Date(NOW.getTime() + Math.round((i * 25 * MIN) / 11)),
    }));
    const d = await render(plan);
    expect(d.title).toBe('Sending 12 LinkedIn messages');
    expect(d.lines[0]).toBe(
      'Orbit sends them one at a time, a minute or two apart, so they read like you wrote each one. Sending them all at once can look automated to LinkedIn.',
    );
    expect(d.lines[1]).toBe('The first goes now; the last about 25 minutes from now.');
    expect(d.lines.at(-1)).toBe(
      'You can close this tab. They wait under Drafts, Scheduled, where you can cancel any of them.',
    );
    // a thin timeline: one day, twelve dots, the times
    expect(d.days).toEqual(['Today12 · 10:00 am to 10:25 am']);
    expect(d.dialog.querySelectorAll('[data-testid="paced-day"] span.rounded-full')).toHaveLength(12);
  });

  it('what is over today’s limit rolls to tomorrow morning, and says so', async () => {
    const taken = [{ at: new Date(NOW.getTime() - 60 * MIN) }, { at: new Date(NOW.getTime() - 50 * MIN) }];
    const plan = planLinkedInPace({ items: ids(12), now: NOW, zone: TZ, cap: 10, taken, random: rng(4) });
    const d = await render(plan);
    expect(d.title).toBe('Sending 12 LinkedIn messages');
    expect(d.lines[1]).toMatch(/^The first goes now; today's last about \d+ minutes from now\.$/);
    expect(d.lines[2]).toBe("8 go today, 4 tomorrow morning, to stay inside LinkedIn's daily limit.");
    expect(d.days).toHaveLength(2);
    expect(d.days[0]).toMatch(/^Today8 · 10:00 am to /);
    expect(d.days[1]).toMatch(/^Tomorrow4 · 9:\d\d am to 9:\d\d am$/);
  });

  it('a click in the evening: the first goes tomorrow morning, and the tab can stay open in this browser', async () => {
    const evening = new Date('2026-10-07T01:30:00Z'); // 21:30
    const plan = planLinkedInPace({ items: ids(3), now: evening, zone: TZ, cap: 10, random: rng(2) });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    unmount = () => {
      act(() => root.unmount());
      host.remove();
    };
    await act(async () =>
      root.render(
        <PacedSendDialog
          open
          plan={plan}
          now={evening}
          zone={TZ}
          server={false}
          onConfirm={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    const lines = [...document.body.querySelectorAll('[data-testid="paced-line"]')].map((l) => l.textContent);
    expect(lines[1]).toMatch(
      /^It is evening where you are, so the first goes tomorrow at 9:\d\d am; the last at 9:\d\d am\.$/,
    );
    expect(lines.at(-1)).toBe(
      'Orbit sends them from this browser, so keep a tab open until they go. They wait under Drafts, Scheduled.',
    );
  });

  it('connection requests say they have their own lower day', async () => {
    const plan = planLinkedInPace({
      items: ids(4).map((x, i) => ({ ...x, invite: i < 2 })),
      now: NOW,
      zone: TZ,
      cap: 10,
      random: rng(5),
    });
    const d = await render(plan);
    expect(d.lines).toContain('2 go as connection requests with your note, at most 5 a day.');
  });

  it('is calm: no dash, no exclamation mark', async () => {
    const plan = planLinkedInPace({
      items: ids(14).map((x, i) => ({ ...x, invite: i % 3 === 0 })),
      now: NOW,
      zone: TZ,
      cap: 10,
      random: rng(6),
    });
    const d = await render(plan);
    const text = d.dialog.textContent ?? '';
    expect(text).not.toMatch(/[—–!]/);
  });

  it('Send them approves; Not now changes nothing', async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const plan = [{ at: NOW }, { at: new Date(NOW.getTime() + 70_000) }];
    const d = await render(plan, { onConfirm, onClose });
    expect(d.button('paced-send').textContent).toBe('Send them');
    expect(d.button('paced-not-now').textContent).toBe('Not now');
    await act(async () => d.button('paced-not-now').click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    await act(async () => d.button('paced-send').click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(d.lines[1]).toBe('The first goes now; the last about 1 minute from now.');
  });
});
