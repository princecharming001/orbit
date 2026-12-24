/**
 * A person's name goes to their page in Orbit (audit NU-12): in a chat list the row opens the warm path on the Map, and
 * the name itself is the way to the person; LinkedIn is its own small mark.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { ResultCard } from './ResultCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
});

describe('names in a chat list of people', () => {
  it('someone Orbit has: the name opens their page, the row opens the Map; a stranger has no page to open', async () => {
    const env: ResultEnvelope = {
      kind: 'list',
      data: {
        ui: {
          title: 'On LinkedIn: recruiting',
          items: [
            {
              id: 'li:1',
              text: 'Dana Lee',
              person: { name: 'Dana Lee', role: 'Engineer at Stripe' },
            },
            {
              id: 'li:3',
              known: 'p7',
              text: 'Maya Chen',
              chip: 'You know them',
              href: '/people/p7',
              person: { name: 'Maya Chen', role: 'PM at Stripe' },
            },
          ],
        },
        forModel: {},
      },
      summary: 'Found 2 people.',
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 't1',
      toolName: 'find_people',
      envelope: env,
      status: 'done',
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
    const names = [
      ...host.querySelectorAll<HTMLAnchorElement>('[data-testid="find-name"][href^="/people/"]'),
    ];
    expect(names.map((n) => [n.textContent, n.getAttribute('href')])).toEqual([['Maya Chen', '/people/p7']]);
    const hrefs = [...host.querySelectorAll<HTMLAnchorElement>('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/map?reach=p7');
  });
});
