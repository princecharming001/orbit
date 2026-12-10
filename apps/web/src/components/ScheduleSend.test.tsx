/**
 * The schedule popover is drawn at the top of the page, so a panel or card that clips its own edges never cuts it off
 * (it was cut off at the right edge of the morning brief and of draft panels). Escape closes the popover only, never
 * the panel it was opened from; a click inside it keeps it open.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Drawer } from '../ui';
import { ScheduleButton } from './ScheduleSend';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
});

function mount(onClose = vi.fn()) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <Drawer open onClose={onClose} title="Draft" testId="panel">
        <div style={{ overflow: 'hidden', width: 200 }} data-testid="clipper">
          <ScheduleButton onPick={async () => undefined} />
        </div>
      </Drawer>,
    ),
  );
  return onClose;
}
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('Schedule send popover', () => {
  it('opens outside every clipping box, fixed beside its button, with room for the whole time', () => {
    mount();
    act(() => q('schedule-send')!.click());
    const pop = q('schedule-send-picker')!;
    expect(pop).toBeTruthy();
    expect(q('clipper')!.contains(pop)).toBe(false);
    expect(q('panel')?.contains(pop) ?? false).toBe(false);
    expect(pop.parentElement).toBe(document.body);
    expect(pop.className).toContain('fixed');
    expect(pop.hasAttribute('data-floating-layer')).toBe(true);
    // the date and time share a grid whose time column never goes under 7.5rem ("08:00 AM" and its clock)
    expect(q('schedule-time')!.parentElement!.className).toContain('minmax(7.5rem,1fr)');
  });

  it('a click inside keeps it open; Escape closes it and leaves the panel open', () => {
    const onClose = mount();
    act(() => q('schedule-send')!.click());
    act(() => {
      q('schedule-date')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(q('schedule-send-picker')).toBeTruthy();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(q('schedule-send-picker')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a click outside closes it', () => {
    mount();
    act(() => q('schedule-send')!.click());
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(q('schedule-send-picker')).toBeNull();
  });
});
