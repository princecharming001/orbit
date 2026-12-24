/**
 * NU-32: the board's loading frame is the stage headings and empty columns, there at once. Grey placeholder cards and a
 * fade-in made the board flash in and out in the moment it takes to load.
 */
import { ACTIVE_STAGES, STAGE_LABELS } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { boardColumns } from './boardColumns';
import { BoardSkeleton } from './PipelineBoard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

function draw() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<BoardSkeleton />));
  return host;
}

describe('the board while it loads', () => {
  it('shows every stage heading at once, with no grey placeholder cards and no fade', () => {
    const el = draw();
    const frame = el.querySelector<HTMLElement>('[data-testid="board-loading"]')!;
    expect(frame.getAttribute('aria-busy')).toBe('true');
    const text = frame.textContent ?? '';
    for (const stage of boardColumns(ACTIVE_STAGES)) expect(text).toContain(STAGE_LABELS[stage]);
    // the stages the board folds into a neighbour have no heading of their own
    for (const gone of ['warming', 'scheduling', 'nurturing'] as const)
      expect(text).not.toContain(STAGE_LABELS[gone]);
    expect(frame.querySelectorAll('.skeleton')).toHaveLength(0);
    expect(frame.className).not.toContain('loading-in');
  });

  it('says what is loading in plain words, without the old "chats" word', () => {
    const label = draw().querySelector('[data-testid="board-loading"]')!.getAttribute('aria-label')!;
    expect(label).toBe('Loading the board');
    expect(label).not.toMatch(/chat/i);
  });
});
