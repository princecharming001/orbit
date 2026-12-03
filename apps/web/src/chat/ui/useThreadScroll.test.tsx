/**
 * CH-14 and CH-29: where the thread lands. A new question is put near the top of the window and held there while its
 * answer fills in (a tall card used to scroll the thread to its last line, the question and the card's header above
 * the fold); a thread scrolled up lands on the new question when the student sends; the student's own scrolling takes
 * over. jsdom has no layout, so the geometry is stood in for: the scroller is 600px tall, each turn has a top.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ASK_GAP, lastAsk, scrollTarget, useThreadScroll } from './useThreadScroll';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('scrollTarget', () => {
  it('puts the question at the top when the thread is longer than that, else the end', () => {
    expect(scrollTarget(2900, 2600)).toBe(2600 - ASK_GAP);
    expect(scrollTarget(2400, 2800)).toBe(2400);
    expect(scrollTarget(2400, undefined)).toBe(2400);
    expect(scrollTarget(5, 2)).toBe(0);
    expect(scrollTarget(-20, undefined)).toBe(0);
  });
  it('finds the newest thing the student said', () => {
    expect(
      lastAsk([
        { id: 'u1', role: 'user' },
        { id: 'a1', role: 'assistant' },
        { id: 'u2', role: 'user' },
        { id: 'a2', role: 'assistant' },
        { id: 'n1', role: 'note' },
      ]),
    ).toBe('u2');
    expect(lastAsk([])).toBeUndefined();
  });
});

const VIEW = 600;
let host: HTMLDivElement;
let root: Root;
let scroller: HTMLDivElement;
let top = 0;
let content = 3000;
let tops: Record<string, number> = {};
let ids: string[] = [];

function Harness({ turns, running, askId }: { turns: string[]; running: boolean; askId?: string }) {
  const { scrollRef, onScroll, more } = useThreadScroll(turns, running, askId);
  return (
    <div
      ref={(el) => {
        if (el && el !== scroller) {
          scroller = el;
          Object.defineProperty(el, 'scrollTop', {
            configurable: true,
            get: () => top,
            set: (v: number) => {
              top = Math.max(0, Math.min(content - VIEW, v));
            },
          });
          Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => content });
          Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => VIEW });
          el.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
        }
        scrollRef(el);
      }}
      onScroll={onScroll}
    >
      <div>
        {turns.map((id) => (
          <div
            key={id}
            data-turn-id={id}
            ref={(el) => {
              if (el) el.getBoundingClientRect = () => ({ top: (tops[id] ?? 0) - top }) as DOMRect;
            }}
          />
        ))}
      </div>
      <span data-testid="more">{String(more)}</span>
    </div>
  );
}

async function draw(turns: string[], running: boolean) {
  ids = turns;
  await act(async () => {
    root.render(<Harness turns={turns} running={running} askId={lastAsk(turns.map(toTurn))} />);
  });
}
const toTurn = (id: string) => ({ id, role: id.startsWith('u') ? 'user' : 'assistant' });
const more = () => host.querySelector('[data-testid="more"]')!.textContent;
/** the student scrolls to a place */
async function scrollTo(y: number) {
  await act(async () => {
    top = Math.max(0, Math.min(content - VIEW, y));
    scroller.dispatchEvent(new Event('scroll'));
  });
}

