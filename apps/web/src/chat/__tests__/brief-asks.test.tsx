/**
 * "Who should I message today?" (the owner's report: the brief listed a dozen Needs you rows, most of them cold sales
 * questions from strangers on LinkedIn, "still includes telemarketers"; one person had two rows; an opened row said
 * the question twice and a native tooltip showed another row's question).
 *
 * - a question from someone whose messages read as sales is never a row or a thing to decide: the brief, the header
 *   count, the morning deck and the shared waiting count all leave it out, and the card names them on one collapsed
 *   line at the end ("3 sales messages");
 * - real ones stay: a friend, a classmate, a student asking for a job;
 * - one row per person, with their newest question;
 * - an opened row says the question once, with the conversation on hover and no title tooltip.
 */
import type { Suggestion, User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { morningDeck } from '../../engine/morning';
import { readWaiting } from '../../engine/waiting';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { execute, modelResult } from '../registry';
import type { ResultEnvelope } from '../types';
import { ResultCard } from '../ui/cards/ResultCard';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date('2026-12-03T15:00:00Z');
const at = (daysAgo: number, hour = 12) =>
  new Date(Date.UTC(2026, 11, 3 - daysAgo, hour, 0, 0)).toISOString();
let user: User;

async function person(id: string, name: string, extra: Record<string, unknown> = {}) {
  await db.people.add({
    id,
    userId: user.id,
    displayName: name,
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1],
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'contact',
    strength: 0.3,
    interactionCount: 0,
    sources: ['linkedin'],
    isHuman: true,
    tags: [],
    createdAt: at(300),
    updatedAt: at(300),
    ...extra,
  } as never);
}

let seq = 0;
async function said(personId: string, direction: 'inbound' | 'outbound', daysAgo: number, body: string) {
  const threadId = `t-${personId}`;
  await db.threads.put({
    id: threadId,
    userId: user.id,
    participantPersonIds: [personId],
    lastMessageAt: at(daysAgo),
    channel: 'linkedin',
    isNetworking: true,
  } as never);
  seq++;
  await db.messages.add({
    id: `m${seq}`,
    userId: user.id,
    threadId,
    channel: 'linkedin',
    direction,
    fromPersonId: direction === 'inbound' ? personId : undefined,
    toEmails: [],
    ccEmails: [],
    sentAt: at(daysAgo, 9 + (seq % 8)),
    bodyText: body,
    isAutomated: false,
  } as never);
  return `m${seq}`;
}

/** A Needs you card for one question, as the reply funnel raises it. */
async function asks(personId: string, name: string, question: string, messageId: string, daysAgo: number) {
  const s: Suggestion = {
    id: `s-${messageId}`,
    userId: user.id,
    kind: 'needs_you',
    personId,
    status: 'pending',
    priorityScore: 0.85,
    reasonText: `${name} asked: "${question}" What should I say?`,
    signals: { replyClass: 'question' },
    payload: { question, personName: name, messageId, replyClass: 'question' },
    dedupeKey: `needs_you:${messageId}`,
    carriedOver: 0,
    createdAt: at(daysAgo),
    expiresAt: at(-14),
  } as unknown as Suggestion;
  await db.suggestions.add(s);
  return s.id;
}

async function inbound(personId: string, name: string, question: string, daysAgo: number) {
  return asks(personId, name, question, await said(personId, 'inbound', daysAgo, question), daysAgo);
}

const SALES = ['Dana Moss', 'Lee Park', 'Ostap Hetman'];

async function setUp() {
  // strangers selling, each a first message the student never answered
  await person('dana', 'Dana Moss', { currentTitle: 'Growth Lead' });
  await inbound(
    'dana',
    'Dana Moss',
    "What's feeling hardest right now: SEO, paid, or tying channels back to revenue?",
    3,
  );
  await person('lee', 'Lee Park', { currentTitle: 'Account Executive' });
  await inbound(
    'lee',
    'Lee Park',
    'Hi Alex, was wondering if payroll is mostly automated for your team, or does it still take a lot of time?',
    2,
  );
  // two hook questions from the same seller: two cards
  await person('ostap', 'Ostap Hetman', { currentTitle: 'Co-founder' });
  await inbound('ostap', 'Ostap Hetman', 'How are you handling product discovery across markets today?', 4);
  await inbound('ostap', 'Ostap Hetman', 'Worth comparing notes on this?', 1);
  // real people
  await person('sam', 'Sam Ortiz');
  await inbound('sam', 'Sam Ortiz', "Hey Alex how's it going?", 1);
  await person('jo', 'Jo Kim');
  await inbound('jo', 'Jo Kim', 'Yo is it true you can skip school in Washington?', 2);
  await person('priya', 'Priya Das', { currentTitle: 'Student at UW' });
  await inbound(
    'priya',
    'Priya Das',
    'Are there any suitable job openings in your company, and how can I apply?',
    2,
  );
  // someone the student wrote to first, who asked twice: one row, the newest question
  await person('ravi', 'Ravi Shah', { currentTitle: 'Founder' });
  await said('ravi', 'outbound', 6, 'Hi Ravi, I loved your talk at the club. Could I ask how you started?');
  await inbound('ravi', 'Ravi Shah', 'Sure. What are you studying?', 5);
  await inbound('ravi', 'Ravi Shah', 'And when do you graduate?', 1);
}

