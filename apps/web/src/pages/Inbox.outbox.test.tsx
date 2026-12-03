import 'fake-indexeddb/auto';
import type { OutboundMessage } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { SessionProvider } from '../state/session';
import { type Built, build, TUESDAY } from '../test/morningAccounts';
import { ToastProvider } from '../ui';
import { OutboxItem } from './Inbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 600; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

let seed = 8100;
async function failedSend(over: Partial<OutboundMessage> = {}) {
  const b: Built = await build({
    name: 'outbox',
    seed: seed++,
    now: TUESDAY,
    people: 3,
    kinds: ['follow_up_bump'],
  });
  const p = b.people[1]!;
  await db.people.update(p.id, { primaryEmail: 'zed@oldmail.com', emails: ['zed@oldmail.com'] });
  const o: OutboundMessage = {
    id: 'out-failed',
    userId: b.user.id,
    personId: p.id,
    channel: 'gmail',
    kind: 'outreach',
    toEmail: 'zed@oldmail.com',
    subject: 'Question about Stripe',
    bodyDraft: 'Hi, a question about your work at Stripe.\n\nSam',
    status: 'failed',
    error: '550 5.1.1 address does not exist',
    generatedBy: 'template',
    createdAt: TUESDAY.toISOString(),
    ...over,
  } as OutboundMessage;
  await db.outbound.put(o);
  return { b, o, person: (await db.people.get(p.id))! };
}

async function mount(b: Built, o: OutboundMessage, onRetry?: () => void) {
  await setCurrentUserId(b.user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const person = await db.people.get(o.personId);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <OutboxItem o={o} person={person} onRetry={onRetry} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('outbox-failed-actions'), 'the failed card');
}

const type = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('a message that did not go out, in Drafts (PP-16)', () => {
  it('offers Edit address and Dismiss beside Try again', async () => {
    const { b, o } = await failedSend();
    await mount(b, o);
    const row = q('outbox-failed-actions')!;
    expect([...row.querySelectorAll('button')].map((x) => x.textContent?.trim())).toEqual([
      'Edit address',
      'Dismiss',
    ]);
    expect(document.body.textContent).toContain('Try again');
  });

  it('Edit address takes a new address, says when it is not one, and keeps the failed message to retry', async () => {
    const { b, o, person } = await failedSend();
    await mount(b, o);
    await act(async () => q('outbox-edit-address')!.click());
    const input = q('outbox-address-input') as HTMLInputElement;
    expect(input.value).toBe('zed@oldmail.com');

    await type(input, 'zed at newmail');
    await act(async () => q('outbox-address-save')!.click());
    await settle();
    expect(document.body.textContent).toContain('That does not look like an email address.');
    expect((await db.outbound.get(o.id))?.toEmail).toBe('zed@oldmail.com');

    await type(input, 'zed@newmail.com');
    await act(async () => q('outbox-address-save')!.click());
    await until(() => !q('outbox-address-form'), 'the form to close');
    expect((await db.outbound.get(o.id))?.toEmail).toBe('zed@newmail.com');
    expect((await db.people.get(person.id))?.primaryEmail).toBe('zed@newmail.com');
    expect((await db.outbound.get(o.id))?.status).toBe('failed');
    expect(q('toasts')?.textContent).toContain(
      'Address changed to zed@newmail.com. Press Try again to send it.',
    );
  });

  it('Dismiss drops the message and says so with an Undo that brings it back', async () => {
    const { b, o } = await failedSend();
    await mount(b, o);
    await act(async () => q('outbox-dismiss')!.click());
    await until(() => (q('toasts')?.textContent ?? '').includes('Dismissed the message to'), 'the toast');
    expect((await db.outbound.get(o.id))?.status).toBe('cancelled');
    const undo = [...(q('toasts')?.querySelectorAll('button') ?? [])].find((x) => x.textContent === 'Undo')!;
    await act(async () => undo.click());
    await settle();
    expect((await db.outbound.get(o.id))?.status).toBe('failed');
  });

  it('a LinkedIn message has no address to edit', async () => {
    const { b, o } = await failedSend({ channel: 'linkedin', toEmail: undefined, subject: undefined });
    await mount(b, o);
    expect(q('outbox-edit-address')).toBeNull();
    expect(q('outbox-dismiss')).not.toBeNull();
  });
});
