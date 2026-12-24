/**
 * The drafts view in the chat (the drafts list and Today's list): grouped by who is waiting on whom; a row opens that
 * draft under a row of faces; the open face pressed again goes back. A send from either card goes through send_draft.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { createChatEngine } from '../agent';
import { ChatStore } from '../agent/store';
import { PanelProvider } from '../panel/PanelProvider';
import { execute, registry } from '../registry';
import { tapActionId } from '../types';
import { groupOf } from '../ui/cards/DraftQueue';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import { readDrafts, readPipeline, readSuggestions } from '../ui/cards/shapes';
import type { ToolBlock } from '../ui/threadStore';
import { NOW } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;
beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
  await clearPrefs();
  await setCurrentUserId(user.id);
}, 120_000);

const settle = async (n = 30) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 4)));
};

const engine = () =>
  createChatEngine({ registry, execute, user: () => user, store: new ChatStore(), now: () => NOW });

/** Runs a card tool the way a tap does, so the run is recorded and can send. */
async function listed(tool: 'list_drafts' | 'get_today_brief' | 'list_pipeline') {
  const e = engine();
  const c = await e.startConversation({ temporary: false });
  const step = { label: tool, run: { tool, input: {}, done: tool } };
  const env = await e.runStep(c.id, `toolu_${tool}`, step);
  const origin = tapActionId(`toolu_${tool}`, step);
  const block: ToolBlock = { type: 'tool', toolUseId: origin, toolName: tool, envelope: env, status: 'done' };
  return { e, env, origin, block };
}

async function mount(block: ToolBlock, sends: { origin: string; draftId: string }[] = []) {
  const actions: CardActions = {
    approve: async () => undefined,
    cancel: async () => {},
    send: () => {},
    sendDraft: async (origin, draftId) => {
      sends.push({ origin, draftId });
      return undefined;
    },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <PanelProvider>
              <ResultCard block={block} actions={actions} />
            </PanelProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle(40);
  const $$ = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
  const click = async (el: HTMLElement) => {
    await act(async () => el.click());
    await settle();
  };
  return {
    host,
    $$,
    click,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

describe('the drafts view', () => {
  it('sorts each kind of message by who is waiting on whom', () => {
    expect(groupOf('reply')).toBe('Waiting on you');
    expect(groupOf('schedule')).toBe('Waiting on you');
    expect(groupOf('bump')).toBe('Keep warm');
    expect(groupOf('thank_you')).toBe('Keep warm');
    expect(groupOf('referral_ask')).toBe('Keep warm');
    expect(groupOf('first_touch')).toBe('New people');
  });

  it('lists everyone with no counts or message types; a row opens the draft; the open face goes back', async () => {
    const { block, env } = await listed('list_drafts');
    const m = await mount(block);
    const rows = m.$$('queue-row');
    expect(rows.length).toBe(Math.min(8, readDrafts(env.data).length));
    expect(rows.length).toBeGreaterThan(2);
    const list = m.host.textContent!;
    expect(list).toContain('Waiting on you');
    expect(list).not.toMatch(/drafts left|to send|Follow-up|Thank-you|First message|Scheduling/);
    expect(m.$$('queue-face')).toHaveLength(0);

    await m.click(rows[1]!);
    const faces = m.$$('queue-face');
    expect(faces.length).toBeGreaterThanOrEqual(rows.length);
    expect(faces[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(m.host.querySelector('textarea')).not.toBeNull();
    expect(m.host.textContent).not.toMatch(/drafts left/);

    // another face switches drafts
    await m.click(m.$$('queue-face')[0]!);
    expect(m.$$('queue-face')[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(m.$$('queue-face')[1]!.getAttribute('aria-pressed')).toBe('false');

    // the open face again: back to the list
    await m.click(m.$$('queue-face')[0]!);
    expect(m.$$('queue-face')).toHaveLength(0);
    expect(m.$$('queue-row')).toHaveLength(rows.length);
    await m.unmount();
  }, 60_000);

  it('the chats card is the same card: a chat with a message written opens as that draft, and can send it', async () => {
    const { block, env, e, origin } = await listed('list_pipeline');
    const m = await mount(block);
    const list = m.host.textContent!;
    expect(list).toContain('Gone quiet');
    expect(list).not.toMatch(/First message sent|Staying in touch/);
    await m.click(m.$$('queue-row')[0]!);
    expect(m.$$('queue-faces')).toHaveLength(1);
    // the quiet chat's follow-up is written: the same editor as the drafts list, with one name on it
    expect(m.host.querySelector('textarea')).not.toBeNull();
    expect(m.host.textContent).not.toContain('Dismiss');
    await m.unmount();
    // a message to someone on this card: others are waiting to people it does not list
    const on = new Set(readPipeline(env.data).items.map((x) => x.person.id));
    const id = (await db.suggestions
      .filter((x) => x.status === 'pending' && !!x.outboundMessageId && !!x.personId && on.has(x.personId))
      .first())!.outboundMessageId!;
    const own = await e.approve(origin, undefined, { draftId: id });
    expect(own.summary).not.toBe('That draft is not on this card.');
  }, 60_000);

  it("Today's list shows its drafted messages in the same view, and a send names one of its drafts", async () => {
    const { block, env, e, origin } = await listed('get_today_brief');
    const { ids, suggestions } = readSuggestions(env.data);
    const cards = [...suggestions, ...(await db.suggestions.bulkGet(ids)).filter((x) => !!x)];
    const drafted = cards.flatMap((x) => (x?.outboundMessageId ? [x.outboundMessageId] : []));
    expect(drafted.length).toBeGreaterThan(0);
    const m = await mount(block);
    expect(m.$$('queue-row').length).toBeGreaterThan(0);
    await m.unmount();

    // a draft that is not on the card is refused; one of its own goes to send_draft
    const other = await e.approve(origin, undefined, { draftId: 'out_not_here' });
    expect(other.kind).toBe('error');
    expect(other.summary).toBe('That draft is not on this card.');
    const own = await e.approve(origin, undefined, { draftId: drafted[0]! });
    expect(own.summary).not.toBe('That draft is not on this card.');
    expect(own.summary).not.toBe('That approval is no longer available.');
  }, 60_000);
});
