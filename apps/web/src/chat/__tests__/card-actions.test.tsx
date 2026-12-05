/**
 * No dead buttons on a chat card. Each card kind is drawn from a real tool result on the sample student (the demo, no
 * Claude key: the tools run as the no-key router runs them), and every button and link on it is clicked, one per
 * fresh card, asserting that something the student can see happens: the app goes to a page (or the side panel), a
 * message is sent, a step runs in place, or the card itself changes (a row opens, a box shows, a toast says so).
 * Every in-app link also names a page the app or the side panel can show.
 *
 * It started from the owner's report: the brief's "Open" on a reply that asked something did nothing, because the
 * card it opened draws nothing for a question (SuggestionCard returns null for needs_you).
 */
import type { Suggestion, User } from '@orbit/core';
import { act, type MouseEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { clearPrefs } from '../../integrations/prefs';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { PanelProvider, usePanel } from '../panel/PanelProvider';
import { internalHrefOf, panelizable } from '../panel/routes';
import { execute } from '../registry';
import type { ResultEnvelope, StepRun } from '../types';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx, NOW } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;
const ids: Record<string, string> = {};

/** The app's own pages outside the panel (Send to many, onboarding): a link may go there too. */
const APP_ONLY = [/^\/send(\?|$)/, /^\/onboarding(\/|$)/, /^\/welcome$/];

beforeAll(async () => {
  user = await loadDemo({ reset: true, now: NOW });
  await clearPrefs();
  await setCurrentUserId(user.id);
  const people = await db.people.where('userId').equals(user.id).toArray();
  const chats = await db.chats.where('userId').equals(user.id).toArray();
  const messages = await db.messages.where('userId').equals(user.id).toArray();
  const withThread = chats.find((c) => messages.some((m) => m.fromPersonId === c.personId))!;
  ids.chatPerson = withThread.personId;
  const far = people.find((p) => !chats.some((c) => c.personId === p.id) && p.isHuman && !p.hiddenAt)!;
  ids.far = far.id;
  const draft = (await db.outbound.where('userId').equals(user.id).toArray()).find(
    (o) => o.status === 'draft',
  )!;
  ids.draft = draft.id;
  // someone wrote back with a question: the Needs you card the owner's brief showed, with the reply it came from
  const asker = people.find((p) => p.id === ids.chatPerson)!;
  const reply = messages.find((m) => m.fromPersonId === asker.id)!;
  await db.messages.update(reply.id, {
    bodyText: 'Great to hear from you. How much is rent near the office? Happy to share more.',
  });
  const card: Suggestion = {
    id: 'sug_needs_you_audit',
    userId: user.id,
    kind: 'needs_you',
    personId: asker.id,
    chatId: withThread.id,
    status: 'pending',
    priorityScore: 0.99,
    reasonText: `${asker.displayName} asked: "Curious what Alex is building; asks whether he needs help" What should I say?`,
    signals: { replyClass: 'question' },
    payload: {
      question: 'Curious what Alex is building; asks whether he needs help',
      personName: asker.displayName,
      messageId: reply.id,
      replyClass: 'question',
    },
    dedupeKey: 'needs_you:audit',
    createdAt: NOW.toISOString(),
  } as unknown as Suggestion;
  await db.suggestions.put(card);
  ids.needsYou = card.id;
  const message = (await db.suggestions.where('userId').equals(user.id).toArray()).find(
    (s) => s.status === 'pending' && !!s.outboundMessageId,
  );
  ids.messageCard = message?.id ?? card.id;
}, 120_000);

afterAll(() => {
  document.body.innerHTML = '';
});

/** The chat column's own rule (ChatWithPanel): an in-app link opens beside the chat. */
function Column({ children }: { children: ReactNode }) {
  const panel = usePanel();
  const onClickCapture = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
    if (!panel || !a || a.target === '_blank') return;
    const href = internalHrefOf(a);
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    panel.open(href, { focus: true });
  };
  return <div onClickCapture={onClickCapture}>{children}</div>;
}

let probe = { key: '', where: '' };
function Probe() {
  const l = useLocation();
  probe = { key: l.key, where: `${l.pathname}${l.search}` };
  return null;
}

const settle = async (n = 25) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 4)));
};

interface Effects {
  sends: string[];
  steps: string[];
  approvals: number;
  opened: number;
  files: number;
}

