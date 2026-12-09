/**
 * Plan 46, the Comments tab against the fake orbit-api (the real client, the real shapes): one feed of posts drawn like
 * LinkedIn's, each with its comment already written under it; Send with the comment as it stands or as edited in place;
 * the quiet Skip with Undo; "see more" on a long post; a message to the author that puts them in the pipeline; more
 * posts as the student reaches the end; a quiet look when few are left; the focus chips (filled from setup, refusing
 * keyboard mash, saved with no button); Post for me behind a plain warning, then a slider for how many a day; and the
 * tab being off for anyone it is not on for.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ user: undefined as unknown, userId: undefined as string | undefined }));
vi.mock('../../state/session', () => ({
  useSession: () => ({ user: session.user, userId: session.userId }),
}));

import { db, wipeDatabase } from '../../db/schema';
import { setFeatureForTests } from '../../engine/features';
import { CommentsPage } from '../../pages/Comments';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { commentCard } from '../../test/fakeComments';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};

let api: FakeOrbitApi;
let user: User;
let root: Root | undefined;
let host: HTMLElement | undefined;

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <ToastProvider>
          <CommentsPage />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}
const q = (id: string, within: ParentNode = document) =>
  within.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const text = (id: string) => (q(id)?.textContent ?? '').trim();
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
const click = async (el: HTMLElement | null | undefined) => {
  await act(async () => el!.click());
  await settle(20);
};
const type = async (el: HTMLTextAreaElement | HTMLInputElement, value: string) => {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const press = async (el: HTMLElement, key: string) => {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await settle(20);
};
const calls = (route: string) => api.state.comments.calls.filter((c) => c.route === route).map((c) => c.body);
/** a full feed, so the quiet look for more does not run in tests about something else */
const several = (n = 4) => Array.from({ length: n }, () => commentCard());

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  session.user = user;
  session.userId = user.id;
  api.state.features = ['comments'];
  api.state.comments.lastLook = { at: new Date().toISOString(), found: 0, kept: 0 };
  // a look just happened, so a quiet look answers "not now" unless a test wants one to run
  api.state.comments.lookProblem = 'Orbit looked a few minutes ago. Give it a little while.';
  // the focus is the student's own already, so it is not filled in from setup unless a test wants that
  api.state.comments.settings.focusSet = true;
  const { refreshAccount } = await import('../../integrations/orbitApi');
  await refreshAccount();
});
afterEach(async () => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  setFeatureForTests('comments', undefined);
  await leaveFakeApi();
});

