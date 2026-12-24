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
import { StartWarmUpButton, StartWarmUpOffer } from './StartWarmUp';
import { STOP_WARMUP_GRACE_MS, WarmUpCard } from './WarmUpCard';
import { WarmUpPlanSheet } from './WarmUpPlanView';
import { WarmUpWatch } from './WarmUpWatch';

/**
 * A warm-up starts in one press: the button works in place, no dialog opens and nothing asks for a second press. The
 * toast says when the request goes, with See plan, and the person's page shows Orbit running it: the steps, the note
 * and the follow-up. Someone not active on LinkedIn gets no warm-up stages, and it says so. Where Orbit cannot run it
 * (LinkedIn not connected, the setting off) the by-hand plan starts instead and says how Orbit would. Then the
 * progress on the person's page, Stop, and the request going. A browser signed in to the fake orbit-api with LinkedIn
 * connected.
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
  // a warm-up's first step is due now only in the daytime in New York; pin a weekday noon so this test does not
  // depend on the hour it is run (only the date is faked, timers stay real)
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T17:00:00Z'));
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
    currentTitle: 'Head of Analytics',
    currentOrganizationRaw: 'Northwind',
    createdAt: AT,
    updatedAt: AT,
  } as Person);
});
afterEach(async () => {
  vi.useRealTimers();
  GO_RETRY.ms = 800;
  await act(async () => closeWarmUpPlan());
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  await leaveFakeApi();
});

/** One press of Warm up, until Orbit's run shows on the person's page. */
async function started() {
  await mount();
  await click(q('start'));
  await until(() => q('warmup-state')?.dataset.auto === 'running', 'the warm-up card');
  return api.state.warmups.runs[0]!;
}
const stepOf = (kind: string) => q(`warmup-plan-step-${kind}`);
const kinds = async () =>
  (await db.chats.where('personId').equals(P).first())!.warmUp!.actions.map((a) => a.kind);
const nyDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

describe('one press', () => {
  it('works in place, opens no dialog, starts the run at once and says when the request goes', async () => {
    await mount();
    const button = q('start') as HTMLButtonElement;
    expect(button.textContent).toBe('Warm up');
    await act(async () => button.click());
    // started as far as the student can tell, with no spinner, and a second press does nothing more
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.textContent).toBe('Warming up');
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    await until(() => toasts().includes('Warm-up started with Priya.'), 'the first word');
    // the day takes its place once Orbit has planned it: one toast, not two
    await until(() => toasts().includes('Warm-up started. The request goes'), 'the toast');
    expect(toasts()).not.toContain('with Priya');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(calls('/warmups/go')).toHaveLength(1);
    expect(calls('/warmups/preview')).toEqual([]);
    expect(calls('/warmups/start')).toEqual([]);
    // the press carries how it ends and the words that go with the request: it is their approval
    const body = calls('/warmups/go')[0]!.body as { note?: string | null; followUp?: string | null };
    expect(body).toMatchObject({ personId: P, source: 'manual', needsRequest: true });
    expect(body.followUp).toContain('Priya');
    expect((body.note ?? '').length).toBeLessThanOrEqual(200);
    expect(toasts()).toMatch(/^Warm-up started\. The request goes (tomorrow|on \w+)\./);
    expect(toasts()).not.toMatch(BANNED);
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toMatchObject({ status: 'running', activity: 'active' });
    expect(chat.warmUp?.auto?.followUp).toContain('Priya');
    // two days at most, ending with the connection request; no comment is ever posted by a run
    expect(await kinds()).toEqual(['view_profile', 'react_post', 'connect']);
    expect(new Set(chat.warmUp!.actions.map((a) => nyDay(a.dueAt))).size).toBe(2);
    // nothing is the student's to do: no step card, no first-message card
    const cards = (await db.suggestions.toArray()).filter((x) => x.status === 'pending');
    expect(cards.filter((x) => x.kind === 'warm_up_engage' || x.kind === 'new_outreach')).toEqual([]);
    // See plan opens the plan
    await click(toastButton('See plan'));
    await until(() => !!q('warmup-plan-view'), 'the plan');
    expect(q('warmup-plan-lead')?.textContent).toMatch(/request (today|tomorrow)|Starts/);
  });

  it('someone not active on LinkedIn: one profile view, then the request the same day, and it says why', async () => {
    api.state.warmups.activity = 'quiet';
    api.state.warmups.post = null;
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Not active on LinkedIn lately'), 'the toast');
    expect(toasts()).toMatch(/^Not active on LinkedIn lately, so the request goes (today|tomorrow)\./);
    expect(await kinds()).toEqual(['view_profile', 'connect']);
    const chat = (await db.chats.where('personId').equals(P).first())!;
    const [view, request] = chat.warmUp!.actions;
    expect(nyDay(request!.dueAt)).toBe(nyDay(view!.dueAt));
    await until(() => !!q('warmup-line'), 'the card');
    expect(q('warmup-line')?.textContent).toMatch(/^Not active lately · request (today|tomorrow)$/);
  });

  it('someone already a connection gets no request: the run ends with their message in Drafts', async () => {
    await db.people.update(P, { linkedinConnectedOn: '2025-03-02' });
    await mount();
    await click(q('start'));
    await until(() => calls('/warmups/go').length === 1, 'the start');
    const body = calls('/warmups/go')[0]!.body as Record<string, unknown>;
    expect(body.needsRequest).toBe(false);
    expect('note' in body).toBe(false);
    await until(() => toasts().includes('Your message is ready'), 'the toast');
    expect((await kinds()).at(-1)).toBe('message');
    expect(await kinds()).not.toContain('connect');
  });

  it('pressed again for someone Orbit is already warming up: the plan opens, and nothing new starts', async () => {
    await started();
    await click(q('start'));
    await until(() => !!q('warmup-plan-view'), 'the plan');
    expect(calls('/warmups/go')).toHaveLength(1);
    expect(api.state.warmups.runs).toHaveLength(1);
  });
});

