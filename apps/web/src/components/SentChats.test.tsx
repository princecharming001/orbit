import 'fake-indexeddb/auto';
import type { OutboundMessage, Person } from '@orbit/core';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { sentChats } from '../engine/sentChats';
import { SentChatRow, sentKind } from './SentChats';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const person = { id: 'p1', displayName: 'Hannah Jain', firstName: 'Hannah' } as Person;
const sent = {
  id: 'o1',
  userId: 'u1',
  personId: 'p1',
  channel: 'gmail',
  kind: 'schedule',
  suggestionId: 's1',
  subject: 'Thursday',
  bodyDraft: 'Hi Hannah,\n\nDoes Thursday work?\n\nThanks, Alex',
  status: 'sent',
  sentAt: '2026-10-06T10:00:00.000Z',
  createdAt: '2026-10-06T09:00:00.000Z',
} as OutboundMessage;

const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => (q(id) as HTMLElement).click());

function One({ answers }: { answers?: { at: string; text: string }[] }) {
  const [open, setOpen] = useState(false);
  const [chat] = sentChats([sent], new Map(answers ? [['p1', answers]] : []));
  return (
    <MemoryRouter>
      <ul>
        <SentChatRow
          userId="u1"
          chat={chat!}
          person={person}
          open={open}
          onToggle={() => setOpen((v) => !v)}
        />
      </ul>
    </MemoryRouter>
  );
}
async function draw(answers?: { at: string; text: string }[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<One answers={answers} />));
}

describe('the Sent list, one conversation per person', () => {
  it('closed, a row is the person, the channel mark and the newest words, and nothing it repeats on every row', async () => {
    await draw();
    expect(q('sent-row')!.textContent).toContain('Hannah Jain');
    expect(q('sent-preview')!.textContent).toBe('Does Thursday work? Thanks, Alex');
    expect(q('draft-channel')!.getAttribute('aria-label')).toBe('Email');
    expect(q('sent-reply')).toBeNull();
    expect(q('sent-row')!.textContent).not.toMatch(/No reply|[—–!]/);
    expect(q('sent-toggle')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('a press on the row opens the message as it was written, another closes it, and the arrow does the same', async () => {
    await draw();
    await click('sent-head');
    expect(q('sent-toggle')!.getAttribute('aria-expanded')).toBe('true');
    expect(q('sent-message')!.textContent).toContain('Hi Hannah,\n\nDoes Thursday work?\n\nThanks, Alex');
    expect(q('sent-message')!.textContent).toContain('Thursday');
    await click('sent-head');
    expect(q('sent-toggle')!.getAttribute('aria-expanded')).toBe('false');
    // closed, what is folded away cannot be reached with the keyboard
    expect(q('sent-thread')!.closest('[inert]')).not.toBeNull();
    await click('sent-toggle');
    expect(q('sent-toggle')!.getAttribute('aria-expanded')).toBe('true');
    expect(q('sent-thread')!.closest('[inert]')).toBeNull();
  });

  it('once they answer, the row says Replied and shows their words', async () => {
    await draw([{ at: '2026-10-07T09:00:00.000Z', text: 'Thursday is great' }]);
    expect(q('sent-reply')!.textContent).toBe('Replied');
    expect(q('sent-preview')!.textContent).toBe('Thursday is great');
  });

  it('names a message as its card did (PP-27)', () => {
    expect(sentKind(sent, new Map([['s1', 'schedule_propose']]))).toBe('Find a time');
    expect(sentKind(sent, new Map([['s1', 'schedule_confirm']]))).toBe('Confirm time');
    // a message the student wrote by hand has no card: it keeps its own kind
    expect(sentKind({ ...sent, suggestionId: undefined }, new Map())).not.toMatch(/Find a time|Confirm time/);
  });
});
