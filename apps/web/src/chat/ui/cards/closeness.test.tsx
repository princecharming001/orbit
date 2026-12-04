/**
 * The name chooser ("Which Fischer?") drew closeness as 8700 and 2000 and called every row Strong: a tool's closeness
 * is already 0 to 100, and the tile multiplied it by 100 again. The number is 0 to 100 and the word follows the same rule
 * as every other card (Strong from 60).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { closenessOf } from './PeopleCards';
import { ResultCard } from './ResultCard';
import { personOf } from './shapes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

async function render(env: ResultEnvelope, toolName: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const block: ToolBlock = { type: 'tool', toolUseId: 't1', toolName, envelope: env, status: 'done' };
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

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
});

const row = (id: string, name: string, closeness: number) => ({
  id,
  name,
  title: 'Engineer',
  company: 'Figma',
  closeness,
  alum: false,
});

const chooser = (): ResultEnvelope => ({
  kind: 'people',
  summary: '4 people match "Fischer". Check which one is meant before acting.',
  data: {
    ui: {
      query: 'Fischer',
      nameQuery: true,
      people: [
        row('a', 'Zara Fischer', 87),
        row('b', 'Jordan Fischer', 20),
        row('c', 'Ravi Fischer', 20),
        row('d', 'Amara Fischer', 11),
      ],
    },
    forModel: {},
  },
});

describe('closeness on a person tile', () => {
  it('reads a tie score of 0 to 100 as a word, never the number times a hundred', async () => {
    // closeness is a word on the tile (Close, Warm, Barely, New), not a score; the 0 to 100 tie score only picks the word
    await render(chooser(), 'search_people');
    const signals = [...host.querySelectorAll('[data-testid="closeness-signal"]')];
    expect(signals.map((n) => n.textContent)).toEqual(['Close', 'Barely', 'Barely', 'Barely']);
    expect(signals[0]!.getAttribute('title')).toBe('How well you know them: close');
    // the old bug: a closeness of 87 was multiplied again and drawn as 8700
    expect(host.textContent).not.toMatch(/\b\d{3,}\b/);
    expect(host.textContent).not.toMatch(/\b(?:87|20|11)\b/);
  });

  it('calls only the close ties Strong (from 60), the same rule as the other cards', async () => {
    await render(chooser(), 'search_people');
    const tiles = [...host.querySelectorAll('[data-testid="known-person"]')];
    expect(tiles).toHaveLength(4);
    const word = (i: number) =>
      tiles[i]!.querySelector('[class*="px-2.5"][class*="rounded-full"]')?.textContent;
    expect(word(0)).toBe('Strong');
    expect(word(1)).toBe('Barely');
    expect(word(3)).toBe('Barely');
  });

  it('everyone known only slightly: said once under the title, not on every tile (F-21)', async () => {
    await render(
      {
        kind: 'people',
        summary: '5 people at Google.',
        data: {
          ui: {
            query: 'Google',
            people: [
              row('a', 'Priya Natarajan', 10),
              row('b', 'Chloe Muller', 12),
              row('c', 'Daniel Okafor', 9),
              row('d', 'Ines Garcia', 11),
              row('e', 'Sam Lee', 8),
            ],
          },
          forModel: {},
        },
      },
      'search_people',
    );
    expect(host.querySelector('[data-testid="known-people-same"]')?.textContent).toBe(
      'You know all five only slightly.',
    );
    expect(host.querySelectorAll('[data-testid="known-person"]')).toHaveLength(5);
    // no tile repeats the word: neither in its corner nor beside its bars
    expect(host.textContent).not.toContain('Barely');
    expect(host.querySelectorAll('[data-testid="closeness-signal"]')).toHaveLength(5);
  });

  it('a mixed card keeps each tile its own word', async () => {
    await render(chooser(), 'search_people');
    expect(host.querySelector('[data-testid="known-people-same"]')).toBeNull();
    expect(host.textContent).toContain('Barely');
  });

  it('does not ask the same question twice: the line above asks, the card counts', async () => {
    await render(chooser(), 'search_people');
    expect(host.textContent).not.toMatch(/Which\s+"?Fischer"?\?/);
    expect(host.textContent).toContain('4 people match "Fischer"');
  });

  it('closenessOf stays between 0 and 100 for a tie score, a 0 to 1 strength and a stray large number', () => {
    expect(closenessOf({ tieScore: 87, strength: 0.87 })).toBe(87);
    expect(closenessOf({ strength: 0.11 })).toBe(11);
    expect(closenessOf({ tieScore: 8700, strength: 0 })).toBe(100);
    expect(closenessOf({ tieScore: -4, strength: 0 })).toBe(0);
  });

  it('a compact reference keeps its 0 to 100 score as the tie score and a 0 to 1 strength', () => {
    const p = personOf({ id: 'x', name: 'Mei Chen', closeness: 42 })!;
    expect(p.tieScore).toBe(42);
    expect(p.strength).toBeCloseTo(0.42);
    expect(personOf({ id: 'y', name: 'No Score' })!.strength).toBe(0);
  });
});
