import 'fake-indexeddb/auto';
import type { OutboundMessage, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import type { SendNowOutcome } from '../engine/batch';
import { ToastProvider } from '../ui';
import { DraftPickBar } from './DraftPicks';
import { useGoing } from './useDraftPicks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The sends themselves, held until the test lets them finish. */
let finish: (out: SendNowOutcome[]) => void;
let fail: (e: Error) => void;
vi.mock('../engine/batch', async (real) => ({
  ...(await real<typeof import('../engine/batch')>()),
  batchCanSend: async () => true,
  linkedInBatchReady: async () => true,
  batchRoom: async () => ({ gmail: 20, linkedin: 20 }),
  sendBatchNow: () =>
    new Promise<SendNowOutcome[]>((yes, no) => {
      finish = yes;
      fail = no;
    }),
}));

const user = { id: 'u1' } as User;
const drafts = ['o1', 'o2'].map(
  (id, i) =>
    ({
      id,
      userId: 'u1',
      personId: `p${i + 1}`,
      channel: 'gmail',
      kind: 'schedule',
      bodyDraft: 'Hi there, does Thursday work? Alex',
      status: 'draft',
      createdAt: '2026-10-06T09:00:00.000Z',
    }) as OutboundMessage,
);
const byId = new Map(drafts.map((d) => [d.personId, { id: d.personId, displayName: d.personId } as Person]));
const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const page = () => document.body.textContent ?? '';

const Going = () => <i data-testid="going">{[...useGoing()].sort().join(' ')}</i>;
let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  await db.outbound.bulkPut(drafts);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <Going />
          <DraftPickBar
            user={user}
            picks={drafts.map((o) => ({ id: o.id, o }))}
            starred={new Set()}
            byId={byId}
            onClear={() => {}}
          />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await act(async () => q('drafts-pick-send')!.click());
  await vi.waitFor(() => expect(q('drafts-send-confirmed')).not.toBeNull());
  await act(async () => q('drafts-send-confirmed')!.click());
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await db.outbound.clear();
});

describe('sending the picked drafts', () => {
  it('reads as sent on the press, before any of them has gone', async () => {
    expect(page()).toContain('Sent 2.');
    expect(page()).not.toContain('Sending');
    expect(q('going')!.textContent).toBe('o1 o2');
    await act(async () => finish(drafts.map((d) => ({ draftId: d.id, ok: true, channel: 'gmail' }))));
    expect(page()).toContain('Sent 2.');
  });

  it('one that did not go comes back, and the toast says why in place of the first', async () => {
    await act(async () =>
      finish([
        { draftId: 'o1', ok: true, channel: 'gmail' },
        { draftId: 'o2', ok: false, error: 'No email address.', channel: 'gmail' },
      ]),
    );
    expect(q('going')!.textContent).toBe('o1');
    expect(page()).toContain('Sent 1. 1 stays a draft: No email address.');
    expect(page()).not.toContain('Sent 2.');
  });

  it('a send that breaks brings every one of them back', async () => {
    await act(async () => fail(new Error('You are offline.')));
    expect(q('going')!.textContent).toBe('');
    expect(page()).toContain('2 stay drafts: You are offline.');
    expect(page()).not.toContain('Sent 2.');
  });
});