describe('the offer beside Write on the person’s page', () => {
  async function offer() {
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
              <StartWarmUpOffer personId={P} />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    await settle();
  }

  it('Warm up for someone active, or whose posts Orbit has not read yet', async () => {
    await offer();
    await until(() => !!q('person-start-warmup'), 'the button');
    expect(q('person-start-warmup')?.textContent).toBe('Warm up');
    await act(async () => {
      await db.people.update(P, { linkedinActivity: { verdict: 'active', at: new Date().toISOString() } });
    });
    await settle();
    expect(q('person-start-warmup')?.textContent).toBe('Warm up');
  });

  it('nothing for someone known not to be active: the page’s own Connect sends that request, so there is one', async () => {
    await db.people.update(P, { linkedinActivity: { verdict: 'quiet', at: new Date().toISOString() } });
    await offer();
    await settle();
    await new Promise((r) => setTimeout(r, 50));
    await settle();
    expect(q('person-start-warmup')).toBeNull();
    // a verdict read too long ago is forgotten: Orbit reads their posts again when the warm-up starts
    await act(async () => {
      await db.people.update(P, { linkedinActivity: { verdict: 'quiet', at: '2026-01-05T12:00:00.000Z' } });
    });
    await until(() => !!q('person-start-warmup'), 'the button');
    expect(q('person-start-warmup')?.textContent).toBe('Warm up');
  });
});

describe('when Orbit cannot run it, the press still starts something, and says how Orbit would', () => {
  it('LinkedIn needs a sign-in: the by-hand plan starts, with "Connect LinkedIn and Orbit runs this for you"', async () => {
    api.state.warmups.refuse = 'sign_in';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Connect LinkedIn'), 'the toast');
    expect(toasts()).toContain(
      'Warm-up started. The steps are yours to do. Connect LinkedIn and Orbit runs this for you.',
    );
    expect(toastButton('Connect')).not.toBeNull();
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toBeUndefined();
    // the same two days, ending with the connection request
    expect(await kinds()).toEqual(['view_profile', 'react_post', 'comment_post', 'connect']);
    expect(api.state.warmups.runs).toHaveLength(0);
    expect(toasts()).not.toMatch(BANNED);
  });

  it('a busy LinkedIn is tried once more, quietly, and then it starts', async () => {
    api.state.warmups.refuseOnce = 'busy';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(calls('/warmups/go')).toHaveLength(2);
  });

  it('a server failure twice: it says the warm-up did not start, with Retry, and never its own words; Retry starts it', async () => {
    api.state.warmups.failOnce = 503;
    api.state.warmups.refuseOnce = 'busy';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('did not start'), 'the toast');
    expect(toasts()).toContain('The warm-up with Priya did not start. Try again.');
    expect(toasts()).not.toContain('Warm-up started');
    expect(toasts()).not.toMatch(/upstream|warmup\.go|_/);
    expect(calls('/warmups/go')).toHaveLength(2);
    await click(toastButton('Retry'));
    await until(() => toasts().includes('Warm-up started.'), 'the warm-up');
    expect(api.state.warmups.runs).toHaveLength(1);
  });

  it('warm-ups switched off on the server: the by-hand plan starts at once, with Turn on', async () => {
    api.state.warmups.refuse = 'off';
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(toasts()).toContain('Warm-up started. The steps are yours to do. Run warm-ups for me is off.');
    expect(toastButton('Turn on')).not.toBeNull();
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('warming');
    expect(chat.warmUp?.auto).toBeUndefined();
  });

  it('"Run warm-ups for me" off here: the by-hand plan starts at once, with Turn on, and Orbit runs nothing', async () => {
    await updateLimits(user.id, { warmUpAuto: false });
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('Warm-up started.'), 'the toast');
    expect(toasts()).toContain('Warm-up started. The steps are yours to do. Run warm-ups for me is off.');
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
    expect(toasts()).toContain('Orbit has warm-ups paused for now');
  });

  it('someone marked do not contact: says so, and nothing starts', async () => {
    await db.people.update(P, { doNotContact: true });
    await mount();
    await click(q('start'));
    await until(() => toasts().includes('do not contact'), 'the toast');
    expect(toasts()).toContain(
      'Priya is hidden or marked do not contact, so Orbit will not warm up to them.',
    );
    expect(calls('/warmups/go')).toEqual([]);
    expect(await db.chats.count()).toBe(0);
  });
});

