/**
 * The page header: wide actions (the company page's five status chips) take their own row under the title on a phone,
 * so they never squeeze the name to nothing. A short action (one button) still shares the title's line.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { PageHeader } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

function draw(stack?: boolean) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <PageHeader
        title="Stripe"
        subtitle="Fintech"
        actions={<button type="button">Set as target</button>}
        stack={stack}
      />,
    ),
  );
  const actions = host.querySelector('button')!.parentElement!;
  const subtitle = host.querySelector('p')!;
  return { actions, subtitle };
}

describe('PageHeader', () => {
  it('keeps one action on the title line', () => {
    const { actions, subtitle } = draw();
    expect(actions.className).toContain('col-start-2');
    expect(actions.className).toContain('row-start-1');
    expect(subtitle.className).not.toContain('row-start-2');
  });

  it('puts stacked actions on their own row under the subtitle on a phone, and back beside the title from sm up', () => {
    const { actions, subtitle } = draw(true);
    expect(actions.className).toContain('col-span-2');
    expect(actions.className).toContain('row-start-3');
    expect(actions.className).toContain('sm:col-start-2');
    expect(actions.className).toContain('sm:row-start-1');
    expect(subtitle.className).toContain('row-start-2');
  });
});
