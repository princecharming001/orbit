/**
 * Sending many from the chat with pacing off (PACING_ENABLED in core, docs/pacing.md): "send them all" answers with
 * the drafts card and Send all already asking once; the press shows every row as sent at once and sends them one after
 * another behind, nothing paced or planned. One that does not go says why in its row. Asked in words to schedule with
 * no time, Orbit asks when.
 *
 * The real registry on the demo in fake-indexeddb; the sends go through a fake `sendDraft`, so nothing leaves.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/currentUser';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { ASK_SEND_TIME } from '../../engine/pickTime';
import { clearPrefs } from '../../integrations/prefs';
import { SessionProvider } from '../../state/session';
import { execute } from '../registry';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx, NOW } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;
beforeAll(async () => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true, toFake: ['Date'] });
  await clearPrefs();
  user = await loadDemo({ reset: true, now: NOW });
  await setCurrentUserId(user.id);
}, 90_000);
afterAll(() => {
  vi.useRealTimers();
});

let host: HTMLDivElement;
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

const $ = (sel: string) => document.body.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...document.body.querySelectorAll<HTMLElement>(sel)];
const settle = () => act(async () => new Promise((r) => setTimeout(r, 40)));
async function until(ok: () => boolean | Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('timed out');
    await settle();
  }
}
/** how many rows carry this status */
const rowsSaying = (word: string) =>
  $$('[data-testid="queue-row"]').filter((r) => r.textContent?.endsWith(`${word}Open`)).length;
const click = (sel: string) => act(async () => ($(sel) as HTMLElement).click());

async function freshPeople(n: number) {
  const people = await db.people.where('userId').equals(user.id).toArray();
  const chats = await db.chats.where('userId').equals(user.id).toArray();
  const out = await db.outbound.where('userId').equals(user.id).toArray();
  return people
    .filter(
      (p) =>
        p.isHuman &&
        !p.hiddenAt &&
        p.primaryEmail &&
        !chats.some((c) => c.personId === p.id) &&
        !out.some((o) => o.personId === p.id),
    )
    .slice(0, n);
}

async function emailDrafts(n: number): Promise<string[]> {
  return (await madeDrafts(n)).ids;
}

/** n email drafts written by create_drafts, and the card it answered with. */
async function madeDrafts(n: number): Promise<{ ids: string[]; env: ToolBlock['envelope'] }> {
  const people = await freshPeople(n);
  expect(people).toHaveLength(n);
  const made = await execute(
    'create_drafts',
    { personIds: people.map((p) => p.id), channel: 'email' },
    makeCtx(user, { caller: 'router' }),
  );
  expect(made.kind, made.summary).toBe('drafts');
  return {
    ids: ((made.data as { ui?: { drafts?: { id: string }[] } }).ui?.drafts ?? []).map((d) => d.id),
    env: made,
  };
}

