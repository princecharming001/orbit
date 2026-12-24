// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AssistantTurn,
  applyEvent,
  getThread,
  resetThread,
  setConversationForTests,
  setTurnsForTests,
  useThread,
  useThreadPart,
} from './threadStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** An answer being written draws the answer, about once a frame, and nothing else on the page (E27, E28). */
describe('drawing an answer as it is written', () => {
  const draws = { thread: 0, around: 0 };
  let host: HTMLDivElement;
  let root: Root;
  function InThread() {
    const t = useThread();
    draws.thread++;
    const last = t.turns.at(-1) as AssistantTurn | undefined;
    return <p id="words">{last?.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('')}</p>;
  }
  function Around() {
    useThreadPart((t) => ({ conversation: t.conversation, running: t.running, any: t.turns.length > 0 }));
    draws.around++;
    return null;
  }
  const words = () => host.querySelector('#words')?.textContent;
  const frame = () => act(() => new Promise((r) => setTimeout(r, 120)));

  beforeEach(async () => {
    resetThread();
    setTurnsForTests([{ id: 'a1', role: 'assistant', blocks: [], status: 'streaming', at: '2026-01-01' }]);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() =>
      root.render(
        <>
          <InThread />
          <Around />
        </>,
      ),
    );
    await frame();
    draws.thread = 0;
    draws.around = 0;
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    resetThread();
  });

  it('draws words that arrive together once, with every word, and leaves the rest of the page alone', async () => {
    act(() => {
      for (let i = 0; i < 200; i++) applyEvent('a1', { type: 'text', delta: `${i} ` });
    });
    // the store has them all at once, whatever is on screen
    expect((getThread().turns[0] as AssistantTurn).blocks).toHaveLength(1);
    await frame();
    expect(words()).toBe(Array.from({ length: 200 }, (_, i) => `${i} `).join(''));
    expect(draws.thread).toBeLessThanOrEqual(3);
    expect(draws.around).toBe(0);
  });

  it('shows the end of the answer at once: nothing waits for a frame once it is over', () => {
    act(() => {
      applyEvent('a1', { type: 'text', delta: 'Hello ' });
      applyEvent('a1', { type: 'text', delta: 'there.' });
      applyEvent('a1', { type: 'done' } as never);
    });
    expect(words()).toBe('Hello there.');
  });

  it('draws what is around the thread when something it shows changes', () => {
    act(() => setConversationForTests('c1'));
    expect(draws.around).toBe(1);
  });
});
