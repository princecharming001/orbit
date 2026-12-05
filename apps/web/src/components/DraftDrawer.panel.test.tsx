/**
 * The draft panel: one draft open over whatever the student was looking at, the same row Drafts shows. Whoever opens
 * it says which draft (the address, for most pages; the find table keeps it itself, also inside a chat card) and what
 * closing does. It gets out of the way by itself when the draft is sent, discarded or not there.
 */
import type { OutboundMessage, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { ToastProvider } from '../ui';
import { DraftDrawer, DraftPanel } from './DraftDrawer';

// the row and its editor are tested on their own; here the row only has to show which draft it was given
vi.mock('./DraftMessage', () => ({
  MessageRow: ({ o, onOpenChange }: { o: OutboundMessage; onOpenChange: (open: boolean) => void }) => (
    <li data-testid="row" data-draft={o.id}>
      {o.bodyDraft}
      <button type="button" data-testid="row-close" onClick={() => onOpenChange(false)}>
        Close
      </button>
    </li>
  ),
}));
vi.mock('./people/NextStep', () => ({ NextStepPanel: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = '2026-10-01T12:00:00.000Z';
const rhea = {
  id: 'p1',
  userId: 'u1',
  displayName: 'Rhea Kapoor',
  firstName: 'Rhea',
  lastName: 'Kapoor',
  emails: ['rhea@amazon.com'],
  primaryEmail: 'rhea@amazon.com',
  createdAt: at,
  updatedAt: at,
} as unknown as Person;
const draft = (over: Partial<OutboundMessage> = {}) =>
  ({
    id: 'd1',
    userId: 'u1',
    personId: 'p1',
    kind: 'outreach',
    channel: 'gmail',
    status: 'draft',
    bodyDraft: 'Hi Rhea, a question about Amazon.',
    createdAt: at,
    ...over,
  }) as unknown as OutboundMessage;

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  await wipeDatabase();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

const $ = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (ok()) return;
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const show = (id: string | undefined, onClose: () => void, at = '/chat') =>
  act(async () => {
    root.render(
      <MemoryRouter initialEntries={[at]}>
        <ToastProvider>
          <DraftPanel id={id} onClose={onClose} />
        </ToastProvider>
      </MemoryRouter>,
    );
  });

describe('the draft panel', () => {
  it('with no draft named there is nothing; with one, the row opens in a panel named for who it is to', async () => {
    await db.people.put(rhea);
    await db.outbound.put(draft());
    const onClose = vi.fn();
    await show(undefined, onClose);
    expect($('draft-panel')).toBeNull();

    await show('d1', onClose);
    await until(() => !!$('draft-panel-person'), 'the panel');
    expect($('row')!.dataset.draft).toBe('d1');
    expect($('row')!.textContent).toContain('Hi Rhea, a question about Amazon.');
    // their name opens their page, and the same draft can be opened in Drafts
    expect($('draft-panel-person')!.textContent).toBe('Rhea');
    expect($('draft-panel-person')!.getAttribute('href')).toBe('/people/p1');
    expect($('draft-panel-open-drafts')!.getAttribute('href')).toBe('/inbox?person=p1');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closing is the opener’s to do: the row closing itself asks for it, and the panel stays until told', async () => {
    await db.people.put(rhea);
    await db.outbound.put(draft());
    const onClose = vi.fn();
    await show('d1', onClose);
    await until(() => !!$('row'), 'the row');
    await act(async () => $('row-close')!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect($('draft-panel')).not.toBeNull();
    await show(undefined, onClose);
    expect($('draft-panel')).toBeNull();
  });

  it('a draft that is sent, discarded or not there closes the panel by itself', async () => {
    await db.people.put(rhea);
    const onClose = vi.fn();
    // never there
    await show('missing', onClose);
    await until(() => onClose.mock.calls.length === 1, 'the close for a missing draft');
    expect($('draft-panel')).toBeNull();

    // sent while it is open
    await db.outbound.put(draft());
    await show('d1', onClose);
    await until(() => !!$('row'), 'the row');
    await act(async () => {
      await db.outbound.update('d1', { status: 'sent' });
    });
    await until(() => onClose.mock.calls.length === 2, 'the close after sending');
    expect($('draft-panel')).toBeNull();

    // discarded while it is open
    await db.outbound.put(draft({ id: 'd2' }));
    await show('d2', onClose);
    await until(() => !!$('row'), 'the row');
    await act(async () => {
      await db.outbound.delete('d2');
    });
    await until(() => onClose.mock.calls.length === 3, 'the close after discarding');
    expect($('draft-panel')).toBeNull();
  });

  it('the address still opens it on every other page (?compose=<draft id>)', async () => {
    await db.people.put(rhea);
    await db.outbound.put(draft());
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/people?compose=d1']}>
          <ToastProvider>
            <DraftDrawer />
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    await until(() => !!$('row'), 'the row');
    expect($('row')!.dataset.draft).toBe('d1');
  });
});
