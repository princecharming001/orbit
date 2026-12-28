/**
 * The "How close you are" card on the person page: the line "Close with people you're close to (...)" names the
 * people with their full names, each a link to that person's page. The names come from a live list with ids (the
 * person's own edges on this device, orbit-api's `closeTo` on an account), never from the stored sentence, which has
 * no ids and may still hold first names from before. With no list the stored text shows as it is.
 */
import 'fake-indexeddb/auto';
import type { Edge, EdgeType, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { ToastProvider } from '../../ui';
import { TieScoreCard } from './TieScoreCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const names = () => [
  ...document.querySelectorAll<HTMLAnchorElement>('[data-testid="person-score-close-with-name"]'),
];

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
const edge = (a: string, b: string, type: EdgeType = 'email_exchange'): Edge => {
  const [x, y] = a < b ? [a, b] : [b, a];
  return {
    id: `${x}|${y}|${type}`,
    userId: user.id,
    personAId: x,
    personBId: y,
    type,
    weight: 0.5,
    evidence: {},
  };
};

/** What the last rescore left for Dana: the sentence with first names and the "haven't talked" line. */
const STORED = ["Close with people you're close to (Kevin, Christopher, Akhil)", "You haven't talked yet"];

async function mount(personId = 'dana') {
  const person = (await db.people.get(personId))!;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <ToastProvider>
          <TieScoreCard person={person} userId={user.id} />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
  // the reasons open from the word and its steps
  await act(async () => q('person-score-open')!.click());
  await settle();
}

afterEach(async () => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  await leaveFakeApi();
  document.body.innerHTML = '';
});

describe('on this device', () => {
  beforeEach(async () => {
    await wipeDatabase();
    user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
    await put('dana', 'Dana Ortiz', {
      strength: 0.3,
      tieScore: 30,
      tieBand: 'light',
      tieExplanation: STORED,
    });
  });

  it('names the people they are close to in full, each a link to their page, best first', async () => {
    await put('kevin', 'Kevin Wu', { strength: 0.8 });
    await put('chris', 'Christopher Lee', { strength: 0.6 });
    await put('akhil', 'Akhil Rao', { strength: 0.5 });
    // never listed: past the third, hidden, not a person, no score, only a colleague, and not tied to Dana at all
    await put('zed', 'Zed Park', { strength: 0.4 });
    await put('hid', 'Hana Hidden', { strength: 0.9, hiddenAt: '2026-01-01T00:00:00.000Z' });
    await put('bot', 'No Reply', { strength: 0.9, isHuman: false });
    await put('nil', 'Nell Zero', { strength: 0 });
    await put('col', 'Colin Work', { strength: 0.95 });
    await put('far', 'Faye Away', { strength: 0.99 });
    await db.edges.bulkAdd([
      edge('dana', 'kevin'),
      edge('dana', 'chris', 'meeting_coattendee'),
      edge('chris', 'dana', 'email_cc'),
      edge('dana', 'akhil', 'linkedin_mutual'),
      edge('dana', 'zed', 'introduced_by'),
      edge('dana', 'hid'),
      edge('dana', 'bot'),
      edge('dana', 'nil'),
      edge('dana', 'col', 'same_current_company'),
      edge('kevin', 'far'),
    ]);
    await mount();

    const line = q('person-score-close-with')!;
    expect(line.textContent).toBe("Close with people you're close to (Kevin Wu, Christopher Lee, Akhil Rao)");
    expect(names().map((a) => a.textContent)).toEqual(['Kevin Wu', 'Christopher Lee', 'Akhil Rao']);
    expect(names().map((a) => a.getAttribute('href'))).toEqual([
      '/people/kevin',
      '/people/chris',
      '/people/akhil',
    ]);
    // the other lines are the stored text, as before
    expect(q('person-score-why')!.textContent).toContain("You haven't talked yet");
    expect(q('person-score-why')!.textContent).not.toContain('Kevin,');
    const all = q('person-score-card')!.textContent ?? '';
    expect(all).not.toMatch(/[–—!]/);
  });

  it('two people, one person: the same wording, no trailing separator', async () => {
    await put('kevin', 'Kevin Wu', { strength: 0.8 });
    await db.edges.add(edge('dana', 'kevin'));
    await mount();
    expect(q('person-score-close-with')!.textContent).toBe("Close with people you're close to (Kevin Wu)");
    expect(names()).toHaveLength(1);
  });

  it('shows the stored text unchanged when there is no one to link', async () => {
    await mount();
    expect(q('person-score-close-with')).toBeNull();
    const why = q('person-score-why')!;
    expect(why.textContent).toContain("Close with people you're close to (Kevin, Christopher, Akhil)");
    expect(why.querySelectorAll('a')).toHaveLength(0);
  });

  it('does not add the line when the stored sentences do not have it', async () => {
    await db.people.update('dana', { tieExplanation: ['3 meetings in the last 2 years'] });
    await put('kevin', 'Kevin Wu', { strength: 0.8 });
    await db.edges.add(edge('dana', 'kevin'));
    await mount();
    expect(q('person-score-close-with')).toBeNull();
    expect(q('person-score-why')!.textContent).toContain('3 meetings in the last 2 years');
  });
});

describe('on an account', () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  const account = async (closeTo?: { id: string; name: string }[]) => {
    const { api, user: u } = await signInToFakeApi();
    user = u;
    await put('dana', 'Dana Ortiz', {
      strength: 0.3,
      tieScore: 30,
      tieBand: 'light',
      tieExplanation: STORED,
    });
    api.state.scores.set('dana', {
      score: 30,
      band: 'light',
      explanation: STORED,
      ...(closeTo ? { closeTo } : {}),
    });
    return api;
  };

  it('links the names the server gives, with the ids it gives, in place of the stored first names', async () => {
    await account([
      { id: 'kevin', name: 'Kevin Wu' },
      { id: 'chris', name: 'Christopher Lee' },
    ]);
    await mount();
    expect(q('person-score-close-with')!.textContent).toBe(
      "Close with people you're close to (Kevin Wu, Christopher Lee)",
    );
    expect(names().map((a) => a.getAttribute('href'))).toEqual(['/people/kevin', '/people/chris']);
    expect(q('person-score-why')!.textContent).toContain("You haven't talked yet");
  });

  it('keeps the stored text from an older server, which sends no list, and from an empty list', async () => {
    await account();
    await mount();
    expect(q('person-score-close-with')).toBeNull();
    expect(q('person-score-why')!.textContent).toContain('(Kevin, Christopher, Akhil)');
    act(() => root?.unmount());
    host?.remove();
    await leaveFakeApi();

    await wipeDatabase();
    await account([]);
    await mount();
    expect(q('person-score-close-with')).toBeNull();
    expect(q('person-score-why')!.textContent).toContain('(Kevin, Christopher, Akhil)');
  });
});