type BriefUi = {
  cards: { id: string; kind: string; personId?: string }[];
  sales: { personId: string; name: string }[];
  toSend: { decisions: number };
};

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', timezone: 'UTC' });
  await db.users.update(user.id, { onboardingCompletedAt: at(30) });
  user = (await db.users.get(user.id))!;
  seq = 0;
  await setUp();
});

describe('the today brief leaves sales questions out', () => {
  it('lists the real questions, one row per person, and names the sales ones on one line', async () => {
    const env = await execute('get_today_brief', {}, makeCtx(user, { now: NOW }));
    const ui = (env.data as { ui: BriefUi }).ui;
    const asked = ui.cards.filter((c) => c.kind === 'needs_you');
    const who = asked.map((c) => c.personId).sort();
    expect(who).toEqual(['jo', 'priya', 'ravi', 'sam']);
    // Ravi's newest question, not the first
    const ravi = await db.suggestions.get(asked.find((c) => c.personId === 'ravi')!.id);
    expect(ravi!.payload.question).toBe('And when do you graduate?');
    expect(ui.sales.map((s) => s.name).sort()).toEqual(SALES);
    // the header count: four things to decide, not nine
    expect(ui.toSend.decisions).toBe(4);
    const model = modelResult('get_today_brief', env).data as {
      salesMessagesLeftOut: number;
      waiting: { say: string };
    };
    expect(model.salesMessagesLeftOut).toBe(3);
    expect(model.waiting.say).toMatch(/^4 things to decide/);
    expect(JSON.stringify(model)).not.toMatch(/payroll|SEO|product discovery/);
  });

  it('after the sweep flags them and puts their cards away, the line still names them', async () => {
    const { refreshColdPitches } = await import('../../engine/coldPitch');
    await refreshColdPitches(user.id, NOW);
    const flagged = (await db.people.toArray()).filter((p) => p.coldPitch?.verdict === 'pitch');
    expect(flagged.map((p) => p.displayName).sort()).toEqual(SALES);
    const env = await execute('get_today_brief', {}, makeCtx(user, { now: NOW }));
    const ui = (env.data as { ui: BriefUi }).ui;
    expect(ui.cards.filter((c) => c.kind === 'needs_you')).toHaveLength(4);
    expect(ui.sales.map((s) => s.name).sort()).toEqual(SALES);
    expect(ui.toSend.decisions).toBe(4);
  });

  it('every other count says the same: the shared waiting read and the morning deck', async () => {
    const w = await readWaiting(user.id, NOW);
    expect(
      w.decisions
        .filter((s) => s.kind === 'needs_you')
        .map((s) => s.personId)
        .sort(),
    ).toEqual(['jo', 'priya', 'ravi', 'sam']);
    const deck = await morningDeck(user, NOW);
    const deckAsks = deck.decisions.filter((s) => s.kind === 'needs_you').map((s) => s.personId);
    expect(deckAsks).not.toContain('dana');
    expect(deckAsks).not.toContain('lee');
    expect(deckAsks).not.toContain('ostap');
    expect(new Set(deckAsks).size).toBe(deckAsks.length);
  });

  it('answering the newest question settles the older one from the same person', async () => {
    const { answerReply } = await import('../../engine/answerReply');
    const all = await db.suggestions.where('personId').equals('ravi').toArray();
    const newest = all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!;
    const r = await answerReply(user, { suggestionId: newest.id, answer: 'May 2028' }, NOW);
    expect(r.ok).toBe(true);
    const left = (await db.suggestions.where('personId').equals('ravi').toArray()).filter(
      (s) => s.status === 'pending',
    );
    expect(left).toEqual([]);
  });
});

