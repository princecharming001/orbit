/**
 * People, List and Board with hundreds of people (audit PP-04): the list draws one layout, not a table and a phone list
 * with one of them hidden, and a board stage draws a dozen cards before "Show more".
 */
import type { ChatStage, CoffeeChat, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';

vi.mock('../CompanyLogo', () => ({ LogoText: ({ text }: { text?: string }) => <span>{text}</span> }));

import { PeopleList } from './PeopleList';
import { COLUMN_CARDS, moreLabel, needsLabel, PipelineBoard } from './PipelineBoard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const at = '2026-11-24T12:00:00.000Z';
const person = (n: number): Person =>
  ({
    id: `p${n}`,
    userId: 'u1',
    displayName: `Person ${n}`,
    firstName: 'Person',
    lastName: String(n),
    nameNormalized: `person ${n}`,
    emails: [],
    tags: [],
    relationshipType: 'unknown',
    sources: ['linkedin_csv'],
    isHuman: true,
    strength: 0.1,
    interactionCount: 1,
    createdAt: at,
    updatedAt: at,
  }) as Person;
const chat = (n: number, stage: ChatStage): CoffeeChat =>
  ({
    id: `c${n}`,
    userId: 'u1',
    personId: `p${n}`,
    stage,
    stageEnteredAt: at,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: at,
    updatedAt: at,
  }) as CoffeeChat;

let width = 1000;
beforeEach(async () => {
  await wipeDatabase();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width, height: 100, top: 0, left: 0, right: width, bottom: 100, x: 0, y: 0 }) as DOMRect,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  act(() => root.unmount());
  host.remove();
});

const people = Array.from({ length: 30 }, (_, i) => person(i));

async function showList() {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <PeopleList people={people} chatFor={() => undefined} nextFor={() => undefined} move={() => {}} />
      </MemoryRouter>,
    ),
  );
}

describe('the list draws one layout', () => {
  it('a wide page draws the table and no phone list', async () => {
    width = 1000;
    await showList();
    expect(host.querySelectorAll('[data-testid="people-table"] tbody tr')).toHaveLength(30);
    expect(host.querySelector('[data-testid="people-list"]')).toBeNull();
  });

  it('a narrow page draws the phone list and no table', async () => {
    width = 600;
    await showList();
    expect(host.querySelectorAll('[data-testid="people-list"] > li')).toHaveLength(30);
    expect(host.querySelector('[data-testid="people-table"]')).toBeNull();
  });

  it('changes layout when the page is resized across the line', async () => {
    const watchers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          watchers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    width = 1000;
    await showList();
    expect(host.querySelector('[data-testid="people-table"]')).not.toBeNull();
    width = 500;
    await act(async () => {
      for (const w of watchers) w();
    });
    expect(host.querySelector('[data-testid="people-table"]')).toBeNull();
    expect(host.querySelectorAll('[data-testid="people-list"] > li')).toHaveLength(30);
    vi.unstubAllGlobals();
  });
});

describe('a board stage with many chats', () => {
  it('draws a dozen cards, then the rest on Show more', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ chat: chat(i, 'replied'), person: people[i]! }));
    await db.people.bulkAdd(people);
    await act(async () =>
      root.render(
        <MemoryRouter>
          <SessionProvider>
            <ToastProvider>
              <PipelineBoard
                rows={rows}
                stages={['replied', 'scheduling']}
                filtering={false}
                narrow={false}
                nextFor={() => undefined}
                meetingFor={() => undefined}
                move={() => {}}
                setTime={() => {}}
              />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    const column = () => host.querySelector('[data-testid="board-column-replied"]')!;
    expect(column().querySelectorAll('a[href^="/people/"]').length).toBeGreaterThan(0);
    const names = () =>
      new Set([...column().querySelectorAll('a[href^="/people/"]')].map((a) => a.getAttribute('href')));
    expect(names().size).toBe(COLUMN_CARDS);
    // the count in the header is everyone, not the dozen drawn
    expect(host.querySelector('[data-stage="replied"]')!.textContent).toContain('30');
    const more = host.querySelector<HTMLButtonElement>('[data-testid="board-more-replied"]')!;
    expect(more.textContent).toBe(`Show ${30 - COLUMN_CARDS} more`);
    await act(async () => more.click());
    expect(names().size).toBe(30);
    expect(host.querySelector('[data-testid="board-more-replied"]')).toBeNull();
    // a stage with nothing in it has no button
    expect(host.querySelector('[data-testid="board-more-scheduling"]')).toBeNull();
  });
});

describe('the notes above a board that scrolls sideways (PP-26, PL-26)', () => {
  it('say what they count in the fewest plain words, the arrow beside them says where', () => {
    expect(needsLabel(1)).toBe('1 needs you');
    expect(needsLabel(14)).toBe('14 need you');
    expect(moreLabel(1)).toBe('1 more');
    expect(moreLabel(4)).toBe('4 more');
  });
});

describe('a phone board names its empty stages in one plain line (PL-26)', () => {
  it('says "Empty: Completed", not "Nobody in: Completed"', async () => {
    const rows = [{ chat: chat(0, 'replied'), person: people[0]! }];
    await db.people.bulkAdd(people);
    await act(async () =>
      root.render(
        <MemoryRouter>
          <SessionProvider>
            <ToastProvider>
              <PipelineBoard
                rows={rows}
                stages={['replied', 'completed']}
                filtering={false}
                narrow
                nextFor={() => undefined}
                meetingFor={() => undefined}
                move={() => {}}
                setTime={() => {}}
              />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    expect(host.querySelector('[data-testid="board-empty-stages"]')!.textContent).toBe('Empty: Completed.');
  });
});
