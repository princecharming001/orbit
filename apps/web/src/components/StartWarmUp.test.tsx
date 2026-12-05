import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { pullNow, refreshSyncStatus } from '../engine/serverSync';
import { updateLimits } from '../engine/settings';
import { GO_RETRY } from '../engine/warmupAuto';
import { SessionProvider } from '../state/session';
import { closeWarmUpPlan } from '../state/warmUpPlan';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { advanceWarmup, type FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { StartWarmUpButton } from './StartWarmUp';
import { STOP_WARMUP_GRACE_MS, WarmUpCard } from './WarmUpCard';
import { WarmUpPlanSheet } from './WarmUpPlanView';
import { WarmUpWatch } from './WarmUpWatch';

// Orbit running warm-up steps itself is switched off in the live version (AUTO_WARMUP_ENABLED in core,
// docs/pacing.md); these tests keep it working, with the switch on, for when it comes back
vi.mock('@orbit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core')>()),
  AUTO_WARMUP_ENABLED: true,
}));

/**
 * A warm-up starts in one click: the button works in place, no dialog opens, the toast says what happens today with
 * See plan, and the person's page shows Orbit running it. The comment Orbit drafted waits for the student's OK there:
 * the words that reach the server are exactly the ones approved (the draft, or their edit), Skip posts none, and no
 * click before that sends any words. Every refusal is one plain sentence with its next step. Then the progress on the
 * person's page, Stop and the done state. A browser signed in to the fake orbit-api with LinkedIn connected.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-11-16T15:00:00.000Z';
const P = '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';
const DRAFTED = 'Did the week one rule hold once the team passed twenty people?';
const BANNED = /[–—!]/;

let api: FakeOrbitApi;
let user: User;
let unmount: (() => void) | undefined;

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
  await settle();
};
const type = async (el: HTMLTextAreaElement, v: string) => {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const toasts = () => q('toasts')?.textContent ?? '';
const toastButton = (label: string) =>
  [...(q('toasts')?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label) ?? null;
const calls = (route: string) => api.calls.filter((c) => c.route === route);

/** The person's warm-up card, as their page shows it. */
function PersonCard() {
  const data = useLiveQuery(async () => {
    const [u, p, c] = await Promise.all([
      db.users.get(user.id),
      db.people.get(P),
      db.chats.where('personId').equals(P).first(),
    ]);
    return { u, p, c };
  }, []);
  if (!data?.u || !data.p || !data.c?.warmUp) return null;
  return <WarmUpCard user={data.u} person={data.p} chat={data.c} />;
}

async function mount() {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <WarmUpWatch />
            <WarmUpPlanSheet />
            <StartWarmUpButton personId={P} data-testid="start" />
            <PersonCard />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

beforeEach(async () => {
  GO_RETRY.ms = 0;
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: 'America/New_York' });
  user = (await db.users.get(signedIn.user.id))!;
  api.state.linkedin.status = 'active';
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  await refreshSyncStatus();
  await db.people.put({
    id: P,
    userId: user.id,
    displayName: 'Priya Rao',
    firstName: 'Priya',
    lastName: 'Rao',
    nameNormalized: 'priya rao',
    emails: [],
    linkedinSlug: 'priya-rao',
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  } as Person);
});
afterEach(async () => {
  GO_RETRY.ms = 800;
  await act(async () => closeWarmUpPlan());
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  await leaveFakeApi();
});

/** One click on Start warm-up, until Orbit's run shows on the person's page. */
async function started() {
  await mount();
  await click(q('start'));
  await until(() => !!q('warmup-running'), 'the progress card');
  return api.state.warmups.runs[0]!;
}

