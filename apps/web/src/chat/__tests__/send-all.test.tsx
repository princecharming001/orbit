/**
 * Sending many from the chat (fix-chat-ux): "send them all" answers with the drafts card, each draft a row that opens
 * in place, and the plan already open as days at Send to many's steady pace. One Schedule press approves every email
 * as written for its time (scheduleBatch, the same approval Send to many gives); before it, nothing has a time and
 * nothing goes. LinkedIn messages are never in that press: alone they get a link to Send to many, which paces them.
 *
 * The real router (no key) and registry on the demo in fake-indexeddb; nothing calls a model or LinkedIn.
 */
import type { OutboundMessage, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/currentUser';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { SessionProvider } from '../../state/session';
import { execute } from '../registry';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import { dayWord, needsALine, planLines, splitForSendAll } from '../ui/cards/SendAll';
import { firstLineOf } from '../ui/cards/SendList';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx, NOW } from './helpers';

// pacing is switched off in the live version (PACING_ENABLED in core, docs/pacing.md); these tests keep it working, with
// the switch on, for when it comes back
vi.mock('@orbit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core')>()),
  PACING_ENABLED: true,
}));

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

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const settle = () => act(async () => new Promise((r) => setTimeout(r, 40)));
async function until(ok: () => boolean | Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('timed out');
    await settle();
  }
}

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

async function mountCard(env: ToolBlock['envelope'], toolName: string, status: ToolBlock['status'] = 'done') {
  const block: ToolBlock = { type: 'tool', toolUseId: 'toolu_all', toolName, status, envelope: env };
  const actions: CardActions = { approve: async () => undefined, cancel: async () => {}, send: () => {} };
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

const draft = (over: Partial<OutboundMessage>): OutboundMessage =>
  ({
    id: 'x',
    userId: 'u',
    personId: 'p',
    channel: 'gmail',
    kind: 'outreach',
    status: 'draft',
    bodyDraft: 'Hi Lena,\n\nI loved your talk on payments.\n\nAlex',
    createdAt: '',
    updatedAt: '',
    ...over,
  }) as OutboundMessage;

describe('what one press takes', () => {
  it('plans the ready emails; LinkedIn and drafts that still need a line stay on their own Send', () => {
    const split = splitForSendAll([
      draft({ id: 'e1' }),
      draft({ id: 'e2' }),
      draft({ id: 'l1', channel: 'linkedin' }),
      draft({ id: 'n1', needsInput: ['resume'] }),
      draft({ id: 'n2', bodyDraft: 'Hi {first}, ...' }),
      draft({ id: 's1', status: 'sent' }),
    ]);
    expect(split.emails.map((d) => d.id)).toEqual(['e1', 'e2']);
    expect(split.linkedIn.map((d) => d.id)).toEqual(['l1']);
    expect(split.needLine.map((d) => d.id)).toEqual(['n1', 'n2']);
    // a resume that is attached is not missing
    expect(needsALine(draft({ needsInput: ['resume'], attachments: [{ name: 'cv.pdf' } as never] }))).toBe(
      false,
    );
  });

  it('says the plan as days, with the time span of each', () => {
    const now = new Date('2026-10-06T09:00:00');
    const at = (iso: string) => ({ at: new Date(iso) });
    expect(
      planLines(
        [
          at('2026-10-06T14:10:00'),
          at('2026-10-06T15:40:00'),
          at('2026-10-07T10:05:00'),
          at('2026-10-09T10:00:00'),
        ],
        now,
      ),
    ).toEqual([
      'Today · 2 emails, 2:10 pm to 3:40 pm',
      'Tomorrow · 1 email, 10:05 am',
      `${dayWord(new Date('2026-10-09T10:00:00'), now)} · 1 email, 10:00 am`,
    ]);
    expect(dayWord(new Date('2026-10-09T10:00:00'), now)).toBe('Fri, Oct 9');
  });

  it('a folded row reads past the greeting', () => {
    expect(firstLineOf('Hi Lena,\n\nI loved your talk on payments.\n\nAlex')).toBe(
      'I loved your talk on payments.',
    );
    expect(firstLineOf('Quick question about the team.')).toBe('Quick question about the team.');
  });
});

describe('"send them all" in the chat', () => {
  it('answers with the card, the plan open; one Schedule press gives each email its time', async () => {
    const people = await freshPeople(4);
    expect(people).toHaveLength(4);
    const made = await execute(
      'create_drafts',
      { personIds: people.map((p) => p.id), channel: 'email' },
      makeCtx(user, { caller: 'router' }),
    );
    expect(made.kind, made.summary).toBe('drafts');
    const ids = ((made.data as { ui?: { drafts?: { id: string }[] } }).ui?.drafts ?? []).map((d) => d.id);
    expect(ids.length).toBe(4);

    // what the router asks for on "send them all" after a drafts card (answers-in-words and the offline threads
    // check the routing itself): those drafts, the plan to open at once
    const env = await execute(
      'list_drafts',
      { draftIds: ids, sendAll: true },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.kind).toBe('drafts');
    expect(env.summary).toBe('4 drafts ready. Nothing goes until you press Schedule.');
    await mountCard(env, 'list_drafts');

    // each draft one row: who, and the first line past the greeting; a row opens in place
    expect($$('[data-testid="send-list-item"]')).toHaveLength(4);
    expect($$('[data-testid="send-list-body"]')).toHaveLength(0);
    expect($$('[data-testid="send-list-open"]')).toHaveLength(4);
    await act(async () => $('[data-testid="send-list-open"]')!.click());
    expect($$('[data-testid="send-list-body"]')).toHaveLength(1);
    // no burst button: the paced plan is the way
    expect($('[data-testid="send-list-confirm"]')).toBeNull();

    // the plan is already open, as days; nothing has a time yet
    await until(() => !!$('[data-testid="send-all-days"] li:not([aria-hidden])'));
    const days = $$('[data-testid="send-all-days"] li').map((l) => l.textContent ?? '');
    expect(days.length).toBeGreaterThan(0);
    for (const d of days) expect(d).toMatch(/^(Today|Tomorrow|\w{3}, \w{3} \d+) · \d emails?, /);
    expect($('[data-testid="send-all-schedule"]')?.textContent).toBe('Schedule 4');
    for (const id of ids) {
      const o = await db.outbound.get(id);
      expect(o?.status).toBe('draft');
      expect(o?.sendAt).toBeUndefined();
    }
    expect(host.textContent).not.toMatch(/[—–!]/);

    // one press: every email approved as written for its own time, kept as a batch the queue shows
    await act(async () => ($('[data-testid="send-all-schedule"]') as HTMLButtonElement).click());
    await until(() => !!$('[data-testid="send-all-done"]'));
    expect($('[data-testid="send-all-done"]')!.textContent).toMatch(
      /^Scheduled 4\. First: \S+, (today|tomorrow|\w{3}, \w{3} \d+) \d+:\d\d [ap]m\. Scheduled$/,
    );
    expect($('[data-testid="send-all-queue"]')!.getAttribute('href')).toBe('/inbox?tab=scheduled');
    const after = (await db.outbound.bulkGet(ids)) as OutboundMessage[];
    const times = after.map((o) => Date.parse(o.sendAt ?? ''));
    for (const t of times) expect(t).toBeGreaterThanOrEqual(NOW.getTime() - 60_000);
    // spaced, never back to back
    const sorted = [...times].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++)
      expect(sorted[i]! - sorted[i - 1]!).toBeGreaterThanOrEqual(5 * 60_000);
    const batch = (await db.batches.where('userId').equals(user.id).toArray()).find((b) =>
      ids.every((id) => b.draftIds.includes(id)),
    );
    expect(batch?.scheduledAt).toBeTruthy();
  });

  it('LinkedIn messages alone get "Send all N" as a link to Send to many, never a press that sends', async () => {
    const people = await freshPeople(2);
    const rows: string[] = [];
    for (const [i, p] of people.entries()) {
      const id = `li_${i}`;
      rows.push(id);
      await db.outbound.put(
        draft({
          id,
          userId: user.id,
          personId: p.id,
          channel: 'linkedin',
          bodyDraft: `Hi ${p.firstName}, a quick hello.`,
        }),
      );
    }
    const env = await execute(
      'list_drafts',
      { draftIds: rows, sendAll: true },
      makeCtx(user, { caller: 'router' }),
    );
    await mountCard(env, 'list_drafts');
    const all = $('[data-testid="send-list-send-all"]')!;
    expect(all.textContent).toBe('Send all 2');
    expect(all.getAttribute('href')).toBe(`/send?drafts=${rows.join(',')}`);
    expect($('[data-testid="send-all-plan"]')).toBeNull();
    for (const id of rows) expect((await db.outbound.get(id))?.status).toBe('draft');
  });
});

