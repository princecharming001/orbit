import type { OutboundMessage, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { ToastProvider } from '../ui';
import { Queue } from './Queue';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Drafts, Scheduled: a row shows one line of the message; a click opens all of it, subject included. */

const AT = '2026-12-04T15:00:00.000Z';
const user = { id: 'u_whole', timezone: 'America/New_York', createdAt: AT } as User;
const ivy = {
  id: 'p_ivy',
  userId: user.id,
  displayName: 'Ivy Chen',
  firstName: 'Ivy',
  lastName: 'Chen',
  nameNormalized: 'ivy chen',
  emails: ['ivy@example.com'],
  primaryEmail: 'ivy@example.com',
  relationshipType: 'unknown',
  strength: 0.2,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
} as Person;
const BODY = `${'I have been reading about how your team handles payments for small shops. '.repeat(8)}\n\nBest,\nSam`;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  await wipeDatabase();
  await db.people.put(ivy);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('a scheduled message opened to read', () => {
  it('shows one line closed, and the whole message with its subject when opened', async () => {
    const row: OutboundMessage = {
      id: 'o_long',
      userId: user.id,
      personId: ivy.id,
      channel: 'gmail',
      kind: 'outreach',
      toEmail: 'ivy@example.com',
      subject: 'A question about payments',
      bodyDraft: BODY,
      status: 'queued',
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      pickedTime: true,
      autopilot: true,
      generatedBy: 'template',
      createdAt: AT,
    } as OutboundMessage;
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <Queue user={user} rows={[row]} byId={new Map([[ivy.id, ivy]])} />
          </ToastProvider>
        </MemoryRouter>,
      ),
    );
    const text = () => host.querySelector<HTMLButtonElement>('[data-testid="scheduled-text"]')!;
    expect(host.querySelector('[data-testid="scheduled-whole"]')).toBeNull();
    expect(text().textContent).toBe('A question about payments');
    await act(async () => text().click());
    const whole = host.querySelector('[data-testid="scheduled-whole"]')!;
    expect(whole.textContent).toContain('A question about payments');
    expect(whole.textContent).toContain(BODY.slice(-40));
    expect(text().getAttribute('aria-expanded')).toBe('true');
    await act(async () => text().click());
    expect(host.querySelector('[data-testid="scheduled-whole"]')).toBeNull();
  });
});