describe('the warm-up on the person’s page', () => {
  it('shows each step as it runs, then that the request went, and tells the student once', async () => {
    const run = await started();
    expect(stepOf('view_profile')?.dataset.status).toBe('now');
    expect(stepOf('view_profile')?.dataset.who).toBe('orbit');
    expect(q('warmup-plan-stop')).not.toBeNull();
    // the slim bar: one node per step, the request last
    expect(q('warmup-card')?.querySelectorAll('[data-testid="warmup-bar-segment"]')).toHaveLength(3);
    // nothing on the card asks the student to do a step
    for (const id of ['warmup-step-open', 'warmup-step-done', 'warmup-run-it', 'warmup-comment-ok'])
      expect(q(id), id).toBeNull();
    advanceWarmup(api, run.id, { at: '2026-11-16T15:01:00.000Z' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => stepOf('view_profile')?.dataset.status === 'done', 'the first step done');
    expect(stepOf('view_profile')?.textContent).toContain('Viewed profile');
    expect(stepOf('react_post')?.dataset.status).toBe('now');
    expect(q('warmup-state')?.dataset.auto).toBe('running');
    // on the person's own page there is no link back to it
    expect(q('warmup-plan-profile')).toBeNull();
    advanceWarmup(api, run.id, { steps: 2, at: '2026-11-17T15:14:00.000Z' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => q('warmup-state')?.dataset.auto === 'done', 'the run done');
    expect(q('warmup-line')?.textContent).toBe('Request sent · waiting');
    expect(stepOf('connect')?.textContent).toContain('Request sent');
    expect(stepOf('connect')?.textContent).toContain('Tue, Nov 17 · 10:14 am');
    expect(q('warmup-plan-stop')).toBeNull();
    expect(q('warmup-send-now')).toBeNull();
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.connectionRequestedAt).toBeTruthy();
    await until(() => toasts().includes('Orbit sent Priya your connection request.'), 'the toast');
    expect(toasts()).toContain('Your follow-up goes a few minutes after they accept.');
    await until(() => api.state.warmups.told.length === 1, 'the server to be told');
    expect(await db.notifications.where('userId').equals(user.id).count()).toBe(1);
    advanceWarmup(api, run.id, { steps: 0 });
    await act(async () => void (await pullNow(user.id)));
    await settle(20);
    expect(await db.notifications.where('userId').equals(user.id).count()).toBe(1);
    expect(calls('/warmups/told')).toHaveLength(1);
    // the run handled the outreach: no card asks for a first message
    const cards = (await db.suggestions.toArray()).filter((x) => x.status === 'pending');
    expect(cards.filter((x) => x.kind === 'new_outreach')).toEqual([]);
    expect(q('warmup-card')?.textContent).not.toMatch(BANNED);
  });

  it('Stop waits a few seconds with Undo, and Undo stops nothing (PP-15)', async () => {
    const run = await started();
    await click(q('warmup-plan-stop'));
    expect(q('warmup-plan-stop')?.textContent).toBe('Stop warm-up');
    expect(toasts()).toContain('Stopping the warm-up for Priya.');
    // nothing has been stopped yet: the run is still going on the server and the card still shows it
    expect(api.state.warmups.stopped).toHaveLength(0);
    await click(toastButton('Undo'));
    await act(() => new Promise((r) => setTimeout(r, STOP_WARMUP_GRACE_MS + 400)));
    expect(api.state.warmups.stopped).toHaveLength(0);
    expect(api.state.warmups.runs.find((r) => r.id === run.id)?.status).toBe('running');
    expect((await db.chats.where('personId').equals(P).first())!.stage).toBe('warming');
    expect(q('warmup-state')?.dataset.auto).toBe('running');
  }, 30_000);

  it('Stop stops it on the server and takes the chat out of the warm-up', async () => {
    const run = await started();
    await click(q('warmup-plan-stop'));
    await act(() => new Promise((r) => setTimeout(r, STOP_WARMUP_GRACE_MS + 200)));
    await until(() => api.state.warmups.stopped.length === 1, 'the server to stop it');
    expect(api.state.warmups.runs.find((r) => r.id === run.id)?.status).toBe('stopped');
    await until(() => q('warmup-state')?.dataset.auto === 'stopped', 'the card to change');
    const chat = (await db.chats.where('personId').equals(P).first())!;
    expect(chat.stage).toBe('identified');
    expect(toasts()).toContain('Stopped the warm-up for Priya. Nothing more will be done on LinkedIn.');
    // PL-23: the toast that said "Stopping" (with its Undo) is replaced, not left beside the new one
    expect(toasts()).not.toContain('Stopping the warm-up');
    expect(q('warmup-stopped-line')?.textContent).toBe('You stopped this warm-up.');
    // no request will go
    expect(stepOf('connect')?.dataset.status).toBe('skipped');
  }, 30_000);

  it('says why Orbit stopped, gives the steps left back one at a time, and offers Run it', async () => {
    const run = await started();
    advanceWarmup(api, run.id, { stop: 'linkedin_sign_in' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => !!q('warmup-stopped-line'), 'the reason');
    expect(q('warmup-stopped-line')?.textContent).toBe(
      'LinkedIn needs you to sign in again, so Orbit stopped the warm-up. The steps left are yours to do.',
    );
    // the steps are the student's now: the next one has its link to LinkedIn
    expect(stepOf('view_profile')?.dataset.who).toBe('you');
    expect(document.body.querySelectorAll('[data-testid="warmup-step-open"]')).toHaveLength(1);
    await until(() => !!q('warmup-run-it'), 'Run it');
    expect(q('warmup-run-it')?.textContent).toBe('Run it');
    expect(q('warmup-plan-stop')).not.toBeNull();
  });
});

// Runs from before the request was the last step could carry a comment Orbit drafted, which waited for the student's
// OK of its words. No new run has a comment (a public comment is never posted automatically), so this is only what an
// old run still shows: the OK of the words, and nothing posted without it.
describe('an old run whose drafted comment still waits for the OK', () => {
  beforeEach(() => {
    api.state.warmups.legacy = true;
  });

  it('Post this comment sends the drafted words as they are', async () => {
    const run = await started();
    expect(await kinds()).toEqual(['view_profile', 'react_post', 'comment_post']);
    expect(q('warmup-comment-draft')?.textContent).toBe(DRAFTED);
    expect(q('warmup-comment-ok')?.textContent).toMatch(/only if you OK it/);
    expect(calls('/warmups/comment')).toEqual([]);
    await click(q('warmup-comment-post'));
    await until(() => api.state.warmups.approved.length === 1, 'the OK');
    expect(api.state.warmups.approved).toEqual([{ warmupId: run.id, comment: DRAFTED }]);
    await until(() => !q('warmup-comment-ok'), 'the OK box to close');
  });

  it('Edit, then Post this comment, sends exactly the edited words', async () => {
    const run = await started();
    await click(q('warmup-comment-edit'));
    const edited =
      'Day two in prod, wow.  Did that hold at 20+ people?\nAsking as a student, très curious 🙂 ';
    await type(q('warmup-comment-text') as HTMLTextAreaElement, edited);
    await click(q('warmup-comment-post'));
    await until(() => api.state.warmups.approved.length === 1, 'the OK');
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
  });

  it('a comment that comes due with no OK is skipped, and nothing is posted', async () => {
    const run = await started();
    advanceWarmup(api, run.id, { steps: 3, at: '2026-11-19T14:00:00.000Z' });
    await act(async () => void (await pullNow(user.id)));
    await until(() => q('warmup-state')?.dataset.auto === 'done', 'the run done');
    expect(api.state.warmups.runs[0]!.steps.find((x) => x.kind === 'comment_post')).toMatchObject({
      status: 'skipped',
      note: 'not_approved',
    });
    expect(stepOf('comment_post')?.textContent).toContain('No comment was posted: it waited for your OK.');
  });
});
