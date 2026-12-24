import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ACTION_TOASTS,
  stackToasts,
  ToastProvider,
  ToastTimer,
  toastLife,
  UNDO_MIN_MS,
  useToast,
  useWorking,
  type WorkingState,
} from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let toast: ReturnType<typeof useToast>;
let working: WorkingState;

function Grab() {
  toast = useToast();
  working = useWorking();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <Grab />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const shown = () =>
  [...host.querySelectorAll('[role="status"]')].map((el) => el.querySelector('p')!.textContent);
const card = (text: string) =>
  [...host.querySelectorAll<HTMLElement>('[role="status"]')].find((el) => el.textContent?.includes(text))!;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const undo = (onClick = () => {}) => ({ label: 'Undo', onClick });

describe('toasts', () => {
  it('PL-23: a newer toast about the same thing replaces the earlier one, even one with an Undo', () => {
    act(() => void toast.push({ text: 'Back to the suggested text.', action: undo(), about: 'draft:d1' }));
    act(
      () =>
        void toast.push({ text: 'Your changes are kept in the draft.', action: undo(), about: 'draft:d1' }),
    );
    expect(shown()).toEqual(['Your changes are kept in the draft.']);
    expect(host.querySelectorAll('button').length).toBe(2); // one Undo and the close button
    // something else keeps its own Undo
    act(
      () => void toast.push({ text: 'Removed Stripe from your targets.', action: undo(), about: 'target:s' }),
    );
    expect(shown()).toHaveLength(2);
  });

  it('stackToasts keeps toasts with no subject apart, as before', () => {
    const a = { id: 1, at: 0, text: 'a', action: undo() };
    const b = { id: 2, at: 0, text: 'b', action: undo() };
    expect(stackToasts([a], b).map((x) => x.id)).toEqual([1, 2]);
    expect(stackToasts([{ ...a, about: 'x' }], { ...b, about: 'x' }).map((x) => x.id)).toEqual([2]);
  });

  it('keeps every Undo: a later toast never takes an earlier one away', async () => {
    act(() => void toast.push({ text: 'Removed Stripe from your targets.', action: undo() }));
    act(() => void toast.push({ text: 'Removed Figma from your targets.', action: undo() }));
    expect(shown()).toEqual(['Removed Stripe from your targets.', 'Removed Figma from your targets.']);
    // a plain message does not push them off either, and the next plain one replaces it
    act(() => void toast.push({ text: 'Saved.' }));
    act(() => void toast.push({ text: 'Saved again.' }));
    expect(shown()).toEqual([
      'Removed Stripe from your targets.',
      'Removed Figma from your targets.',
      'Saved again.',
    ]);
    // each Undo does its own thing
    const first = vi.fn();
    act(() => void toast.push({ text: 'Archived Priya.', action: undo(first) }));
    act(() => card('Archived Priya').querySelector<HTMLButtonElement>('button:not([aria-label])')!.click());
    expect(first).toHaveBeenCalledTimes(1);
    expect(shown()).not.toContain('Archived Priya.');
    expect(shown()).toContain('Removed Stripe from your targets.');
  });

  it(`stacks at most ${MAX_ACTION_TOASTS} with a button, the oldest going first`, () => {
    for (const n of ['one', 'two', 'three', 'four']) act(() => void toast.push({ text: n, action: undo() }));
    expect(shown()).toEqual(['two', 'three', 'four']);
  });

  it('a working message is replaced by the result, and leaves the Undo beside it alone', () => {
    act(() => void toast.push({ text: 'Removed Stripe.', action: undo() }));
    act(() => void toast.push({ text: 'Writing to Priya', working: true }));
    expect(shown()).toEqual(['Removed Stripe.', 'Writing to Priya']);
    act(() => void toast.push({ text: 'Draft ready.', action: { label: 'Open', onClick: () => {} } }));
    expect(shown()).toEqual(['Removed Stripe.', 'Draft ready.']);
  });

  it('keeps an Undo for at least ten seconds, whatever the caller asked for', async () => {
    act(() => void toast.push({ text: 'Removed Stripe.', action: undo(), ttl: 6000 }));
    act(() => void toast.push({ text: 'Plain note.' }));
    await wait(UNDO_MIN_MS - 500);
    expect(shown()).toEqual(['Removed Stripe.']);
    await wait(700);
    expect(shown()).toEqual([]);
  });

  it('lets a plain message go after its few seconds, and a long ask for it is capped', async () => {
    act(() => void toast.push({ text: 'Saved.' }));
    await wait(3900);
    expect(shown()).toEqual(['Saved.']);
    await wait(300);
    expect(shown()).toEqual([]);
    act(() => void toast.push({ text: 'Long ask.', ttl: 60_000 }));
    await wait(5100);
    expect(shown()).toEqual([]);
  });

  it('waits while a pointer is over it, and gives a moment more after it leaves', async () => {
    act(() => void toast.push({ text: 'Removed Stripe.', action: undo() }));
    await wait(8000);
    const el = card('Removed Stripe');
    // React reads enter and leave from mouseover and mouseout
    act(() => void el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    await wait(60_000);
    expect(shown()).toEqual(['Removed Stripe.']);
    act(
      () =>
        void el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })),
    );
    await wait(2500);
    expect(shown()).toEqual(['Removed Stripe.']);
    await wait(1000);
    expect(shown()).toEqual([]);
  });

  it('a toast that appears under a pointer already resting there is held, not dropped at once', async () => {
    // Pressing Retry or Undo leaves the pointer over the toast stack, and the answer to it is raised in that same
    // spot. On a slow phone the pointer's mouseover can reach the new card before its timer has started.
    function Probe({ on }: { on: boolean }) {
      useLayoutEffect(() => {
        if (on)
          document
            .querySelector('[role="status"]')
            ?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      }, [on]);
      return null;
    }
    const tree = (on: boolean) => (
      <MemoryRouter>
        <ToastProvider>
          <Grab />
          <Probe on={on} />
        </ToastProvider>
      </MemoryRouter>
    );
    act(() => {
      root.render(tree(true));
      toast.push({ text: 'Warm-up started.', action: { label: 'See plan', onClick: () => {} } });
    });
    await wait(60_000);
    expect(shown()).toEqual(['Warm-up started.']);
    // once the pointer leaves it has its whole time still to run: it was never read
    const el = card('Warm-up started');
    act(
      () =>
        void el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })),
    );
    await wait(UNDO_MIN_MS - 500);
    expect(shown()).toEqual(['Warm-up started.']);
    await wait(700);
    expect(shown()).toEqual([]);
  });

  it('waits while focus is on its button too, until focus leaves the toast', async () => {
    act(() => void toast.push({ text: 'Removed Stripe.', action: undo() }));
    act(() => void toast.push({ text: 'Plain note.' }));
    const button = card('Removed Stripe').querySelector<HTMLButtonElement>('button:not([aria-label])')!;
    await wait(9000);
    act(() => button.focus());
    await wait(60_000);
    expect(shown()).toContain('Removed Stripe.');
    // moving to the toast's own Close button is still inside
    const close = card('Removed Stripe').querySelector<HTMLButtonElement>('button[aria-label]')!;
    act(() => close.focus());
    await wait(30_000);
    expect(shown()).toContain('Removed Stripe.');
    act(() => close.blur());
    await wait(3100);
    expect(shown()).not.toContain('Removed Stripe.');
  });
});

