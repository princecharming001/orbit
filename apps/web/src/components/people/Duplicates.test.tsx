import 'fake-indexeddb/auto';
import type { Person, User } from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { mergePeople } from '../../engine/people';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { DuplicatesLine } from './Duplicates';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const NOW = new Date('2026-12-07T15:00:00Z');
let user: User;
const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string, tries = 600) => {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

function person(id: string, name: string, over: Partial<Person> = {}): Person {
  const [firstName = '', ...rest] = name.split(' ');
  return {
    id,
    userId: user.id,
    displayName: name,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.1,
    interactionCount: 1,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-11-17T00:00:00.000Z',
    updatedAt: '2026-11-17T00:00:00.000Z',
    ...over,
  };
}

beforeEach(async () => {
  await wipeDatabase();
  document.body.innerHTML = '';
  const ds = buildDemoDataset({ now: NOW });
  user = { ...ds.user, id: 'u-dup-line', email: 'ria@ucla.edu', fullName: 'Ria Shah', firstName: 'Ria' };
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await setCurrentUserId(user.id);
});

async function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/people']}>
        <SessionProvider>
          <ToastProvider>
            <DuplicatesLine />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
  return () => {
    act(() => root.unmount());
    host.remove();
  };
}

describe('possible duplicates on People', () => {
  it('shows nothing when there is nothing to ask', async () => {
    await db.people.bulkPut([person('p_a', 'Michael Chen')]);
    const unmount = await mount();
    await settle(20);
    expect(q('people-duplicates')).toBeNull();
    unmount();
  });

  it('one quiet line opens the pairs Orbit could not decide, and an answer settles it', async () => {
    await db.people.bulkPut([
      person('p_a', 'Michael Chen', {
        primaryEmail: 'michaelchen@gmail.com',
        emails: ['michaelchen@gmail.com'],
      }),
      person('p_b', 'Michael Chen', {
        linkedinUrl: 'https://www.linkedin.com/in/michael-chen-42',
        linkedinSlug: 'michael-chen-42',
      }),
    ]);
    await db.merges.put({
      id: 'mrg_mc',
      userId: user.id,
      personAId: 'p_a',
      personBId: 'p_b',
      score: 0.8,
      features: {},
      status: 'pending',
      createdAt: '2026-11-17T00:00:00.000Z',
    });
    const unmount = await mount();
    await until(() => !!q('people-duplicates'), 'the duplicates line');
    expect(q('people-duplicates')!.textContent).toBe('1 possible duplicate');
    await act(async () => q('people-duplicates')!.click());
    await until(() => !!q('people-duplicates-dialog'), 'the dialog');
    expect(qa('merge-record')).toHaveLength(2);
    await act(async () => q('people-duplicate-keep')!.click());
    await until(() => !q('people-duplicates') && !q('people-duplicates-dialog'), 'the line to go');
    expect((await db.merges.get('mrg_mc'))?.status).toBe('rejected');
    unmount();
  });
});

