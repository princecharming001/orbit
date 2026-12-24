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

describe('a message that ran a command', () => {
  const name = () => bubble().querySelector<HTMLElement>('span');

  it('shows the name in the command look, and says the same words', async () => {
    await mount('/email 20 seed investors\nin fintech');
    expect(bubble().textContent).toBe('/email 20 seed investors\nin fintech');
    expect(name()?.textContent).toBe('/email');
    expect(name()?.className).toBe('font-semibold text-accent');
  });

  it('a long one keeps the look and its Show more', async () => {
    const text = `/linkedin ${'alumni at climate startups '.repeat(40)}THE END`;
    await mount(text);
    expect(name()?.textContent).toBe('/linkedin');
    expect(bubble().textContent).toContain('/linkedin alumni at climate startups');
    await act(async () => more()!.click());
    expect(bubble().textContent).toBe(`${text}Show less`);
  });

  it.each(['/etc/hosts', '/emails to send', 'use /email for this'])(
    'any other text is plain: %s',
    async (text) => {
      await mount(text);
      expect(bubble().textContent).toBe(text);
      expect(name()).toBeNull();
    },
  );
});
