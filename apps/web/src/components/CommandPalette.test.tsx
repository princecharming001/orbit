/**
 * The command palette finds every page by the word a student would type, lists the pages before the nearest people in
 * an empty box, and opens this morning's summary (audit PP-24, SH-32).
 */
import 'fake-indexeddb/auto';
import type { Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { CommandPalette } from './CommandPalette';
import { matchActions, paletteActions } from './commandActions';
import { MORNING_EVENT } from './MorningBrief';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

describe('the palette actions', () => {
  const all = paletteActions({ roles: false });
  const ids = (q: string) => matchActions(all, q).map((a) => a.id);

  it('every page a student might type for is found, not "No matches"', () => {
    expect(ids('chats')).toContain('chats');
    expect(ids('conversations')).toContain('chats');
    expect(ids('calendar')).toContain('chats');
    expect(ids('friends')).toContain('friends');
    expect(ids('morning')).toContain('morning');
    expect(ids('resume')).toContain('settings-integrations');
    expect(ids('goals')).toContain('settings-goals');
    expect(ids('home')).toContain('chat');
  });

  it('the things done often are one typed word away (PL-21)', () => {
    expect(ids('person')).toContain('add-person');
    expect(ids('add a person')).toEqual(['add-person']);
    expect(ids('many')).toContain('send-many');
    expect(ids('batch')).toContain('send-many');
    expect(ids('queue')).toEqual(expect.arrayContaining(['scheduled', 'drafts']));
    expect(ids('scheduled actions')).toEqual(['scheduled']);
    expect(ids('import')).toContain('import');
    expect(ids('connections')).toContain('import');
    expect(ids('sending limits')).toEqual(['settings-limits']);
    expect(ids('writing style')).toContain('settings-style');
    // each one leads somewhere that exists
    const byId = Object.fromEntries(all.map((a) => [a.id, a]));
    expect(byId['add-person']?.run).toBe('add-person');
    expect(byId['send-many']?.to).toBe('/send');
    expect(byId.scheduled?.to).toBe('/inbox?tab=scheduled');
    expect(byId.import?.to).toBe('/settings/integrations#linkedin');
    expect(byId['settings-limits']?.to).toBe('/settings/limits');
    expect(byId['settings-goals']?.label).toBe('Settings: Goals');
  });

  it('a word with no page says so and a student can try again ("dark")', () => {
    expect(ids('dark')).toEqual([]);
  });

  it('Friends is offered only with an Orbit account', () => {
    expect(paletteActions({ roles: false, account: false }).map((a) => a.id)).not.toContain('friends');
    expect(paletteActions({ roles: false, account: true }).map((a) => a.id)).toContain('friends');
  });

  it('an empty box lists everything, a nonsense word nothing, and Roles only while it is on', () => {
    expect(ids('')).toHaveLength(all.length);
    expect(ids('zzzz')).toEqual([]);
    expect(all.map((a) => a.id)).not.toContain('roles');
    expect(paletteActions({ roles: true }).map((a) => a.id)).toContain('roles');
  });

  it('every word typed must be found: "settings goals" is the Goals section only', () => {
    expect(ids('settings goals')).toEqual(['settings-goals']);
  });

  it('no label has a dash or an exclamation mark', () => {
    for (const a of paletteActions({ roles: true })) expect(a.label).not.toMatch(/[—–!]/);
  });
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const type = async (el: HTMLElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
const at = '2026-10-06T10:00:00.000Z';
const person = (n: number, strength: number): Person =>
  ({
    id: `p${n}`,
    userId: 'u',
    displayName: `Person ${n}`,
    firstName: 'Person',
    lastName: String(n),
    nameNormalized: `person ${n}`,
    emails: [],
    tags: [],
    relationshipType: 'unknown',
    sources: ['manual'],
    isHuman: true,
    strength,
    interactionCount: 1,
    createdAt: at,
    updatedAt: at,
  }) as Person;

beforeEach(async () => {
  await wipeDatabase();
  const user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await setCurrentUserId(user.id);
  await db.people.bulkAdd(
    Array.from({ length: 8 }, (_, i) => ({ ...person(i, 0.9 - i / 20), userId: user.id })),
  );
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

async function openPalette(props: Partial<React.ComponentProps<typeof CommandPalette>> = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <CommandPalette open onClose={() => undefined} {...props} />
            <Where />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle(30);
  return document.querySelector<HTMLInputElement>('input[aria-label="Search people and actions"]')!;
}
const rows = () => [...document.querySelectorAll('ul button')].map((b) => b.textContent?.trim() ?? '');

describe('the palette', () => {
  it('an empty box lists the pages first and only three people after them', async () => {
    await openPalette();
    const list = rows();
    expect(list[0]).toBe('→Ask Orbit');
    const person = (r: string) => /Person \d/.test(r);
    expect(list.filter(person)).toHaveLength(3);
    expect(list.slice(-3).every(person)).toBe(true);
    expect(list.some((r) => r.includes('Go to Conversations'))).toBe(true);
  });

  it('"chats" finds the Conversations page and Enter goes there', async () => {
    const input = await openPalette();
    await type(input, 'chats');
    expect(rows()[0]).toContain('Go to Conversations');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(q('where')!.textContent).toBe('/chats');
  });

  it('a name is a person first', async () => {
    const input = await openPalette();
    await type(input, 'person 3');
    expect(rows()[0]).toContain('Person 3');
  });

  it('"morning" opens this morning\'s summary', async () => {
    const asked = vi.fn();
    window.addEventListener(MORNING_EVENT, asked);
    const input = await openPalette();
    await type(input, 'morning');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(asked).toHaveBeenCalledTimes(1);
    window.removeEventListener(MORNING_EVENT, asked);
  });

  it('"person" offers Add a person, and Enter opens the dialog through the shell', async () => {
    const add = vi.fn();
    const input = await openPalette({ onAddPerson: add });
    await type(input, 'person');
    expect(rows()[0]).toContain('Add a person');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(add).toHaveBeenCalledTimes(1);
    expect(q('where')!.textContent).toBe('/');
  });

  it('"many" and "batch" find Send to many, which goes to /send', async () => {
    for (const word of ['many', 'batch']) {
      const input = await openPalette();
      await type(input, word);
      expect(
        rows().some((r) => r.includes('Send to many')),
        word,
      ).toBe(true);
      expect(rows()[0], word).toContain('Send to many');
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(q('where')!.textContent, word).toBe('/send');
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it('a word nothing matches says what to try, instead of "No matches"', async () => {
    const input = await openPalette();
    await type(input, 'dark');
    expect(rows()).toEqual([]);
    const none = q('palette-none')!;
    expect(none.textContent).toMatch(/Try a name, a company, or a page/);
    expect(none.textContent).not.toMatch(/[—–!]/);
  });
});
