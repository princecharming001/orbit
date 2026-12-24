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
import { setOrbitApiFetchForTests } from '../../integrations/orbitApi';
import { CommentsPage } from '../../pages/Comments';
import { forgetViews } from '../../state/viewState';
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
  forgetViews();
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
    expect(card.textContent).toMatch(/·3h/);
    expect(text('comment-ask')).toBe('Wants a DM');
    expect(text('comment-post-body')).toMatch(/We're hiring machine learning interns/);
    expect((q('comment-text') as HTMLTextAreaElement).value).toMatch(
      /Which part of the recommendation pipeline/,
    );
    // one action stands out: Send
    expect(text('comment-post')).toBe('Send');
    // the comment is the field itself: no instruction text, and no photo of the student beside it
    expect(card.textContent).not.toMatch(/Tap to edit/);
    expect(q('comment-draft')!.querySelector('img, span.rounded-full')).toBeNull();
    // the name opens them in Orbit; LinkedIn's small logo beside it opens their LinkedIn
    const name = q('comment-author')!;
    expect(name.tagName).toBe('BUTTON');
    expect(name.textContent).toBe('Maya Chen');
    const li = q('comment-author-linkedin') as HTMLAnchorElement;
    expect(li.href).toBe('https://www.linkedin.com/in/maya');
    expect(li.target).toBe('_blank');
    expect(li.rel).toBe('noopener noreferrer');
    expect(q('linkedin-logo', li)).toBeTruthy();
    expect(card.textContent).not.toMatch(/Open on LinkedIn/);
    expect(q('comment-open')).toBeNull();
    // the time opens the post
    const time = q('comment-time') as HTMLAnchorElement;
    expect(time.textContent).toBe('3h');
    expect(time.href).toBe(api.state.comments.cards[0]!.url);
    // three tabs, To send open; no status line, no Pause
    expect([...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      'To send1',
      'Sent0',
      'Skipped0',
    ]);
    expect(q('comments-status')).toBeNull();
    expect(button('Pause')).toBeUndefined();
  });

  it('shows the author’s photo, and their initials when there is none or it fails to load', async () => {
    api.state.comments.cards = [
      commentCard({ author: { name: 'Maya Chen', photo: 'https://media.licdn.com/dms/image/maya.jpg' } }),
      commentCard({ author: { name: 'Sam Ortiz' } }),
      ...several(2),
    ];
    await mount();
    const [withPhoto, without] = all('comment-card');
    const img = withPhoto!.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('https://media.licdn.com/dms/image/maya.jpg');
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(without!.querySelector('img')).toBeNull();
    expect(without!.textContent).toMatch(/SO/);
    // a photo link that expired: the initials show instead
    await act(async () => img.dispatchEvent(new Event('error')));
    await act(async () => withPhoto!.querySelector('img')?.dispatchEvent(new Event('error')));
    await settle();
    expect(withPhoto!.querySelector('img')).toBeNull();
    expect(withPhoto!.textContent).toMatch(/MC/);
  });

  it('with no LinkedIn link there is no logo, and the name still opens them in Orbit', async () => {
    api.state.comments.cards = [commentCard({ author: { name: 'Maya Chen' } }), ...several(3)];
    await mount();
    const card = q('comment-card')!;
    expect(q('comment-author-linkedin', card)).toBeNull();
    await click(q('comment-author', card));
    await settle(10);
    const person = (await db.people.toArray()).find((p) => p.displayName === 'Maya Chen');
    expect(person).toBeTruthy();
  });

  it('shows the post’s pictures under its words: one at full width, more in a grid', async () => {
    api.state.comments.cards = [
      commentCard({
        score: 99,
        media: [{ type: 'image', url: 'https://media.licdn.com/a.jpg', width: 1200, height: 800 }],
      }),
      commentCard({
        score: 98,
        media: [
          { type: 'image', url: 'https://media.licdn.com/b1.jpg' },
          { type: 'image', url: 'https://media.licdn.com/b2.jpg' },
          { type: 'image', url: 'http://insecure.example/b3.jpg' },
          { type: 'video', url: 'https://media.licdn.com/b4-cover.jpg' },
        ],
      }),
      ...several(2),
    ];
    await mount();
    const [one, grid] = all('comment-card');
    const single = q('comment-media', one!)!;
    expect(single.dataset.count).toBe('1');
    const img = single.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('https://media.licdn.com/a.jpg');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(single.firstElementChild!.className).toMatch(/max-h-\[420px\]/);
    // the pictures come after the words
    expect(
      q('comment-post-body', one!)!.compareDocumentPosition(single) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const many = q('comment-media', grid!)!;
    // only https pictures: three of the four
    expect(many.dataset.count).toBe('3');
    expect(many.className).toMatch(/grid-cols-2/);
    expect(many.querySelectorAll('img')).toHaveLength(3);
    // a video shows its cover with a play badge and opens the post on LinkedIn
    const video = q('comment-media-video', grid!) as HTMLAnchorElement;
    expect(video.tagName).toBe('A');
    expect(video.href).toBe(api.state.comments.cards[1]!.url);
    expect(video.target).toBe('_blank');
    expect(video.getAttribute('aria-label')).toBe('Play the video on LinkedIn');
    expect(video.querySelector('svg')).toBeTruthy();
    // a picture that fails to load goes, and the grid closes up
    await act(async () => many.querySelector('img')!.dispatchEvent(new Event('error')));
    await settle();
    expect(q('comment-media', grid!)!.dataset.count).toBe('2');
  });

  it('a post with no pictures has no picture area', async () => {
    api.state.comments.cards = several();
    await mount();
    expect(q('comment-media')).toBeNull();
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
    const card = q('comment-card')!;
    // it reads as sent the moment Send is pressed, before the server has answered
    await act(async () => q('comment-post', card)!.click());
    expect(text('comment-sending')).toMatch(/^Sent/);
    expect(document.body.textContent).not.toMatch(/Sending/);
    expect(q('comment-post', card)).toBeNull();
    await settle(20);
    expect(calls('/comments/act')).toEqual([{ id: first.id, act: 'post', text: first.draft }]);
    // the server queued it (it goes out shortly, spaced from the others): the card says it is sent, and when it shows
    expect(first.status).toBe('queued');
    expect(text('comment-sending')).toMatch(/^Sent/);
    expect(document.body.textContent).not.toMatch(/Sending/);
    expect(card.dataset.status).toBe('posted');
    expect(text('comment-final')).toMatch(/Which part of the recommendation pipeline/);
    expect(q('comment-skip', card)).toBeNull();
  });

  it('a held back comment says why in plain words', async () => {
    api.state.comments.cards = [
      commentCard({ status: 'failed', error: 'held:You already commented on this person this week.' }),
      ...several(3),
    ];
    await mount();
    expect(all('comment-card')[0]!.textContent).toMatch(/You already commented on this person this week/);
  });

  it('the comment is the field itself: a click into it edits it, and Send takes the edit', async () => {
    api.state.comments.cards = several();
    await mount();
    const card = q('comment-card')!;
    const box = q('comment-text', card) as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(q('comment-draft', card)!.className).toMatch(/cursor-text/);
    expect(document.querySelector(`label[for="${box.id}"]`)?.textContent).toBe('Replying to Maya');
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

  it('a skip the server refuses puts the post back where it was, and says why', async () => {
    api.state.comments.cards = several(4);
    await mount();
    const names = all('comment-card').map((c) => c.getAttribute('data-card-id'));
    const real = api.fetch;
    let answer: ((r: Response) => void) | undefined;
    setOrbitApiFetchForTests((async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).endsWith('/comments/act')
        ? new Promise<Response>((r) => {
            answer = r;
          })
        : real(input, init)) as typeof fetch);
    await click(all('comment-skip')[1]);
    // gone while the call is still out, and the next one can be skipped too
    expect(all('comment-card')).toHaveLength(3);
    expect((q('comment-skip') as HTMLButtonElement).disabled).toBe(false);
    answer!(
      new Response(JSON.stringify({ error: { code: 'nope', message: 'Not right now' } }), { status: 400 }),
    );
    await settle();
    expect(all('comment-card').map((c) => c.getAttribute('data-card-id'))).toEqual(names);
    expect(text('toasts')).toMatch(/The post was not skipped\./);
  });

  it('left and opened again, the feed is there at once', async () => {
    api.state.comments.cards = several(4);
    await mount();
    act(() => root?.unmount());
    host?.remove();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <MemoryRouter>
          <ToastProvider>
            <CommentsPage />
          </ToastProvider>
        </MemoryRouter>,
      ),
    );
    expect(all('comment-card')).toHaveLength(4);
    await settle();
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

  it('Send message reads as sent at once, while LinkedIn has not answered', async () => {
    api.state.comments.cards = [commentCard({ author: { name: 'Maya Chen' } }), ...several(3)];
    await mount();
    const real = api.fetch;
    let release: (() => void) | undefined;
    const { setOrbitApiFetchForTests } = await import('../../integrations/orbitApi');
    setOrbitApiFetchForTests(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/comments/act')) return real(input, init);
      return new Promise<Response>((resolve) => (release = () => resolve(real(input, init))));
    }) as typeof fetch);
    const card = q('comment-card')!;
    await click(q('comment-dm-toggle', card));
    await act(async () => q('comment-dm-send', card)!.click());
    // the call is still held: the card and the toast already say it went
    expect(release).toBeDefined();
    expect(text('comment-dm-sent')).toMatch(/Message sent. Maya is in your pipeline/);
    expect(document.body.textContent).not.toMatch(/Sending/);
    await act(async () => release!());
    await settle(20);
    expect(text('comment-dm-sent')).toMatch(/Message sent/);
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
    // no page after this one: the end of the feed now asks for more posts instead
    expect(calls('/comments/more')).toEqual([]);
    expect(q('comments-more')).toBeTruthy();
  });

  it('at the very end, more posts are drafted and added at the end, with no repeats', async () => {
    api.state.comments.cards = several(4);
    const extra = [
      commentCard({ author: { name: 'Lena Park' } }),
      commentCard({ author: { name: 'Ravi Shah' } }),
    ];
    // one the student already sees comes back too: it is not shown twice
    api.state.comments.more = [{ ...api.state.comments.cards[0]! }, ...extra];
    await mount();
    await click(q('comments-more'));
    expect(calls('/comments/more')).toEqual([{}]);
    expect(all('comment-card')).toHaveLength(6);
    expect(all('comment-card')[4]!.textContent).toMatch(/Lena Park/);
    expect(all('comment-card')[5]!.textContent).toMatch(/Ravi Shah/);
    // the end stays: it can ask again
    expect(q('comments-more')).toBeTruthy();
  });

  it('the end of the feed asks by itself as it comes into view, one at a time', async () => {
    const watchers: ((e: { isIntersecting: boolean }[]) => void)[] = [];
    class FakeObserver {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
        watchers.push(cb);
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    try {
      api.state.comments.cards = several(4);
      api.state.comments.more = [commentCard({ author: { name: 'Lena Park' } })];
      await mount();
      expect(calls('/comments/more')).toEqual([]);
      await act(async () => watchers.at(-1)!([{ isIntersecting: true }]));
      await settle(20);
      // it found one and asked again while the end was still in view; the second answer was empty, so it rests
      expect(calls('/comments/more')).toHaveLength(2);
      expect(all('comment-card')).toHaveLength(5);
      expect(all('comment-card')[4]!.textContent).toMatch(/Lena Park/);
      // scrolled away and straight back: too soon after an empty answer, nothing is asked
      await act(async () => watchers.at(-1)!([{ isIntersecting: false }]));
      await act(async () => watchers.at(-1)!([{ isIntersecting: true }]));
      await settle(10);
      expect(calls('/comments/more')).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('when a look started for more, says so quietly and reads the feed again until new posts arrive', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.state.comments.cards = several(4);
      api.state.comments.moreLooking = true;
      await mount();
      await click(q('comments-more'));
      expect(text('comments-looking-more')).toBe('Finding more posts…');
      const lists = calls('/comments/list').length;
      // the look found one: the next read of the feed adds it at the end, and the quiet line goes
      api.state.comments.cards.push(commentCard({ author: { name: 'Lena Park' }, score: 10 }));
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
      await settle(20);
      expect(calls('/comments/list')).toHaveLength(lists + 1);
      expect(calls('/comments/list').at(-1)).toEqual({ view: 'feed', limit: 10 });
      expect(all('comment-card').at(-1)!.textContent).toMatch(/Lena Park/);
      expect(q('comments-looking-more')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('an older server with no way to ask for more: the feed simply ends', async () => {
    api.state.comments.cards = several(4);
    api.state.comments.moreMissing = true;
    await mount();
    await click(q('comments-more'));
    expect(calls('/comments/more')).toHaveLength(1);
    expect(q('comments-more')).toBeNull();
    expect(document.body.textContent).not.toMatch(/did not work|could not/i);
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
    expect(text('comments-looking-more')).toMatch(/Finding more posts/);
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

describe('round 3: rewrites, keys, tabs and reasons', () => {
  it('a rewrite chip puts the new version in the box, and a refusal keeps the words', async () => {
    api.state.comments.cards = several();
    await mount();
    const box = () => q('comment-text') as HTMLTextAreaElement;
    expect(all('comment-rewrites')).toHaveLength(4);
    await click(q('comment-rewrite-shorter'));
    expect(calls('/comments/act').at(-1)).toMatchObject({ act: 'redraft', style: 'shorter' });
    expect(box().value).toBe(
      'Which part of the recommendation pipeline will an intern own first, the data side or the serving side?',
    );
    await click(q('comment-rewrite-fresh'));
    expect(box().value).toMatch(/^A different take/);
    api.state.comments.refuseRedraft = 'That is a lot of rewrites for one hour.';
    await click(q('comment-rewrite-warmer'));
    expect(box().value).toMatch(/^A different take/);
    expect(document.body.textContent).toMatch(/a lot of rewrites/);
  });

  it('shows the comment length, amber when it is too short to be noticed', async () => {
    api.state.comments.cards = several();
    await mount();
    expect(text('comment-words')).toBe('18 words');
    await type(q('comment-text') as HTMLTextAreaElement, 'Nice one');
    expect(text('comment-words')).toBe('2 words');
    expect(q('comment-words')!.className).toMatch(/text-warn/);
  });

  it('J moves to the next post, S skips it, and Cmd+Enter in the box sends', async () => {
    api.state.comments.cards = several(4);
    await mount();
    const cards = () => all('comment-card');
    await press(document.body, 'j');
    expect(cards()[0]!.dataset.selected).toBe('true');
    await press(document.body, 'j');
    expect(cards()[1]!.dataset.selected).toBe('true');
    await press(document.body, 'k');
    expect(cards()[0]!.dataset.selected).toBe('true');
    const id = cards()[0]!.dataset.cardId;
    await press(document.body, 's');
    expect(calls('/comments/act').at(-1)).toMatchObject({ id, act: 'skip' });
    expect(cards()).toHaveLength(3);
    // the next post is the one the keys act on now
    expect(cards()[0]!.dataset.selected).toBe('true');
    const box = q('comment-text', cards()[0]!) as HTMLTextAreaElement;
    await act(async () => {
      box.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    await settle(20);
    expect(calls('/comments/act').at(-1)).toMatchObject({ act: 'post' });
    // a key typed in the box is a letter, not a shortcut
    await press(q('comment-text', cards()[1]!)!, 's');
    expect(cards()).toHaveLength(3);
  });

  it('the Filter menu narrows the feed to one kind of post, and to recent ones, and says what is on', async () => {
    const hour = 3_600_000;
    api.state.comments.cards = [
      commentCard({ ask: 'comment', postedAt: new Date(Date.now() - 2 * hour).toISOString() }),
      commentCard({ ask: 'dm', postedAt: new Date(Date.now() - 50 * hour).toISOString() }),
      commentCard({ ask: 'none', event: true, postedAt: new Date(Date.now() - 5 * hour).toISOString() }),
      commentCard({ ask: 'apply', postedAt: new Date(Date.now() - 30 * hour).toISOString() }),
    ];
    await mount();
    expect(all('comment-card')).toHaveLength(4);
    // one quiet button, no row of chips, until it is opened
    expect(q('comments-kind-comment')).toBeNull();
    expect(text('comments-filter')).toBe('Filter');
    await click(q('comments-filter'));
    expect(text('comments-kind-comment')).toBe('Asks for a comment1');
    // no post can refer: no chip for it
    expect(q('comments-kind-refer')).toBeNull();
    await click(q('comments-kind-comment'));
    expect(all('comment-card')).toHaveLength(1);
    expect(q('comment-ask')!.textContent).toBe('Asks for a comment');
    await click(q('comments-kind-event'));
    expect(all('comment-card')).toHaveLength(1);
    expect(q('comment-ask')!.textContent).toBe('Recruiting event');
    expect(text('comments-filter')).toBe('Events');
    await click(q('comments-kind-all'));
    await click(q('comments-time-day'));
    expect(all('comment-card')).toHaveLength(2);
    expect(text('comments-filter')).toBe('Past 24 hours');
    await click(q('comments-kind-dm'));
    expect(q('comments-filtered-empty')).toBeTruthy();
    await click(q('comments-filtered-empty')!.querySelector('button'));
    expect(all('comment-card')).toHaveLength(4);
  });

  it('Cmd+Enter sends the selected post from anywhere on the page, not only from inside its box', async () => {
    api.state.comments.cards = several(3);
    await mount();
    await press(document.body, 'j');
    const first = all('comment-card')[0]!;
    expect(first.dataset.selected).toBe('true');
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    await settle(20);
    expect(calls('/comments/act').at(-1)).toMatchObject({ id: first.dataset.cardId, act: 'post' });
  });

  it('Sent and Skipped are tabs with counts; a skipped post comes back to the feed', async () => {
    const gone = commentCard({ status: 'skipped', author: { name: 'Lee Park', company: 'Figma' } });
    const done = commentCard({
      status: 'posted',
      final: 'How do interns pick their first project?',
      postedAtOrbit: new Date().toISOString(),
    });
    api.state.comments.cards = [...several(4), gone, done];
    await mount();
    const tab = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) =>
        t.textContent?.startsWith(label),
      );
    expect(tab('Sent')!.textContent).toBe('Sent1');
    await click(tab('Sent'));
    expect(text('comments-posted')).toMatch(/How do interns pick their first project/);
    await click(tab('Skipped'));
    expect(text('comments-skipped')).toMatch(/Lee Park/);
    await click(q('comment-restore'));
    expect(q('comments-skipped-empty')).toBeTruthy();
    await click(tab('To send'));
    expect(all('comment-card')).toHaveLength(5);
    expect(tab('Skipped')!.textContent).toBe('Skipped0');
  });

  it('says why a post is here: hiring, fresh, few comments, and the focus it matched', async () => {
    api.state.comments.cards = [
      commentCard({
        kind: 'hiring',
        comments: 2,
        matched: 'product',
        postedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        author: { name: 'Ana Ruiz', company: 'Stripe' },
      }),
      ...several(3).map((c) => ({
        ...c,
        comments: 80,
        postedAt: new Date(Date.now() - 30 * 3_600_000).toISOString(),
      })),
    ];
    await mount();
    const first = all('comment-card')[0]!;
    expect([...first.querySelectorAll('[data-testid^="comment-why-"]')].map((c) => c.textContent)).toEqual([
      'Hiring',
      'Fresh',
      'Only 2 comments',
      'Matches product',
    ]);
    expect(q('comment-why-early', all('comment-card')[1]!)).toBeNull();
    expect(q('comment-why-fresh', all('comment-card')[1]!)).toBeNull();
  });

  it('a send moves Today and the tab counts at once', async () => {
    api.state.comments.cards = several(4);
    await mount();
    expect(text('comments-today')).toMatch(/0 of 30 sent today/);
    await click(q('comment-post'));
    expect(text('comments-today')).toMatch(/1 of 30 sent today/);
    expect(text('comments-tabs')).toMatch(/To send3/);
    expect(text('comments-tabs')).toMatch(/Sent1/);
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
    expect(slider.max).toBe('30');
    expect(document.querySelector(`label[for="${slider.id}"]`)).toBeTruthy();
    expect(text('comments-cap-value')).toBe('30');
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