describe('toast rules', () => {
  it('give a working toast a minute, an Undo at least ten seconds, anything else five at most', () => {
    expect(toastLife({ working: true })).toBe(60_000);
    expect(toastLife({ action: undo() })).toBe(UNDO_MIN_MS);
    expect(toastLife({ action: undo(), ttl: 3000 })).toBe(UNDO_MIN_MS);
    expect(toastLife({ action: undo(), ttl: 30_000 })).toBe(30_000);
    expect(toastLife({})).toBe(4000);
    expect(toastLife({ ttl: 9000 })).toBe(5000);
    expect(toastLife({ ttl: 2000 })).toBe(2000);
  });

  it('stack: plain ones are replaced, ones with a button are kept, with a limit', () => {
    const mk = (id: number, action?: boolean) => ({
      id,
      text: String(id),
      at: 0,
      ...(action ? { action: undo() } : {}),
    });
    expect(stackToasts([mk(1), mk(2)], mk(3)).map((x) => x.id)).toEqual([3]);
    expect(stackToasts([mk(1, true), mk(2)], mk(3)).map((x) => x.id)).toEqual([1, 3]);
    expect(stackToasts([mk(1, true), mk(2, true), mk(3, true)], mk(4, true)).map((x) => x.id)).toEqual([
      2, 3, 4,
    ]);
  });
});