describe('the approval for scheduling drafts (schedule_sends)', () => {
  it('is one short sentence, then who and when a line a day, and a button that says Schedule N', async () => {
    const people = await freshPeople(3);
    const made = await execute(
      'create_drafts',
      { personIds: people.map((p) => p.id), channel: 'email' },
      makeCtx(user, { caller: 'router' }),
    );
    const ids = ((made.data as { ui?: { drafts?: { id: string }[] } }).ui?.drafts ?? []).map((d) => d.id);
    expect(ids.length).toBe(3);
    const env = await execute('schedule_sends', { draftIds: ids }, makeCtx(user, { caller: 'llm' }));
    expect(env.kind, env.summary).toBe('needs_confirmation');
    const data = env.data as { summary: string; lines?: string[]; approveLabel?: string };
    expect(data.summary).toBe(
      "Schedule 3 emails for each person's morning, their time, spaced out. The times below are yours. Each is checked again before it goes, and held back if they replied.",
    );
    expect(data.approveLabel).toBe('Schedule 3');
    expect(data.lines?.length).toBeGreaterThan(0);
    const named = data.lines!.join(' ');
    for (const p of people) expect(named).toContain(p.displayName);
    for (const l of data.lines!) expect(l).toMatch(/^(Today|Tomorrow|\w{3}, \w{3} \d+) · .+ \d+:\d\d [ap]m$/);
    // nothing has a time before the press
    for (const id of ids) expect((await db.outbound.get(id))?.sendAt).toBeUndefined();

    await mountCard(env, 'schedule_sends', 'pending');
    expect($$('[data-testid="confirm-lines"] li').map((l) => l.textContent)).toEqual(data.lines);
    expect($('[data-testid="confirm-approve"]')?.textContent).toBe('Schedule 3');
    expect(host.textContent).not.toMatch(/[—–!]/);
  });
});
