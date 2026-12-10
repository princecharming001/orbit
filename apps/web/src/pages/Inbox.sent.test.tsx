import 'fake-indexeddb/auto';
import type { OutboundMessage, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { firstAnswerAfter, SentRow, sentVia } from './Inbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const person = {
  id: 'p1',
  displayName: 'Hannah Jain',
  firstName: 'Hannah',
} as Person;
const sent = {
  id: 'o1',
  userId: 'u1',
  personId: 'p1',
  channel: 'gmail',
  kind: 'schedule',
  bodyDraft: 'Does Thursday work?',
  status: 'sent',
  sentAt: '2026-10-06T10:00:00.000Z',
} as OutboundMessage;

const text = () => document.body.querySelector('[data-testid="sent-row"]')?.textContent ?? '';

describe('the Sent list names a message as its card did (PP-27)', () => {
  it('Find a time and Confirm time, not Scheduling and Reply', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const draw = (cardKind?: 'schedule_propose' | 'schedule_confirm') =>
      act(async () =>
        root!.render(
          <MemoryRouter>
            <SessionProvider>
              <ToastProvider>
                <ul>
                  <SentRow o={sent} person={person} cardKind={cardKind} />
                </ul>
              </ToastProvider>
            </SessionProvider>
          </MemoryRouter>,
        ),
      );
    await draw('schedule_propose');
    expect(text()).toContain('Find a time');
    await draw('schedule_confirm');
    expect(text()).toContain('Confirm time');
    // a message the student wrote by hand has no card: it keeps its own kind
    await draw(undefined);
    expect(text()).not.toContain('Find a time');
    expect(text()).not.toContain('Confirm time');
  });
});

describe('the Sent list says which channel a message went by (PL-12)', () => {
  it('names the channel in plain words', () => {
    expect(sentVia({ channel: 'gmail' })).toBe('by email');
    expect(sentVia({ channel: 'linkedin' })).toBe('on LinkedIn');
    // a channel Orbit no longer offers is never named
    expect(sentVia({ channel: 'imessage' })).toBe('');
    expect(sentVia({ channel: 'instagram' })).toBe('');
    expect(sentVia({ channel: 'x' })).toBe('');
  });

  it('a row shows it next to the name and the kind', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const draw = (o: OutboundMessage) =>
      act(async () =>
        root!.render(
          <MemoryRouter>
            <SessionProvider>
              <ToastProvider>
                <ul>
                  <SentRow o={o} person={person} />
                </ul>
              </ToastProvider>
            </SessionProvider>
          </MemoryRouter>,
        ),
      );
    await draw(sent);
    expect(document.body.querySelector('[data-testid="sent-via"]')!.textContent).toBe('by email');
    await draw({ ...sent, channel: 'linkedin' } as OutboundMessage);
    expect(document.body.querySelector('[data-testid="sent-via"]')!.textContent).toBe('on LinkedIn');
    expect(text()).not.toMatch(/[—–!]/);
  });

  it('a click anywhere on a long row opens the whole message, and the reply word follows the answer', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const long = {
      ...sent,
      bodyDraft: `Hi Hannah, ${'this is a longer note. '.repeat(10)}\n\nThanks, Anish`,
    } as OutboundMessage;
    const draw = (replied?: string) =>
      act(async () =>
        root!.render(
          <MemoryRouter>
            <SessionProvider>
              <ToastProvider>
                <ul>
                  <SentRow o={long} person={person} repliedAt={replied} />
                </ul>
              </ToastProvider>
            </SessionProvider>
          </MemoryRouter>,
        ),
      );
    const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`);
    await draw();
    expect(q('sent-reply')!.textContent).toBe('No reply');
    expect(q('sent-full')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Show more/);
    await act(async () => (q('sent-row') as HTMLElement).click());
    expect(q('sent-full')).not.toBeNull();
    await act(async () => (q('sent-row') as HTMLElement).click());
    expect(q('sent-full')).toBeNull();
    await draw('2026-10-07T09:00:00.000Z');
    expect(q('sent-reply')!.textContent).toBe('Replied');
    expect(text()).not.toMatch(/[—–!]/);
  });

  it('only an answer after the message counts as a reply', () => {
    expect(firstAnswerAfter(undefined, sent.sentAt)).toBeUndefined();
    expect(firstAnswerAfter(['2026-10-05T10:00:00.000Z'], sent.sentAt)).toBeUndefined();
    expect(firstAnswerAfter(['2026-10-09T10:00:00.000Z', '2026-10-07T10:00:00.000Z'], sent.sentAt)).toBe(
      '2026-10-07T10:00:00.000Z',
    );
  });
});
