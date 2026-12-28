import type { ExtensionLookupResponse } from '@orbit/core/extension';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Result } from '../shared/bridge';
import {
  account,
  answerFor,
  createFakeBridge,
  directTo,
  type FakeBridge,
  grace,
  graceAnswer,
  graceProfile,
  marcus,
  marcusAnswer,
  marcusProfile,
  newAccount,
  throughFriend,
  throughMaya,
  throughTwo,
} from './fakeBridge';
import { SCENES } from './gallery/scenes';
import { DONE_SHOWN_MS, Panel } from './Panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// a test cut off by the clock on a busy machine leaves React's `act` waiting, and every test after it draws nothing
vi.setConfig({ testTimeout: 30_000 });

let host: HTMLDivElement;
let root: Root;
const copied = vi.fn(async (_: string) => undefined);
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  copied.mockClear();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const show = async (bridge: FakeBridge) => {
  await act(async () => root.render(<Panel bridge={bridge} />));
  await settle();
  return bridge;
};
const q = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const press = async (id: string) => {
  const el = q(id);
  if (!el) throw new Error(`no ${id} in: ${host.textContent}`);
  await act(async () => el.click());
  await settle();
};
const type = (text: string) =>
  act(async () => {
    const el = q<HTMLTextAreaElement>('friend-ask-note')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const words = () => q<HTMLTextAreaElement>('friend-ask-note')!.value;
const byText = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
const ops = (b: FakeBridge, op: string) => b.calls.filter((c) => c.op === op).map((c) => c.args);
const value = (v: ExtensionLookupResponse): Result<ExtensionLookupResponse> => ({ ok: true, value: v });
const onGrace = (opts: Parameters<typeof createFakeBridge>[0] = {}) =>
  show(createFakeBridge({ ...opts, state: { profile: graceProfile, ...opts.state } }));
const only = (...routes: ReturnType<typeof throughMaya>[]) => ({
  lookup: () => value(answerFor(grace, routes)),
});

describe('every state of the gallery', () => {
  it.each(Object.keys(SCENES))('%s draws, in plain words', async (name) => {
    const scene = SCENES[name]!;
    await show(scene.bridge());
    for (const id of scene.press ?? []) await press(id);
    expect(host.textContent!.length).toBeGreaterThan(0);
    expect(host.textContent).not.toMatch(/[—–!]|undefined|NaN/);
    // every control has a name
    for (const b of host.querySelectorAll('button, a'))
      expect(b.getAttribute('aria-label') || b.textContent, b.outerHTML).toBeTruthy();
  });
});

describe('signing in and the first import', () => {
  it('says nothing until the background has read its storage', async () => {
    await show(createFakeBridge({ state: { ready: false, signedIn: false } }));
    expect(host.textContent).toBe('');
  });

  it('signed out: one line and Sign in, and nothing is looked up', async () => {
    const b = await onGrace({ state: { signedIn: false, account: undefined } });
    expect(host.textContent).toBe('See who can introduce youSign in');
    await press('sign-in');
    expect(b.calls.map((c) => c.op)).toEqual(['signIn']);
  });

  it('says what the import does, that it is slow and that LinkedIn does not allow it, before the first run', async () => {
    const b = await show(createFakeBridge({ state: { account: newAccount } }));
    const intro = q('import-intro')!.textContent!;
    expect(intro).toContain('your own connections list');
    expect(intro).toContain('Keep a LinkedIn tab open');
    expect(intro).toContain('Friends you add on Orbit can see who you know');
    expect(intro).toContain("LinkedIn's rules do not allow tools like this");
    expect(ops(b, 'startImport')).toHaveLength(0);
    await press('import-start');
    expect(ops(b, 'startImport')).toHaveLength(1);
  });

  it('a network from elsewhere is told the same before this extension reads LinkedIn; later runs start at once', async () => {
    const from = (f: 'linkedin' | 'extension') =>
      account({ network: { connections: 900, from: f, waiting: 0 } });
    const b = await onGrace({ state: { account: from('linkedin') } });
    await press('account-menu');
    await press('menu-update');
    expect(ops(b, 'startImport')).toHaveLength(0);
    await press('import-later');
    expect(q('routes')).toBeTruthy();
    await act(async () => b.change({ account: from('extension') }));
    await press('account-menu');
    await press('menu-update');
    expect(ops(b, 'startImport')).toHaveLength(1);
  });

  it('keeps the routes usable while it runs, as one line with Stop; paused says why and goes on', async () => {
    const b = await onGrace({ state: { import: { phase: 'running', read: 1240, total: 6400 } } });
    expect(q('routes')).toBeTruthy();
    expect(q('import-line')!.textContent).toContain('1,240 of 6,400');
    const bar = host.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-valuetext')).toBe('1,240 of 6,400');
    await act(async () => byText('Stop').click());
    expect(ops(b, 'stopImport')).toHaveLength(1);
    await act(async () =>
      b.change({ import: { phase: 'paused', read: 1240, total: 6400, why: 'other_linkedin' } }),
    );
    expect(q('import-line')!.textContent).toContain('another LinkedIn account');
    await act(async () => byText('Continue').click());
    expect(ops(b, 'startImport')).toHaveLength(1);
  });

  it('says when it is done, for a moment, and reads the routes again with the new people', async () => {
    const b = await onGrace({ state: { import: { phase: 'running', read: 1240, total: 1300 } } });
    vi.useFakeTimers();
    await act(async () =>
      b.change({
        import: { phase: 'done', read: 1300, at: new Date().toISOString() },
        account: account({ network: { connections: 1300, from: 'extension', waiting: 0 } }),
      }),
    );
    expect(q('import-line')!.textContent).toBe('1,300 connections read');
    expect(ops(b, 'lookup').at(-1)![1]).toMatchObject({ fresh: true });
    await act(async () => vi.advanceTimersByTime(DONE_SHOWN_MS + 1));
    expect(q('import-line')).toBeNull();
  });
});

describe('the ways to someone', () => {
  it('opens the best one, the others a line each; a press on another opens it', async () => {
    await onGrace();
    const cards = () => [...host.querySelectorAll('[data-testid="reach-path"]')] as HTMLElement[];
    expect(cards().map((c) => c.dataset.selected)).toEqual(['true', undefined, undefined]);
    expect(host.querySelector('h1')!.textContent).toBe('Grace Lin');
    expect(q('who')!.textContent).toContain('Product Designer at Figma');
    expect(cards()[0]!.textContent).toContain('Your friend on Orbit');
    expect(cards()[0]!.querySelector('[data-testid="friend-ring"]')).toBeTruthy();
    const ring = cards()[1]!.querySelector<HTMLElement>('[data-route-pick]')!;
    expect(ring.getAttribute('aria-label')).toMatch(/Open it$/);
    await act(async () => ring.click());
    expect(cards().map((c) => c.dataset.selected)).toEqual([undefined, 'true', undefined]);
    expect(q('route-action')!.textContent).toBe('Ask Maya for an intro');
  });

  it('someone they know: their own tie first with Message, then the other ways in', async () => {
    const b = await show(createFakeBridge({ state: { profile: marcusProfile } }));
    expect(q('reach-other-ways')!.textContent).toBe('Other ways in');
    expect(q('route-action')!.textContent).toBe('Message Marcus');
    await press('route-action');
    expect(ops(b, 'openMessage')[0]![0]).toMatchObject({ memberId: marcusProfile.memberId });
  });

  it('a name opens their page in Orbit, and LinkedIn for someone with no page there', async () => {
    const b = await onGrace();
    const names = [...host.querySelectorAll<HTMLElement>('[data-testid="reach-timeline"] [data-name]')];
    await act(async () => names[0]!.click());
    expect(ops(b, 'openOrbit')).toEqual([['/people/p_daniel']]);
    // the person on screen is not a link to the page already open
    expect(names[1]!.tagName).toBe('SPAN');
  });

  it('nobody yet: offers a friend to invite, or the import when there is no network', async () => {
    const b = await onGrace({ ...only(), state: { account: account({ friends: 0 }) } });
    expect(q('no-routes')!.textContent).toContain('Nobody you know is connected to Grace yet');
    await press('invite');
    expect(ops(b, 'openOrbit')).toEqual([['/friends']]);
    await act(async () => b.change({ account: newAccount }));
    expect(q('import-intro')).toBeTruthy();
  });

  it('a lookup that fails says why and tries again, asking afresh', async () => {
    let fail = true;
    const b = await onGrace({
      lookup: () => (fail ? { ok: false, error: 'offline' } : value(graceAnswer)),
    });
    expect(q('look-failed')!.textContent).toContain('You are offline');
    fail = false;
    await press('look-again');
    expect(q('routes')).toBeTruthy();
    expect(ops(b, 'lookup').at(-1)![1]).toMatchObject({ fresh: true });
  });
});

describe('asking', () => {
  it('a friend: the whole message is there to change, goes once, and the card says when', async () => {
    const b = await onGrace();
    await press('route-action');
    expect(words()).toContain('Grace Lin');
    expect(document.activeElement).toBe(q('friend-ask-note'));
    expect(host.textContent).toContain('Goes to Daniel on LinkedIn and in Orbit.');
    await type(`${'x'.repeat(700)}`);
    expect(words()).toHaveLength(600);
    await type('  Could you introduce me to Grace?  ');
    await press('friend-ask-send');
    expect(ops(b, 'ask')).toEqual([
      [
        {
          kind: 'friend',
          friendUserId: 'u_daniel',
          targetPersonId: 'd_p_grace',
          note: 'Could you introduce me to Grace?',
          linkedin: true,
        },
      ],
    ]);
    expect(q('route-asked')!.textContent).toBe('Sent on LinkedIn just now. Waiting on Daniel.');
    expect(document.activeElement).toBe(q('route-asked'));
    expect(q('route-action')).toBeNull();
  });

  it('an ask that stays in Orbit says why, before and after', async () => {
    await onGrace({
      ...only(throughFriend(grace, false)),
      ask: () => ({
        ok: true,
        value: { at: new Date().toISOString(), sent: false, why: 'not_a_connection' },
      }),
    });
    await press('route-action');
    expect(host.textContent).toContain('in Orbit only: you and Daniel are not connected on LinkedIn.');
    await press('friend-ask-send');
    expect(q('route-asked')!.textContent).toContain('In Orbit only: you and Daniel are not connected');
  });

  it('someone not on Orbit: copied, recorded, and LinkedIn opened with the words', async () => {
    const b = await onGrace(only(throughMaya(grace)));
    await press('route-action');
    const note = words();
    expect(q('friend-ask-send')!.textContent).toBe('Open in LinkedIn');
    await press('friend-ask-send');
    expect(copied).toHaveBeenCalledWith(note);
    expect(b.calls.slice(-2).map((c) => c.op)).toEqual(['ask', 'openMessage']);
    expect(ops(b, 'ask')[0]![0]).toMatchObject({
      kind: 'person',
      introducerPersonId: 'p_maya',
      profile: graceProfile,
      note,
      route: { score: 0.41 },
    });
    expect(ops(b, 'openMessage')[0]).toEqual([{ linkedinUrl: throughMayaUrl }, note]);
    expect(q('route-asked')!.textContent).toBe('Opened in LinkedIn just now.');
    // opening the chat again records nothing
    await press('route-open-chat');
    expect(ops(b, 'ask')).toHaveLength(1);
  });

  it('through two people, the first is asked for the second, whom they know', async () => {
    await onGrace(only(throughTwo(grace)));
    await press('route-action');
    expect(words()).toMatch(/^Hey Kenji, could you introduce me to Priya Shah\?/);
  });

  it('a chat that does not open says so, with the message copied', async () => {
    await onGrace({ ...only(throughMaya(grace)), openMessage: () => Promise.reject(new Error('no')) });
    await press('route-action');
    await press('friend-ask-send');
    expect(q('route-problem')!.textContent).toContain('Your message is copied');
  });

  it.each([
    ['offline', 'You are offline'],
    ['rate_limited', 'a lot of asks'],
    ['signed_out', 'signed out'],
    ['no_answer', 'Orbit did not answer. Try again.'],
    ['day_limit', 'Try again tomorrow'],
    ['failed', 'did not go'],
  ] as const)('%s is said in place and the words stay', async (error, said) => {
    await onGrace({ ask: () => ({ ok: false, error }) });
    await press('route-action');
    await type('My own words');
    await press('friend-ask-send');
    expect(q('friend-ask-problem')!.textContent).toContain(said);
    expect(q('friend-ask-problem')!.getAttribute('role')).toBe('alert');
    expect(words()).toBe('My own words');
  });

  it('asked from somewhere else: the routes are read again and the card says when', async () => {
    let asked = false;
    const friend = throughFriend(grace);
    await onGrace({
      lookup: () =>
        value(
          answerFor(grace, [
            asked
              ? {
                  ...friend,
                  ask: { ...friend.ask, asked: { at: new Date().toISOString(), sent: true } } as never,
                }
              : friend,
          ]),
        ),
      ask: () => {
        asked = true;
        return { ok: false, error: 'already_asked' };
      },
    });
    await press('route-action');
    await press('friend-ask-send');
    expect(q('route-asked')!.textContent).toContain('Waiting on Daniel');
    expect(q('friend-ask-send')).toBeNull();
  });

  it('one press is one ask, and Escape puts the message away with its words', async () => {
    let done: (r: Result<{ at: string }>) => void = () => {};
    const b = await onGrace({ ask: () => new Promise((r) => (done = r as never)) });
    await press('route-action');
    await type('Mine');
    await act(async () =>
      q('friend-ask-note')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(document.activeElement).toBe(q('route-action'));
    await press('route-action');
    expect(words()).toBe('Mine');
    await press('friend-ask-send');
    await press('friend-ask-send');
    expect(ops(b, 'ask')).toHaveLength(1);
    await act(async () => done({ ok: true, value: { at: new Date().toISOString() } }));
    expect(q('route-asked')).toBeTruthy();
  });
});

const throughMayaUrl = 'https://www.linkedin.com/in/maya-chen/';

describe('moving between profiles', () => {
  /** lookups answered by hand, in any order */
  const held = () => {
    const waiting: { slug: string; answer: (v: ExtensionLookupResponse) => Promise<void> }[] = [];
    return {
      waiting,
      lookup: (p: { slug: string }) =>
        new Promise<Result<ExtensionLookupResponse>>((r) =>
          waiting.push({ slug: p.slug, answer: (v) => act(async () => r(value(v))) }),
        ),
    };
  };

  it("never shows the last person's routes under the next one, whichever answer comes first", async () => {
    const h = held();
    const b = await onGrace({ lookup: h.lookup });
    expect(q('routes-loading')).toBeTruthy();
    await act(async () => b.change({ profile: marcusProfile }));
    expect(host.querySelector('h1')!.textContent).toBe('Marcus Bell');
    await h.waiting[0]!.answer(graceAnswer);
    expect(q('routes')).toBeNull();
    expect(q('routes-loading')).toBeTruthy();
    await h.waiting[1]!.answer(marcusAnswer);
    expect(q('route-action')!.textContent).toBe('Message Marcus');
    // and back: the answer that came late is there at once
    await act(async () => b.change({ profile: graceProfile }));
    expect(q('route-action')!.textContent).toBe('Ask Daniel for an intro');
  });

  it('an older answer about the same person never replaces a newer one', async () => {
    const h = held();
    const b = await onGrace({ lookup: h.lookup });
    await act(async () => b.change({ profile: { ...graceProfile, mutuals: [{ name: 'Maya Chen' }] } }));
    expect(h.waiting).toHaveLength(2);
    await h.waiting[1]!.answer(answerFor(grace, [throughMaya(grace)]));
    await h.waiting[0]!.answer(answerFor(grace, []));
    expect(q('route-action')!.textContent).toBe('Ask Maya for an intro');
  });

  it('keeps a half-written message with its person, and an ask still on its way too', async () => {
    let done: (r: Result<{ at: string; sent: boolean }>) => void = () => {};
    const b = await onGrace({ ask: () => new Promise((r) => (done = r as never)) });
    await press('route-action');
    await type('Half a mess');
    await act(async () => b.change({ profile: marcusProfile }));
    await settle();
    expect(q('friend-ask-note')).toBeNull();
    await act(async () => b.change({ profile: graceProfile }));
    await settle();
    expect(words()).toBe('Half a mess');
    // shown again, not opened: the caret stays where it was
    expect(document.activeElement).not.toBe(q('friend-ask-note'));
    await press('friend-ask-send');
    await act(async () => b.change({ profile: marcusProfile }));
    await act(async () => done({ ok: true, value: { at: new Date().toISOString(), sent: true } }));
    expect(q('route-asked')).toBeNull();
    await act(async () => b.change({ profile: graceProfile }));
    expect(q('route-asked')!.textContent).toContain('Sent on LinkedIn');
  });

  it('another student never sees the last one’s words or routes', async () => {
    const h = held();
    const b = await onGrace({ lookup: h.lookup });
    await h.waiting.at(-1)!.answer(graceAnswer);
    await press('route-action');
    await type('Private');
    await act(async () => b.change({ signedIn: false, userId: undefined, account: undefined }));
    expect(q('signed-out')).toBeTruthy();
    await act(async () =>
      b.change({
        signedIn: true,
        userId: 'u_other',
        account: account({ user: { id: 'u_other', name: 'Sam', firstName: 'Sam' } }),
      }),
    );
    expect(q('routes-loading')).toBeTruthy();
    await h.waiting.at(-1)!.answer(graceAnswer);
    expect(q('friend-ask-note')).toBeNull();
    await press('route-action');
    expect(words()).not.toBe('Private');
  });
});

describe('the quick answer, then the whole one', () => {
  /** the quick answer at once, LinkedIn's by hand */
  const inTwo = (...quick: ReturnType<typeof throughMaya>[]) => {
    const deep: { slug: string; land: (r: Result<ExtensionLookupResponse>) => Promise<void> }[] = [];
    return {
      deep,
      lookup: (p: { slug: string }, how: { deep?: boolean }) =>
        how.deep
          ? new Promise<Result<ExtensionLookupResponse>>((r) =>
              deep.push({ slug: p.slug, land: (v) => act(async () => r(v)) }),
            )
          : value(p.slug === marcusProfile.slug ? marcusAnswer : { ...answerFor(grace, quick), more: true }),
    };
  };
  const cards = () =>
    [...host.querySelectorAll<HTMLElement>('[data-testid="reach-path"]')].map((c) =>
      /Kenji/.test(c.textContent!) ? 'kenji' : /Maya/.test(c.textContent!) ? 'maya' : 'daniel',
    );
  const open = () =>
    host.querySelector<HTMLElement>('[data-testid="reach-path"][data-selected="true"]')!.textContent!;
  const all = [throughFriend(grace), throughMaya(grace), throughTwo(grace)];

  it('shows the quick routes at once, says it is looking, and puts new ones under them', async () => {
    const h = inTwo(throughMaya(grace));
    const b = await onGrace({ lookup: h.lookup });
    expect(cards()).toEqual(['maya']);
    expect(q('routes-looking')!.textContent).toBe('Looking for more ways in');
    expect(ops(b, 'lookup').map((c) => !!(c[1] as { deep?: boolean }).deep)).toEqual([false, true]);
    const card = host.querySelector('[data-testid="reach-path"]');
    await h.deep[0]!.land(value(answerFor(grace, [throughMaya(grace), throughTwo(grace)])));
    expect(cards()).toEqual(['maya', 'kenji']);
    expect(host.querySelector('[data-testid="reach-path"]')).toBe(card);
    // the order is the best one already: nothing to offer
    expect(q('routes-looking')).toBeNull();
    expect(q('reach-order-changed')).toBeNull();
  });

  it('a better route never moves the open one: the new order waits until it is asked for', async () => {
    const h = inTwo(throughMaya(grace));
    await onGrace({ lookup: h.lookup });
    await h.deep[0]!.land(value(answerFor(grace, all)));
    expect(cards()).toEqual(['maya', 'daniel', 'kenji']);
    expect(open()).toContain('Maya');
    await press('reach-order-changed');
    expect(cards()).toEqual(['daniel', 'maya', 'kenji']);
    expect(open()).toContain('Daniel');
    expect(q('reach-order-changed')).toBeNull();
    expect(document.activeElement).toBe(q('routes'));
  });

  it('a message being written keeps its box, its words and the caret, through the answer and the new order', async () => {
    const h = inTwo(throughMaya(grace));
    await onGrace({ lookup: h.lookup });
    await press('route-action');
    await type('Half a mess');
    const box = q('friend-ask-note');
    // LinkedIn's answer no longer has the route at all
    await h.deep[0]!.land(value(answerFor(grace, [throughFriend(grace)])));
    expect(q('friend-ask-note')).toBe(box);
    expect(words()).toBe('Half a mess');
    expect(document.activeElement).toBe(box);
    expect(cards()).toEqual(['maya', 'daniel']);
    expect(q('reach-order-changed')).toBeNull();
  });

  it('asked for while writing, the new order keeps the message open', async () => {
    const h = inTwo(throughMaya(grace));
    await onGrace({ lookup: h.lookup });
    await press('route-action');
    await type('Half a mess');
    await h.deep[0]!.land(value(answerFor(grace, all)));
    await press('reach-order-changed');
    expect(cards()).toEqual(['daniel', 'maya', 'kenji']);
    expect(open()).toContain('Maya');
    expect(words()).toBe('Half a mess');
  });

  it('words nobody has changed yet stay as they were read', async () => {
    const h = inTwo(throughMaya(grace));
    await onGrace({ lookup: h.lookup });
    await press('route-action');
    const read = words();
    await h.deep[0]!.land(
      value({
        ...answerFor(grace, [throughMaya(grace)]),
        target: { ...grace, company: 'Linear', displayName: 'Grace L.' },
      }),
    );
    expect(words()).toBe(read);
  });

  it('no quick routes: loading, never "nobody yet", until the whole answer is in', async () => {
    const h = inTwo();
    await onGrace({ lookup: h.lookup });
    expect(q('routes-loading')).toBeTruthy();
    expect(q('no-routes')).toBeNull();
    await h.deep[0]!.land(value(answerFor(grace, all)));
    expect(cards()).toEqual(['daniel', 'maya', 'kenji']);
    expect(q('reach-order-changed')).toBeNull();
  });

  it('a whole answer that fails says nothing', async () => {
    const h = inTwo(throughMaya(grace));
    await onGrace({ lookup: h.lookup });
    await h.deep[0]!.land({ ok: false, error: 'rate_limited' });
    expect(cards()).toEqual(['maya']);
    expect(q('routes-looking')).toBeNull();
    expect(q('look-failed')).toBeNull();
  });

  it('with no routes either way, a failed whole answer ends in "nobody yet"', async () => {
    const h = inTwo();
    await onGrace({ lookup: h.lookup });
    await h.deep[0]!.land({ ok: false, error: 'offline' });
    expect(q('no-routes')).toBeTruthy();
  });

  it("the last person's whole answer never shows under the next one", async () => {
    const h = inTwo(throughMaya(grace));
    const b = await onGrace({ lookup: h.lookup });
    await act(async () => b.change({ profile: marcusProfile }));
    expect(q('routes-looking')).toBeNull();
    const before = host.textContent;
    await h.deep[0]!.land(value(answerFor(grace, all)));
    expect(host.textContent).toBe(before);
    expect(h.deep).toHaveLength(1);
  });

  it('an answer to an older question about the same person is dropped', async () => {
    const h = inTwo(throughMaya(grace));
    const b = await onGrace({ lookup: h.lookup });
    await act(async () => b.change({ profile: { ...graceProfile, mutuals: [{ name: 'Maya Chen' }] } }));
    expect(h.deep).toHaveLength(2);
    await h.deep[1]!.land(value(answerFor(grace, [throughMaya(grace), throughTwo(grace)])));
    await h.deep[0]!.land(value(answerFor(grace, all)));
    expect(cards()).toEqual(['maya', 'kenji']);
  });

  it('left before the quick answer: LinkedIn is asked only once they are back, and "nobody yet" is not said', async () => {
    const quick: ((r: Result<ExtensionLookupResponse>) => void)[] = [];
    const b = await onGrace({
      lookup: (p, how) =>
        p.slug === marcusProfile.slug ? value(marcusAnswer) : new Promise((r) => !how.deep && quick.push(r)),
    });
    const deeps = () => ops(b, 'lookup').filter((c) => (c[1] as { deep?: boolean }).deep).length;
    await act(async () => b.change({ profile: marcusProfile }));
    await act(async () => quick[0]!(value({ ...answerFor(grace, []), more: true })));
    expect(deeps()).toBe(0);
    await act(async () => b.change({ profile: graceProfile }));
    expect(q('routes-loading')).toBeTruthy();
    await act(async () => quick[1]!(value({ ...answerFor(grace, []), more: true })));
    expect(deeps()).toBe(1);
  });

  it('"Other ways in" stands over the first way through others, wherever it lands', async () => {
    const maya = throughMaya(marcus);
    const quick = answerFor(marcus, [directTo(marcus), { ...maya, other: 'first' }]);
    await show(
      createFakeBridge({
        state: { profile: marcusProfile },
        lookup: (_, how) => value(how.deep ? marcusAnswer : { ...quick, more: true }),
      }),
    );
    expect(host.querySelectorAll('[data-testid="reach-other-ways"]')).toHaveLength(1);
    expect(q('reach-other-ways')!.nextElementSibling!.textContent).toContain('Maya');
    await press('reach-order-changed');
    expect(host.querySelectorAll('[data-testid="reach-other-ways"]')).toHaveLength(1);
    expect(q('reach-other-ways')!.nextElementSibling!.textContent).toContain('Daniel');
  });
});

it('says that Orbit has taken all it can today', async () => {
  await onGrace({ state: { import: { phase: 'paused', read: 5000, total: 6400, why: 'orbit_limit' } } });
  expect(q('import-line')!.textContent).toBe('Orbit has taken all it can today. Continue tomorrow.Continue');
});

describe('what went wrong, told as it is', () => {
  it.each([
    [
      'day_limit',
      'Ask again tomorrow, or add them as a friend.',
      'Ask again tomorrow, or add them as a friend.',
    ],
    ['rate_limited', 'at most 5 asks a day per friend', 'At most 5 asks a day per friend.'],
  ] as const)("an ask's %s is said in the server's own words", async (error, message, said) => {
    await onGrace({ ask: () => ({ ok: false, error, message }) });
    await press('route-action');
    await press('friend-ask-send');
    expect(q('friend-ask-problem')!.textContent).toBe(said);
  });

  it.each([
    ['day_limit', 'tomorrow', false],
    ['rate_limited', 'a few minutes', true],
    ['no_answer', 'Orbit did not answer', true],
    ['offline', 'You are offline', true],
  ] as const)('a lookup: %s', async (error, said, retry) => {
    await onGrace({ lookup: () => ({ ok: false, error }) });
    expect(q('look-failed')!.textContent).toContain(said);
    expect(!!q('look-again')).toBe(retry);
    if (error !== 'offline') expect(host.textContent).not.toContain('offline');
  });

  it('an ask Orbit never answered, sent again, turns out to be there: good news, not a failure', async () => {
    let n = 0;
    await onGrace({ ask: () => ({ ok: false, error: n++ ? 'already_asked' : 'no_answer' }) });
    await press('route-action');
    await press('friend-ask-send');
    expect(q('friend-ask-problem')!.textContent).toBe('Orbit did not answer. Try again.');
    await press('friend-ask-send');
    expect(q('route-asked')!.textContent).toBe('Daniel already has your ask.');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(q('friend-ask-send')).toBeNull();
  });

  it('the import: Orbit did not answer', async () => {
    await onGrace({ state: { import: { phase: 'paused', read: 40, why: 'orbit_down' } } });
    expect(q('import-line')!.textContent).toContain('Orbit did not answer.');
    expect(q('import-line')!.textContent).not.toContain('offline');
  });
});

describe('who is who', () => {
  const other = { ...grace, displayName: 'Omar Haddad', firstName: 'Omar' };
  /** the page has moved on to Omar while its address still reads as Grace's */
  const swapped = { ...graceProfile, memberId: 'ACoAA_omar', name: 'Omar Haddad' };

  it.each([
    ['the same id in Orbit', other, swapped],
    ['another id and no member id', { ...other, id: 'p_omar' }, { ...swapped, memberId: undefined }],
  ])(
    "another person at the same address never gets the last one's cards or words (%s)",
    async (_, target, next) => {
      let now = value(graceAnswer);
      const b = await onGrace({ lookup: () => now });
      await press('route-action');
      await type('About Grace');
      now = value(answerFor(target, [throughFriend(target)]));
      await act(async () => b.change({ profile: next }));
      await settle();
      expect(host.querySelector('h1')!.textContent).toBe('Omar Haddad');
      expect(host.querySelectorAll('[data-testid="reach-path"]')).toHaveLength(1);
      expect(host.textContent).not.toContain('Grace');
      expect(q('friend-ask-note')).toBeNull();
      await press('route-action');
      expect(words()).not.toContain('Grace');
      // and Grace's are still hers
      now = value(graceAnswer);
      await act(async () => b.change({ profile: graceProfile }));
      await settle();
      if (next.memberId) expect(words()).toBe('About Grace');
    },
  );

  it('the same person under a new id keeps the message being written', async () => {
    let now = value(graceAnswer);
    const b = await onGrace({ lookup: () => now });
    await press('route-action');
    await type('Half a mess');
    const box = q('friend-ask-note');
    const known = { ...grace, id: 'p_known' };
    now = value(answerFor(known, [throughFriend(known)]));
    await act(async () => b.change({ profile: { ...graceProfile, mutuals: [{ name: 'Maya Chen' }] } }));
    await settle();
    expect(q('friend-ask-note')).toBe(box);
    expect(words()).toBe('Half a mess');
  });

  it('words typed before the account has loaded are still there after it', async () => {
    const b = await onGrace({ state: { account: undefined } });
    await press('route-action');
    await type('Early words');
    await act(async () => b.change({ account: account() }));
    await settle();
    expect(words()).toBe('Early words');
  });
});