describe('one click', () => {
  it('works in place, opens no dialog, starts the warm-up and says what happens today', async () => {
    await mount();
    const button = q('start') as HTMLButtonElement;
    expect(button.textContent).toBe('Start warm-up');
    await act(async () => button.click());
    // working, in place, and a second click does nothing more
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(calls('/warmups/go')).toHaveLength(1);
    expect(calls('/warmups/preview')).toEqual([]);
    expect(calls('/warmups/go')[0]!.body).toMatchObject({ personId: P, source: 'manual' });
    expect(toasts()).toMatch(/^Warm-up started\. Orbit views Priya's profile (today|tomorrow|on \w+)\./);
    expect(toasts()).not.toMatch(BANNED);
    // no words were approved by the click
    expect(api.state.warmups.started[0]!.comment).toBeUndefined();
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toMatchObject({ status: 'running', comment: null, commentDraft: DRAFTED });
    // See plan opens the plan
    await click(toastButton('See plan'));
    await until(() => !!q('warmup-plan-view'), 'the plan');
    expect(q('warmup-plan-status')?.textContent).toBe('Orbit is running it');
  });

  it('pressed again for someone Orbit is already warming up: the plan opens, and nothing new starts', async () => {
    await started();
    await click(q('start'));
    await until(() => !!q('warmup-plan-view'), 'the plan');
    expect(calls('/warmups/go')).toHaveLength(1);
    expect(api.state.warmups.runs).toHaveLength(1);
  });
});

describe('the comment waits for the OK', () => {
  it('Post this comment sends the drafted words as they are', async () => {
    const run = await started();
    expect(q('warmup-comment-draft')?.textContent).toBe(DRAFTED);
    expect(q('warmup-comment-ok')?.textContent).toMatch(/only if you OK it/);
    expect(calls('/warmups/comment')).toEqual([]);
    await click(q('warmup-comment-post'));
    await until(() => !!q('warmup-approved-comment'), 'the approved words');
    expect(api.state.warmups.approved).toEqual([{ warmupId: run.id, comment: DRAFTED }]);
    expect(q('warmup-approved-comment')?.textContent).toContain(DRAFTED);
    expect(q('warmup-comment-ok')).toBeNull();
  });

  it('Edit, then Post this comment, sends exactly the edited words', async () => {
    const run = await started();
    await click(q('warmup-comment-edit'));
    const edited =
      'Day two in prod, wow.  Did that hold at 20+ people?\nAsking as a student, très curious 🙂 ';
    await type(q('warmup-comment-text') as HTMLTextAreaElement, edited);
    await click(q('warmup-comment-post'));
    await until(() => !!q('warmup-approved-comment'), 'the approved words');
    expect(calls('/warmups/comment')[0]!.body.comment).toBe(edited);
    expect(api.state.warmups.approved).toEqual([{ warmupId: run.id, comment: edited }]);
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.warmUp?.auto?.comment).toBe(edited);
  });

  it('does not take an empty or overlong comment, and says why in place', async () => {
    await started();
    await click(q('warmup-comment-edit'));
    await type(q('warmup-comment-text') as HTMLTextAreaElement, '   ');
    await click(q('warmup-comment-post'));
    expect(q('warmup-comment-problem')?.textContent).toBe('Write the comment, or leave it out.');
    await type(q('warmup-comment-text') as HTMLTextAreaElement, 'x'.repeat(601));
    expect(q('warmup-comment-left')?.textContent).toBe('-1');
    await click(q('warmup-comment-post'));
    expect(q('warmup-comment-problem')?.textContent).toBe('Keep the comment under 600 characters.');
    expect(calls('/warmups/comment')).toEqual([]);
  });

  it('Skip posts no comment', async () => {
    const run = await started();
    await click(q('warmup-comment-skip'));
    await until(() => !q('warmup-comment-ok'), 'the comment to close');
    expect(api.state.warmups.approved).toEqual([{ warmupId: run.id, comment: null }]);
    expect(q('warmup-card')?.textContent).toContain('No comment, as you chose.');
  });

  it('a comment that comes due with no OK is skipped, and nothing is posted', async () => {
    const run = await started();
    advanceWarmup(api, run.id, { steps: 3, at: '2026-11-19T14:00:00.000Z' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => !!q('warmup-warmed'), 'Warmed up');
    expect(api.state.warmups.runs[0]!.steps.find((s) => s.kind === 'comment_post')).toMatchObject({
      status: 'skipped',
      note: 'not_approved',
    });
    expect(q('warmup-step-comment_post')?.textContent).toContain(
      'No comment was posted: it waited for your OK.',
    );
  });
});

describe('a refusal is one plain sentence with its next step', () => {
  it('LinkedIn needs a sign-in: Connect LinkedIn, with Connect; nothing starts', async () => {
    api.state.warmups.refuse = 'sign_in';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Connect LinkedIn'), 'the toast');
    expect(toasts()).toContain('Connect LinkedIn to let Orbit run warm-ups.');
    expect(toastButton('Connect')).not.toBeNull();
    expect(await db.chats.count()).toBe(0);
  });

  it('a busy LinkedIn is tried once more, quietly, and then it starts', async () => {
    api.state.warmups.refuseOnce = 'busy';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(calls('/warmups/go')).toHaveLength(2);
  });

  it('a server failure twice: Could not start it, with Retry, and never its own words; Retry starts it', async () => {
    api.state.warmups.failOnce = 503;
    api.state.warmups.refuseOnce = 'busy';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Could not start it.'), 'the toast');
    expect(toasts()).toContain('Could not start it. Try again.');
    expect(toasts()).not.toMatch(/upstream|warmup\.go|_/);
    expect(calls('/warmups/go')).toHaveLength(2);
    await click(toastButton('Retry'));
    await until(() => toasts().includes('Warm-up started.'), 'the warm-up');
    expect(api.state.warmups.runs).toHaveLength(1);
  });

  it('warm-ups switched off on the server: the hand-run warm-up starts at once, with Turn on', async () => {
    api.state.warmups.refuse = 'off';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(toasts()).toContain('Automated warm-ups are off');
    expect(toastButton('Turn on')).not.toBeNull();
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toBeUndefined();
  });

  it('"Run warm-ups for me" off here: the hand-run warm-up starts at once, with Turn on, and Orbit runs nothing', async () => {
    await updateLimits(user.id, { warmUpAuto: false });
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(toasts()).toContain('Automated warm-ups are off, so the steps are yours, one a day in Drafts.');
    expect(toastButton('Turn on')).not.toBeNull();
    expect(calls('/warmups/go')).toEqual([]);
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toBeUndefined();
  });

  it('warm-ups paused for now: says so, and the steps are the student’s', async () => {
    api.state.warmups.refuse = 'paused';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(toasts()).toContain('Warm-ups are paused for now');
  });

  it('someone marked do not contact: says so', async () => {
    await db.people.update(P, { doNotContact: true });
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('do not contact'), 'the toast');
    expect(toasts()).toContain(
      'Priya is hidden or marked do not contact, so Orbit will not warm up to them.',
    );
    expect(calls('/warmups/go')).toEqual([]);
  });
});