beforeEach(() => {
  top = 0;
  content = 3000;
  tops = { u1: 0, a1: 80, u2: 2600, a2: 2680, u3: 3300, a3: 3380 };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  scroller = undefined as unknown as HTMLDivElement;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the thread as it grows', () => {
  it('a thread opened to read lands on its newest line', async () => {
    await draw(['u1', 'a1'], false);
    expect(top).toBe(content - VIEW);
    expect(more()).toBe('false');
  });

  it('a new question goes to the top, and holds there while a tall answer comes in under it', async () => {
    await draw(['u1', 'a1'], false);
    content = 3500;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    // the audit saw the thread end on the last line of the card, the question 400px above the window
    expect(top).toBe(2600 - ASK_GAP);
    // the answer grows while it runs: the question stays where it is, and the student is told there is more
    content = 4800;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    expect(top).toBe(2600 - ASK_GAP);
    expect(more()).toBe('true');
    // and when it is done, the answer is read from its top, with no pill over the card
    await draw(['u1', 'a1', 'u2', 'a2'], false);
    expect(top).toBe(2600 - ASK_GAP);
    expect(more()).toBe('false');
  });

  it('an answer short enough to fit still ends at the bottom', async () => {
    await draw(['u1', 'a1'], false);
    content = 3000;
    tops.u2 = 2800;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    expect(top).toBe(content - VIEW);
  });

  it('sending from a thread scrolled up lands on the new question, not where the student was', async () => {
    await draw(['u1', 'a1', 'u2', 'a2'], false);
    await scrollTo(0);
    // the pill that says there is more below
    expect(more()).toBe('true');
    content = 4200;
    await draw(['u1', 'a1', 'u2', 'a2', 'u3', 'a3'], true);
    // the audit saw scrollTop 0 before and after
    expect(top).toBe(3300 - ASK_GAP);
  });

  it('the student scrolling takes over: up is left alone, and the thread does not pull them back', async () => {
    await draw(['u1', 'a1'], false);
    content = 3500;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    expect(top).toBe(2600 - ASK_GAP);
    // reading the answer: scrolled down a little, the answer still coming
    await scrollTo(2800);
    content = 5200;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    expect(top).toBe(2800);
    // up, away from the question: also left alone
    await scrollTo(1000);
    content = 5600;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    expect(top).toBe(1000);
    expect(more()).toBe('true');
  });

  it('scrolling down to the end follows the end from there', async () => {
    await draw(['u1', 'a1'], false);
    content = 3500;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    await scrollTo(content);
    content = 3900;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    expect(top).toBe(content - VIEW);
  });

  it('scrolling back to the very place the thread had put itself is still the student scrolling', async () => {
    // the first question of a chat sits at the top of the window: scrollTop 0 is where the thread put itself
    await draw(['u1', 'a1'], false);
    tops = { u1: 0, a1: 80 };
    content = 3500;
    await draw(['u1', 'a1'], true);
    expect(top).toBe(0);
    // the student reads on to the end, then comes back to the top
    await scrollTo(content);
    await scrollTo(0);
    expect(more()).toBe('true');
    // the answer growing does not take them away from where they are
    content = 4200;
    await draw(['u1', 'a1'], true);
    expect(top).toBe(0);
  });

  it('a scroll the student made, whose event has not come yet, is not undone when the answer lands', async () => {
    await draw(['u1', 'a1'], false);
    content = 3500;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    expect(top).toBe(2600 - ASK_GAP);
    // the student scrolls up and the answer lands in the same frame, before the scroll event is dispatched
    top = 0;
    content = 3600;
    await draw(['u1', 'a1', 'u2', 'a2'], false);
    expect(top).toBe(0);
    expect(more()).toBe('true');
    // the event, when it comes, changes nothing
    await act(async () => {
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(top).toBe(0);
    expect(more()).toBe('true');
  });

  it('a thread that got shorter, with the window pulled up by the browser, is not the student scrolling', async () => {
    await draw(['u1', 'a1', 'u2', 'a2'], false);
    expect(top).toBe(content - VIEW);
    // another chat, shorter: the browser clamps the window to the new end
    tops = { ux: 0, ay: 100 };
    content = 2000;
    top = content - VIEW;
    await draw(['ux', 'ay'], false);
    expect(top).toBe(content - VIEW);
    // and it still follows the end as that chat grows
    content = 2400;
    await draw(['ux', 'ay'], false);
    expect(top).toBe(content - VIEW);
  });

  it('opening another chat does not hold the question of the last one', async () => {
    await draw(['u1', 'a1'], false);
    content = 3500;
    await draw(['u1', 'a1', 'u2', 'a2'], true);
    await draw(['u1', 'a1', 'u2', 'a2'], false);
    expect(top).toBe(2600 - ASK_GAP);
    // another conversation, opened to read
    tops = { ux: 0, ay: 100 };
    content = 2000;
    await draw(['ux', 'ay'], false);
    expect(ids).toEqual(['ux', 'ay']);
    expect(top).toBe(content - VIEW);
  });
});
