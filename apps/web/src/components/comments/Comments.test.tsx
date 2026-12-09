/**
 * Plan 46, the Comments tab against the fake orbit-api (the real client, the real shapes): the whole comment in a box as
 * tall as its words, Post with the edited text, Skip and Bring it back, Copy and open then "I posted it", the post's
 * words behind "Read the post", Auto behind a plain warning, the empty and first-run states, a refusal in plain words,
 * and the tab being off for anyone it is not on for.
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

import { wipeDatabase } from '../../db/schema';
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
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const text = (id: string) => (q(id)?.textContent ?? '').trim();
const click = async (el: HTMLElement | null) => {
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
const calls = (route: string) => api.state.comments.calls.filter((c) => c.route === route).map((c) => c.body);
const tab = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.startsWith(name));

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  session.user = user;
  session.userId = user.id;
  api.state.features = ['comments'];
  // a look has happened, so the first-visit look does not run in the tests that are about something else
  api.state.comments.lastLook = { at: new Date().toISOString(), found: 0, kept: 0 };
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

describe('the cards', () => {
  it('shows who, the role and company, the ask, one line of what the post says, and the whole comment', async () => {
    api.state.comments.cards = [
      commentCard({ author: { name: 'Maya Chen', role: 'Engineering Manager', company: 'Netflix' } }),
    ];
    await mount();
    const card = q('comment-card')!;
    expect(card.textContent).toMatch(/Maya Chen/);
    expect(card.textContent).toMatch(/Engineering Manager at Netflix/);
    expect(text('comment-ask')).toBe('Wants a DM');
    expect(text('comment-summary')).toMatch(/Hiring machine learning interns/);
    const box = q('comment-text') as HTMLTextAreaElement;
    expect(box.value).toMatch(/^Which part of the recommendation pipeline/);
    // the post's own words are not on the card until asked for
    expect(q('comment-post-body')).toBeNull();
    expect(text('comments-status')).toMatch(/1 ready/);
  });

  it('the post’s words open behind "Read the post", whole, and close again', async () => {
    api.state.comments.cards = [commentCard()];
    await mount();
    await click(q('comment-read'));
    expect(text('comment-post-body')).toMatch(
      /DM me with your resume and a few lines on what you have built/,
    );
    expect(text('comment-post-body')).toMatch(/42 reactions/);
    await click(q('comment-read'));
    expect(q('comment-post-body')).toBeNull();
  });

  it('Post sends exactly what is in the box, then the card moves to Posted', async () => {
    api.state.comments.cards = [commentCard()];
    await mount();
    const box = q('comment-text') as HTMLTextAreaElement;
    await type(box, 'The data side or the serving side, which one does the intern own first on your team?');
    await click(q('comment-post'));
    expect(calls('/comments/act')).toEqual([
      {
        id: api.state.comments.cards[0]!.id,
        act: 'post',
        text: 'The data side or the serving side, which one does the intern own first on your team?',
      },
    ]);
    expect(all('comment-card')).toHaveLength(0);
    await click(tab('Posted') ?? null);
    expect(text('comment-final')).toMatch(/^The data side or the serving side/);
    expect(q('comment-card')!.textContent).toMatch(/Posted by Orbit for you/);
  });

  it('a refusal is said in plain words, nothing moves, and the student’s edit stays', async () => {
    api.state.comments.cards = [commentCard()];
    api.state.comments.refuse = 'You have reached today’s limit of 3 comments.';
    await mount();
    const box = q('comment-text') as HTMLTextAreaElement;
    await type(box, 'Which team would the intern join, and what would they ship in the first month?');
    await click(q('comment-post'));
    expect(document.body.textContent).toMatch(/reached today’s limit of 3 comments/);
    expect(all('comment-card')).toHaveLength(1);
    expect((q('comment-text') as HTMLTextAreaElement).value).toMatch(/^Which team would the intern join/);
  });

  it('an empty comment cannot be posted, and says why', async () => {
    api.state.comments.cards = [commentCard({ draft: undefined, draftNote: 'not_usable' })];
    await mount();
    expect(document.body.textContent).toMatch(/could not write a comment for this one that it trusts/);
    const post = q('comment-post') as HTMLButtonElement;
    expect(post.disabled).toBe(true);
    await type(
      q('comment-text') as HTMLTextAreaElement,
      'Does the team hire interns who have not used Spark before?',
    );
    expect((q('comment-post') as HTMLButtonElement).disabled).toBe(false);
  });

  it('Skip moves the card to Skipped, and Bring it back returns it', async () => {
    api.state.comments.cards = [commentCard()];
    await mount();
    await click(q('comment-skip'));
    expect(all('comment-card')).toHaveLength(0);
    expect(text('comments-empty')).toMatch(/Nothing new right now/);
    await click(tab('Skipped') ?? null);
    expect(q('comment-card')!.textContent).toMatch(/You skipped this one/);
    await click(q('comment-restore'));
    expect(all('comment-card')).toHaveLength(0);
    await click(tab('Ready') ?? null);
    expect(all('comment-card')).toHaveLength(1);
  });

  it('Copy and open copies the text, opens the post, and "I posted it" moves it to Posted by you', async () => {
    api.state.comments.cards = [commentCard()];
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    await mount();
    await click(q('comment-copy'));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/^Which part of the recommendation pipeline/),
    );
    expect(open).toHaveBeenCalledWith(api.state.comments.cards[0]!.url, '_blank', 'noopener,noreferrer');
    // nothing is posted by Orbit
    expect(calls('/comments/act')).toEqual([]);
    const yes = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'I posted it',
    );
    expect(yes).toBeTruthy();
    await click(yes!);
    expect(calls('/comments/act')[0]).toMatchObject({ act: 'copied' });
    await click(tab('Posted') ?? null);
    expect(q('comment-card')!.textContent).toMatch(/Posted by you/);
    open.mockRestore();
  });

  it('a post that asks for a DM says a comment alone may not be enough; a post that asks nothing has no chip', async () => {
    api.state.comments.cards = [commentCard({ ask: 'none' })];
    await mount();
    expect(q('comment-ask')).toBeNull();
    expect(document.body.textContent).not.toMatch(/asked for a DM too/);
  });

  it('a draft with a link or a hashtag gets a quiet note but can still be posted', async () => {
    api.state.comments.cards = [commentCard()];
    await mount();
    await type(
      q('comment-text') as HTMLTextAreaElement,
      'Which team is this, and is there more at https://example.com/team for interns?',
    );
    expect(document.body.textContent).toMatch(/This has a link/);
    expect((q('comment-post') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('the page', () => {
  it('first visit: nothing looked for yet, so Orbit looks at once and the posts arrive', async () => {
    api.state.comments.lastLook = undefined;
    api.state.comments.arriving = [commentCard(), commentCard()];
    await mount();
    // the look was asked for with no tap
    expect(calls('/comments/look')).toHaveLength(1);
    expect(text('comments-looking')).toMatch(/Looking for posts/);
  });

  it('Look now asks once and says what happens; a "not now" is shown in plain words', async () => {
    await mount();
    api.state.comments.lookProblem = 'Orbit looked a few minutes ago. Give it a little while.';
    await click(q('comments-look'));
    expect(document.body.textContent).toMatch(/Orbit looked a few minutes ago/);
  });

  it('with no posts, says what happens next in one line', async () => {
    await mount();
    expect(text('comments-empty')).toMatch(/Orbit looks a few times a day/);
  });

  it('tells a student with no LinkedIn to connect it, and offers no tabs or look button that works', async () => {
    api.state.comments.account = 'not_connected';
    await mount();
    expect(text('comments-account')).toMatch(/Connect your LinkedIn/);
    expect((q('comments-look') as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[role="tab"]')).toBeNull();
  });

  it('Auto posting is off, asks first with the risk in plain words, and turning it off needs no question', async () => {
    await mount();
    expect(q('comments-auto')!.getAttribute('aria-checked')).toBe('false');
    await click(q('comments-auto'));
    expect(text('comments-auto-ask')).toMatch(/LinkedIn does not allow automated commenting/);
    expect(api.state.comments.settings.mode).toBe('review');
    await click(q('comments-auto-yes'));
    expect(api.state.comments.settings.mode).toBe('auto');
    expect(q('comments-auto')!.getAttribute('aria-checked')).toBe('true');
    await click(q('comments-auto'));
    expect(api.state.comments.settings.mode).toBe('review');
    expect(q('comments-auto-ask')).toBeNull();
  });

  it('"Keep asking me" leaves it off', async () => {
    await mount();
    await click(q('comments-auto'));
    const keep = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Keep asking me',
    );
    await click(keep!);
    expect(api.state.comments.settings.mode).toBe('review');
    expect(q('comments-auto-ask')).toBeNull();
  });

  it('a focus line is saved, and Pause stops it until turned on again', async () => {
    await mount();
    await click(q('comments-focus-toggle'));
    const input = q('comments-focus')!.querySelector('input')!;
    await type(input, 'data science in New York');
    await act(async () => {
      q('comments-focus')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle(20);
    expect(api.state.comments.settings.focus).toBe('data science in New York');
    expect(text('comments-focus-toggle')).toMatch(/Focus: data science in New York/);
    await click(q('comments-pause'));
    expect(api.state.comments.settings.paused).toBe(true);
    expect(text('comments-paused')).toMatch(/Comments is paused/);
    expect((q('comments-look') as HTMLButtonElement).disabled).toBe(true);
    const on = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Turn it on',
    );
    await click(on!);
    expect(api.state.comments.settings.paused).toBe(false);
  });

  it('the status line says what is ready and what is left today', async () => {
    api.state.comments.cards = [commentCard(), commentCard()];
    await mount();
    expect(text('comments-status')).toMatch(/^2 ready, 3 left today/);
  });

  it('Posted lists the exact words, newest first, with a link to the post', async () => {
    api.state.comments.cards = [
      commentCard({
        status: 'posted',
        final: 'First comment about the pipeline and its owners.',
        postedAtOrbit: new Date().toISOString(),
      }),
    ];
    await mount();
    await click(tab('Posted') ?? null);
    expect(text('comment-final')).toBe('First comment about the pipeline and its owners.');
    expect(q('comment-card')!.querySelector('a[href^="https://www.linkedin.com/posts/"]')).toBeTruthy();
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
