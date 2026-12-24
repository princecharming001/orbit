import type { OutboundMessage, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../ui';
import { Queue } from './Queue';

/**
 * Drafts, Scheduled: Send now answers at once. The toast says it went the moment it is pressed, while the send itself
 * is still out (here it never answers); a refusal that comes back later says so in a toast of its own.
 */

const engine = vi.hoisted(() => ({
  answer: undefined as undefined | Promise<boolean>,
  calls: 0,
  finish: undefined as undefined | (() => void),
}));
vi.mock('../engine/queue', async (importOriginal) => {
  const real = await importOriginal<typeof import('../engine/queue')>();
  return {
    ...real,
    sendNow: () => {
      engine.calls++;
      return (
        engine.answer ??
        new Promise<boolean>((r) => {
          engine.finish = () => r(true);
        })
      );
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-12-04T15:00:00.000Z';
const user = { id: 'u_now', timezone: 'America/New_York', createdAt: AT } as User;
const ivy = {
  id: 'p_ivy',
  userId: user.id,
  displayName: 'Ivy Chen',
  firstName: 'Ivy',
  lastName: 'Chen',
  nameNormalized: 'ivy chen',
  emails: ['ivy@example.com'],
  relationshipType: 'unknown',
  strength: 0.2,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
} as Person;
const row = {
  id: 'o_now',
  userId: user.id,
  personId: ivy.id,
  channel: 'gmail',
  kind: 'outreach',
  toEmail: 'ivy@example.com',
  subject: 'A question about payments',
  bodyDraft: 'Hi Ivy, a quick question about payments.',
  status: 'queued',
  sendAt: new Date(Date.now() + 3_600_000).toISOString(),
  pickedTime: true,
  autopilot: true,
  createdAt: AT,
} as OutboundMessage;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  engine.answer = undefined;
  engine.calls = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <Queue user={user} rows={[row]} byId={new Map([[ivy.id, ivy]])} />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});
const sendNow = () => document.querySelector<HTMLButtonElement>('[data-testid="scheduled-send-now"]')!;

describe('Send now on a scheduled message', () => {
  it('says Sent at once while the send is still out, and a second press sends nothing more', async () => {
    await act(async () => sendNow().click());
    expect(document.body.textContent).toContain('Sent to Ivy.');
    expect(document.body.textContent).not.toMatch(/Sending/);
    // it has left the list, so there is nothing to wait for and nothing to press a second time
    expect(sendNow()).toBeNull();
    expect(engine.calls).toBe(1);
    await act(async () => engine.finish?.());
  });

  it('a send refused later says so in a toast', async () => {
    engine.answer = Promise.resolve(false);
    await act(async () => sendNow().click());
    await act(async () => new Promise((r) => setTimeout(r, 10)));
    expect(document.body.textContent).toContain('Your message to Ivy did not go.');
    // and it is back in the list
    expect(sendNow()).toBeTruthy();
  });
});
