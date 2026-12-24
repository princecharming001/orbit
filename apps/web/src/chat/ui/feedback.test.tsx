/**
 * The thumbs under a chat answer: a tap marks it (pressed, icon filled), a second tap takes it back, the other one
 * switches, and a thumbs down offers one short skippable line. Each rating is kept in this browser with what the
 * answer was about (the question, the words, the tools and card kinds, the model, the prompt version), survives a
 * remount, and for a signed-in student reaches the server (the fake orbit-api), where taking it back deletes it.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { clearPrefs } from '../../integrations/prefs';
import { SessionProvider } from '../../state/session';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { STABLE_SYSTEM_VERSION } from '../agent/system';
import { ChatEngineProvider } from '../engineContext';
import { feedbackContext, turnKeyOf } from '../feedback';
import { createFakeChatEngine, type FakeChatEngine } from '../testing/fakeEngine';
import { ChatHome } from './ChatHome';
import { getThread, resetThread, threadActions } from './threadStore';
// the app downloads this after the first page; here it is there from the start
import './Thread';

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

function unmount() {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
}

const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const up = () => $('[data-testid="turn-rate-up"]')!;
const down = () => $('[data-testid="turn-rate-down"]')!;
const filled = (b: HTMLElement) => b.querySelector('svg')?.getAttribute('fill') === 'currentColor';

function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function ask(text: string) {
  await act(() => threadActions(engine).send(text));
  await settle();
}

const rows = () => db.chatFeedback.toArray();

afterEach(() => {
  unmount();
  resetThread();
});

describe('the thumbs under an answer (local mode)', () => {
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    await clearPrefs();
    resetThread();
    user = await createLocalUser({
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      onboardingCompletedAt: new Date().toISOString(),
    });
    await setCurrentUserId(user.id);
    engine = createFakeChatEngine({ delay: 0 });
  });

  it('marks, takes back and switches, and keeps each choice with the turn it rates', async () => {
    await mount();
    await ask('show my pipeline');
    expect(up().getAttribute('aria-pressed')).toBe('false');
    // up: pressed and filled, and kept with what the answer was about
    await act(async () => up().click());
    await settle();
    expect(up().getAttribute('aria-pressed')).toBe('true');
    expect(filled(up())).toBe(true);
    expect(filled(down())).toBe(false);
    let kept = await rows();
    expect(kept).toHaveLength(1);
    const conv = getThread().conversation!;
    expect(kept[0]).toMatchObject({
      userId: user.id,
      conversationId: conv.id,
      rating: 1,
      context: {
        question: 'show my pipeline',
        model: conv.model,
        promptVersion: STABLE_SYSTEM_VERSION,
      },
    });
    expect(kept[0]!.context.tools?.length).toBeGreaterThan(0);
    expect(kept[0]!.context.tools?.[0]).toMatchObject({ kind: 'pipeline' });
    // up again: taken back
    await act(async () => up().click());
    await settle();
    expect(up().getAttribute('aria-pressed')).toBe('false');
    expect(await rows()).toHaveLength(0);
    // down: the one line shows; skipping it keeps the rating without a comment
    await act(async () => down().click());
    await settle();
    expect(down().getAttribute('aria-pressed')).toBe('true');
    expect($('[data-testid="turn-rate-why"]')).not.toBeNull();
    expect($('[data-testid="turn-rate-send"]')!.textContent).toBe('Skip');
    await act(async () => $('[data-testid="turn-rate-send"]')!.click());
    await settle();
    expect($('[data-testid="turn-rate-why"]')).toBeNull();
    kept = await rows();
    expect(kept).toMatchObject([{ rating: -1 }]);
    expect(kept[0]!.comment).toBeUndefined();
    // switch to up: the same row, now up
    await act(async () => up().click());
    await settle();
    expect(up().getAttribute('aria-pressed')).toBe('true');
    expect(down().getAttribute('aria-pressed')).toBe('false');
    expect(await rows()).toMatchObject([{ rating: 1 }]);
  });

  it('keeps the line for what was off, and the rating after the chat is shown again', async () => {
    await mount();
    await ask('show my pipeline');
    await act(async () => down().click());
    await settle();
    const input = $('[data-testid="turn-rate-comment"]') as HTMLInputElement;
    expect(input.placeholder).toBe('What was off? (optional)');
    await act(async () => type(input, 'Left out Maya'));
    expect($('[data-testid="turn-rate-send"]')!.textContent).toBe('Send');
    await act(async () => $('[data-testid="turn-rate-send"]')!.click());
    await settle();
    expect($('[data-testid="turn-rate-thanks"]')?.textContent).toBe('Thanks');
    expect(await rows()).toMatchObject([{ rating: -1, comment: 'Left out Maya' }]);
    // the page again: the thumbs read the kept rating
    unmount();
    await mount();
    expect(down().getAttribute('aria-pressed')).toBe('true');
    expect(filled(down())).toBe(true);
  });

  it('keys a turn by its first tool call, and keeps a temporary chat without the words', () => {
    const turn = {
      at: '2026-12-03T10:00:00.000Z',
      blocks: [
        { type: 'text' as const, text: 'Two people.' },
        {
          type: 'tool' as const,
          toolUseId: 'toolu_9',
          toolName: 'search_people',
          status: 'done' as const,
          envelope: { kind: 'people' as const, data: { secret: 'not sent' }, summary: 'x' },
        },
      ],
    };
    expect(turnKeyOf(turn, 3)).toBe('toolu_9');
    expect(turnKeyOf({ blocks: [{ type: 'text', text: 'hi' }] }, 3)).toBe('a3');
    const c = feedbackContext(turn, { question: 'who', model: 'm' });
    expect(c).toEqual({
      question: 'who',
      answer: 'Two people.',
      tools: [{ name: 'search_people', kind: 'people' }],
      model: 'm',
      promptVersion: STABLE_SYSTEM_VERSION,
      turnAt: turn.at,
    });
    // the tool's data never goes with it
    expect(JSON.stringify(c)).not.toContain('not sent');
    const t = feedbackContext(turn, { question: 'who', model: 'm', temporary: true });
    expect(t.question).toBeUndefined();
    expect(t.answer).toBeUndefined();
    expect(t.temporary).toBe(true);
  });
});

describe('the thumbs for a signed-in student', () => {
  let api: FakeOrbitApi;
  beforeEach(async () => {
    await wipeDatabase();
    await clearPrefs();
    resetThread();
    const signed = await signInToFakeApi();
    api = signed.api;
    await setCurrentUserId(signed.user.id);
    engine = createFakeChatEngine({ delay: 0 });
  });
  afterEach(async () => {
    await leaveFakeApi();
  });

  it('sends each rating to the server, the line with it, and deletes it there when taken back', async () => {
    await mount();
    await ask('show my pipeline');
    await act(async () => down().click());
    await settle();
    await act(async () => type($('[data-testid="turn-rate-comment"]') as HTMLInputElement, 'Too long'));
    await act(async () => $('[data-testid="turn-rate-send"]')!.click());
    await settle(40);
    const conv = getThread().conversation!;
    const saved = [...api.state.chatFeedback.values()];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      conversationId: conv.id,
      rating: -1,
      comment: 'Too long',
      context: { question: 'show my pipeline', promptVersion: STABLE_SYSTEM_VERSION },
    });
    // the row here says it reached the server
    expect((await rows())[0]!.syncedAt).toBeTruthy();
    // taken back: gone here and there
    await act(async () => down().click());
    await settle(40);
    expect(api.state.chatFeedback.size).toBe(0);
    expect(await rows()).toHaveLength(0);
  });
});
