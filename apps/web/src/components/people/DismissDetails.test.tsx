import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { DismissDetails } from './DismissDetails';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const draw = async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <div>
        <button type="button" data-testid="outside">
          Elsewhere
        </button>
        <DismissDetails data-testid="menu">
          <summary>More</summary>
          <button type="button" data-testid="inside">
            Hide
          </button>
        </DismissDetails>
      </div>,
    ),
  );
  return document.querySelector<HTMLDetailsElement>('[data-testid="menu"]')!;
};

describe('a menu made of details (PP-22)', () => {
  it('Escape closes it and puts focus back on its button', async () => {
    const menu = await draw();
    menu.open = true;
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(menu.open).toBe(false);
    expect(document.activeElement?.tagName).toBe('SUMMARY');
  });

  it('a press outside closes it, a press inside does not', async () => {
    const menu = await draw();
    menu.open = true;
    await act(async () => {
      menu
        .querySelector('[data-testid="inside"]')!
        .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(menu.open).toBe(true);
    await act(async () => {
      document
        .querySelector('[data-testid="outside"]')!
        .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(menu.open).toBe(false);
  });

  it('tabbing out of it closes it', async () => {
    const menu = await draw();
    menu.open = true;
    const inside = menu.querySelector<HTMLElement>('[data-testid="inside"]')!;
    const outside = document.querySelector<HTMLElement>('[data-testid="outside"]')!;
    await act(async () => {
      inside.focus();
      outside.focus();
    });
    expect(menu.open).toBe(false);
  });

  it('Escape with the menu shut does nothing', async () => {
    const menu = await draw();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(menu.open).toBe(false);
    expect(document.activeElement?.tagName).not.toBe('SUMMARY');
  });
});
