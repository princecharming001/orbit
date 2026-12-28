/**
 * What a person's page does besides writing to them. The More menu is gone: beside "Write to" there is one button,
 * Find intro, and the rest (audit PL-13, PL-35) is a quiet menu beside it: Edit details, Merge duplicates,
 * the two ways to set someone aside named in plain words, and Remove with Undo. A hidden person has the way back beside
 * the word Hidden.
 */
import 'fake-indexeddb/auto';
import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { editProblems, FindIntroButton, HiddenMark, PersonMenu, PersonRelationship } from './PersonManage';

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
const click = async (el: HTMLElement | null | undefined) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
  await settle(4);
};
const toastText = () => q('toasts')?.textContent ?? '';
const toastButton = (label: string) =>
  [...(q('toasts')?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label);

const where = { path: '' };
function Probe() {
  where.path = useLocation().pathname;
  return null;
}
/** how many times Find intro asked for the intro lookup (the page opens Who they know) */
let asked = 0;
/** The page's own wiring: the person read live, the mark beside the name, Find intro, the row for how you know them, and the menu. */
function Host({ id }: { id: string }) {
  const person = useLiveQuery(() => db.people.get(id), [id]);
  if (!person) return <p data-testid="gone">No such person</p>;
  return (
    <div>
      <h1>{person.displayName}</h1>
      <HiddenMark person={person} />
      <FindIntroButton
        person={person}
        onFindIntro={() => {
          asked++;
        }}
      />
      <PersonRelationship person={person} />
      <div data-testid="person-manage">
        <PersonMenu person={person} onFacts={() => undefined} />
      </div>
    </div>
  );
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let user: User;

const put = (id: string, displayName: string, over: Partial<Person> = {}) => {
  const [firstName = '', ...rest] = displayName.split(' ');
  return db.people.add({
    id,
    userId: user.id,
    displayName,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: displayName.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  } as Person);
};

async function mount(id = 'lena') {
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[`/people/${id}`]}>
        <SessionProvider>
          <ToastProvider>
            <Probe />
            <Host id={id} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('person-manage'), 'the foot of About');
}

beforeEach(async () => {
  asked = 0;
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await db.users.update(user.id, { onboardingCompletedAt: new Date().toISOString() });
  await put('lena', 'Lena Novak', {
    currentTitle: 'Associate',
    currentOrganizationRaw: 'Ramp',
    primaryEmail: 'lena@ramp.com',
    emails: ['lena@ramp.com'],
  });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
});

describe('editProblems', () => {
  it('asks for a name, refuses a link as the name, and says what is wrong with an email or a profile link', () => {
    expect(editProblems({ name: ' ', email: '', linkedinUrl: '' }).name).toBeTruthy();
    expect(editProblems({ name: 'https://linkedin.com/in/lena', email: '', linkedinUrl: '' }).name).toMatch(
      /link/i,
    );
    expect(editProblems({ name: 'lena.com', email: '', linkedinUrl: '' }).name).toMatch(/link/i);
    expect(editProblems({ name: 'Lena Novak', email: 'lena', linkedinUrl: '' }).email).toBeTruthy();
    expect(editProblems({ name: 'Lena Novak', email: '', linkedinUrl: 'hello' }).linkedinUrl).toMatch(
      /linkedin\.com/,
    );
    expect(
      editProblems({ name: 'Lena Novak', email: 'lena@ramp.com', linkedinUrl: 'linkedin.com/in/lena' }),
    ).toEqual({});
    expect(editProblems({ name: 'Lena Novak', email: '', linkedinUrl: '' })).toEqual({});
  });
});