async function mountCard(block: ToolBlock) {
  const fx: Effects = { sends: [], steps: [], approvals: 0, opened: 0, files: 0 };
  const actions: CardActions = {
    approve: async () => {
      fx.approvals++;
      return undefined;
    },
    cancel: async () => {
      fx.approvals++;
    },
    send: (t) => {
      fx.sends.push(t);
    },
    runStep: async (_origin, step: { label: string; run: StepRun }): Promise<ResultEnvelope> => {
      fx.steps.push(step.label);
      return { kind: 'text', data: undefined, summary: 'Done.' };
    },
    sendDraft: async () => {
      fx.approvals++;
      return undefined;
    },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <SessionProvider>
          <ToastProvider>
            <PanelProvider>
              <Probe />
              <Column>
                <ResultCard block={block} actions={actions} />
              </Column>
            </PanelProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle(40);
  return {
    host,
    fx,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

/** What can be clicked on a card: enabled buttons, links, and anything acting as a button. */
function clickables(host: HTMLElement): HTMLElement[] {
  return [
    ...host.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [role="button"], summary'),
    // a control inside a folded part (aria-hidden, as ThreadContext's Collapse while closed) is not on screen
  ].filter((el) => !el.closest('[inert]') && !el.parentElement?.closest('[aria-hidden="true"]'));
}

function labelOf(el: HTMLElement): string {
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return (
    text ||
    el.getAttribute('aria-label') ||
    el.getAttribute('title') ||
    el.dataset.testid ||
    el.getAttribute('href') ||
    el.tagName
  ).slice(0, 60);
}

/** The same element on a fresh card: the n-th with this label. */
function find(host: HTMLElement, label: string, nth: number): HTMLElement | undefined {
  return clickables(host).filter((el) => labelOf(el) === label)[nth];
}

/**
 * What the student can see, apart from the clicked control itself: the words on the page and the controls on it. A
 * button that only changes its own label ("Open" to "Close" over an empty space) changed nothing they can use.
 */
/** Classes that show or hide what is already there (a clamped message opened by "Show more"). */
const SHOWING =
  /^(line-clamp-\d+|hidden|invisible|opacity-0|truncate|sr-only|grid-rows-\[[01]fr\]|max-h-.+)$/;

function visible(el: HTMLElement): { text: string; controls: number; showing: string } {
  el.setAttribute('data-audit-self', '');
  const clone = document.body.cloneNode(true) as HTMLElement;
  el.removeAttribute('data-audit-self');
  clone.querySelector('[data-audit-self]')?.remove();
  for (const hidden of clone.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  const showing = [...clone.querySelectorAll<HTMLElement>('[class]')]
    .map((x) => [...x.classList].filter((c) => SHOWING.test(c)).join(' '))
    .join('|');
  return {
    text: (clone.textContent ?? '').replace(/\s+/g, ' '),
    controls: clone.querySelectorAll('input, textarea, select, button, a[href]').length,
    showing,
  };
}

const snapshot = (fx: Effects, el: HTMLElement) =>
  JSON.stringify({
    probe,
    seen: el.isConnected ? visible(el) : 'gone',
    sends: fx.sends.length,
    steps: fx.steps.length,
    approvals: fx.approvals,
    opened: fx.opened,
    files: fx.files,
  });

/** A click on an in-app link or one that leaves for another site: where it goes, and whether that is a real page. */
function linkProblem(a: HTMLAnchorElement): string | undefined {
  const raw = a.getAttribute('href') ?? '';
  if (/^(https?:|mailto:|tel:)/.test(raw))
    return raw.startsWith('http') && !a.target ? 'opens in place' : undefined;
  if (!raw.startsWith('/')) return `odd href ${raw}`;
  if (panelizable(raw) || APP_ONLY.some((r) => r.test(raw))) return undefined;
  return `no page for ${raw}`;
}

/** The tables a click can change: put back after each one, so every click meets the card as it was. */
const KEPT = [
  'suggestions',
  'outbound',
  'chats',
  'people',
  'targetCompanies',
  'notes',
  'recommendations',
  'facts',
  'chatActions',
  'warmups',
] as const;

async function keep(): Promise<() => Promise<void>> {
  const saved = await Promise.all(KEPT.map((t) => db.table(t).toArray()));
  return async () => {
    for (const [i, t] of KEPT.entries()) {
      await db.table(t).clear();
      await db.table(t).bulkPut(saved[i]!);
    }
  };
}

async function audit(block: ToolBlock): Promise<{ checked: string[]; dead: string[] }> {
  const restore = await keep();
  const first = await mountCard(block);
  const seen = new Map<string, number>();
  const targets = clickables(first.host).map((el) => {
    const label = labelOf(el);
    const nth = seen.get(label) ?? 0;
    seen.set(label, nth + 1);
    return { label, nth };
  });
  first.unmount();
  const dead: string[] = [];
  const checked: string[] = [];
  const origOpen = window.open;
  for (const t of targets.slice(0, 60)) {
    const m = await mountCard(block);
    const el = find(m.host, t.label, t.nth);
    if (!el) {
      m.unmount();
      continue;
    }
    checked.push(t.label);
    if (el instanceof HTMLAnchorElement) {
      const problem = linkProblem(el);
      if (problem) dead.push(`${t.label}: ${problem}`);
      // a link to another site is the browser's to open: its href is the check
      if (/^(https?:|mailto:|tel:)/.test(el.getAttribute('href') ?? '')) {
        m.unmount();
        continue;
      }
    }
    window.open = (() => {
      m.fx.opened++;
      return null;
    }) as typeof window.open;
    const onFile = (e: Event) => {
      if ((e.target as HTMLInputElement | null)?.type === 'file') {
        m.fx.files++;
        e.preventDefault();
      }
    };
    document.addEventListener('click', onFile, true);
    const before = snapshot(m.fx, el);
    await act(async () => el.click());
    await settle();
    const after = snapshot(m.fx, el);
    document.removeEventListener('click', onFile, true);
    window.open = origOpen;
    if (before === after) dead.push(t.label);
    m.unmount();
    await restore();
  }
  return { checked, dead };
}

const run = async (tool: string, input: Record<string, unknown>, caller: 'ui' | 'llm' = 'ui') => {
  const ctx = makeCtx(user, { caller });
  const env = await execute(tool, input, ctx);
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: ctx.toolUseId ?? `toolu_${tool}`,
    toolName: tool,
    envelope: env,
    status: env.kind === 'needs_confirmation' ? 'pending' : 'done',
  };
  return { env, block };
};

const CASES: {
  name: string;
  tool: string;
  input: () => Record<string, unknown>;
  caller?: 'llm';
  kind: string;
}[] = [
  { name: 'the brief', tool: 'get_today_brief', input: () => ({}), kind: 'brief' },
  {
    name: 'one Needs you card',
    tool: 'get_today_brief',
    input: () => ({ cardId: ids.needsYou }),
    kind: 'suggestion',
  },
  {
    name: 'one message card',
    tool: 'get_today_brief',
    input: () => ({ cardId: ids.messageCard }),
    kind: 'suggestion',
  },
  {
    name: 'a person',
    tool: 'get_person',
    input: () => ({
      personId: ids.chatPerson,
      include: ['facts', 'timeline', 'conversation', 'drafts', 'connections', 'notes', 'promises'],
    }),
    kind: 'person',
  },
  { name: 'people', tool: 'search_people', input: () => ({ filter: 'chats' }), kind: 'people' },
  { name: 'the pipeline', tool: 'list_pipeline', input: () => ({}), kind: 'pipeline' },
  {
    name: 'the pipeline as a table',
    tool: 'list_pipeline',
    input: () => ({ view: 'table' }),
    kind: 'pipeline',
  },
  { name: 'drafts', tool: 'list_drafts', input: () => ({}), kind: 'drafts' },
  { name: 'a draft', tool: 'get_draft', input: () => ({ draftId: ids.draft }), kind: 'draft' },
  { name: 'routes to a person', tool: 'find_routes', input: () => ({ personId: ids.far }), kind: 'routes' },
  { name: 'a company', tool: 'find_routes', input: () => ({ company: 'Stripe' }), kind: 'company' },
  {
    name: 'a conversation',
    tool: 'show_conversation',
    input: () => ({ personId: ids.chatPerson }),
    kind: 'thread',
  },
  { name: 'notes', tool: 'list_notes', input: () => ({}), kind: 'note' },
  { name: 'settings', tool: 'get_settings', input: () => ({}), kind: 'settings' },
  { name: 'chats this week', tool: 'list_upcoming_chats', input: () => ({}), kind: 'any' },
  { name: 'the week', tool: 'week_review', input: () => ({}), kind: 'any' },
  { name: 'Discover', tool: 'list_recommendations', input: () => ({}), kind: 'any' },
  { name: 'the intro web', tool: 'get_intro_web', input: () => ({}), kind: 'any' },
  {
    name: 'choices',
    tool: 'offer_choices',
    input: () => ({
      options: [
        { label: 'Show my pipeline', message: 'Show my pipeline' },
        { label: 'Who replied', message: 'Who replied' },
      ],
    }),
    kind: 'choices',
  },
  {
    name: 'a send to approve',
    tool: 'send_draft',
    input: () => ({ draftId: ids.draft }),
    caller: 'llm',
    kind: 'needs_confirmation',
  },
];

describe('every button and link on a chat card does something', () => {
  for (const c of CASES)
    it(c.name, async () => {
      const { env, block } = await run(c.tool, c.input(), c.caller);
      if (c.kind !== 'any') expect(env.kind, env.summary).toBe(c.kind);
      const { checked, dead } = await audit(block);
      expect(checked.length, `${c.name}: nothing to click (${env.kind}: ${env.summary})`).toBeGreaterThan(0);
      expect(dead, `${c.name}: dead or wrong (${checked.length} checked)`).toEqual([]);
    }, 120_000);
});

describe('every kind of card of the day', () => {
  it('opens to something from the brief, and draws something on its own', async () => {
    const pending = (await db.suggestions.where('userId').equals(user.id).toArray()).filter(
      (s) => s.status === 'pending',
    );
    const one = new Map<string, Suggestion>();
    for (const s of pending) if (!one.has(s.kind)) one.set(s.kind, s);
    expect(one.size).toBeGreaterThan(3);
    const dead: string[] = [];
    for (const [kind, s] of one) {
      const summary = '1 thing for today, most urgent first.';
      const brief: ToolBlock = {
        type: 'tool',
        toolUseId: `toolu_brief_${kind}`,
        toolName: 'get_today_brief',
        status: 'done',
        envelope: {
          kind: 'brief',
          summary,
          href: '/inbox',
          data: {
            ui: { summary, cards: [{ id: s.id, kind, reason: s.reasonText }], more: [] },
            forModel: {},
          },
        },
      };
      for (const d of (await audit(brief)).dead) dead.push(`brief ${kind}: ${d}`);
      const { block } = await run('get_today_brief', { cardId: s.id });
      const r = await audit(block);
      if (!r.checked.length) dead.push(`${kind}: nothing to click on its own card`);
      for (const d of r.dead) dead.push(`${kind}: ${d}`);
    }
    expect(dead).toEqual([]);
  }, 300_000);
});

describe('the brief card', () => {
  it('opens the Needs you row to the answer box, the question said once, the conversation on hover', async () => {
    const { block } = await run('get_today_brief', {});
    const m = await mountCard(block);
    const row = m.host.querySelector<HTMLElement>('[data-testid="suggestion-needs_you"]')!;
    expect(row).not.toBeNull();
    // the person's own words from their message, not the summary written about it
    expect(row.querySelector('[data-testid="brief-asked"]')?.textContent).toBe(
      'Asked: "How much is rent near the office?"',
    );
    expect(row.textContent).not.toMatch(/asks whether/);
    const open = row.querySelector<HTMLElement>('[data-testid="brief-open"]')!;
    expect(open.textContent).toBe('Answer');
    await act(async () => open.click());
    await settle();
    const body = row.querySelector<HTMLElement>('[data-testid="brief-body"]')!;
    expect(body.querySelector('[data-testid="needs-you-answer"]')).not.toBeNull();
    // the question is said once, in the row; the body has no second copy and no link of its own
    expect(body.querySelector('[data-testid="needs-you-question"]')).toBeNull();
    expect(body.querySelector('[data-testid="needs-you-conversation"]')).toBeNull();
    expect(row.textContent!.split('How much is rent near the office?').length - 1).toBe(1);
    // no browser tooltip on the row: it showed another row's question
    expect(row.querySelector('[title]')).toBeNull();
    // the conversation is a hover on the question; a press inside it opens the whole conversation
    const line = row.querySelector<HTMLElement>('[data-testid="conversation-peek-anchor"]')!;
    await act(async () => {
      line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
    });
    await settle(120);
    const peek = document.querySelector<HTMLElement>('[data-testid="conversation-peek"]')!;
    expect(peek).not.toBeNull();
    expect(peek.querySelectorAll('[data-testid="conversation-peek-message"]').length).toBeGreaterThan(0);
    const conv = peek.querySelector<HTMLAnchorElement>('[data-testid="conversation-peek-open"]')!;
    expect(conv.getAttribute('href')).toBe(`/people/${ids.chatPerson}?tab=conversation`);
    await act(async () => conv.click());
    await settle();
    // beside the chat, as every in-app link in the conversation opens
    expect(probe.where).toBe(`/?panel=${encodeURIComponent(`/people/${ids.chatPerson}?tab=conversation`)}`);
    m.unmount();
  }, 60_000);

  it('opens the Prep deck from the row on the first press, even before the person is read', async () => {
    const prep = (await db.suggestions.where('userId').equals(user.id).toArray()).find(
      (x) => x.status === 'pending' && x.kind === 'prep_brief' && x.personId,
    );
    expect(prep).toBeDefined();
    const summary = '1 thing for today, most urgent first.';
    const brief: ToolBlock = {
      type: 'tool',
      toolUseId: 'toolu_brief_prep_first_press',
      toolName: 'get_today_brief',
      status: 'done',
      envelope: {
        kind: 'brief',
        summary,
        href: '/inbox',
        data: {
          ui: { summary, cards: [{ id: prep!.id, kind: 'prep_brief', reason: prep!.reasonText }], more: [] },
          forModel: {},
        },
      },
    };
    // the person's row is the slowest read on the screen
    const real = db.people.get.bind(db.people);
    const slow = vi
      .spyOn(db.people, 'get')
      .mockImplementation(((key: string) =>
        new Promise((r) => setTimeout(r, 900)).then(() => real(key))) as never);
    try {
      const m = await mountCard(brief);
      const row = m.host.querySelector<HTMLElement>('[data-testid="suggestion-prep_brief"]')!;
      const open = row.querySelector<HTMLElement>('[data-testid="brief-open"]')!;
      expect(open.textContent).toBe('Prep');
      const before = probe.key;
      await act(async () => open.click());
      await settle(10);
      // the deck was asked for (a new entry on the same address), and the card did not open in place instead
      expect(probe.key).not.toBe(before);
      expect(row.querySelector('[data-testid="brief-body"]')).toBeNull();
      expect(open.textContent).toBe('Prep');
      m.unmount();
    } finally {
      slow.mockRestore();
    }
  }, 60_000);

  it('says the Drafts badge number, names the decisions once, and the rows plus the link add up (V-3)', async () => {
    const { block, env } = await run('get_today_brief', {});
    const ui = (
      env.data as {
        ui: {
          cards: { kind: string }[];
          toSend: { messages: number; decisions: number; extra: number };
          badge: number;
        };
      }
    ).ui;
    const m = await mountCard(block);
    const title = m.host.querySelector('[data-testid="brief-title"]')!.textContent!;
    const messages = Number(title.match(/(\d+) messages? to send/)?.[1] ?? 0);
    const decisions = Number(title.match(/(\d+) things? to decide/)?.[1] ?? 0);
    // the Drafts badge's number, and the cards that are not messages named once beside it
    expect(messages).toBe(ui.badge);
    expect(messages).toBe(ui.toSend.messages);
    expect(decisions).toBe(ui.toSend.decisions);
    expect(title).not.toMatch(/things? for today/);
    const rows = [...m.host.querySelectorAll('[data-testid^="suggestion-"]')];
    // the questions come first, and every thing to decide is a row (Drafts does not list them)
    expect(rows[0]!.getAttribute('data-testid')).toBe('suggestion-needs_you');
    const isMessageRow = (r: Element) =>
      !/(needs_you|confirm_|prep_brief|warm_up|schedule_confirm|book_call|action_item|new_person|intro)/.test(
        r.getAttribute('data-testid') ?? '',
      );
    const messageRows = rows.filter(isMessageRow);
    expect(rows.length - messageRows.length).toBe(decisions);
    const more = m.host.querySelector('[data-testid="brief-more"]')?.textContent ?? '';
    const rest = Number(more.match(/^(\d+) more in Drafts/)?.[1] ?? 0);
    // the message rows shown plus "more in Drafts" are the messages in the title; the ones that can wait are not
    expect(messageRows.length + rest).toBe(messages);
    m.unmount();
  }, 60_000);
});
