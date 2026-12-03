/**
 * CH-34: focus does not fall out of the phone sheet. The page in the sheet fills in after it opens; when a list
 * re-renders under the control focus is on, the control goes, focus drops to the page, and the next Tab used to start
 * from the top of the chat behind the sheet (the e2e saw "Tab left the sheet" one run in a few).
 */
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { focusFell, useSheetFocus } from './useSheetFocus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('when focus has fallen out of the sheet', () => {
  it('is nothing focused, after focus was in the sheet', () => {
    expect(focusFell(document.body, true)).toBe(true);
    expect(focusFell(null, true)).toBe(true);
  });
  it('is not a student who never focused the sheet, or focus that is somewhere', () => {
    expect(focusFell(document.body, false)).toBe(false);
    expect(focusFell(document.createElement('button'), true)).toBe(false);
  });
});

describe('the sheet keeps focus', () => {
  let host: HTMLDivElement;
  let root: Root;
  const tick = () => act(async () => void (await Promise.resolve()));

  function Sheet({ rows, on = true }: { rows: string[]; on?: boolean }) {
    const ref = useRef<HTMLElement | null>(null);
    useSheetFocus(on, ref);
    return (
      <section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Sheet" data-panel-sheet>
        {rows.map((r) => (
          <a key={r} href={`/${r}`}>
            {r}
          </a>
        ))}
      </section>
    );
  }
  const mount = async (el: React.ReactElement) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(el));
  };
  const sheet = () => host.querySelector('section') as HTMLElement;
  const link = (name: string) =>
    [...host.querySelectorAll('a')].find((a) => a.textContent === name) as HTMLElement;

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    for (const d of document.querySelectorAll('[data-test-dialog]')) d.remove();
  });

  it('takes focus back to the sheet when the control it was on is replaced', async () => {
    await mount(<Sheet rows={['Maya', 'Amara']} />);
    link('Maya').focus();
    expect(document.activeElement).toBe(link('Maya'));
    // the list re-renders without that row: its control goes, and the browser leaves nothing focused
    await act(async () => root.render(<Sheet rows={['Amara', 'Felix']} />));
    await tick();
    expect(document.activeElement).toBe(sheet());
  });

  it('brings focus back right before a Tab that would start from the page', async () => {
    await mount(<Sheet rows={['Maya']} />);
    link('Maya').focus();
    // focus fell without the sheet noticing a change (the control was taken out some other way)
    link('Maya').blur();
    expect(document.activeElement).toBe(document.body);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.body.dispatchEvent(tab);
    expect(document.activeElement).toBe(sheet());
  });

  it('leaves focus alone when it was never in the sheet, or when another dialog is open over it', async () => {
    await mount(<Sheet rows={['Maya']} />);
    // never focused the sheet: nothing is pulled in
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(document.body);
    // in the sheet, then a dialog over it takes the page: its own focus is not taken
    link('Maya').focus();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-test-dialog', '');
    document.body.appendChild(dialog);
    link('Maya').blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(document.body);
  });

  it('does nothing when the sheet is off (the side panel beside the chat has no sheet)', async () => {
    await mount(<Sheet rows={['Maya']} on={false} />);
    link('Maya').focus();
    link('Maya').blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(document.body);
  });
});
