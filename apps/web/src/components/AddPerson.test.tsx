/**
 * Add a person, typed in by hand: going on the pipeline is a choice the form names. "Add to pipeline" opens a card at
 * To contact, "Save to People only" opens none, and either one can be taken back from its toast.
 */
import 'fake-indexeddb/auto';
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { AddPersonDialog } from './AddPerson';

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
const toastButton = (label: string) =>
  [...(q('toasts')?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label);

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let user: User;
let added: string[];

async function open(props: { onAdded?: (id: string) => void } = {}) {
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <AddPersonDialog onClose={() => undefined} {...props} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('add-person-form'), 'the dialog');
  await act(async () => q('add-person-by-hand')!.click());
  await until(() => !!q('add-person-name'), 'the form');
}

async function fill(name: string, email: string) {
  await type(q('add-person-name')!, name);
  await type(q('add-person-email')!, email);
  await until(() => !(q('add-person-save') as HTMLButtonElement).disabled, 'a form that can be saved');
}

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await db.users.update(user.id, { onboardingCompletedAt: new Date().toISOString() });
  added = [];
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('Add a person by hand', () => {
  it('names both choices on its buttons: Add to pipeline, and Save to People only', async () => {
    await open();
    const labels = [...q('add-person-form')!.querySelectorAll('form button')].map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).toEqual(['Cancel', 'Save to People only', 'Add to pipeline']);
    expect(q('add-person-form')!.textContent).not.toMatch(/[—–!]/);
  });

  it('Add to pipeline opens a card at To contact and says so; Undo takes the card and the person out again', async () => {
    await open();
    await fill('Priya Shah', 'priya@evercore.com');
    await act(async () => q('add-person-save')!.click());
    await until(
      () => toastText().includes('Added Priya Shah to your pipeline, under To contact.'),
      'the toast',
    );
    const person = (await db.people.where('userId').equals(user.id).toArray()).find(
      (p) => p.displayName === 'Priya Shah',
    )!;
    const chats = await db.chats.where('personId').equals(person.id).toArray();
    expect(chats.map((c) => c.stage)).toEqual(['identified']);
    await act(async () => toastButton('Undo')!.click());
    await until(async () => !(await db.people.get(person.id)), 'the person to be taken out');
    expect(await db.chats.where('personId').equals(person.id).count()).toBe(0);
    expect(await db.stageEvents.where('chatId').equals(chats[0]!.id).count()).toBe(0);
  });

  it('Save to People only keeps them in People with no pipeline card, and Undo takes them out again', async () => {
    await open();
    await fill('Leo Grant', 'leo@lazard.com');
    await act(async () => q('add-person-save-only')!.click());
    await until(
      () => toastText().includes('Saved Leo Grant to People. Not added to your pipeline.'),
      'the toast',
    );
    const person = (await db.people.where('userId').equals(user.id).toArray()).find(
      (p) => p.displayName === 'Leo Grant',
    )!;
    expect(person.primaryEmail).toBe('leo@lazard.com');
    expect(await db.chats.count()).toBe(0);
    await act(async () => toastButton('Undo')!.click());
    await until(async () => !(await db.people.get(person.id)), 'the person to be taken out');
  });

  it('someone already in Orbit is never removed by Undo: only the card this add opened goes', async () => {
    await open();
    await fill('Dana Lee', 'dana@stripe.com');
    await act(async () => q('add-person-save-only')!.click());
    await until(() => toastText().includes('Saved Dana Lee to People.'), 'the first toast');
    const person = (await db.people.toArray()).find((p) => p.displayName === 'Dana Lee')!;
    act(() => root?.unmount());
    host?.remove();
    // the same person again, this time on the pipeline
    await open();
    await fill('Dana Lee', 'dana@stripe.com');
    await act(async () => q('add-person-save')!.click());
    await until(async () => (await db.chats.where('personId').equals(person.id).count()) === 1, 'the card');
    await until(() => !!toastButton('Undo'), 'Undo');
    await act(async () => toastButton('Undo')!.click());
    await until(
      async () => (await db.chats.where('personId').equals(person.id).count()) === 0,
      'the card to go',
    );
    expect(await db.people.get(person.id)).toBeTruthy();
    expect((await db.people.get(person.id))!.hiddenAt).toBeUndefined();
  });

  it("in a note's picker the form only adds the person: one button, no pipeline card", async () => {
    await open({ onAdded: (id) => added.push(id) });
    expect(q('add-person-save-only')).toBeNull();
    expect(q('add-person-save')!.textContent?.trim()).toBe('Add person');
    await fill('Noah Kim', 'noah@ramp.com');
    await act(async () => q('add-person-save')!.click());
    await until(() => added.length === 1, 'the pick');
    expect(await db.chats.count()).toBe(0);
  });
});