describe('the time of one toast (ToastTimer)', () => {
  it('goes after its life, and not before', async () => {
    const done = vi.fn();
    const t = new ToastTimer(5000, done);
    t.start();
    await wait(4999);
    expect(done).not.toHaveBeenCalled();
    await wait(2);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('a toast raised under a pointer that is already there keeps its time: the pointer came before the start', async () => {
    // the Save button sits where the toast appears, and on a slow machine the first effect runs after the pointer
    // has entered; the time used to become minus the whole clock and the toast went at once, with the pointer on it
    const done = vi.fn();
    const t = new ToastTimer(5000, done);
    t.hold('pointer', true);
    t.start();
    await wait(60_000);
    expect(done).not.toHaveBeenCalled();
    t.hold('pointer', false);
    await wait(4900);
    expect(done).not.toHaveBeenCalled();
    await wait(200);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('keeps what was left when the pointer arrives later, and gives a moment more after it leaves', async () => {
    const done = vi.fn();
    const t = new ToastTimer(5000, done);
    t.start();
    await wait(4500);
    t.hold('pointer', true);
    await wait(60_000);
    expect(done).not.toHaveBeenCalled();
    t.hold('pointer', false);
    await wait(2900);
    expect(done).not.toHaveBeenCalled();
    await wait(200);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('pointer and focus together hold it until both have left', async () => {
    const done = vi.fn();
    const t = new ToastTimer(5000, done);
    t.start();
    t.hold('pointer', true);
    t.hold('focus', true);
    t.hold('pointer', false);
    await wait(60_000);
    expect(done).not.toHaveBeenCalled();
    t.hold('focus', false);
    await wait(5100);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('stop ends it for good: nothing is dismissed once the toast has left the screen', async () => {
    const done = vi.fn();
    const t = new ToastTimer(5000, done);
    t.start();
    t.stop();
    await wait(60_000);
    expect(done).not.toHaveBeenCalled();
  });
});

describe('useWorking', () => {
  it('two buttons work side by side; the same one pressed twice runs once', async () => {
    const ran: string[] = [];
    const ends: Record<string, () => void> = {};
    const press = (key: string) =>
      working.run(key, `Working on ${key}`, () => {
        ran.push(key);
        return new Promise<void>((r) => {
          ends[key] = r;
        });
      });
    act(() => {
      void press('a');
      void press('a');
      void press('b');
    });
    expect(ran).toEqual(['a', 'b']);
    expect([working.isBusy('a'), working.isBusy('b')]).toEqual([true, true]);
    await act(async () => ends.a!());
    expect([working.isBusy('a'), working.isBusy('b')]).toEqual([false, true]);
    // done, so it can be pressed again
    act(() => void press('a'));
    expect(ran).toEqual(['a', 'b', 'a']);
  });

  it('a failure is said, and the button is free again', async () => {
    await act(async () => {
      await working.run('a', 'Working', () => Promise.reject(new Error('That did not go through.')));
    });
    expect(shown()).toEqual(['That did not go through.']);
    expect(working.isBusy('a')).toBe(false);
  });
});