describe('the warm-up on the person’s page', () => {
  it('shows each step as it runs, then Warmed up, and tells the student once', async () => {
    const run = await started();
    const step = (kind: string) => q(`warmup-step-${kind}`)?.textContent ?? '';
    expect(step('view_profile')).toMatch(
      /^Orbit views their profile(Today|Tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday)$/,
    );
    expect(q('warmup-stop')).not.toBeNull();
    // the segmented bar: one node per step, then the first message
    expect(q('warmup-card')?.querySelectorAll('[data-testid="warmup-bar-node"]')).toHaveLength(4);
    await click(q('warmup-comment-post'));
    advanceWarmup(api, run.id, { at: '2026-11-16T15:01:00.000Z' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => /Done/.test(step('view_profile')), 'the first step done');
    expect(step('react_post')).not.toMatch(/Done/);
    expect(q('warmup-running')?.textContent).toBe('Orbit is running it');
    advanceWarmup(api, run.id, { steps: 2, at: '2026-11-19T14:00:00.000Z' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => !!q('warmup-warmed'), 'Warmed up');
    expect(q('warmup-warmed')?.textContent).toBe('Warmed up');
    expect(q('warmup-stop')).toBeNull();
    expect(q('warmup-done-line')?.textContent).toMatch(/Your first message is ready to write\.$/);
    await until(() => toasts().includes('Orbit finished the warm-up for Priya.'), 'the toast');
    await until(() => api.state.warmups.told.length === 1, 'the server to be told');
    expect(await db.notifications.where('userId').equals(user.id).count()).toBe(1);
    advanceWarmup(api, run.id, { steps: 0 });
    await act(async () => void (await pullNow(user.id)));
    await settle(20);
    expect(await db.notifications.where('userId').equals(user.id).count()).toBe(1);
    expect(calls('/warmups/told')).toHaveLength(1);
    expect(q('warmup-card')?.textContent).not.toMatch(BANNED);
  });

  it('Stop warm-up waits a few seconds with Undo, and Undo stops nothing (PP-15)', async () => {
    const run = await started();
    await click(q('warmup-stop'));
    expect(q('warmup-stop')?.textContent).toBe('Stop warm-up');
    expect(toasts()).toContain('Stopping the warm-up for Priya.');
    // nothing has been stopped yet: the run is still going on the server and the card still shows it
    expect(api.state.warmups.stopped).toHaveLength(0);
    await click(toastButton('Undo'));
    await act(() => new Promise((r) => setTimeout(r, STOP_WARMUP_GRACE_MS + 400)));
    expect(api.state.warmups.stopped).toHaveLength(0);
    expect(api.state.warmups.runs.find((r) => r.id === run.id)?.status).toBe('running');
    expect((await db.chats.where('personId').equals(P).first())!.stage).toBe('warming');
    expect(q('warmup-running')).not.toBeNull();
  }, 30_000);

  it('Stop stops it on the server and takes the chat out of the warm-up', async () => {
    const run = await started();
    await click(q('warmup-stop'));
    await act(() => new Promise((r) => setTimeout(r, STOP_WARMUP_GRACE_MS + 200)));
    await until(() => api.state.warmups.stopped.length === 1, 'the server to stop it');
    expect(api.state.warmups.runs.find((r) => r.id === run.id)?.status).toBe('stopped');
    await until(() => !q('warmup-running'), 'the card to change');
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('identified');
    expect(toasts()).toContain('Stopped the warm-up for Priya. Nothing more will be done on LinkedIn.');
    // PL-23: the toast that said "Stopping" (with its Undo) is replaced, not left beside the new one
    expect(toasts()).not.toContain('Stopping the warm-up');
    expect(q('warmup-stopped-line')?.textContent).toBe('You stopped this warm-up.');
  }, 30_000);

  it('says why Orbit stopped, and gives the steps left back with their links and Start warm-up', async () => {
    const run = await started();
    advanceWarmup(api, run.id, { stop: 'linkedin_sign_in' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => !!q('warmup-stopped-line'), 'the reason');
    expect(q('warmup-stopped-line')?.textContent).toBe(
      'LinkedIn needs you to sign in again, so Orbit stopped the warm-up. The steps left are yours to do.',
    );
    const links = [...(q('warmup-card')?.querySelectorAll('a[title="Open on LinkedIn"]') ?? [])];
    expect(links).toHaveLength(3);
    await until(() => !!q('warmup-hand-over'), 'Start warm-up');
    expect(q('warmup-hand-over')?.textContent).toBe('Start warm-up');
    expect(q('warmup-stop')).not.toBeNull();
  });
});