describe('the by-hand form checks the link and the name (PL-22, NU-27)', () => {
  const saveOn = () => !(q('add-person-save') as HTMLButtonElement).disabled;
  const saveOnlyOn = () => !(q('add-person-save-only') as HTMLButtonElement).disabled;

  it('a LinkedIn link that is a bare word says so beside the field and holds both Save buttons', async () => {
    await open();
    await type(q('add-person-name')!, 'Priya Shah');
    await type(q('add-person-linkedin')!, 'hello');
    await until(() => !!q('add-person-linkedin-error'), 'the message');
    expect(q('add-person-linkedin-error')!.textContent).toBe(
      'That is not a LinkedIn profile link. It looks like linkedin.com/in/your-name.',
    );
    expect(q('add-person-linkedin')!.getAttribute('aria-invalid')).toBe('true');
    expect(saveOn()).toBe(false);
    expect(saveOnlyOn()).toBe(false);
  });

  it('another site, or a script address, is not a LinkedIn link either', async () => {
    await open();
    await type(q('add-person-name')!, 'Priya Shah');
    for (const bad of ['https://example.com/in/priya', 'javascript:alert(1)', 'twitter.com/priya']) {
      await type(q('add-person-linkedin')!, bad);
      expect(!!q('add-person-linkedin-error'), bad).toBe(true);
      expect(saveOn(), bad).toBe(false);
    }
  });

  it('a good link, with or without the scheme, and an empty one with an email are fine', async () => {
    await open();
    await type(q('add-person-name')!, 'Priya Shah');
    await type(q('add-person-linkedin')!, 'linkedin.com/in/priya-shah');
    expect(q('add-person-linkedin-error')).toBeNull();
    expect(saveOn()).toBe(true);
    await type(q('add-person-linkedin')!, 'https://www.linkedin.com/in/priya-shah/');
    expect(saveOn()).toBe(true);
    await type(q('add-person-linkedin')!, '');
    expect(q('add-person-linkedin-error')).toBeNull();
    // no link and no email: still nothing to reach them by
    expect(saveOn()).toBe(false);
    await type(q('add-person-email')!, 'priya@evercore.com');
    expect(saveOn()).toBe(true);
  });

  it('a wrong link does not count as a way to reach them, even with the rest filled in', async () => {
    await open();
    await type(q('add-person-name')!, 'Priya Shah');
    await type(q('add-person-linkedin')!, 'hello');
    expect(q('add-person-missing')).not.toBeNull();
    await type(q('add-person-email')!, 'priya@evercore.com');
    // the email would do, but the wrong link is still said no to
    expect(saveOn()).toBe(false);
    await type(q('add-person-linkedin')!, '');
    expect(saveOn()).toBe(true);
  });

  it('a web address typed as the name is refused and says where it goes', async () => {
    await open();
    await type(q('add-person-email')!, 'priya@evercore.com');
    await type(q('add-person-name')!, 'https://linkedin.com/in/priya-shah');
    await until(() => !!q('add-person-name-error'), 'the message');
    expect(q('add-person-name-error')!.textContent).toBe(
      'That looks like a link. Type their name here, and the link in LinkedIn link.',
    );
    expect(saveOn()).toBe(false);
    await type(q('add-person-name')!, 'www.priya.com');
    expect(saveOn()).toBe(false);
    await type(q('add-person-name')!, 'Priya Shah');
    expect(q('add-person-name-error')).toBeNull();
    expect(saveOn()).toBe(true);
  });

  it('the messages use no dash and no exclamation mark', async () => {
    await open();
    await type(q('add-person-name')!, 'www.priya.com');
    await type(q('add-person-linkedin')!, 'hello');
    expect(q('add-person-form')!.textContent).not.toMatch(/[—–!]/);
  });
});
