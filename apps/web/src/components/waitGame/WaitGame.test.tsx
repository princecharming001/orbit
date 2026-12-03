/**
 * Where the wait game lives: its slot is held from the start of a wait (in the chat, from the moment the game shows), the game shows after the delay, and it is gone
 * the moment the result arrives (in the chat: the answer starts), with a toast of the score if the student played.
 */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Thread } from '../../chat/ui/Thread';
import type { AssistantTurn, Turn } from '../../chat/ui/threadStore';
import { ToastProvider } from '../../ui';
import { BEST_KEY } from './game';
import { WaitGame } from './WaitGame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  localStorage.removeItem(BEST_KEY);
  // jsdom has no canvas: a context that draws nothing
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      new Proxy({} as Record<string | symbol, unknown>, {
        get: (t, k) => (k in t ? t[k] : () => {}),
        set: (t, k, v) => {
          t[k] = v;
          return true;
        },
      }) as unknown as ReturnType<HTMLCanvasElement['getContext']>,
  );
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function settle(ms: number) {
  await act(() => new Promise((r) => setTimeout(r, ms)));
}

function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <MemoryRouter>
        <ToastProvider>{node}</ToastProvider>
      </MemoryRouter>,
    );
  });
}

const $ = (sel: string) => document.querySelector<HTMLElement>(sel);
let finish: () => void = () => {};

/** A page that waits on something, then shows the result. */
function Waiting({ delayMs }: { delayMs?: number }) {
  const [busy, setBusy] = useState(true);
  finish = () => setBusy(false);
  return busy ? <WaitGame delayMs={delayMs} /> : <p data-testid="result">Here it is.</p>;
}

describe('the wait game', () => {
  it('holds its slot from the start but shows the game only after about three seconds', async () => {
    mount(<Waiting />);
    expect($('[data-testid="wait-game-slot"]')).not.toBeNull();
    await settle(300);
    expect($('[data-testid="wait-game"]')).toBeNull();
  });

  it('can take no room until the game shows, so a quick reply never opens a blank window (CH-29)', async () => {
    mount(<WaitGame delayMs={60} hold={false} />);
    expect($('[data-testid="wait-game-slot"]')).toBeNull();
    await settle(250);
    expect($('[data-testid="wait-game-slot"]')).not.toBeNull();
    expect($('[data-testid="wait-game"]')).not.toBeNull();
  });

  it('mounts while waiting and is gone the moment the result arrives', async () => {
    mount(<Waiting delayMs={20} />);
    await settle(200);
    expect($('[data-testid="wait-game"]')?.dataset.phase).toBe('idle');
    act(() => finish());
    expect($('[data-testid="wait-game"]')).toBeNull();
    expect($('[data-testid="wait-game-slot"]')).toBeNull();
    expect($('[data-testid="result"]')).not.toBeNull();
    // nobody played: no toast
    expect(document.body.textContent).not.toContain('Done.');
  });

  it('says "Done." with the score when the student played', async () => {
    mount(<Waiting delayMs={20} />);
    await settle(200);
    const game = $('[data-testid="wait-game"]')!;
    game.focus();
    act(() => {
      game.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(game.dataset.phase).toBe('running');
    await settle(250);
    act(() => finish());
    expect($('[data-testid="wait-game"]')).toBeNull();
    expect(document.body.textContent).toMatch(/Done\. Score \d+\./);
  });
});

describe('in the chat', () => {
  const user: Turn = { id: 'u1', role: 'user', text: 'Find me alumni at Stripe', at: '2026-11-30T12:00:00Z' };
  const working: AssistantTurn = {
    id: 'a1',
    role: 'assistant',
    status: 'streaming',
    at: '2026-11-30T12:00:01Z',
    blocks: [
      {
        type: 'tool',
        toolUseId: 't1',
        toolName: 'search_people',
        progress: 'Searching your network',
        status: 'running',
      },
    ],
  };
  const answered: AssistantTurn = {
    ...working,
    status: 'done',
    blocks: [
      {
        type: 'text',
        text: 'Three alumni work at Stripe. Maya is the warmest: she replied to you last week.',
      },
    ],
  };
  const actions = {
    approve: async () => undefined,
    cancel: async () => {},
    send: () => {},
    retry: () => {},
  };

  it('sits under the working line while a reply runs, and goes when the answer arrives', () => {
    vi.useFakeTimers();
    mount(<Thread turns={[user, working]} actions={actions} running />);
    expect($('[data-testid="turn-working"]')).not.toBeNull();
    // no blank window while the reply is quick (CH-29): the room opens with the game, about three seconds in
    expect($('[data-testid="wait-game-slot"]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect($('[data-testid="wait-game-slot"]')).not.toBeNull();
    vi.useRealTimers();
    act(() => {
      root!.render(
        <MemoryRouter>
          <ToastProvider>
            <Thread turns={[user, answered]} actions={actions} running={false} />
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    expect($('[data-testid="turn-working"]')).toBeNull();
    expect($('[data-testid="wait-game-slot"]')).toBeNull();
    expect(document.body.textContent).toContain('Three alumni work at Stripe.');
  });

  it('is not there for a finished turn', () => {
    mount(<Thread turns={[user, answered]} actions={actions} running={false} />);
    expect($('[data-testid="wait-game-slot"]')).toBeNull();
  });
});
