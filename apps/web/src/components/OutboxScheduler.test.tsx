import type { OutboundMessage, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/currentUser';
import { db } from '../db/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ runs: 0 }));
vi.mock('../engine/send', async (real) => {
  const actual = await real<typeof import('../engine/send')>();
  return {
    ...actual,
    // the sending itself is tested in engine/send.test.ts: here, when it is asked to run
    sendDueQueued: async (u: User) => {
      h.runs++;
      const now = new Date().toISOString();
      const due = await db.outbound
        .where('status')
        .equals('queued')
        .filter((o) => o.userId === u.id && o.sendAt! <= now)
        .toArray();
      for (const o of due) await db.outbound.update(o.id, { status: 'sent', sentAt: now });
      return due.map((o) => ({ id: o.id, ok: true }));
    },
  };
});

import { nextQueuedCheck } from '../engine/send';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { OutboxScheduler } from './OutboxScheduler';

const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const message = (id: string, sendAt: string, over: Partial<OutboundMessage> = {}) =>
  ({
    id,
    userId: 'u1',
    personId: 'p1',
    channel: 'gmail',
    kind: 'first',
    status: 'queued',
    sendAt,
    bodyDraft: 'Hi',
    ...over,
  }) as unknown as OutboundMessage;

let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  h.runs = 0;
  await db.users.put({ id: 'u1', firstName: 'Test' } as unknown as User);
  await setCurrentUserId('u1');
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <OutboxScheduler />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await wait(100);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await db.outbound.clear();
});

describe('the outbox', () => {
  it('does nothing while the queue is empty', async () => {
    const before = h.runs;
    await wait(1300);
    expect(h.runs).toBe(before);
  });

  it('sends a message when its undo window ends, once', async () => {
    await db.outbound.put(message('m1', new Date(Date.now() + 500).toISOString()));
    await wait(250);
    expect((await db.outbound.get('m1'))!.status).toBe('queued');
    await wait(700);
    expect((await db.outbound.get('m1'))!.status).toBe('sent');
    expect(host.ownerDocument.body.textContent).toContain('Sent to');
    const after = h.runs;
    await wait(1200);
    expect(h.runs).toBe(after);
  });

  it('a message taken back leaves nothing to wake for', async () => {
    await db.outbound.put(message('m1', new Date(Date.now() + 400).toISOString()));
    await wait(100);
    await db.outbound.update('m1', { status: 'draft', sendAt: undefined });
    await wait(600);
    expect((await db.outbound.get('m1'))!.status).toBe('draft');
    expect(await nextQueuedCheck('u1')).toBeUndefined();
  });

  it('waits for the next time, checks every second while one is due, and less often once it is long overdue', async () => {
    const now = new Date('2026-10-12T12:00:00.000Z');
    const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
    // someone the outbox on the page is not sending for, so it leaves these alone
    const mine = (id: string, sendAt: string) => message(id, sendAt, { userId: 'u2' });
    await db.outbound.put(mine('later', at(10_000)));
    expect(await nextQueuedCheck('u2', now)).toBe(10_005);
    await db.outbound.put(mine('days', at(86_400_000)));
    await db.outbound.delete('later');
    expect(await nextQueuedCheck('u2', now)).toBe(30_000);
    await db.outbound.put(mine('old', at(-3_600_000)));
    expect(await nextQueuedCheck('u2', now)).toBe(15_000);
    await db.outbound.put(mine('due', at(-1000)));
    expect(await nextQueuedCheck('u2', now)).toBe(1000);
    expect(await nextQueuedCheck('someone else', now)).toBeUndefined();
  });
});
