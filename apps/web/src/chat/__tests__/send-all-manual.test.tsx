/**
 * Sending many from the chat with pacing off (PACING_ENABLED in core, docs/pacing.md): "send them all" answers with
 * the drafts card and "Send all N now" already asking once; the press shows every row as sent at once and sends them
 * one after another behind, nothing paced or planned. The clock beside it schedules every email for one time the student picks, all together; LinkedIn
 * messages are never scheduled. Asked in words to schedule with no time, Orbit asks when.
 *
 * The real registry on the demo in fake-indexeddb; the sends go through a fake `sendDraft`, so nothing leaves.
 */
import type { OutboundMessage, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/currentUser';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { ASK_SEND_TIME, tomorrowMorning } from '../../engine/pickTime';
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
    expect($('[data-testid="send-list-confirm"]')?.textContent).toContain('Send these 3 messages now?');
    expect(host.textContent).not.toMatch(/[—–!]|pace|spread/i);
    await click('[data-testid="send-list-send-all-yes"]');
    await until(() => $$('[data-testid="send-list-sent"]').length === 3);
    for (const line of $$('[data-testid="send-list-sent"]')) expect(line.textContent).toBe('Sent');
    expect(host.textContent).not.toMatch(/Sending/);
    release();
    await until(() => !!$('[data-testid="send-list-done"]'));
    expect($('[data-testid="send-list-done"]')!.textContent).toBe('Sent 3.');
    expect(sent.sort()).toEqual([...ids].sort());
    for (const id of ids) expect((await db.outbound.get(id))?.sendAt).toBeUndefined();
  });

  it('the clock beside Send all schedules every email for one picked time, together; each says when', async () => {
    const { ids, env } = await madeDrafts(3);
    await mountCard(env, 'create_drafts', async () => undefined);
    await until(() => !!$('[data-testid="send-list-schedule-all"]'));
    expect($('[data-testid="send-list-send-all"]')?.textContent).toBe('Send all 3 now');
    await click('[data-testid="send-list-schedule-all"]');
    const picker = $('[data-testid="send-list-schedule-all-picker"]');
    expect(picker).toBeTruthy();
    expect($$('[data-testid^="schedule-pick-"]').map((b) => b.textContent)).toEqual([
      'Tomorrow morningWed 8:00 am',
      'Monday morningMon 8:00 am',
    ]);
    await click('[data-testid="schedule-pick-tomorrow"]');
    await until(() => !!$('[data-testid="send-list-scheduled"]'));
    expect($('[data-testid="send-list-scheduled"]')!.textContent).toBe(
      'Scheduled 3 for Wed, Oct 7, 8:00 am.',
    );
    const at = tomorrowMorning(NOW).toISOString();
    for (const id of ids) {
      const o = (await db.outbound.get(id)) as OutboundMessage;
      expect(o.status).toBe('queued');
      expect(o.sendAt).toBe(at);
      expect(o.pickedTime).toBe(true);
    }
    await until(() => $$('[data-testid="scheduled-when"]').length === 3);
    for (const w of $$('[data-testid="scheduled-when"]'))
      expect(w.textContent).toBe('Scheduled for Wed, Oct 7, 8:00 am');
    // Cancel on one: a draft again
    await act(async () => $$('[data-testid="scheduled-cancel-send"]')[0]!.click());
    await until(() => $$('[data-testid="scheduled-when"]').length === 2);
  });

  it('LinkedIn messages alone: Send all sends them on the press here, and nothing offers to schedule them', async () => {
    const people = await freshPeople(2);
    const rows: string[] = [];
    for (const [i, p] of people.entries()) {
      const id = `li_manual_${i}`;
      rows.push(id);
      await db.outbound.put({
        id,
        userId: user.id,
        personId: p.id,
        channel: 'linkedin',
        kind: 'outreach',
        status: 'draft',
        bodyDraft: `Hi ${p.firstName}, a quick hello.`,
        generatedBy: 'template',
        createdAt: NOW.toISOString(),
      } as OutboundMessage);
    }
    const env = await execute(
      'list_drafts',
      { draftIds: rows, sendAll: true },
      makeCtx(user, { caller: 'router' }),
    );
    await mountCard(env, 'list_drafts', async () => undefined);
    // asked in words, the one question is open; Not yet shows the button
    await click('[data-testid="send-list-send-all-no"]');
    const all = $('[data-testid="send-list-send-all"]')!;
    expect(all.textContent).toBe('Send all 2 now');
    expect(all.getAttribute('href')).toBeNull();
    expect($('[data-testid="send-list-schedule-all"]')).toBeNull();
    expect($('[data-testid="send-list-schedule"]')).toBeNull();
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
