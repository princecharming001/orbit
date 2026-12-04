/**
 * The thread card (show_conversation): the last messages with one person in their own words, the name linked to
 * their page, a long message clamped with Show more, Reply as the main button and a link to the whole conversation.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';
import type { ThreadData } from './ThreadCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
const sent: string[] = [];

async function render(ui: ThreadData) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const env: ResultEnvelope = { kind: 'thread', data: { ui, forModel: {} }, summary: 'x', href: ui.fullHref };
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: 't1',
    toolName: 'show_conversation',
    envelope: env,
    status: 'done',
  };
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <ResultCard
          block={block}
          actions={{
            approve: async () => undefined,
            cancel: async () => {},
            send: (t) => {
              sent.push(t);
            },
          }}
        />
      </MemoryRouter>,
    );
  });
}

// the clock is pinned to the afternoon: "1 h ago" must not turn into "yesterday" when the suite runs in the first hour of a day
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-10T15:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  sent.length = 0;
});

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const LONG = `${'I run operations for a firm that works with owners on their taxes. '.repeat(12)}Let me know.`;

const thread = (over: Partial<ThreadData> = {}): ThreadData => ({
  personId: 'p1',
  name: 'Maya Chen',
  firstName: 'Maya',
  role: 'Analyst at Evercore',
  linkedinUrl: 'https://www.linkedin.com/in/mayachen',
  messages: [
    {
      id: 'a',
      out: true,
      channel: 'linkedin',
      at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      text: 'Hi Maya',
    },
    {
      id: 'b',
      out: false,
      channel: 'email',
      at: new Date(Date.now() - 3_600_000).toISOString(),
      text: LONG,
      subject: 'Re: Hi',
    },
  ],
  total: 4,
  waiting: true,
  href: '/people/p1',
  fullHref: '/people/p1?tab=conversation',
  ...over,
});

describe('the thread card', () => {
  it('shows the messages in order with who wrote them, the channel and when, and the real words', async () => {
    await render(thread());
    expect($('[data-testid="thread-card"]')).toBeTruthy();
    const rows = $$('[data-testid="thread-message"]');
    expect(rows.map((r) => r.dataset.direction)).toEqual(['out', 'in']);
    expect(rows[0]!.textContent).toContain('You');
    expect(rows[1]!.textContent).toContain('Maya');
    expect(rows[1]!.querySelector('[aria-label="Email"]')).toBeTruthy();
    expect(rows[0]!.querySelector('[aria-label="LinkedIn"]')).toBeTruthy();
    expect(rows[1]!.textContent).toMatch(/1 h ago/);
    expect($$('[data-testid="thread-text"]')[1]!.textContent).toBe(LONG);
    expect(host.textContent).toContain('2 earlier messages');
    // no person card bits: no NEXT STEPS, no closeness badge
    expect(host.textContent).not.toMatch(/next steps/i);
  });

  it('links the name to their page and the whole conversation, and clamps a long message with Show more', async () => {
    await render(thread());
    expect($('[data-testid="thread-name"]')!.getAttribute('href')).toBe('/people/p1');
    expect($('[data-testid="thread-full"]')!.getAttribute('href')).toBe('/people/p1?tab=conversation');
    const more = $('[data-testid="thread-more"]')!;
    const text = $$('[data-testid="thread-text"]')[1]!;
    expect(text.className).toMatch(/line-clamp-/);
    await act(async () => more.click());
    expect(text.className).not.toMatch(/line-clamp-/);
    expect(more.textContent).toBe('Show less');
    // a short one is never clamped
    expect($$('[data-testid="thread-more"]')).toHaveLength(1);
  });

  it('Reply drafts the answer in the chat; with no messages yet it is Write to', async () => {
    await render(thread());
    const reply = $$('button').find((b) => b.textContent?.includes('Reply'))!;
    await act(async () => reply.click());
    expect(sent).toEqual(['Draft a reply to Maya Chen']);
    act(() => root!.unmount());
    root = undefined;
    host.remove();
    await render(thread({ messages: [], total: 0, waiting: false }));
    expect(host.textContent).toContain('No messages with them yet.');
    expect($$('button').some((b) => b.textContent?.includes('Write to Maya'))).toBe(true);
    expect($('[data-testid="thread-full"]')).toBeNull();
  });
});
