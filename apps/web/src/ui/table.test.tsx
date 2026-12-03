/**
 * CH-28: a table wider than its box says so. While there is more to the right the box carries data-more (its right
 * edge fades out); at the end, or when the table fits, it does not.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Table, TableBox } from './table';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let scrollWidth = 949;
let scrollLeft = 0;

beforeEach(() => {
  scrollWidth = 949;
  scrollLeft = 0;
  // jsdom has no layout: a 358px box over a 949px table
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => scrollWidth);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 358);
  vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockImplementation(() => scrollLeft);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const box = () => host.querySelector<HTMLElement>('[data-testid="box"]')!;
async function draw() {
  await act(async () => {
    root.render(
      <TableBox data-testid="box">
        <Table>
          <tbody />
        </Table>
      </TableBox>,
    );
  });
}

describe('TableBox', () => {
  it('fades its right edge while the table goes on past it', async () => {
    await draw();
    expect(box().dataset.more).toBe('true');
  });

  it('stops at the end of the table, and again when it is scrolled back', async () => {
    await draw();
    scrollLeft = 949 - 358;
    await act(async () => {
      box().dispatchEvent(new Event('scroll'));
    });
    expect(box().dataset.more).toBeUndefined();
    scrollLeft = 100;
    await act(async () => {
      box().dispatchEvent(new Event('scroll'));
    });
    expect(box().dataset.more).toBe('true');
  });

  it('says nothing when the table fits', async () => {
    scrollWidth = 358;
    await draw();
    expect(box().dataset.more).toBeUndefined();
  });
});
