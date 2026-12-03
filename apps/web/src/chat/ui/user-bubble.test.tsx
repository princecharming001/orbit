import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { LONG_MESSAGE, UserBubble } from './Thread';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

async function mount(text: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<UserBubble text={text} />);
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = undefined;
});

const bubble = () => host.querySelector<HTMLElement>('[data-testid="turn-user"]')!;
const more = () => host.querySelector<HTMLButtonElement>('[data-testid="turn-user-more"]');

describe('a long message from the student (CA-12)', () => {
  it('a short message shows whole, with no Show more', async () => {
    await mount('write to Priya');
    expect(bubble().textContent).toBe('write to Priya');
    expect(more()).toBeNull();
  });

  it('a pasted wall of text shows its start and a Show more, then all of it, then Show less', async () => {
    const wall = `${'Write design docs and ship features across the stack. '.repeat(30)}THE END`;
    expect(wall.length).toBeGreaterThan(LONG_MESSAGE * 3);
    await mount(wall);
    expect(bubble().textContent).not.toContain('THE END');
    expect(bubble().textContent?.length).toBeLessThan(LONG_MESSAGE + 40);
    expect(more()?.textContent).toBe('Show more');
    expect(more()?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => more()!.click());
    expect(bubble().textContent).toContain('THE END');
    expect(more()?.textContent).toBe('Show less');
    expect(more()?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => more()!.click());
    expect(bubble().textContent).not.toContain('THE END');
  });
});