describe('merged for you on People', () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000 - 3_600_000);
  const avni = () => [
    person('p_avni', 'Avni Gupta', {
      primaryEmail: 'guptavni245@gmail.com',
      emails: ['guptavni245@gmail.com'],
    }),
    person('p_avni2', 'Avni Gupta', {
      linkedinSlug: 'avni-gupta-9a1b2c',
      headline: 'Junior at Washington High',
    }),
  ];

  it('a merge Orbit made is listed with when it happened, and Undo asks once and splits them again', async () => {
    await db.people.bulkPut(avni());
    await mergePeople(user.id, 'p_avni', 'p_avni2', { by: 'system', now: daysAgo(2) });
    expect(await db.people.get('p_avni2')).toBeUndefined();
    const unmount = await mount();
    await until(() => !!q('people-duplicates'), 'the line');
    expect(q('people-duplicates')!.textContent).toBe('1 merged for you');
    await act(async () => q('people-duplicates')!.click());
    await until(() => !!q('people-merged-row'), 'the merged list');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Merged for you');
    expect(q('people-merged-row')!.textContent).toBe('Avni Gupta · merged 2 days agoUndo');
    // the name opens the person kept
    expect(q('people-merged-row')!.querySelector('a')?.getAttribute('href')).toBe('/people/p_avni');
    // nothing is undone on the first tap: it asks, in one line
    await act(async () => q('people-merged-undo')!.click());
    expect(q('people-merged-row')!.textContent).toBe('Make Avni Gupta two people again?Undo mergeCancel');
    expect(await db.people.get('p_avni2')).toBeUndefined();
    await act(async () => q('people-merged-confirm')!.click());
    await until(
      () => !q('people-duplicates') && !q('people-duplicates-dialog'),
      'the line and the dialog to go',
    );
    expect((await db.people.get('p_avni2'))?.headline).toBe('Junior at Washington High');
    expect((await db.merges.toArray()).map((m) => m.status)).toEqual(['rejected']);
    await until(
      () => !!document.body.textContent?.includes('Avni Gupta is two people again.'),
      'the note that they are two people again',
    );
    unmount();
  });

  it('one line for both, and a merge of her own is listed as hers', async () => {
    await db.people.bulkPut([
      ...avni(),
      person('p_dan', 'Dan Lee', { primaryEmail: 'dan@northwind.com', emails: ['dan@northwind.com'] }),
      person('p_dan2', 'Daniel Lee', { linkedinSlug: 'daniel-lee-77' }),
      person('p_a', 'Michael Chen', {
        primaryEmail: 'michaelchen@gmail.com',
        emails: ['michaelchen@gmail.com'],
      }),
      person('p_b', 'Michael Chen', { linkedinSlug: 'michael-chen-42' }),
    ]);
    await db.merges.put({
      id: 'mrg_mc',
      userId: user.id,
      personAId: 'p_a',
      personBId: 'p_b',
      score: 0.8,
      features: {},
      status: 'pending',
      createdAt: '2026-11-17T00:00:00.000Z',
    });
    await mergePeople(user.id, 'p_avni', 'p_avni2', { by: 'system', now: daysAgo(8) });
    await mergePeople(user.id, 'p_dan', 'p_dan2', { now: daysAgo(1) });
    const unmount = await mount();
    await until(() => q('people-duplicates')?.textContent === '2 merged · 1 possible duplicate', 'the line');
    await act(async () => q('people-duplicates')!.click());
    await until(() => qa('people-merged-row').length === 2, 'the merged list');
    expect(qa('people-duplicate')).toHaveLength(1);
    expect(qa('people-merged-row').map((r) => r.textContent)).toEqual([
      'Dan Lee · merged by you yesterdayUndo',
      'Avni Gupta · merged last weekUndo',
    ]);
    // cancel leaves the row as it was
    await act(async () => qa('people-merged-undo')[0]!.click());
    await act(async () =>
      [...qa('people-merged-row')[0]!.querySelectorAll('button')]
        .find((b) => b.textContent === 'Cancel')!
        .click(),
    );
    expect(qa('people-merged-row')[0]!.textContent).toBe('Dan Lee · merged by you yesterdayUndo');
    // undoing one while a question is still open keeps the dialog there
    await act(async () => qa('people-merged-undo')[0]!.click());
    await act(async () => q('people-merged-confirm')!.click());
    await until(() => qa('people-merged-row').length === 1, 'the row to go');
    expect(await db.people.get('p_dan2')).toBeDefined();
    expect(q('people-duplicates-dialog')).not.toBeNull();
    expect(q('people-duplicates')!.textContent).toBe('1 merged for you · 1 possible duplicate');
    // the merge question says it can be taken back
    await act(async () => q('people-duplicate-merge')!.click());
    expect(document.querySelector('[aria-label="Confirm merge"]')?.textContent).toContain(
      'You can undo this on People for 30 days.',
    );
    // answering the last question closes it, and her own merge joins the list
    await act(async () => q('people-duplicate-confirm')!.click());
    await until(() => !q('people-duplicates-dialog'), 'the dialog to close');
    await until(() => q('people-duplicates')?.textContent === '2 merged', 'the line to count her merge');
    unmount();
  });

  it('no line for a merge older than 30 days', async () => {
    await db.people.bulkPut(avni());
    await mergePeople(user.id, 'p_avni', 'p_avni2', { by: 'system', now: daysAgo(31) });
    const unmount = await mount();
    await settle(20);
    expect(q('people-duplicates')).toBeNull();
    unmount();
  });
});