describe('Find intro', () => {
  it('is one plain button, not a More menu, and pressing it asks for the intro lookup', async () => {
    await mount();
    // the menu is gone: no More, no dropdown, no chevron
    expect(host!.querySelector('details, summary')).toBeNull();
    expect(q('person-find-intro')!.querySelector('svg')).toBeNull();
    // the only menu on the page is the quiet "…", and the row that says how you know them
    expect(host!.querySelectorAll('[aria-haspopup]').length).toBe(2);
    expect(q('person-manage')!.contains(q('person-manage-menu'))).toBe(true);
    expect([...host!.querySelectorAll('button')].some((b) => /^More\b/.test(b.textContent ?? ''))).toBe(
      false,
    );
    const find = q('person-find-intro')!;
    expect(find.tagName).toBe('BUTTON');
    expect(find.textContent).toBe('Find intro');
    expect(asked).toBe(0);
    await click(find);
    expect(asked).toBe(1);
  });

  it('is not shown for someone the student knows well (a Warm tie or closer), and is for everyone else', async () => {
    // the line the intro lookup itself holds: at 40 of 100 they are written to, not asked for
    await put('close', 'Kevin Liu', { strength: 0.62 });
    await put('warm', 'Dana Whitfield', { strength: 0.4 });
    await put('faint', 'Maya Ortiz', { strength: 0.39 });
    // an accepted LinkedIn connection they never talked to still gets intros, and so does someone only saved
    await put('conn', 'Priya Ahmed', { linkedinConnectedOn: '2026-05-30', sources: ['linkedin_csv'] });
    await put('saved', 'Robert Hale', { sources: ['manual'] });
    for (const [id, shown] of [
      ['close', false],
      ['warm', false],
      ['faint', true],
      ['conn', true],
      ['saved', true],
    ] as const) {
      await mount(id);
      expect(!!q('person-find-intro'), id).toBe(shown);
      act(() => root?.unmount());
      host?.remove();
    }
  });
});

const openMenu = async () => {
  if (!q('person-edit') && !q('person-unhide')) await click(q('person-manage-menu'));
};