describe('the brief card', () => {
  async function mount(env: ResultEnvelope) {
    await setCurrentUserId(user.id);
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 'toolu_brief_asks',
      toolName: 'get_today_brief',
      status: 'done',
      envelope: env,
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <SessionProvider>
            <ToastProvider>
              <ResultCard
                block={block}
                actions={{
                  approve: async () => undefined,
                  cancel: async () => undefined,
                  send: () => undefined,
                  runStep: async () => ({ kind: 'text', data: undefined, summary: 'Done.' }),
                  sendDraft: async () => undefined,
                }}
              />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    await settle(40);
    return { host, unmount: () => act(() => root.unmount()) };
  }
  const settle = async (n = 25) => {
    for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 4)));
  };

  it('shows one row per real person, the question once, and the sales line collapsed', async () => {
    const env = await execute('get_today_brief', {}, makeCtx(user, { now: NOW }));
    const m = await mount(env);
    const rows = [...m.host.querySelectorAll<HTMLElement>('[data-testid="suggestion-needs_you"]')];
    expect(rows).toHaveLength(4);
    const text = m.host.textContent ?? '';
    for (const name of SALES) expect(text).not.toContain(name);
    expect(text).not.toMatch(/payroll|SEO|product discovery/);
    expect(m.host.querySelector('[data-testid="brief-title"]')?.textContent).toMatch(/^4 things to decide/);
    // no native tooltips on these rows
    for (const r of rows) expect(r.querySelector('[title]')).toBeNull();

    // opened, the question is said once and there is no separate conversation link
    const sam = rows.find((r) => r.textContent?.includes('Sam Ortiz'))!;
    await act(async () => sam.querySelector<HTMLElement>('[data-testid="brief-open"]')!.click());
    await settle();
    expect(sam.querySelector('[data-testid="brief-body"]')).not.toBeNull();
    expect(sam.querySelector('[data-testid="needs-you-question"]')).toBeNull();
    expect(sam.querySelector('[data-testid="needs-you-conversation"]')).toBeNull();
    expect((sam.textContent ?? '').split("how's it going?").length - 1).toBe(1);

    // the sales line: one collapsed line, names linked to their pages only when opened
    const toggle = m.host.querySelector<HTMLElement>('[data-testid="brief-sales-toggle"]')!;
    expect(toggle.textContent).toBe('3 sales messages');
    expect(m.host.querySelector('[data-testid="brief-sales-list"]')).toBeNull();
    await act(async () => toggle.click());
    const links = [...m.host.querySelectorAll<HTMLAnchorElement>('[data-testid="brief-sales-list"] a')];
    expect(links.map((a) => a.textContent).sort()).toEqual(SALES);
    expect(links.map((a) => a.getAttribute('href')).sort()).toEqual([
      '/people/dana',
      '/people/lee',
      '/people/ostap',
    ]);
    m.unmount();
  }, 60_000);

  it('hovering the question shows the last messages, newest at the bottom, and stays while over it', async () => {
    const env = await execute('get_today_brief', {}, makeCtx(user, { now: NOW }));
    const m = await mount(env);
    const ravi = [...m.host.querySelectorAll<HTMLElement>('[data-testid="suggestion-needs_you"]')].find((r) =>
      r.textContent?.includes('Ravi Shah'),
    )!;
    expect(ravi.querySelector('[data-testid="brief-asked"]')?.textContent).toBe(
      'Asked: "And when do you graduate?"',
    );
    const line = ravi.querySelector<HTMLElement>('[data-testid="conversation-peek-anchor"]')!;
    await act(async () => {
      line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
    });
    // not at once: a pointer passing over does not open it
    expect(document.querySelector('[data-testid="conversation-peek"]')).toBeNull();
    await settle(120);
    const peek = document.querySelector<HTMLElement>('[data-testid="conversation-peek"]')!;
    expect(peek).not.toBeNull();
    const lines = [...peek.querySelectorAll('[data-testid="conversation-peek-message"]')].map(
      (x) => x.textContent,
    );
    expect(lines).toEqual([
      'You: Hi Ravi, I loved your talk at the club. Could I ask how you started?',
      'Ravi: Sure. What are you studying?',
      'Ravi: And when do you graduate?',
    ]);
    expect(peek.querySelector('a')?.getAttribute('href')).toBe('/people/ravi?tab=conversation');
    // leaving the line for the popover keeps it open
    await act(async () => {
      line.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: peek }));
      peek.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: line }));
    });
    await settle(80);
    expect(document.querySelector('[data-testid="conversation-peek"]')).not.toBeNull();
    m.unmount();
  }, 60_000);
});
