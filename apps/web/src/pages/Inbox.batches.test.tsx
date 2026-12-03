import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { BatchesWaiting } from './Inbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('messages written for a Send to many batch (PP-05)', () => {
  it('are listed in one row each, with the way back into the batch', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <MemoryRouter>
          <BatchesWaiting batches={[{ id: 'b1', name: '90 people, Oct 6', unsent: 90 }]} />
        </MemoryRouter>,
      ),
    );
    const rows = document.body.querySelectorAll('[data-testid="drafts-batch"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('Messages to 90 people, Oct 6');
    expect(rows[0]?.textContent).toContain('90 not approved yet');
    const open = rows[0]?.querySelector('a');
    expect(open?.getAttribute('href')).toBe('/send?batch=b1');
    expect(open?.textContent).toBe('Open');
  });
});