describe('the quiet menu and how you know them', () => {
  it('keeps Edit details, Merge duplicates, hide, selling and Remove in one quiet menu, each plain, with no dash or bang', async () => {
    await mount();
    const row = q('person-manage')!;
    expect(q('person-edit')).toBeNull();
    await openMenu();
    const links = [...row.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[];
    expect(links.map((b) => b.textContent)).toEqual([
      'Edit details',
      'What Orbit remembers',
      'Merge duplicates',
      'Hide from my lists',
      'I’ve talked to them',
      'Selling to me',
      'Remove',
    ]);
    // Find intro is the button beside Write to, not one more link down here
    expect(row.textContent).not.toMatch(/intro/i);
    const words = `${q('person-manage')!.textContent} ${links.map((b) => b.title).join(' ')}`;
    expect(words).not.toMatch(/[—–!]/);
    // the old words are gone: "Hide Lena" and "cold pitch" said nothing to a first-year student
    expect(words).not.toMatch(/Hide Lena|cold pitch/i);
    // each of the two ways to set someone aside says what it does, in one line: on hover, and in the toast once done
    expect(q('person-hide')!.title).toContain('Nothing is deleted');
    expect(q('person-mark-cold-pitch')!.title).toContain('stops suggesting');
  });

  it('How you know them is one row that shows the choice, with Undo', async () => {
    await mount();
    const row = () => q('person-relationship')!;
    expect(row().textContent).toBe('Choose');
    await click(row());
    await click(q('person-relationship-mentor'));
    await until(
      async () => (await db.people.get('lena'))!.relationshipType === 'mentor',
      'Mentor to be saved',
    );
    await until(() => row().textContent === 'Mentor', 'the row to say it');
    expect(toastText()).toContain('Mentor saved. Drafts to Lena will fit.');
    await click(toastButton('Undo'));
    await until(async () => (await db.people.get('lena'))!.relationshipType === 'unknown', 'Undo');
  });

  it('Hide takes them off the lists with Undo, and the page then offers Show again beside Hidden', async () => {
    await mount();
    expect(q('person-hidden')).toBeNull();
    await openMenu();
    await click(q('person-hide'));
    await until(() => toastText().includes('Lena is hidden from People'), 'the toast');
    await until(() => !!q('person-hidden'), 'the Hidden mark');
    expect(q('person-hidden')!.textContent).toContain('Hidden');
    expect(q('person-show-again')).toBeTruthy();
    // the row now offers the way back, not the way out
    await openMenu();
    expect(q('person-hide')).toBeNull();
    expect(q('person-unhide')).toBeTruthy();
    await click(q('person-manage-menu'));
    await click(q('person-show-again'));
    await until(async () => !(await db.people.get('lena'))!.hiddenAt, 'Lena to be shown again');
    await until(() => !q('person-hidden'), 'the Hidden mark to go');
  });

  it('someone set aside for an empty profile says what is missing, and Show again brings them back', async () => {
    await mount();
    await act(async () => {
      await db.people.update('lena', {
        hiddenAt: '2026-12-23T00:00:00.000Z',
        hiddenReason: 'empty_profile',
        linkedinProfile: {
          verdict: 'thin',
          signs: ['no_about', 'no_photo'],
          at: '2026-12-23T00:00:00.000Z',
        },
      });
    });
    await until(() => !!q('person-hidden-why'), 'the reason');
    expect(q('person-hidden-why')!.textContent).toBe('Empty LinkedIn profile: nothing under About, no photo');
    await click(q('person-show-again'));
    await until(async () => !(await db.people.get('lena'))!.hiddenAt, 'Lena to be shown again');
  });

  it('I’ve talked to them is kept with Undo, and the menu then offers the way back', async () => {
    await db.people.update('lena', { contact: { state: 'reached_out', lastAt: '2026-10-03T00:00:00.000Z' } });
    await mount();
    await openMenu();
    await click(q('person-mark-talked'));
    await until(async () => (await db.people.get('lena'))?.contactMark?.verdict === 'talked', 'the mark');
    expect(toastText()).toContain('You’ve talked to Lena.');
    await openMenu();
    expect(q('person-mark-talked')).toBeNull();
    // back to what Orbit sees by itself, not a second mark
    await click(q('person-mark-not-talked'));
    await until(async () => !(await db.people.get('lena'))?.contactMark, 'the mark to go');
    // the newer of the two toasts on screen
    const undo = [...q('toasts')!.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Undo');
    await click(undo.at(-1));
    await until(
      async () => (await db.people.get('lena'))?.contactMark?.verdict === 'talked',
      'the mark back',
    );
  });

  it('Selling to me keeps them out of suggestions and says so', async () => {
    await mount();
    await openMenu();
    await click(q('person-mark-cold-pitch'));
    await until(() => toastText().includes('Lena is kept out of suggestions.'), 'the toast');
    expect((await db.people.get('lena'))!.coldPitch).toBeTruthy();
  });
});

describe('Edit details', () => {
  it('opens with what is there, holds Save while a link is not a LinkedIn link, and saves with Undo', async () => {
    await mount();
    await openMenu();
    await click(q('person-edit'));
    await until(() => !!q('person-edit-form'), 'the form');
    expect((q('person-edit-name') as HTMLInputElement).value).toBe('Lena Novak');
    expect((q('person-edit-company') as HTMLInputElement).value).toBe('Ramp');
    expect((q('person-edit-email') as HTMLInputElement).value).toBe('lena@ramp.com');
    const save = q('person-edit-save') as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    await type(q('person-edit-linkedin')!, 'hello');
    expect(q('person-edit-linkedin-error')!.textContent).toMatch(/linkedin\.com/);
    expect(save.disabled).toBe(true);
    await type(q('person-edit-linkedin')!, 'linkedin.com/in/lena-novak');
    expect(q('person-edit-linkedin-error')).toBeNull();
    expect(save.disabled).toBe(false);

    await type(q('person-edit-name')!, 'www.lena.com');
    expect(q('person-edit-name-error')!.textContent).toMatch(/link/i);
    expect(save.disabled).toBe(true);
    await type(q('person-edit-name')!, 'Lena Novak-Reyes');
    await type(q('person-edit-title')!, 'Senior Associate');

    await click(save);
    await until(() => !q('person-edit-form'), 'the form to close');
    expect(await db.people.get('lena')).toMatchObject({
      displayName: 'Lena Novak-Reyes',
      currentTitle: 'Senior Associate',
      linkedinUrl: 'https://www.linkedin.com/in/lena-novak',
    });
    expect(toastText()).toContain('Saved Lena');
    expect(toastText()).not.toMatch(/[—–!]/);
    await click(toastButton('Undo'));
    await until(async () => (await db.people.get('lena'))!.displayName === 'Lena Novak', 'Undo');
    expect((await db.people.get('lena'))!.currentTitle).toBe('Associate');
    expect((await db.people.get('lena'))!.linkedinUrl).toBeUndefined();
  });

  it('an email another person already has is named, with a way to merge the two', async () => {
    await put('other', 'Lena N', { primaryEmail: 'ln@gmail.com', emails: ['ln@gmail.com'] });
    await mount();
    await openMenu();
    await click(q('person-edit'));
    await until(() => !!q('person-edit-form'), 'the form');
    await type(q('person-edit-email')!, 'LN@gmail.com');
    await click(q('person-edit-save'));
    await until(() => !!q('person-edit-clash'), 'the clash line');
    expect(q('person-edit-clash')!.textContent).toContain('Lena N already has that email');
    expect((await db.people.get('lena'))!.primaryEmail).toBe('lena@ramp.com');
    await click(q('person-edit-merge'));
    await until(() => !!q('person-merge-dialog') && !!q('merge-pair'), 'Merge with the other picked');
    expect(q('merge-pair')!.textContent).toContain('Lena N');
  });
});

describe('Merge duplicates', () => {
  it('offers the likely duplicate, asks once, and merges it into the page the student is on', async () => {
    await put('lena2', 'Lena Novak', {
      primaryEmail: 'lena.novak@gmail.com',
      emails: ['lena.novak@gmail.com'],
    });
    await mount();
    await openMenu();
    await click(q('person-merge'));
    await until(() => !!q('merge-candidate'), 'the likely duplicate');
    await click(q('merge-candidate'));
    await until(() => !!q('merge-pair'), 'the pair');
    await click(q('person-merge-ask'));
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain(
      'Merge Lena Novak into Lena Novak',
    );
    expect(await db.people.get('lena2')).toBeTruthy();
    await click(q('person-merge-confirm'));
    await until(async () => !(await db.people.get('lena2')), 'the other record to go');
    expect(await db.people.get('lena')).toBeTruthy();
    expect(where.path).toBe('/people/lena');
    await until(() => !q('person-merge-dialog'), 'the dialog to close');
  });

  it('with no likely duplicate it says so and a search finds the one the student means', async () => {
    await put('other', 'Priya Shah', { currentOrganizationRaw: 'Evercore' });
    await mount();
    await openMenu();
    await click(q('person-merge'));
    await until(() => !!q('merge-none'), 'the none line');
    await type(q('merge-search')!, 'priya');
    await until(() => !!q('merge-candidate'), 'the search result');
    expect(q('merge-candidate')!.textContent).toContain('Priya Shah');
  });
});

describe('Remove', () => {
  it('asks once, takes them out, goes to People and Undo brings them back', async () => {
    await mount();
    await openMenu();
    await click(q('person-remove'));
    await until(() => !!q('person-remove-dialog'), 'the confirm');
    expect(q('person-remove-dialog')!.textContent).toMatch(/undo it right after/i);
    expect(q('person-remove-dialog')!.textContent).not.toMatch(/[—–!]/);
    expect(await db.people.get('lena')).toBeTruthy();
    await click(q('person-remove-confirm'));
    await until(async () => !(await db.people.get('lena')), 'Lena to be removed');
    expect(where.path).toBe('/people');
    await until(() => toastText().includes('Lena Novak was removed.'), 'the toast');
    await click(toastButton('Undo'));
    await until(async () => !!(await db.people.get('lena')), 'Lena to be back');
    expect(await db.people.get('lena')).toMatchObject({
      displayName: 'Lena Novak',
      primaryEmail: 'lena@ramp.com',
    });
  });

  it('Cancel leaves them where they are', async () => {
    await mount();
    await openMenu();
    await click(q('person-remove'));
    await until(() => !!q('person-remove-dialog'), 'the confirm');
    const cancel = [...q('person-remove-dialog')!.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Cancel',
    );
    await click(cancel);
    await until(() => !q('person-remove-dialog'), 'the dialog to close');
    expect(await db.people.get('lena')).toBeTruthy();
    expect(where.path).toBe('/people/lena');
  });
});
