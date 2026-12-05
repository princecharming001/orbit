/**
 * CH-36 and CH-38: the drafts a card wrote. A removed draft says so where it was, with its own Undo; the card's title
 * counts the drafts still there; and the message box is as tall as its text (again when its width changes), so the
 * sign-off is never cut off.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitHeight } from '../../components/useFitHeight';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import type { ToolBlock } from '../ui/threadStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = '2026-10-06T12:00:00.000Z';
const NAMES = ['Maya Chen', 'Lena Novak', 'Daniel Okafor'];

let user: User;
let host: HTMLDivElement;
let root: Root | undefined;
const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const settle = () => act(async () => new Promise((r) => setTimeout(r, 40)));

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
  for (const [i, name] of NAMES.entries()) {
    const [first, ...rest] = name.split(' ');
    await db.people.put({
      id: `p${i}`,
      userId: user.id,
      displayName: name,
      firstName: first!,
      lastName: rest.join(' '),
      nameNormalized: name.toLowerCase(),
      emails: [],
      relationshipType: 'unknown',
      strength: 0.3,
      tieScore: 30,
      tieBand: 'faint',
      tieExplanation: [],
      interactionCount: 1,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: at,
      updatedAt: at,
    } as unknown as Person);
    await db.outbound.put({
      id: `d${i}`,
      userId: user.id,
      personId: `p${i}`,
      channel: 'linkedin',
      kind: 'outreach',
      status: 'draft',
      bodyDraft: `Hi ${first}, I would love to hear how you got into the team.\n\nThanks,\nAlex`,
      createdAt: at,
      updatedAt: at,
    } as unknown as OutboundMessage);
  }
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

const actions: CardActions = { approve: async () => undefined, cancel: async () => {}, send: () => {} };

async function mountDrafts() {
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: 'toolu_drafts',
    toolName: 'create_drafts',
    status: 'done',
    envelope: {
      kind: 'drafts',
      data: {
        ui: {
          open: true,
          drafts: NAMES.map((n, i) => ({ id: `d${i}`, person: n, kindLabel: 'First message' })),
        },
        forModel: {},
      },
      summary: 'Drafted 3 messages.',
    },
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <ResultCard block={block} actions={actions} />
      </MemoryRouter>,
    );
  });
  await settle();
}

describe('removing a draft from a card of drafts', () => {
  it('says so in the row it was, with Undo beside it, and the title counts what is left', async () => {
    await mountDrafts();
    expect($('[data-testid="drafts"]')?.textContent ?? host.textContent).toContain('Drafted 3 messages');
    expect($$('[data-testid="send-list-item"]')).toHaveLength(3);
    await act(async () => $$('[data-testid="send-list-remove"]')[1]!.click());
    await settle();
    // the second row is now the removed line, still second, with its own Undo
    const rows = $$('[data-testid="send-list"] > ul > li');
    expect(rows).toHaveLength(3);
    expect(rows[1]!.dataset.testid).toBe('send-list-removed');
    expect(rows[1]!.textContent).toBe('Removed the draft to Lena Novak. Undo');
    expect(rows[1]!.querySelector('a')?.getAttribute('href')).toBe('/people/p1');
    expect(rows[0]!.dataset.testid).toBe('send-list-item');
    expect(rows[2]!.dataset.testid).toBe('send-list-item');
    // the title and the button agree
    expect(host.textContent).toContain('Drafted 2 messages');
    expect(host.textContent).not.toContain('Drafted 3 messages');
    expect($('[data-testid="send-list-send-all"]')?.textContent).toBe('Send all 2 now');
    expect((await db.outbound.get('d1'))?.status).toBe('cancelled');
    // Undo puts the row back and the count with it
    await act(async () => $('[data-testid="send-list-undo"]')!.click());
    await settle();
    expect($$('[data-testid="send-list-item"]')).toHaveLength(3);
    expect($('[data-testid="send-list-removed"]')).toBeNull();
    expect(host.textContent).toContain('Drafted 3 messages');
    expect((await db.outbound.get('d1'))?.status).toBe('draft');
  });

  it('removing every draft says so in the title instead of a count', async () => {
    await mountDrafts();
    for (let i = 0; i < 3; i++) {
      await act(async () => $$('[data-testid="send-list-remove"]')[0]!.click());
      await settle();
    }
    expect($$('[data-testid="send-list-removed"]')).toHaveLength(3);
    expect(host.textContent).toContain('All the drafts are removed');
    expect(host.textContent).not.toMatch(/Drafted \d/);
  });
});

describe('the message box is as tall as its text', () => {
  const real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
  afterEach(() => {
    if (real) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', real);
    else delete (HTMLElement.prototype as unknown as { scrollHeight?: number }).scrollHeight;
  });

  it('shows the whole message however long it is: no cap, nothing scrolls inside it', () => {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 640 });
    const el = document.createElement('textarea');
    el.style.overflowY = 'auto';
    fitHeight(el);
    expect(el.style.height).toBe('642px');
    expect(el.style.overflowY).toBe('hidden');
  });

  it('fits again when the box changes width, and not for its own height change', async () => {
    let lines = 5;
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => lines * 24,
    });
    let widths = 600;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => widths });
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    await mountDrafts();
    // three drafts start as rows; the first one opens in place
    await act(async () => $('[data-testid="send-list-open"]')!.click());
    const box = $('[data-testid="send-list-body"]') as HTMLTextAreaElement;
    expect(box.style.height).toBe(`${5 * 24 + 2}px`);
    // the panel narrows: the lines wrap onto more rows, so the box grows with them
    lines = 8;
    widths = 320;
    act(() => {
      for (const cb of observers) cb();
    });
    expect(box.style.height).toBe(`${8 * 24 + 2}px`);
    // the same width again (the box was only resized by its own fit): nothing to do
    lines = 3;
    act(() => {
      for (const cb of observers) cb();
    });
    expect(box.style.height).toBe(`${8 * 24 + 2}px`);
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  });
});
