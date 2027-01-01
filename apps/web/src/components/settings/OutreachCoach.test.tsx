import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { styleTuningLog } from '../../engine/style';
import { ToastProvider } from '../../ui';
import { OutreachCoach } from './OutreachCoach';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;

beforeAll(async () => {
  user = await loadDemo({ reset: true });
}, 90_000);

const settle = async () => {
  for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const q = (host: HTMLElement, id: string) =>
  host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = async (el: Element | null) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};

async function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <OutreachCoach user={user} />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

const type = async (host: HTMLElement, words: string) => {
  const input = q(host, 'coach-feedback-input') as HTMLInputElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, words);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const body = (host: HTMLElement) => q(host, 'coach-sample-body')!.textContent!;
const kind = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll('[role="radio"]')].find((t) => t.textContent === name) ?? null;

describe('Writing style: one example, and one box to say what to change', () => {
  it('shows an example of each kind, and nothing else', async () => {
    const { host, unmount } = await mount();
    expect(body(host)).toMatch(/^(Hi|Hey|Hello|Dear) Sarah,|^Sarah,/);
    expect(q(host, 'coach-sample-subject')?.textContent).toBeTruthy();
    expect(kind(host, 'Cold email')!.getAttribute('aria-checked')).toBe('true');
    const email = body(host);
    await click(kind(host, 'LinkedIn note'));
    expect(kind(host, 'LinkedIn note')!.getAttribute('aria-checked')).toBe('true');
    expect(q(host, 'coach-sample-subject')).toBeNull();
    expect(body(host)).not.toBe(email);
    expect(body(host).length).toBeLessThanOrEqual(200);
    // the settings that were here are words to press now
    expect(host.textContent).not.toMatch(/coach|Tone|Length|Claude|characters/);
    unmount();
  }, 30_000);

  it.each(['Warmer', 'Shorter', 'More direct', 'Different sign-off'])(
    'pressing %s is saved for every draft, and Undo puts it back',
    async (words) => {
      const { host, unmount } = await mount();
      const before = (await db.styles.get(user.id))?.card;
      const was = body(host);
      await click(q(host, `coach-suggest-${words.toLowerCase().replace(/[^a-z]+/g, '-')}`));
      expect((await db.styles.get(user.id))!.card).not.toEqual(before);
      expect((await styleTuningLog(user.id))[0]).toMatchObject({ by: 'you' });
      // with no Claude to write it again, a change the example cannot show is said, never passed off as done
      const now = body(host);
      if (now === was) expect(q(host, 'coach-note')!.textContent).toMatch(/could not be rewritten/);
      if (words !== 'Warmer') expect(now).not.toBe(was);
      await click(q(host, 'coach-undo'));
      expect(body(host)).toBe(was);
      await click(q(host, 'coach-redo'));
      expect(body(host)).toBe(now);
      await click(q(host, 'coach-undo'));
      unmount();
    },
    30_000,
  );

  it('takes feedback in their own words, and empties the box', async () => {
    const { host, unmount } = await mount();
    expect((q(host, 'coach-apply') as HTMLButtonElement).disabled).toBe(true);
    await type(host, 'never say "circle back"');
    await click(q(host, 'coach-apply'));
    expect((await db.styles.get(user.id))!.card.avoid).toContain('circle back');
    expect((q(host, 'coach-feedback-input') as HTMLInputElement).value).toBe('');
    // the same again changes nothing, and says so
    await type(host, 'never say "circle back"');
    await click(q(host, 'coach-apply'));
    expect(q(host, 'coach-note')?.textContent).toMatch(/^Nothing to change there/);
    expect((q(host, 'coach-feedback-input') as HTMLInputElement).value).toBe('never say "circle back"');
    unmount();
  }, 30_000);
});
