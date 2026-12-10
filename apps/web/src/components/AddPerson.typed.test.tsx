/**
 * Add a person, search first: an email or a LinkedIn link typed in the box leads somewhere (audit PP-11). The address
 * offers "Add priya@evercore.com" and opens the form with it filled in; a pasted link is kept in the LinkedIn field;
 * someone already on the pipeline shows "Open" and opens their page instead of being added again. Every other row
 * reads "Add": a pick puts the person in People with one card at To contact.
 */
import 'fake-indexeddb/auto';
import { type CoffeeChat, newId, type Person, type User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { rememberFound } from '../engine/linkedinSearch';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { AddPersonDialog, handSeed, typedEmail } from './AddPerson';

const lookups = vi.hoisted(() => ({ people: vi.fn(), profile: vi.fn() }));
vi.mock('../engine/linkedinSearch', async (orig) => ({
  ...(await orig<typeof import('../engine/linkedinSearch')>()),
  lookUpLinkedInPeople: lookups.people,
  lookUpLinkedInProfile: lookups.profile,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 600; i++) {
    if (await fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const type = async (el: HTMLElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const toastText = () => q('toasts')?.textContent ?? '';

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let user: User;
let closed = 0;

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

async function openDialog() {
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <AddPersonDialog onClose={() => closed++} />
            <Where />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('add-person-search'), 'the dialog');
}

const at = '2026-10-06T10:00:00.000Z';
const person = (id: string, name: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: user.id,
    displayName: name,
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1] ?? '',
    nameNormalized: name.toLowerCase(),
    emails: [],
    tags: [],
    relationshipType: 'unknown',
    sources: ['manual'],
    isHuman: true,
    strength: 0.2,
    interactionCount: 0,
    createdAt: at,
    updatedAt: at,
    ...over,
  }) as Person;

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await db.users.update(user.id, { onboardingCompletedAt: new Date().toISOString() });
  closed = 0;
  lookups.people.mockReset().mockResolvedValue({ ok: false, reason: 'not_connected' });
  lookups.profile.mockReset().mockResolvedValue({ ok: false, reason: 'not_connected' });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('what the box holds becomes the form', () => {
  it('an address is an address, a link is a link, anything else is a name', () => {
    expect(typedEmail(' priya@evercore.com ')).toBe('priya@evercore.com');
    expect(typedEmail('priya at evercore')).toBeUndefined();
    expect(handSeed('priya@evercore.com')).toEqual({
      name: '',
      email: 'priya@evercore.com',
      linkedinUrl: '',
    });
    expect(handSeed('Priya Shah')).toEqual({ name: 'Priya Shah', email: '', linkedinUrl: '' });
    const link = handSeed('https://www.linkedin.com/in/priya-shah-12345/');
    expect(link.name).toBe('');
    expect(link.linkedinUrl).toContain('linkedin.com/in/priya-shah-12345');
  });

  it('a role and company typed as a search go in their own fields, never in the name (audit PL-44)', () => {
    expect(handSeed('PM at Stripe')).toEqual({
      name: '',
      email: '',
      linkedinUrl: '',
      title: 'PM',
      company: 'Stripe',
    });
    expect(handSeed('Software Engineer at Stripe')).toMatchObject({
      name: '',
      title: 'Software Engineer',
      company: 'Stripe',
    });
    // a name and where they work keeps the name
    expect(handSeed('Maya Chen at Stripe')).toMatchObject({ name: 'Maya Chen', company: 'Stripe' });
    // a sentence with no place in it is not carried into the name either
    expect(handSeed('Quick intro to someone').name).toBe('');
    expect(handSeed('Quick Priya').name).toBe('Quick Priya');
  });
});

describe('Add a person: an email or a link typed in the box (PP-11)', () => {
  it('an address offers "Add priya@evercore.com" and opens the form with it filled in, without asking LinkedIn', async () => {
    await openDialog();
    await type(q('add-person-search')!, 'priya@evercore.com');
    await until(() => !!q('add-person-hand'), 'the add row');
    expect(q('add-person-hand')!.textContent).toContain('Add priya@evercore.com');
    await act(async () => q('add-person-hand')!.click());
    await until(() => !!q('add-person-email'), 'the form');
    expect((q('add-person-email') as HTMLInputElement).value).toBe('priya@evercore.com');
    expect((q('add-person-name') as HTMLInputElement).value).toBe('');
    // the name is the one thing left to type
    await type(q('add-person-name')!, 'Priya Shah');
    await until(() => !(q('add-person-save') as HTMLButtonElement).disabled, 'a form that can be saved');
    await settle(80);
    expect(lookups.people).not.toHaveBeenCalled();
  });

  it('Enter on the address does the same', async () => {
    await openDialog();
    const box = q('add-person-search')!;
    await type(box, 'priya@evercore.com');
    await until(() => !!q('add-person-hand'), 'the add row');
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await until(() => !!q('add-person-email'), 'the form');
    expect((q('add-person-email') as HTMLInputElement).value).toBe('priya@evercore.com');
  });

  it('a pasted profile link that LinkedIn cannot read is kept in the LinkedIn field', async () => {
    await openDialog();
    await type(q('add-person-search')!, 'https://www.linkedin.com/in/priya-shah-12345/');
    await until(() => !!q('add-person-hand'), 'the add row');
    expect(q('add-person-hand')!.textContent).toContain('Add this LinkedIn profile');
    await act(async () => q('add-person-hand')!.click());
    await until(() => !!q('add-person-linkedin'), 'the form');
    expect((q('add-person-linkedin') as HTMLInputElement).value).toContain(
      'linkedin.com/in/priya-shah-12345',
    );
    expect((q('add-person-name') as HTMLInputElement).value).toBe('');
  });

  it('an address someone already has finds that person, not a second add', async () => {
    await db.people.add(
      person('p1', 'Priya Shah', { primaryEmail: 'priya@evercore.com', emails: ['priya@evercore.com'] }),
    );
    await openDialog();
    await type(q('add-person-search')!, 'priya@evercore.com');
    await until(() => !!q('add-person-mine'), 'the person');
    expect(q('add-person-hand')).toBeNull();
  });

  it('a row with no email at all does not break the search', async () => {
    await db.people.add(person('p1', 'Priya Shah', { emails: undefined as unknown as string[] }));
    await openDialog();
    await type(q('add-person-search')!, 'a@b.co');
    await until(() => !!q('add-person-hand'), 'the add row');
  });

  it('someone already on the pipeline shows Open, and the row opens their page', async () => {
    await db.people.add(person('p1', 'Daniel Okafor'));
    await db.people.add(person('p2', 'Daniel Wu'));
    const chat = {
      id: newId('c'),
      userId: user.id,
      personId: 'p1',
      stage: 'identified',
      stageEnteredAt: at,
      source: 'manual',
      goalTags: [],
      outreachChannel: 'gmail',
      bumpCount: 0,
      priority: 2,
      createdAt: at,
      updatedAt: at,
    } as CoffeeChat;
    await db.chats.add(chat);
    await openDialog();
    await type(q('add-person-search')!, 'daniel');
    await until(() => document.querySelectorAll('[data-testid="add-person-mine"]').length === 2, 'both rows');
    const rows = [...document.querySelectorAll('[data-testid="add-person-mine"]')];
    const labelOf = (name: string) =>
      rows.find((r) => r.textContent?.includes(name))!.lastElementChild!.textContent;
    await until(() => labelOf('Daniel Okafor') === 'Open', 'the Open label');
    expect(labelOf('Daniel Wu')).toBe('Add');
    await act(async () =>
      (rows.find((r) => r.textContent?.includes('Daniel Okafor')) as HTMLElement).click(),
    );
    await until(() => q('where')!.textContent === '/people/p1', 'their page');
    expect(closed).toBe(1);
    expect(toastText()).not.toContain('already on your pipeline');
    expect(await db.chats.where('personId').equals('p1').count()).toBe(1);
  });

  it('someone in People with no card yet: Add gives them one at To contact, said so, and Undo takes only the card', async () => {
    await db.people.add(person('p2', 'Daniel Wu'));
    await openDialog();
    await type(q('add-person-search')!, 'daniel');
    await until(() => !!q('add-person-mine'), 'the row');
    await act(async () => q('add-person-mine')!.click());
    await until(() => toastText().includes('Added Daniel Wu to To contact.'), 'the toast');
    const cards = await db.chats.where('personId').equals('p2').toArray();
    expect(cards.map((c) => c.stage)).toEqual(['identified']);
    const undo = [...q('toasts')!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Undo')!;
    await act(async () => undo.click());
    await until(async () => (await db.chats.where('personId').equals('p2').count()) === 0, 'the card to go');
    expect(await db.people.get('p2')).toBeTruthy();
  });

  it('someone picked from LinkedIn joins People with exactly one card at To contact; Undo takes both away', async () => {
    const f = {
      memberId: 'ACoMelanie',
      name: 'Melanie Ortiz',
      headline: 'Analyst at Evercore',
      profileUrl: 'https://www.linkedin.com/in/melanie-ortiz',
      distance: 2,
    };
    const id = rememberFound(f);
    lookups.people.mockResolvedValue({ ok: true, people: [{ ...f, id }] });
    await openDialog();
    await type(q('add-person-search')!, 'melanie ortiz');
    await until(() => !!q('add-person-found'), 'the LinkedIn row');
    expect(q('add-person-found')!.lastElementChild!.textContent).toBe('Add');
    await act(async () => q('add-person-found')!.click());
    await until(() => toastText().includes('Added Melanie Ortiz to To contact.'), 'the toast');
    expect(toastText()).not.toMatch(/Not added|People only/);
    const melanie = (await db.people.toArray()).find((p) => p.displayName === 'Melanie Ortiz')!;
    expect(melanie.sources).toContain('manual');
    const cards = await db.chats.where('personId').equals(melanie.id).toArray();
    expect(cards.map((c) => c.stage)).toEqual(['identified']);
    const undo = [...q('toasts')!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Undo')!;
    await act(async () => undo.click());
    await until(async () => !(await db.people.get(melanie.id)), 'Melanie to be taken out');
    expect(await db.chats.count()).toBe(0);
  });
});
