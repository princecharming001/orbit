import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { styleTuningLog } from '../../engine/style';
import { ToastProvider } from '../../ui';
import { chipOn, OutreachCoach, toggleChip } from './OutreachCoach';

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
  const input = q(host, 'coach-feedback-input') as HTMLTextAreaElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(input, words);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const pressed = (host: HTMLElement, id: string) => q(host, id)!.getAttribute('aria-pressed');
const firstLine = (host: HTMLElement) => q(host, 'coach-sample-body')!.textContent!.split('\n')[0];
const radio = (host: HTMLElement, id: string) => q(host, id)!.getAttribute('aria-checked');

describe('Writing style: the example and the controls that change it', () => {
  it('shows an example per kind; a chip fills the box, Apply saves it, logs it and undoes it', async () => {
    const { host, unmount } = await mount();
    expect(q(host, 'coach-sample')?.textContent).toMatch(/^Example cold email to Sarah/);
    expect(q(host, 'coach-sample-body')?.textContent).toMatch(/^(Hi|Hey|Hello|Dear) Sarah,|^Sarah,/);
    expect(q(host, 'coach-sample-subject')?.textContent).toBeTruthy();
    // the word "coach" is nowhere on screen
    expect(host.textContent).not.toMatch(/coach/i);

    const before = firstLine(host);
    await click(q(host, 'coach-chip-different-greeting'));
    // a chip only fills the box: nothing changes until Apply
    expect((q(host, 'coach-feedback-input') as HTMLTextAreaElement).value).toBe('Different greeting');
    expect(firstLine(host)).toBe(before);
    await click(q(host, 'coach-apply'));
    expect(firstLine(host)).not.toBe(before);
    expect(q(host, 'style-saved')?.textContent).toMatch(/^Saved/);
    const log = await styleTuningLog(user.id);
    expect(log[0]).toMatchObject({ by: 'you', said: 'Different greeting', type: 'cold_email' });
    expect(host.querySelectorAll('[data-testid="coach-log-entry"]').length).toBe(1);

    await click(q(host, 'coach-log-undo'));
    expect(firstLine(host)).toBe(before);
    expect((await styleTuningLog(user.id))[0]!.undoneAt).toBeTruthy();

    // a LinkedIn note counts characters against LinkedIn's limit
    const tab = [...host.querySelectorAll('[role="tab"]')].find((t) =>
      t.textContent?.startsWith('LinkedIn note'),
    );
    await click(tab!);
    expect(q(host, 'coach-sample-size')?.textContent).toMatch(/\/ 200 characters/);
    expect(q(host, 'coach-sample-subject')).toBeNull();
    unmount();
  }, 30_000);

  it('tone and length change the example at once, say Saved, and Undo puts it back', async () => {
    const { host, unmount } = await mount();
    expect(radio(host, 'style-tone-warm')).toBe('true');
    expect(radio(host, 'style-length-standard')).toBe('true');
    const before = q(host, 'coach-sample-body')!.textContent!;

    await click(q(host, 'style-tone-formal'));
    expect(radio(host, 'style-tone-formal')).toBe('true');
    // the sign-off follows the tone ("Dear" is kept for bankers, so a product manager still gets "Hi")
    expect(q(host, 'coach-sample-body')!.textContent).not.toBe(before);
    expect(q(host, 'coach-sample-body')!.textContent).toMatch(/Kind regards,/);
    expect(q(host, 'style-saved')?.textContent).toContain('Formal tone');
    await click(q(host, 'style-saved-undo'));
    expect(q(host, 'coach-sample-body')!.textContent).toBe(before);
    expect(radio(host, 'style-tone-warm')).toBe('true');
    expect(q(host, 'style-saved')).toBeNull();

    const words = () => Number(q(host, 'coach-sample-size')!.textContent!.match(/\d+/)![0]);
    const standard = words();
    await click(q(host, 'style-length-longer'));
    expect(radio(host, 'style-length-longer')).toBe('true');
    expect((await db.styles.get(user.id))!.card.avgMessageWords).toBe(140);
    // the example is the real draft at that length: longer has more in it, shorter has less (PL-38)
    expect(words()).toBeGreaterThan(standard);
    const longer = words();
    await click(q(host, 'style-length-shorter'));
    expect(words()).toBeLessThan(longer);
    expect(words()).toBeLessThanOrEqual(standard);
    // the same choice again changes nothing, and says so
    await click(q(host, 'style-length-shorter'));
    expect(q(host, 'style-saved')?.textContent).toBe('Already set that way.');
    unmount();
  }, 30_000);

  it('applies typed feedback and a fix from the review', async () => {
    const { host, unmount } = await mount();
    await type(host, 'never say "circle back"');
    await click(q(host, 'coach-apply'));
    expect((await db.styles.get(user.id))!.card.avoid).toContain('circle back');
    expect(q(host, 'coach-log')?.textContent).toMatch(/never say "circle back"/);
    expect(q(host, 'style-saved')?.textContent).toContain('never say "circle back"');

    const fix = host.querySelector('[data-testid^="coach-fix-"]');
    if (fix) {
      const n = (await styleTuningLog(user.id)).length;
      await click(fix);
      const log = await styleTuningLog(user.id);
      expect(log.length).toBe(n + 1);
      expect(log[0]!.by).toBe('coach');
    }
    unmount();
  }, 30_000);
});

describe('Writing style: no jargon, and a chip says when it is on (PL-38)', () => {
  it('says nothing about Claude beside Length, and the Anything else chips show when they are pressed', async () => {
    const { host, unmount } = await mount();
    expect(q(host, 'settings-length')!.textContent).not.toMatch(/Claude/);
    expect(q(host, 'style-controls')!.textContent).not.toMatch(/Claude/);
    expect(q(host, 'style-controls')!.textContent).not.toMatch(/[—–!]/);
    expect(pressed(host, 'coach-chip-different-greeting')).toBe('false');
    await click(q(host, 'coach-chip-different-greeting'));
    expect(pressed(host, 'coach-chip-different-greeting')).toBe('true');
    expect(pressed(host, 'coach-chip-different-sign-off')).toBe('false');
    await click(q(host, 'coach-chip-different-sign-off'));
    expect((q(host, 'coach-feedback-input') as HTMLTextAreaElement).value).toBe(
      'Different greeting, different sign-off',
    );
    expect(pressed(host, 'coach-chip-different-sign-off')).toBe('true');
    // tapping it again takes its words out
    await click(q(host, 'coach-chip-different-greeting'));
    expect(pressed(host, 'coach-chip-different-greeting')).toBe('false');
    expect((q(host, 'coach-feedback-input') as HTMLTextAreaElement).value).toBe('different sign-off');
    unmount();
  }, 30_000);
});

describe('toggleChip', () => {
  it('adds a chip to what is typed, and takes it out again with its comma', () => {
    expect(toggleChip('', 'Different greeting')).toBe('Different greeting');
    expect(toggleChip('never say hi.', 'Get to the ask faster')).toBe('never say hi, get to the ask faster');
    expect(toggleChip('Different greeting, different sign-off', 'Different sign-off')).toBe(
      'Different greeting',
    );
    expect(toggleChip('Different greeting', 'Different greeting')).toBe('');
    expect(chipOn('please get to the ask faster', 'Get to the ask faster')).toBe(true);
    expect(chipOn('', 'Get to the ask faster')).toBe(false);
  });
});