describe('a post in the feed', () => {
  it('shows the photo, name, headline and time, the post, and the comment already written under it', async () => {
    api.state.comments.cards = [
      commentCard({
        author: {
          name: 'Maya Chen',
          headline: 'Engineering Manager at Netflix, hiring ML interns',
          url: 'https://www.linkedin.com/in/maya',
        },
      }),
    ];
    await mount();
    const card = q('comment-card')!;
    expect(card.textContent).toMatch(/Maya Chen/);
    expect(card.textContent).toMatch(/Engineering Manager at Netflix, hiring ML interns/);
    expect(card.textContent).toMatch(/3h ago/);
    expect(text('comment-ask')).toBe('Wants a DM');
    expect(text('comment-post-body')).toMatch(/We're hiring machine learning interns/);
    expect(text('comment-draft')).toMatch(/Which part of the recommendation pipeline/);
    // one action stands out: Send
    expect(text('comment-post')).toBe('Send');
    // no tabs, no status line, no Pause
    expect(document.querySelector('[role="tab"]')).toBeNull();
    expect(q('comments-status')).toBeNull();
    expect(button('Pause')).toBeUndefined();
  });

  it('falls back to "role at company" when there is no headline', async () => {
    api.state.comments.cards = [
      commentCard({ author: { name: 'Maya Chen', role: 'Engineering Manager', company: 'Netflix' } }),
    ];
    await mount();
    expect(q('comment-card')!.textContent).toMatch(/Engineering Manager at Netflix/);
  });

  it('cuts a long post with "see more" and shows the rest when asked', async () => {
    const long = `${'We are growing the data platform team and want curious people. '.repeat(8)}The last line says DM me.`;
    api.state.comments.cards = [commentCard({ body: long })];
    await mount();
    expect(text('comment-post-body')).not.toMatch(/The last line says DM me/);
    expect(text('comment-see-more')).toBe('see more');
    await click(q('comment-see-more'));
    expect(text('comment-post-body')).toMatch(/The last line says DM me/);
    await click(q('comment-see-more'));
    expect(text('comment-post-body')).not.toMatch(/The last line says DM me/);
  });

  it('a short post has no "see more"', async () => {
    api.state.comments.cards = [commentCard({ body: 'Hiring two design interns. DM me.' })];
    await mount();
    expect(q('comment-see-more')).toBeNull();
  });

  it('Send posts the comment as written with one tap', async () => {
    api.state.comments.cards = several();
    await mount();
    const first = api.state.comments.cards[0]!;
    await click(q('comment-post', q('comment-card')!));
    expect(calls('/comments/act')).toEqual([{ id: first.id, act: 'post', text: first.draft }]);
    expect(text('comment-posted')).toMatch(/Commented on LinkedIn/);
    expect(text('comment-final')).toMatch(/Which part of the recommendation pipeline/);
  });

  it('a tap on the comment opens it to edit in place, and Send takes the edit', async () => {
    api.state.comments.cards = several();
    await mount();
    const card = q('comment-card')!;
    expect(q('comment-text', card)).toBeNull();
    await click(q('comment-draft', card));
    const box = q('comment-text', card) as HTMLTextAreaElement;
    expect(box.value).toMatch(/^Which part of the recommendation pipeline/);
    await type(box, 'The data side or the serving side, which one does the intern own first on your team?');
    await click(q('comment-post', card));
    expect(calls('/comments/act')[0]).toMatchObject({
      act: 'post',
      text: 'The data side or the serving side, which one does the intern own first on your team?',
    });
  });

  it('a refusal is said in plain words and the student’s edit stays', async () => {
    api.state.comments.cards = several();
    api.state.comments.refuse = 'You have reached today’s limit of 3 comments.';
    await mount();
    const card = q('comment-card')!;
    await click(q('comment-draft', card));
    await type(
      q('comment-text', card) as HTMLTextAreaElement,
      'Which team would the intern join, and what would they ship in the first month?',
    );
    await click(q('comment-post', card));
    expect(document.body.textContent).toMatch(/reached today’s limit of 3 comments/);
    expect(q('comment-posted')).toBeNull();
    expect((q('comment-text', card) as HTMLTextAreaElement).value).toMatch(
      /^Which team would the intern join/,
    );
  });

  it('an emptied comment cannot be sent', async () => {
    api.state.comments.cards = several();
    await mount();
    const card = q('comment-card')!;
    await click(q('comment-draft', card));
    await type(q('comment-text', card) as HTMLTextAreaElement, '   ');
    expect((q('comment-post', card) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a comment with a link gets a quiet note but can still be sent', async () => {
    api.state.comments.cards = several();
    await mount();
    const card = q('comment-card')!;
    await click(q('comment-draft', card));
    await type(
      q('comment-text', card) as HTMLTextAreaElement,
      'Which team is this, and is there more at https://example.com/team for interns?',
    );
    expect(card.textContent).toMatch(/This has a link/);
    expect((q('comment-post', card) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Skip hides the post at once, and Undo brings it back', async () => {
    api.state.comments.cards = several(5);
    await mount();
    const first = api.state.comments.cards[0]!;
    expect(all('comment-card')).toHaveLength(5);
    await click(q('comment-skip'));
    expect(calls('/comments/act')).toEqual([{ id: first.id, act: 'skip' }]);
    expect(all('comment-card')).toHaveLength(4);
    expect(q('comment-skip')!.getAttribute('aria-label')).toBe('Skip this post');
    await click(button('Undo'));
    expect(calls('/comments/act')[1]).toEqual({ id: first.id, act: 'restore' });
    expect(all('comment-card')).toHaveLength(5);
    expect(all('comment-card')[0]!.textContent).toMatch(first.author.name);
  });

  it('a post that asks nothing has no chip', async () => {
    api.state.comments.cards = [commentCard({ ask: 'none' })];
    await mount();
    expect(q('comment-ask')).toBeNull();
  });
});

describe('a message to the author', () => {
  it('opens with the message Orbit drafted, sends it, and says they are in the pipeline', async () => {
    api.state.comments.cards = [
      commentCard({
        author: { name: 'Maya Chen' },
        dmDraft:
          'Hi Maya, I build recommendation models at school and would love to hear about the internship.',
      }),
      ...several(3),
    ];
    await mount();
    const card = q('comment-card')!;
    expect(q('comment-dm', card)).toBeNull();
    expect(text('comment-dm-toggle')).toBe('Message Maya');
    await click(q('comment-dm-toggle', card));
    const box = q('comment-dm-text', card) as HTMLTextAreaElement;
    expect(box.value).toMatch(/^Hi Maya, I build recommendation models/);
    expect(card.textContent).toMatch(/connection request/);
    await click(q('comment-dm-send', card));
    expect(calls('/comments/act')).toEqual([
      { id: api.state.comments.cards[0]!.id, act: 'dm', text: box.value },
    ]);
    expect(text('comment-dm-sent')).toMatch(/Message sent. Maya is in your pipeline/);
    expect(q('comment-dm-toggle', card)).toBeNull();
    // the comment can still be sent too
    expect((q('comment-post', card) as HTMLButtonElement).disabled).toBe(false);
  });

  it('with no draft from the writer, a plain message starts the box', async () => {
    api.state.comments.cards = [commentCard({ author: { name: 'Sam Ortiz' } }), ...several(3)];
    await mount();
    const card = q('comment-card')!;
    await click(q('comment-dm-toggle', card));
    expect((q('comment-dm-text', card) as HTMLTextAreaElement).value).toMatch(/^Hi Sam, /);
  });

  it('a message over 300 characters cannot be sent, and a refusal is said in plain words', async () => {
    api.state.comments.cards = several();
    api.state.comments.refuseDm = 'LinkedIn would not take that message. Try again later.';
    await mount();
    const card = q('comment-card')!;
    await click(q('comment-dm-toggle', card));
    const box = q('comment-dm-text', card) as HTMLTextAreaElement;
    await type(box, 'x '.repeat(160));
    expect((q('comment-dm-send', card) as HTMLButtonElement).disabled).toBe(true);
    await type(box, 'Hi, I would like to hear more about the internship on your team.');
    await click(q('comment-dm-send', card));
    expect(document.body.textContent).toMatch(/LinkedIn would not take that message/);
    expect(q('comment-dm-sent')).toBeNull();
    expect(text('comment-dm-problem')).toMatch(/would not take that message/);
  });
});

describe('the feed', () => {
  it('loads a page at a time and asks for the next one at the end', async () => {
    api.state.comments.cards = Array.from({ length: 14 }, (_, i) => commentCard({ score: 90 - i }));
    await mount();
    expect(all('comment-card')).toHaveLength(10);
    expect(calls('/comments/list')[0]).toEqual({ view: 'feed', limit: 10 });
    await click(q('comments-more'));
    expect(all('comment-card')).toHaveLength(14);
    expect(calls('/comments/list')[1]).toEqual({ view: 'feed', limit: 10, cursor: '10' });
    expect(q('comments-more')).toBeNull();
  });

  it('shows only posts with a comment written', async () => {
    api.state.comments.cards = [
      ...several(4),
      commentCard({ draft: undefined, draftNote: 'writer_failed', author: { name: 'No Draft Person' } }),
    ];
    await mount();
    expect(all('comment-card')).toHaveLength(4);
    expect(document.body.textContent).not.toMatch(/No Draft Person/);
  });

  it('when few posts are left, Orbit looks for more quietly, with no tap', async () => {
    api.state.comments.lookProblem = undefined;
    api.state.comments.cards = several(2);
    api.state.comments.arriving = [commentCard()];
    await mount();
    expect(calls('/comments/look')).toHaveLength(1);
    // the posts already there stay in view while it looks
    expect(all('comment-card')).toHaveLength(2);
    expect(text('comments-looking-more')).toMatch(/Looking for more posts/);
  });

  it('with plenty left, no look runs', async () => {
    api.state.comments.lookProblem = undefined;
    api.state.comments.cards = several(5);
    await mount();
    expect(calls('/comments/look')).toHaveLength(0);
  });

  it('first visit with nothing yet: Orbit looks at once and says so', async () => {
    api.state.comments.lookProblem = undefined;
    api.state.comments.lastLook = undefined;
    api.state.comments.arriving = [commentCard(), commentCard()];
    await mount();
    expect(calls('/comments/look')).toHaveLength(1);
    expect(text('comments-looking')).toMatch(/Looking for posts/);
  });

  it('the look button is a quiet symbol; a "not now" is shown in plain words', async () => {
    api.state.comments.cards = several();
    await mount();
    const look = q('comments-look') as HTMLButtonElement;
    expect(look.getAttribute('aria-label')).toBe('Look for posts');
    expect(look.textContent).toBe('');
    await click(look);
    expect(document.body.textContent).toMatch(/Orbit looked a few minutes ago/);
  });

  it('with no posts, says what happens next in one line', async () => {
    await mount();
    expect(text('comments-empty')).toMatch(/Orbit looks a few times a day/);
  });

  it('tells a student with no LinkedIn to connect it, and the look button does not work', async () => {
    api.state.comments.account = 'not_connected';
    await mount();
    expect(text('comments-account')).toMatch(/Connect your LinkedIn/);
    expect((q('comments-look') as HTMLButtonElement).disabled).toBe(true);
    expect(q('comments-controls')).toBeNull();
  });

  it('an account paused from before says so, with a way back on', async () => {
    api.state.comments.settings.paused = true;
    await mount();
    expect(text('comments-paused')).toMatch(/Comments is paused/);
    expect((q('comments-look') as HTMLButtonElement).disabled).toBe(true);
    await click(button('Turn it on'));
    expect(api.state.comments.settings.paused).toBe(false);
    expect(q('comments-paused')).toBeNull();
  });
});

describe('the focus', () => {
  const input = () => q('comments-focus-input') as HTMLInputElement;

  it('adds an entry on Enter and saves it with no button, and × takes it away', async () => {
    api.state.comments.cards = several();
    await mount();
    await type(input(), 'data science');
    await press(input(), 'Enter');
    expect(api.state.comments.settings.focus).toBe('data science');
    await type(input(), 'New Yrok');
    await press(input(), 'Enter');
    // spelled wrong is fine
    expect(api.state.comments.settings.focus).toBe('data science, New Yrok');
    expect(all('comments-focus-chip').map((c) => c.textContent?.trim())).toEqual([
      'data science',
      'New Yrok',
    ]);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Remove data science"]'));
    expect(api.state.comments.settings.focus).toBe('New Yrok');
    expect(button('Save')).toBeUndefined();
  });

  it('turns keyboard mash away with a gentle line, and keeps it in the box to fix', async () => {
    api.state.comments.cards = several();
    await mount();
    await type(input(), 'asdfghjkl');
    await press(input(), 'Enter');
    expect(text('comments-focus-note')).toMatch(/does not look like a field, role, company or place/);
    expect(api.state.comments.settings.focus).toBe('');
    expect(input().value).toBe('asdfghjkl');
    expect(calls('/comments/settings')).toEqual([]);
  });

  it('suggests from the list and from the student’s own targets as they type', async () => {
    await db.targetCompanies.put({
      id: 'tc-1',
      userId: user.id,
      nameRaw: 'Databricks',
      priority: 1,
      status: 'researching',
    } as never);
    api.state.comments.cards = several();
    await mount();
    await act(async () => input().focus());
    await type(input(), 'data');
    await settle(10);
    const options = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim());
    expect(options[0]).toBe('Databricks');
    expect(options).toContain('Data science');
  });

  it('starts as what the student said in setup, saved once', async () => {
    api.state.comments.settings.focusSet = undefined;
    await db.goals.put({
      userId: user.id,
      targetRoles: ['Product Manager'],
      targetFunctions: [],
      targetIndustries: ['Fintech'],
      targetLocations: ['New York, NY'],
    } as never);
    await db.targetCompanies.put({
      id: 'tc-2',
      userId: user.id,
      nameRaw: 'Stripe',
      priority: 1,
      status: 'researching',
    } as never);
    api.state.comments.cards = several();
    await mount();
    await settle(10);
    expect(api.state.comments.settings.focus).toMatch(/^Product Manager, Fintech, New York, Stripe/);
    expect(api.state.comments.settings.focusSet).toBe(true);
    expect(
      all('comments-focus-chip')
        .map((c) => c.textContent?.trim())
        .slice(0, 4),
    ).toEqual(['Product Manager', 'Fintech', 'New York', 'Stripe']);
    expect(calls('/comments/settings')).toHaveLength(1);
  });

  it('is never filled in again once the student set it', async () => {
    await db.goals.put({ userId: user.id, targetRoles: ['Product Manager'] } as never);
    api.state.comments.cards = several();
    await mount();
    await settle(10);
    expect(calls('/comments/settings')).toEqual([]);
  });
});

describe('Post for me', () => {
  it('is off, asks first with the risk in plain words, then offers how many a day', async () => {
    api.state.comments.cards = several();
    await mount();
    expect(q('comments-auto')!.getAttribute('aria-checked')).toBe('false');
    expect(q('comments-cap')).toBeNull();
    await click(q('comments-auto'));
    expect(text('comments-auto-ask')).toMatch(/LinkedIn does not allow automated commenting/);
    expect(api.state.comments.settings.mode).toBe('review');
    await click(q('comments-auto-yes'));
    expect(api.state.comments.settings.mode).toBe('auto');
    expect(q('comments-auto')!.getAttribute('aria-checked')).toBe('true');
    const slider = q('comments-cap-input') as HTMLInputElement;
    expect(slider.type).toBe('range');
    expect(slider.min).toBe('1');
    expect(slider.max).toBe('5');
    expect(document.querySelector(`label[for="${slider.id}"]`)).toBeTruthy();
    expect(text('comments-cap-value')).toBe('5');
    await type(slider, '2');
    expect(text('comments-cap-value')).toBe('2');
    await act(() => new Promise((r) => setTimeout(r, 600)));
    await settle();
    expect(api.state.comments.settings.dailyCap).toBe(2);
    await click(q('comments-auto'));
    expect(api.state.comments.settings.mode).toBe('review');
    expect(q('comments-cap')).toBeNull();
  });

  it('"Keep asking me" leaves it off', async () => {
    api.state.comments.cards = several();
    await mount();
    await click(q('comments-auto'));
    await click(button('Keep asking me'));
    expect(api.state.comments.settings.mode).toBe('review');
    expect(q('comments-auto-ask')).toBeNull();
  });
});

describe('who sees it', () => {
  it('a student it is not on for sees one plain line, and no call goes to the server', async () => {
    api.state.features = [];
    api.state.isOwner = false;
    setFeatureForTests('comments', false);
    await mount();
    expect(q('comments-off')).toBeTruthy();
    expect(api.state.comments.calls).toHaveLength(0);
  });
});
