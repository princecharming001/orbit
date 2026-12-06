import type { OutboundMessage, Person, User } from '@orbit/core';
import { afterAcceptHash, DRAFT_ACCEPTED } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { ToastProvider } from '../ui';
import { Queue } from './Queue';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Drafts, Scheduled: a LinkedIn follow-up the student approved with the request says when it goes after the accept
 * ("Sends about 3:45 pm, after Bach accepted"), is not one that waits for them, and Cancel makes it a ready draft.
 * Without an account: nothing here reaches LinkedIn.
 */

const AT = '2026-12-04T15:00:00.000Z';
const BODY = 'Thanks for connecting, Bach. Could I ask you about your work?';
const user = {
  id: 'u_queue',
  email: 'sam@school.edu',
  fullName: 'Sam Lee',
  firstName: 'Sam',
  timezone: 'America/New_York',
  createdAt: AT,
} as User;
const bach = {
  id: 'p_bach',
  userId: user.id,
  displayName: 'Bach Tran',
  firstName: 'Bach',
  lastName: 'Tran',
  nameNormalized: 'bach tran',
  emails: [],
  linkedinUrl: 'https://www.linkedin.com/in/bach-tran',
  linkedinConnectedOn: '2026-12-06',
  relationshipType: 'unknown',
  strength: 0.2,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
} as Person;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  await wipeDatabase();
  await db.people.put(bach);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};

describe('Drafts, Scheduled: the follow-up after an accept', () => {
  it('says it goes about a time after Bach accepted, with Cancel, and Cancel makes it a ready draft', async () => {
    const accepted = new Date(Date.now() - 60_000);
    const sendAt = new Date(accepted.getTime() + 9 * 60_000);
    const row: OutboundMessage = {
      id: 'o_follow',
      userId: user.id,
      personId: bach.id,
      channel: 'linkedin',
      kind: 'bump',
      bodyDraft: BODY,
      bodyFinal: BODY,
      status: 'queued',
      autopilot: true,
      sendAt: sendAt.toISOString(),
      queuedAt: sendAt.toISOString(),
      afterAccept: { hash: afterAcceptHash(BODY), approvedAt: AT },
      acceptedAt: accepted.toISOString(),
      generatedBy: 'template',
      createdAt: AT,
    } as OutboundMessage;
    await db.outbound.put(row);
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <Queue user={user} rows={[row]} byId={new Map([[bach.id, bach]])} />
          </ToastProvider>
        </MemoryRouter>,
      ),
    );
    await settle();
    const when = sendAt
      .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })
      .replace(/\s/g, ' ')
      .toLowerCase();
    const line = host.querySelector('[data-testid="scheduled-after-accept"]');
    expect(line?.textContent).toBe(`Sends about ${when}, after Bach accepted`);
    expect(line?.textContent).not.toMatch(/[—!]/);
    // it goes on its own at its time: not one of the sends that wait for the student
    expect(host.querySelector('[data-testid="scheduled-at"]')?.textContent).not.toBe('Waiting');
    const cancel = host.querySelector<HTMLElement>('[data-testid="scheduled-cancel"]')!;
    await act(async () => cancel.click());
    await settle();
    expect(await db.outbound.get(row.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
  });
});
