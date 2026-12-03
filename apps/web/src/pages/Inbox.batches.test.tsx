import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatchesWaiting } from './Inbox';

const discarding = vi.hoisted(() => ({ discardBatch: vi.fn() }));
vi.mock('../engine/batch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../engine/batch')>()),
  discardBatch: discarding.discardBatch,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

async function show(batches: { id: string; name: string; unsent: number; kept?: number }[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <BatchesWaiting batches={batches} />
      </MemoryRouter>,
    ),
  );
  return document.body.querySelectorAll('[data-testid="drafts-batch"]');
}

describe('messages written for a Send to many batch (PP-05, PL-7, PL-8)', () => {
  it('are listed in one row each, with the way back into the batch and a way to throw it away', async () => {
    const rows = await show([{ id: 'b1', name: '90 people, Oct 6', unsent: 90 }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('Messages to 90 people, Oct 6');
    expect(rows[0]?.textContent).toContain('not approved yet');
    const open = rows[0]?.querySelector('a');
    expect(open?.getAttribute('href')).toBe('/send?batch=b1');
    expect(open?.textContent).toBe('Open');
    expect(rows[0]?.querySelector('[data-testid="drafts-batch-discard"]')?.textContent).toBe('Discard');
  });

  it('says how many messages are left, the number the page has, not how many were picked (PL-7)', async () => {
    const rows = await show([{ id: 'b1', name: '97 people, Dec 3', unsent: 66 }]);
    const text = rows[0]?.textContent ?? '';
    expect(text).toContain('Messages to 66 people, Dec 3');
    expect(text).not.toContain('97');
    // the number is said once
    expect(text.match(/\d+/g)).toEqual(['66', '3']);
  });

  it('a batch named for who is in it keeps its name and says how many are waiting', async () => {
    const rows = await show([{ id: 'b2', name: 'Recruiters, Dec 3', unsent: 5 }]);
    expect(rows[0]?.textContent).toContain('Messages to Recruiters, Dec 3');
    expect(rows[0]?.textContent).toContain('5 not approved yet');
  });

  it('V-13: a draft the student already had is one of the messages, said apart', async () => {
    const rows = await show([{ id: 'b1', name: '47 people, Dec 3', unsent: 47, kept: 1 }]);
    const text = rows[0]?.textContent ?? '';
    expect(text).toContain('Messages to 47 people, Dec 3');
    expect(text).toContain('46 new and 1 you already wrote, not approved yet');
  });

  it('V-12: Discard says Discarding right away, and cannot be pressed twice while a big batch is set aside', async () => {
    let finish: () => void = () => {};
    discarding.discardBatch.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ batch: {}, cancelled: ['a', 'b'] });
        }),
    );
    const rows = await show([{ id: 'b1', name: '47 people, Dec 3', unsent: 47 }]);
    const button = rows[0]!.querySelector<HTMLButtonElement>('[data-testid="drafts-batch-discard"]')!;
    await act(async () => button.click());
    expect(button.textContent).toBe('Discarding...');
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    expect(discarding.discardBatch).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(button.textContent).toBe('Discard');
    expect(button.disabled).toBe(false);
  });
});
