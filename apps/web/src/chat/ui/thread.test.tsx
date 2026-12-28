import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { ChatEngineProvider } from '../engineContext';
import { createFakeChatEngine, type FakeChatEngine } from '../testing/fakeEngine';
import { fixturePerson } from '../testing/fixtures';
import type { ResultKind } from '../types';
import { ChatHome, threadEndRoom } from './ChatHome';
import { plainError } from './cards/ResultCard';
import { dayLabel, inReadingOrder, plainMessage, Thread, type TurnPiece, turnLayout } from './Thread';
import {
  type AssistantTurn,
  anyTurnRunning,
  applyEvent,
  type Block,
  getThread,
  hydrate,
  isRunning,
  resetThread,
  threadActions,
} from './threadStore';
// the app downloads this after the first page; here it is there from the start
import './Thread';

const noActions = {
  approve: async () => undefined,
  cancel: async () => {},
  send: () => {},
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let engine: FakeChatEngine;

async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
}

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ChatEngineProvider engine={engine}>
            <ToastProvider>
              <ChatHome />
            </ToastProvider>
          </ChatEngineProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];

/** Types into a React-controlled field the way a person would. */
function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('the chat thread', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    resetThread();
    const u = await createLocalUser({
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      onboardingCompletedAt: new Date().toISOString(),
    });
    await setCurrentUserId(u.id);
    // people the send rules know, so the draft card's Approve is not held back
    await db.people.bulkPut([0, 1, 2, 3].map((i) => fixturePerson(i, { userId: u.id })));
    engine = createFakeChatEngine({ delay: 0 });
  });
  afterEach(() => {
    if (root) act(() => root!.unmount());
    host?.remove();
    resetThread();
  });

  it('shows the greeting, the chips and the router note on the home state', async () => {
    await mount();
    expect($('[data-testid="greeting"]')?.textContent).toMatch(/Hey Alex/);
    expect($$('[data-testid^="chip-"]')).toHaveLength(4);
    const note = $('[data-testid="router-note"]');
    expect(note?.textContent).toMatch(/no AI key/);
    expect(note?.querySelector('a')?.textContent).toBe('AI settings');
    expect(note?.querySelector('a')?.getAttribute('href')).toBe('/settings/integrations#ai-usage');
    expect($('[data-testid="composer-mode"]')?.textContent).toMatch(/AI off/);
  });

  it('renders a card for every result kind', async () => {
    await mount();
    await act(() => threadActions(engine).send('show me everything'));
    await settle();
    // that many lookups read as work: folded into one line, every card a tap away
    const work = $('[data-testid="work-log"]')!;
    expect(work.querySelector('[data-testid="work-log-items"]')).toBeNull();
    act(() => work.querySelector<HTMLButtonElement>('[data-testid="work-log-toggle"]')!.click());
    const kinds: Exclude<ResultKind, 'text'>[] = [
      'person',
      'people',
      'draft',
      'drafts',
      'pipeline',
      'routes',
      'brief',
      'suggestion',
      'note',
      'facts',
      'company',
      'settings',
      'import',
      'prep',
      'list',
      'needs_confirmation',
    ];
    for (const k of kinds) expect($(`[data-testid="result-${k}"]`), k).not.toBeNull();
    // a step that failed is the assistant's to work around: with an answer in the turn, it is never shown
    expect($('[data-testid="result-error"]')).toBeNull();
    // the user's words sit in a bubble, the assistant's text streams in as plain text
    expect($('[data-testid="turn-user"]')?.textContent).toBe('show me everything');
    expect($('[data-testid="turn-assistant"]')?.textContent).toMatch(/That is the whole set/);
    // every card that lives on a page offers the way there
    expect($$('[data-testid="open-in-app"]').length).toBeGreaterThan(8);
  });

  it('keeps a turn running when the student opens a new chat, and shows it finished on coming back', async () => {
    const slow = createFakeChatEngine({ delay: 15 });
    const a = threadActions(slow);
    const sent = a.send('show me everything');
    await new Promise((r) => setTimeout(r, 20));
    const first = getThread().conversation!;
    expect(getThread().running).toBe(true);
    act(() => a.newChat());
    expect(getThread().conversation).toBeUndefined();
    expect(getThread().running).toBe(false);
    expect(isRunning(first.id)).toBe(true);
    // the page's other work waits for an answer in any chat, the open one or not (CH-30)
    expect(anyTurnRunning()).toBe(true);
    await sent;
    expect(isRunning(first.id)).toBe(false);
    expect(anyTurnRunning()).toBe(false);
    await a.open(first.id);
    const answer = getThread().turns.find((t) => t.role === 'assistant');
    expect(answer && answer.role === 'assistant' && answer.status).not.toBe('stopped');
    expect(JSON.stringify(getThread().turns)).toMatch(/That is the whole set/);
  });

  it('shows a failed step only when it is all a finished turn has, and then in plain words', () => {
    const failed: Block = {
      type: 'tool',
      toolUseId: 'x',
      toolName: 'create_drafts',
      status: 'done',
      envelope: { kind: 'error', data: undefined, summary: 'Orbit has no person with that id 4a1dd3c6' },
    };
    const said: Block = { type: 'text', text: 'Drafted all four.' };
    expect(turnLayout([failed, said]).map((p) => p.type === 'block' && p.b.type)).toEqual(['text']);
    expect(turnLayout([failed], true)).toEqual([]);
    expect(turnLayout([failed])).toHaveLength(1);
    expect(plainError('Orbit has no person with that id 4a1dd3c6')).toMatch(/^That did not work/);
    expect(plainError('No friend on Orbit named Ana.')).toBe('No friend on Orbit named Ana.');
    expect(plainMessage('other', 'Connection error.')).toMatch(/^Try again/);
    expect(plainMessage('cap', 'You used $30 of $30.')).toBe('You used $30 of $30.');
  });

  it('shows a draft once: a card the turn shows again further down is left out where it first came', () => {
    const draft = (id: string, draftId: string): Block => ({
      type: 'tool',
      toolUseId: id,
      toolName: 'draft_message',
      status: 'done',
      envelope: {
        kind: 'draft',
        data: { id: draftId, body: 'hey', kindLabel: 'First message' },
        summary: 'Draft',
      },
    });
    const pieces = turnLayout([draft('a', 'd1'), draft('b', 'd2'), draft('c', 'd1'), draft('d', 'd2')]);
    expect(pieces.map((p) => p.type === 'block' && p.b.type === 'tool' && p.b.toolUseId)).toEqual(['c', 'd']);
  });

  it('folds a turn that looked many things up into one line, keeping the answer and the cards to act on', () => {
    const tool = (id: string, kind: ResultKind, summary: string): Block => ({
      type: 'tool',
      toolUseId: id,
      toolName: 'search_people',
      status: kind === 'needs_confirmation' ? 'pending' : 'done',
      envelope: { kind, data: {}, summary },
    });
    const quick = turnLayout([
      { type: 'text', text: 'Let me check.' },
      tool('a', 'drafts', '2 drafts'),
      { type: 'text', text: 'Two drafts wait.' },
    ]);
    expect(quick.map((p) => p.type)).toEqual(['block', 'block', 'block']);
    const busy = turnLayout([
      { type: 'text', text: 'Checking your network first.' },
      tool('1', 'people', 'Nobody at "coach"'),
      tool('2', 'people', '1 person matches "realtor"'),
      tool('3', 'people', 'Which "owner"?'),
      { type: 'text', text: 'A few fits so far. Digging a bit wider.' },
      tool('4', 'people', 'Which "consultant"?'),
      tool('5', 'needs_confirmation', 'Save this?'),
      { type: 'text', text: 'Your best three: David, Craig and Ethan.' },
    ]);
    // the work folds; the last card of people found stays beside the answer, right under the fold
    expect(busy.map((p) => p.type)).toEqual(['work', 'block', 'block', 'block']);
    const work = busy[0] as Extract<TurnPiece, { type: 'work' }>;
    expect(
      work.items.map(({ b }) => (b.type === 'text' ? b.text : b.type === 'tool' ? b.toolUseId : '')),
    ).toEqual(['Checking your network first.', '1', '2', '3', 'A few fits so far. Digging a bit wider.']);
    const kept = busy.slice(1) as Extract<TurnPiece, { type: 'block' }>[];
    expect(kept[0]!.b).toMatchObject({ toolUseId: '4' });
    expect(kept[1]!.b).toMatchObject({ toolUseId: '5' });
    expect(kept[2]!.b).toMatchObject({ text: 'Your best three: David, Craig and Ethan.' });
  });

  it('never ends a search as words alone: the cards of who was found stay beside the answer', () => {
    const found = (id: string, kind: ResultKind, data: unknown): Block => ({
      type: 'tool',
      toolUseId: id,
      toolName: 'find_people',
      status: 'done',
      envelope: { kind, data, summary: id },
    });
    const row = (name: string) => ({ text: name, person: { name } });
    // the user's own turn: a network search, a company lookup, then 9 people found; the answer names the found ones
    const blocks: Block[] = [
      found('net', 'people_table', { rows: [{ person: { displayName: 'Facundo Godoy', id: 'p1' } }] }),
      found('memory', 'list', { title: 'Notes', items: [{ text: 'You asked about agencies before' }] }),
      found('sourced', 'list', {
        title: 'People for sales',
        items: [row('Aleric Heck'), row('David Melman'), row('Joel Kaplan'), row('Zach Brown')],
      }),
      {
        type: 'text',
        text: 'I found 9 people, all cold. The strongest fits are Aleric Heck and David Melman, plus Joel Kaplan. Facundo Godoy is the only loose match you already know.',
      },
    ];
    const pieces = turnLayout(blocks);
    expect(
      pieces.map((p) => (p.type === 'work' ? 'work' : p.b.type === 'tool' ? p.b.toolUseId : 'text')),
    ).toEqual([
      'work',
      // most named first: the 9 found, then the one known match; the notes stay folded
      'net',
      'sourced',
      'text',
    ]);
    const work = pieces[0] as Extract<TurnPiece, { type: 'work' }>;
    expect(work.items.map(({ b }) => (b.type === 'tool' ? b.toolUseId : ''))).toEqual(['memory']);
    // no more than two cards beside an answer, the ones it names most
    const many = turnLayout([
      found('a', 'person', { person: { displayName: 'Ana Ruiz', id: 'a' } }),
      found('b', 'person', { person: { displayName: 'Ben Ode', id: 'b' } }),
      found('c', 'person', { person: { displayName: 'Cy Lam', id: 'c' } }),
      { type: 'text', text: 'Ana Ruiz and Ben Ode know her well; Cy Lam less so. Ana Ruiz first.' },
    ]);
    expect(many.filter((p) => p.type === 'block' && p.b.type === 'tool')).toHaveLength(2);
    // words naming nobody on a card: the last card of who was found still shows
    const quiet = turnLayout([
      found('x', 'list', { title: 'Notes', items: [{ text: 'a' }] }),
      found('y', 'people', { people: [{ displayName: 'Mo Ali', id: 'm' }] }),
      found('z', 'people', { people: [{ displayName: 'Jo Kim', id: 'j' }] }),
      { type: 'text', text: 'Two people fit.' },
    ]);
    expect(
      quiet.map((p) => (p.type === 'work' ? 'work' : p.b.type === 'tool' ? p.b.toolUseId : 'text')),
    ).toEqual(['work', 'z', 'text']);
  });

  it('appends streamed text deltas to one paragraph', async () => {
    await mount();
    const actions = threadActions(engine);
    await act(() => actions.send('hello there'));
    await settle();
    const turn = getThread().turns.find((t) => t.role === 'assistant');
    expect(turn?.role).toBe('assistant');
    const id = turn!.id;
    act(() => applyEvent(id, { type: 'text', delta: ' One more' }));
    act(() => applyEvent(id, { type: 'text', delta: ' line.' }));
    // words that arrive within one frame are drawn together at the next
    await act(() => new Promise((r) => setTimeout(r, 120)));
    const text = $('[data-testid="turn-assistant"]')?.textContent ?? '';
    expect(text).toMatch(/own words\. One more line\.$/);
    // one text block, not three
    const blocks = (getThread().turns.find((t) => t.id === id) as { blocks: unknown[] }).blocks;
    expect(blocks.filter((b) => (b as { type: string }).type === 'text')).toHaveLength(1);
  });

  it('shows the running tool as a status card until its result arrives', async () => {
    await mount();
    const actions = threadActions(engine);
    await act(() => actions.send('hi'));
    await settle();
    const turn = getThread().turns.find((t) => t.role === 'assistant')!;
    act(() =>
      applyEvent(turn.id, {
        type: 'tool_start',
        toolUseId: 'tu_x',
        toolName: 'get_pipeline',
        progress: 'Looking at your pipeline',
      }),
    );
    await settle(2);
    expect($('[data-testid="tool-status"]')?.textContent).toMatch(/Looking at your pipeline/);
    // reading the pipeline is not a search: no comet
    expect($('[data-testid="tool-comet"]')).toBeNull();
    act(() =>
      applyEvent(turn.id, {
        type: 'tool_result',
        toolUseId: 'tu_x',
        envelope: { kind: 'text', data: {}, summary: 'Nothing moving today.' },
      }),
    );
    await settle(2);
    expect($('[data-testid="tool-status"]')).toBeNull();
    expect($('[data-testid="turn-assistant"]')?.textContent).toMatch(/Nothing moving today/);
  });

  it("a search that is running waits under Orbit's comet, beside the words that say what it is doing", async () => {
    await mount();
    await act(() => threadActions(engine).send('hi'));
    await settle();
    const turn = getThread().turns.find((t) => t.role === 'assistant')!;
    for (const [i, toolName] of ['find_people', 'search_people'].entries()) {
      act(() =>
        applyEvent(turn.id, {
          type: 'tool_start',
          toolUseId: `tu_s${i}`,
          toolName,
          progress: 'Searching your network',
        }),
      );
      await settle(2);
      const status = $$('[data-testid="tool-status"]').at(-1)!;
      expect(status.textContent).toMatch(/Searching your network/);
      const comet = status.querySelector('[data-testid="tool-comet"]')!;
      expect(comet.tagName.toLowerCase()).toBe('svg');
      // decoration: the words beside it are what a screen reader hears
      expect(comet.getAttribute('aria-hidden')).toBe('true');
      act(() =>
        applyEvent(turn.id, {
          type: 'tool_result',
          toolUseId: `tu_s${i}`,
          envelope: { kind: 'text', data: {}, summary: 'Nobody yet.' },
        }),
      );
      await settle(2);
      expect($('[data-testid="tool-comet"]')).toBeNull();
    }
  });

  it('the thread keeps room under its last message for the composer, however tall the composer is', async () => {
    // never less than before (pb-44), and a taller composer (a second line of hints, a phone) gets more
    expect(threadEndRoom(0)).toBe(176);
    expect(threadEndRoom(110)).toBe(176);
    expect(threadEndRoom(179)).toBe(235);
    expect(threadEndRoom(211.4)).toBe(268);
    for (const h of [0, 90, 150, 179, 212, 300]) expect(threadEndRoom(h)).toBeGreaterThanOrEqual(h + 56);
    // and the thread uses it: the column that scrolls has the composer's box measured beside it
    await mount();
    await act(() => threadActions(engine).send('hi'));
    await settle();
    expect($('[data-testid="thread-column"]')).not.toBeNull();
    expect($('[data-testid="composer-dock"] [data-testid="composer-input"]')).not.toBeNull();
  });

  it('approves a send with the text as edited in the card, and cancels through the engine', async () => {
    await mount();
    await act(() => threadActions(engine).send('send it'));
    await settle();
    expect($('[data-testid="result-needs_confirmation"]')!.textContent).toMatch(/Needs your approval/i);
    // the summary first; the exact words open below for a read or a change
    await settle();
    expect($('[data-testid="confirm-facts"]')?.textContent).toMatch(/To/);
    act(() => ($('[data-testid="confirm-expand"]') as HTMLButtonElement).click());
    await settle();
    const card = $('[data-testid="result-needs_confirmation"]')!;
    const box = card.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message body"]')!;
    act(() => type(box, `${box.value}\n\nP.S. Edited in the chat.`));
    await settle(30);
    const approve = [...card.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Approve & send'),
    )!;
    expect(approve.disabled).toBe(false);
    await act(async () => approve.click());
    await settle(10);
    const call = engine.calls.find((c) => c.method === 'approve');
    expect(call).toBeDefined();
    const [actionId, edited] = call!.args as [string, { body: string; subject?: string }];
    expect(actionId).toMatch(/^conf_/);
    expect(edited.body).toMatch(/P\.S\. Edited in the chat\.$/);
    expect(edited.subject).toBe('Thank you for your time');
    // the decision is on the record and the card shows what happened
    expect($('[data-testid="turn-decision"]')?.textContent?.trim()).toMatch(/^Approved/);
    expect($('[data-testid="result-outcome"]')?.textContent).toMatch(/Opened in your mail app/);

    // a second confirmation, cancelled
    await act(() => threadActions(engine).send('send it again'));
    await settle();
    const cards = $$('[data-testid="result-needs_confirmation"]');
    const second = cards[cards.length - 1]!;
    const cancel = second.querySelector<HTMLButtonElement>('[data-testid="confirm-cancel"]')!;
    await act(async () => cancel.click());
    await settle(5);
    const cancelled = engine.calls.find((c) => c.method === 'cancel');
    expect(cancelled?.args[0]).toMatch(/^conf_/);
    expect(
      $$('[data-testid="result-needs_confirmation"]').at(-1)!.querySelector('[data-testid="confirm-decided"]')
        ?.textContent,
    ).toMatch(/Cancelled/);
    expect($$('[data-testid="turn-decision"]').at(-1)?.textContent?.trim()).toMatch(/^Cancelled/);
  });

  it('keeps Approve off when the engine blocks the action', async () => {
    await mount();
    await act(() => threadActions(engine).send('wipe my data'));
    await settle();
    const card = $('[data-testid="result-needs_confirmation"]')!;
    expect(card.querySelector('[data-testid="confirm-blocked"]')?.textContent).toMatch(
      /Export your data first/,
    );
    expect(card.querySelector<HTMLButtonElement>('[data-testid="confirm-approve"]')?.disabled).toBe(true);
  });

  it('shows each error kind with its own words and keeps the thread', async () => {
    await mount();
    for (const [ask, kind, words] of [
      ['fail no key', 'no_key', /AI key/],
      ['fail cap', 'cap', /resting for today/],
      ['fail refusal', 'refusal', /declined/],
      ['fail network', 'network', /reach Claude/],
      ['fail other', 'other', /went wrong/],
    ] as const) {
      await act(() => threadActions(engine).send(ask));
      await settle();
      const errs = $$('[data-testid="turn-error"]');
      const last = errs[errs.length - 1]!;
      expect(last.dataset.kind, ask).toBe(kind);
      expect(last.textContent, ask).toMatch(words);
    }
    expect($$('[data-testid="turn-user"]')).toHaveLength(5);
  });

  it('the AI limit card is short: its own heading, one line, and one way to AI settings', async () => {
    await mount();
    await act(() => threadActions(engine).send('fail cap'));
    await settle();
    const card = $('[data-testid="turn-error"][data-kind="cap"]')!;
    const text = card.textContent ?? '';
    expect(text).toMatch(/Orbit's AI is resting for today/);
    expect(text).toMatch(/It's back tomorrow\. Add your own key to keep going now\./);
    // said once, with nothing about commands or sending limits
    expect(text.match(/resting for today/g)).toHaveLength(1);
    expect(text).not.toMatch(/fixed set of commands|limits|—|!/);
    const links = card.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute('href')).toBe('/settings/integrations#ai-usage');
    expect(links[0]!.textContent).toBe('AI settings');
  });

  it('never shows a web search: no query, no source links, only the answer', async () => {
    await mount();
    await act(() => threadActions(engine).send('search the web'));
    await settle();
    expect($('[data-testid="web-search"]')).toBeNull();
    expect($('[data-testid="web-source"]')).toBeNull();
    const turn = $('[data-testid="turn-assistant"]')!;
    expect(turn.textContent).not.toMatch(/Searched the web|Stripe internship deadline 2027/);
    expect(turn.textContent).toMatch(/opens its 2027 internships/);
  });

  it('says Orbit was updated, with a reload, when a part of the chat a deploy replaced cannot load', async () => {
    await mount();
    await act(() => threadActions(engine).send('fail stale'));
    await settle();
    const err = $('[data-testid="turn-error"]')!;
    expect(err.dataset.kind).toBe('updated');
    expect(err.textContent).toMatch(/Orbit was just updated/);
    expect(err.textContent).not.toMatch(/dynamically imported/);
    expect(err.querySelector('[data-testid="turn-error-reload"]')).not.toBeNull();
  });

  it("a reopened chat never shows Orbit's own nudge as the student's message, and its answer joins the turn", () => {
    const row = (seq: number, role: 'user' | 'assistant', content: unknown) => ({
      id: `n${seq}`,
      conversationId: 'c',
      userId: 'u',
      seq,
      role,
      content,
      createdAt: '2026-11-08T00:00:00Z',
    });
    const turns = hydrate(
      [
        row(0, 'user', [{ type: 'text', text: 'find second degree connections then' }]),
        row(1, 'assistant', [{ type: 'tool_use', id: 'tu9', name: 'find_people', input: {} }]),
        row(2, 'user', [{ type: 'tool_result', tool_use_id: 'tu9', content: '{}' }]),
        row(3, 'assistant', []),
        row(4, 'user', [{ type: 'text', text: '[Orbit] Your reply had no answer in words. Answer now.' }]),
        row(5, 'assistant', [{ type: 'text', text: 'The only mutual on LinkedIn is Anika.' }]),
      ],
      [],
    );
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(JSON.stringify(turns)).not.toContain('[Orbit]');
    const answer = turns[1] as AssistantTurn;
    expect(answer.blocks.map((b) => b.type)).toEqual(['tool', 'text']);
  });

  it('rebuilds a stored conversation from its content blocks and actions', () => {
    const turns = hydrate(
      [
        {
          id: 'm1',
          conversationId: 'c',
          userId: 'u',
          seq: 0,
          role: 'user',
          content: [{ type: 'text', text: 'hi' }],
          createdAt: '2026-10-01T00:00:00Z',
        },
        {
          id: 'm2',
          conversationId: 'c',
          userId: 'u',
          seq: 1,
          role: 'assistant',
          content: [
            { type: 'text', text: 'Looking.' },
            { type: 'tool_use', id: 'tu1', name: 'get_pipeline', input: {} },
            { type: 'text', text: 'Done.' },
          ],
          createdAt: '2026-10-01T00:00:01Z',
        },
        {
          id: 'm3',
          conversationId: 'c',
          userId: 'u',
          seq: 2,
          role: 'system',
          content: 'Approved: send',
          meta: 'decision',
          createdAt: '2026-10-01T00:00:02Z',
        },
        // the tool's result goes back to the model as a user-role row: no words of the student's, no bubble
        {
          id: 'm4',
          conversationId: 'c',
          userId: 'u',
          seq: 3,
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Three moving.' }],
          createdAt: '2026-10-01T00:00:03Z',
        },
      ],
      [
        {
          id: 'tu1',
          conversationId: 'c',
          userId: 'u',
          toolName: 'get_pipeline',
          input: {},
          status: 'done',
          envelope: { kind: 'text', data: {}, summary: 'Three moving.' },
          createdAt: '',
          updatedAt: '',
        },
      ],
    );
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'decision']);
    const a = turns[1] as { blocks: { type: string; envelope?: { summary: string } }[] };
    expect(a.blocks.map((b) => b.type)).toEqual(['text', 'tool', 'text']);
    expect(a.blocks[1]!.envelope?.summary).toBe('Three moving.');
  });

  it('reads an answer stored as several messages as the one turn it was, chips last, no empty turn', async () => {
    // a real stored answer: the drafts card, the reply chips, an empty message, Orbit's nudge, then the words
    const at = (s: number) => `2026-10-27T12:00:0${s}Z`;
    const row = (seq: number, role: 'user' | 'assistant' | 'system', content: unknown, meta?: string) => ({
      id: `m${seq}`,
      conversationId: 'c',
      userId: 'u',
      seq,
      role,
      content,
      createdAt: at(seq),
      ...(meta ? { meta } : {}),
    });
    const action = (id: string, kind: ResultKind, data: unknown, summary: string) => ({
      id,
      conversationId: 'c',
      userId: 'u',
      toolName: id,
      input: {},
      status: 'done' as const,
      envelope: { kind, data, summary },
      createdAt: '',
      updatedAt: '',
    });
    const turns = hydrate(
      [
        row(1, 'user', [{ type: 'text', text: 'what drafts do i have left' }]),
        row(2, 'system', [{ type: 'text', text: 'Today is ...' }], 'snapshot'),
        row(3, 'assistant', [{ type: 'tool_use', id: 'drafts', name: 'list_drafts', input: {} }]),
        row(4, 'user', [{ type: 'tool_result', tool_use_id: 'drafts', content: 'ok' }]),
        row(5, 'assistant', [
          { type: 'thinking', thinking: '...' },
          { type: 'tool_use', id: 'chips', name: 'offer_choices', input: {} },
        ]),
        row(6, 'user', [{ type: 'tool_result', tool_use_id: 'chips', content: 'ok' }]),
        row(7, 'assistant', []),
        row(8, 'system', [{ type: 'text', text: '[Orbit] Your reply had no words' }]),
        row(9, 'assistant', [{ type: 'text', text: 'You have three drafts left.' }]),
      ] as never,
      [
        action('drafts', 'list', { items: [] }, 'Drafts: 2 to send'),
        action('chips', 'choices', { options: [{ label: 'Show the reply', message: 'Show the reply' }] }, ''),
      ] as never,
    );
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    const a = turns[1] as AssistantTurn;
    expect(a.id).toBe('m3');
    expect(a.blocks.map((b) => (b.type === 'tool' ? b.toolUseId : b.type))).toEqual([
      'drafts',
      'chips',
      'text',
    ]);
    // drawn in reading order: the card, the words, then the chips that say what to do next
    expect(inReadingOrder(a.blocks).map(({ b }) => (b.type === 'tool' ? b.toolUseId : b.type))).toEqual([
      'drafts',
      'text',
      'chips',
    ]);

    // and on screen: one answer under the question, a day line that names the day, the chips at the end
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <ToastProvider>
            <Thread turns={turns} actions={{ ...noActions, retry: () => {} }} running={false} />
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    expect($$('[data-testid="turn-assistant"]')).toHaveLength(1);
    expect($$('[data-testid="turn-actions"]')).toHaveLength(1);
    expect($$('[data-testid="thread-day"]').map((d) => d.textContent?.trim())).toEqual([
      dayLabel('2026-10-27T12:00:01Z'),
    ]);
    const answer = $$('[data-testid="turn-assistant"]')[0]!;
    const words = [...answer.querySelectorAll('p')].find((p) => p.textContent?.includes('three drafts'))!;
    const chips = answer.querySelector('[data-testid="result-choices"]')!;
    expect(words.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('names the day of each part of a chat', () => {
    const now = new Date('2026-10-30T15:00:00');
    expect(dayLabel('2026-10-30T09:00:00', now)).toBe('Today');
    expect(dayLabel('2026-10-29T23:00:00', now)).toBe('Yesterday');
    expect(dayLabel('2026-10-26T10:00:00', now)).toBe('Monday, Oct 26');
    expect(dayLabel('2025-12-31T10:00:00', now)).toBe('Wednesday, Dec 31, 2025');
  });
});