async function mountCard(
  env: ToolBlock['envelope'],
  toolName: string,
  sendDraft?: CardActions['sendDraft'],
  status: ToolBlock['status'] = 'done',
) {
  const block: ToolBlock = { type: 'tool', toolUseId: 'toolu_all', toolName, status, envelope: env };
  const actions: CardActions = {
    approve: async () => undefined,
    cancel: async () => {},
    send: () => {},
    ...(sendDraft ? { sendDraft } : {}),
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ResultCard block={block} actions={actions} />
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  for (let i = 0; i < 5; i++) await settle();
}

describe('"send them all" with pacing off', () => {
  it('opens with Send all asking once; the press sends each now, one after another, no plan and no times', async () => {
    const ids = await emailDrafts(3);
    const env = await execute(
      'list_drafts',
      { draftIds: ids, sendAll: true },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.summary).toBe('3 drafts ready. Nothing goes until you press Send.');
    const sent: string[] = [];
    let release: () => void = () => {};
    // the first send waits: every row already reads as sent while it is held
    const first = new Promise<void>((r) => {
      release = r;
    });
    await mountCard(env, 'list_drafts', async (_origin, id) => {
      if (!sent.length) await first;
      sent.push(id);
      return undefined;
    });
    // no plan of days, no pace: the one question is already asked
    expect($('[data-testid="send-all-plan"]')).toBeNull();
    expect($('[data-testid="queue-send-all-yes"]')?.textContent).toBe('Yes, send 3');
    expect(host.textContent).not.toMatch(/[—–!]|pace|spread/i);
    await click('[data-testid="queue-send-all-yes"]');
    await until(() => rowsSaying('Sent') === 3);
    expect(host.textContent).not.toMatch(/Sending/);
    expect($('[data-testid="queue-send-all"]')).toBeNull();
    release();
    await until(() => sent.length === 3);
    expect(sent.sort()).toEqual([...ids].sort());
    for (const id of ids) expect((await db.outbound.get(id))?.sendAt).toBeUndefined();
  });

  it('newly written drafts: Send all at the foot asks once, and Not yet sends nothing', async () => {
    const { env } = await madeDrafts(3);
    const sent: string[] = [];
    await mountCard(env, 'create_drafts', async (_origin, id) => {
      sent.push(id);
      return undefined;
    });
    expect($$('[data-testid="queue-row"]')).toHaveLength(3);
    expect($('[data-testid="queue-send-all"]')?.textContent).toBe('Send all 3');
    await click('[data-testid="queue-send-all"]');
    await click('[data-testid="queue-send-all-no"]');
    expect($('[data-testid="queue-send-all"]')?.textContent).toBe('Send all 3');
    expect(sent).toEqual([]);
  });

  it('one that does not go says why in its row; the others still go', async () => {
    const { ids, env } = await madeDrafts(3);
    const tried: string[] = [];
    await mountCard(env, 'create_drafts', async (_origin, id) => {
      tried.push(id);
      if (id === ids[1]) return 'You are at today\u2019s limit.';
      await db.outbound.update(id, { status: 'sent' });
      return undefined;
    });
    await click('[data-testid="queue-send-all"]');
    await click('[data-testid="queue-send-all-yes"]');
    await until(() => tried.length === 3 && rowsSaying('Not sent') === 1);
    expect(rowsSaying('Sent')).toBe(2);
    expect(host.textContent).toContain('You are at today\u2019s limit.');
    // it is still a draft, to try again on its own
    expect((await db.outbound.get(ids[1]!))?.status).toBe('draft');
  });

  it('a draft still missing a line is left out of Send all', async () => {
    const { ids, env } = await madeDrafts(3);
    await db.outbound.update(ids[0]!, { bodyDraft: 'Hi {first}, hello.', bodyFinal: undefined });
    await mountCard(env, 'create_drafts', async () => undefined);
    expect($$('[data-testid="queue-row"]')).toHaveLength(3);
    expect($('[data-testid="queue-send-all"]')?.textContent).toBe('Send all 2');
  });
});

describe('schedule_sends with pacing off', () => {
  it('with no time named it asks when, and nothing gets a time', async () => {
    const ids = await emailDrafts(2);
    const env = await execute('schedule_sends', { draftIds: ids }, makeCtx(user, { caller: 'llm' }));
    expect(env.summary).toBe(ASK_SEND_TIME);
    for (const id of ids) expect((await db.outbound.get(id))?.sendAt).toBeUndefined();
  });

  it('with a time: one sentence, every email at that time, and a button that says Schedule N', async () => {
    const ids = await emailDrafts(3);
    const at = new Date(2026, 9, 8, 9, 0);
    const env = await execute(
      'schedule_sends',
      { draftIds: ids, startAt: at.toISOString() },
      makeCtx(user, { caller: 'llm' }),
    );
    expect(env.kind, env.summary).toBe('needs_confirmation');
    const data = env.data as { summary: string; lines?: string[]; approveLabel?: string };
    expect(data.summary).toBe(
      'Schedule 3 emails for the time you picked. Each is checked again before it goes, and held back if they replied.',
    );
    expect(data.approveLabel).toBe('Schedule 3');
    for (const l of data.lines!) expect(l).toMatch(/^Thu, Oct 8 · .+ 9:00 am$/);
    for (const id of ids) expect((await db.outbound.get(id))?.sendAt).toBeUndefined();
  });
});
