/**
 * One person's card: the day they connected reads "April 2024" over "Connected", never a sentence cut in half, and a
 * bio longer than its two lines opens in place with "Show more".
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

async function render(person: Record<string, unknown>, summary?: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: 't1',
    toolName: 'get_person',
    status: 'done',
    envelope: {
      kind: 'person',
      data: {
        person: { id: 'p1', displayName: 'Dana Lee', firstName: 'Dana', strength: 0, ...person },
        summary,
      },
      summary: 'Dana Lee.',
    },
  };
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <ResultCard
          block={block}
          actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {} }}
        />
      </MemoryRouter>,
    );
  });
}

/** jsdom lays nothing out: say how tall the text is and how much of it shows. */
function heights(full: number, shown: number) {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(full);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(shown);
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
});

const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('the person card', () => {
  it('says the month they connected once, in full', async () => {
    await render({ linkedinConnectedOn: '2024-04-01' });
    expect(q('person-strip')!.textContent).toContain('April 2024');
    expect([...q('person-strip')!.querySelectorAll('dt')].map((x) => x.textContent)).toContain('Connected');
    expect(q('person-strip')!.textContent).not.toContain('LinkedIn');
  });

  it('opens a bio that does not fit, all of it, and folds it again', async () => {
    heights(120, 40);
    const whole = `${'I study biology and want to be a dentist. '.repeat(20)}Write to me any time.`;
    // the tool's own copy is shortened; the card reads the person's
    await render({ summary: whole }, `${whole.slice(0, 600)}…`);
    expect(q('person-bio')!.textContent).toBe(whole);
    expect(q('person-bio')!.className).toContain('line-clamp-2');
    const more = q('person-bio-more')!;
    expect(more.textContent).toBe('Show more');
    await act(async () => more.click());
    expect(q('person-bio')!.className).not.toContain('line-clamp-2');
    expect(more.textContent).toBe('Show less');
    await act(async () => more.click());
    expect(q('person-bio')!.className).toContain('line-clamp-2');
  });

  it('has no Show more when the whole bio shows', async () => {
    heights(40, 40);
    await render({ summary: 'Studies biology.' });
    expect(q('person-bio')!.textContent).toBe('Studies biology.');
    expect(q('person-bio-more')).toBeNull();
  });
});
