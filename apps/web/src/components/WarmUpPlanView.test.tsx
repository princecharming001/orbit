import {
  afterAcceptHash,
  buildWarmUpPlan,
  type CoffeeChat,
  DRAFT_AFTER_ACCEPT,
  LINKEDIN_NOTE_TARGET,
  type OutboundMessage,
  type Person,
  type User,
  type WarmUpPlan,
} from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { pullNow, refreshSyncStatus } from '../engine/serverSync';
import { goAutoWarmUp } from '../engine/warmupAuto';
import { SessionProvider } from '../state/session';
import { closeWarmUpPlan, openWarmUpPlan } from '../state/warmUpPlan';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { advanceWarmup, type FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { STOP_WARMUP_GRACE_MS } from './WarmUpCard';
import { WarmUpPlanSheet } from './WarmUpPlanView';

/**
 * What is queued up for one warm-up, opened as the plan (the same timeline a pipeline card opens in place): each
 * step with its state and time, the words of the connection note and of the follow-up in full, each the student's to
 * change until the request goes, and the quiet actions: Send request now, Stop, Write instead, Open profile.
 * Nothing in a warm-up Orbit runs asks the student to start or do a step.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-11-16T15:00:00.000Z';
const P = '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';
const C = 'c-warm-1';
const TZ = 'America/New_York';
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
const q = (id: string, root: ParentNode = document.body) =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
  await settle();
};
const step = (kind: string) => q(`warmup-plan-step-${kind}`);
const stepTexts = () =>
  [...document.body.querySelectorAll('[data-testid="warmup-plan-step-text"]')].map((e) => e.textContent);

/** Click the words, type new ones, and leave the field: the save. */
async function retype(testId: string, text: string, leave: 'blur' | 'escape' = 'blur') {
  await click(q(`${testId}-text`));
  const box = q(`${testId}-input`) as HTMLTextAreaElement | null;
  if (!box) throw new Error(`${testId} did not open for editing`);
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    // Escape leaves the field by itself (the field blurs); otherwise the student clicks away
    if (leave === 'escape')
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    else box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  await settle();
}

async function putChat(warmUp: WarmUpPlan, extra: Partial<CoffeeChat> = {}) {
  await db.chats.put({
    id: C,
    userId: user.id,
    personId: P,
    stage: 'warming',
    stageEnteredAt: warmUp.startedAt,
    source: 'manual',
    goalTags: [],
    outreachChannel: 'linkedin',
    bumpCount: 0,
    priority: 2,
    warmUp,
    createdAt: warmUp.startedAt,
    updatedAt: warmUp.startedAt,
    ...extra,
  } as CoffeeChat);
}

/** One press of Warm up: the run Orbit's server (the fake) starts, on the chat. */
async function startRun() {
  const r = await goAutoWarmUp(user, P);
  if (!r.ok) throw new Error(r.message);
  // the start saved the follow-up once more, naming the post: what the tests count is what the student changes
  api.state.warmups.words.length = 0;
  return r;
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
            <WarmUpPlanSheet />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

async function openPlan(chatId = C) {
  await mount();
  await act(async () => openWarmUpPlan({ chatId }));
  await until(() => !!q('warmup-plan-view'), 'the plan');
}

beforeEach(async () => {
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: TZ });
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
    linkedinUrl: 'https://www.linkedin.com/in/priya-rao',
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
  await act(async () => {
    closeWarmUpPlan();
  });
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('a warm-up Orbit runs', () => {
  it('shows each step with its time, the post, and both texts in full; nothing asks the student to start a step', async () => {
    const { chat } = await startRun();
    await openPlan(chat.id);
    expect(stepTexts()).toEqual(['View profile', 'Like a post', 'Connection request', 'Follow-up']);
    for (const kind of ['view_profile', 'react_post', 'connect', 'follow_up'])
      expect(step(kind)?.dataset.who, kind).toBe('orbit');
    // every step has its date and its time, together
    const whens = [...document.body.querySelectorAll('[data-testid="warmup-plan-when"]')].map(
      (e) => e.textContent ?? '',
    );
    expect(whens).toHaveLength(4);
    for (const w of whens.slice(0, 3))
      expect(w).toMatch(/^(Today|Tomorrow|\w{3}), \w{3} \d{1,2} · \d{1,2}(:\d{2})? (am|pm)$/);
    expect(whens[3]).toBe('A few minutes after Priya accepts');
    // the post the like goes on, by its first words, as a link
    const post = q('warmup-plan-post', step('react_post')!);
    expect(post?.getAttribute('href')).toBe(api.state.warmups.post?.url ?? null);
    // the note and the follow-up, in full, as the run holds them
    const run = api.state.warmups.runs[0]!;
    expect(run.followUp).toContain('Priya');
    expect(q('warmup-follow-up-text')?.textContent).toBe(run.followUp);
    expect(q('warmup-note-text')?.textContent).toBe(run.note || 'Add a note (optional)');
    expect((run.note ?? '').length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    // where it stands, in one line
    expect(q('warmup-plan-lead')?.textContent).toMatch(/request goes|Starts/);
    // two buttons and nothing else: no Start or Do this step, no Write instead, no Open profile
    expect(q('warmup-send-now')?.textContent).toBe('Send request now');
    expect(q('warmup-plan-stop')?.textContent).toBe('Stop warm-up');
    expect(q('warmup-actions')?.querySelectorAll('button, a')).toHaveLength(2);
    // the note sits under the request and the follow-up under its step
    expect(q('warmup-note', step('connect')!)).not.toBeNull();
    expect(q('warmup-follow-up', step('follow_up')!)).not.toBeNull();
    for (const id of [
      'warmup-write-instead',
      'warmup-plan-profile',
      'warmup-step-open',
      'warmup-step-done',
      'warmup-run-it',
      'warmup-connect',
    ])
      expect(q(id), id).toBeNull();
    const buttons = [...q('warmup-plan-view')!.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons.some((t) => /start|do this/i.test(t ?? ''))).toBe(false);
    expect(q('warmup-plan-view')?.textContent).not.toMatch(BANNED);
  });

  it('the note: click, type, leave the field, and the new words are the ones that go', async () => {
    const { chat } = await startRun();
    await openPlan(chat.id);
    await retype('warmup-note', 'Hi Priya, your talk on first weeks was the clearest I have heard.');
    await until(() => api.state.warmups.words.length === 1, 'the save');
    expect(api.state.warmups.words[0]).toMatchObject({
      note: 'Hi Priya, your talk on first weeks was the clearest I have heard.',
    });
    // only the note was sent: the follow-up stays as it was
    expect('followUp' in api.state.warmups.words[0]!).toBe(false);
    await until(
      () => q('warmup-note-text')?.textContent?.startsWith('Hi Priya, your talk') === true,
      'the new note on the plan',
    );
    expect((await db.chats.get(chat.id))?.warmUp?.auto?.note).toBe(
      'Hi Priya, your talk on first weeks was the clearest I have heard.',
    );
  });

  it('the follow-up: edited the same way, and cleared when emptied', async () => {
    const { chat } = await startRun();
    await openPlan(chat.id);
    await retype(
      'warmup-follow-up',
      'Thanks for connecting, Priya. Could I ask you two questions about your team?',
    );
    await until(() => api.state.warmups.words.length === 1, 'the save');
    expect(api.state.warmups.words[0]).toMatchObject({
      followUp: 'Thanks for connecting, Priya. Could I ask you two questions about your team?',
    });
    await retype('warmup-follow-up', '');
    await until(() => api.state.warmups.words.length === 2, 'the second save');
    expect(api.state.warmups.words[1]).toMatchObject({ followUp: null });
    await until(() => q('warmup-follow-up-text')?.textContent === 'Add a follow-up', 'the empty follow-up');
  });

  it('a note over the limit is not saved, and Escape keeps the old words', async () => {
    const { chat } = await startRun();
    await openPlan(chat.id);
    const before = q('warmup-note-text')?.textContent;
    await retype('warmup-note', 'x'.repeat(LINKEDIN_NOTE_TARGET + 1));
    expect(api.state.warmups.words).toHaveLength(0);
    expect(document.body.textContent).toContain(`Keep it under ${LINKEDIN_NOTE_TARGET} characters.`);
    expect(q('warmup-note-text')?.textContent).toBe(before);
    await retype('warmup-note', 'Something else entirely', 'escape');
    expect(api.state.warmups.words).toHaveLength(0);
    expect(q('warmup-note-text')?.textContent).toBe(before);
    // the plan is still open: Escape in the field did not close it
    expect(q('warmup-plan-view')).not.toBeNull();
  });

  it('Send request now leaves the warm-up steps out and the request is next', async () => {
    const { chat, run } = await startRun();
    await openPlan(chat.id);
    await click(q('warmup-send-now'));
    await until(() => api.state.warmups.nows.length === 1, 'the call');
    expect(api.state.warmups.nows).toEqual([api.state.warmups.runs[0]!.id]);
    await until(() => step('view_profile')?.dataset.status === 'skipped', 'the steps left out');
    expect(step('react_post')?.dataset.status).toBe('skipped');
    expect(step('connect')?.dataset.status).toBe('now');
    expect(document.body.textContent).toContain('Orbit sends Priya the request in the next few minutes.');
    expect((await db.warmups.get(run.id))?.status).toBe('running');
    expect(q('warmup-plan-view')?.textContent).not.toMatch(BANNED);
  });

  it('Stop waits a few seconds with Undo, then stops the run on the server', async () => {
    const { chat } = await startRun();
    await openPlan(chat.id);
    await click(q('warmup-plan-stop'));
    expect(api.state.warmups.stopped).toHaveLength(0);
    await act(() => new Promise((r) => setTimeout(r, STOP_WARMUP_GRACE_MS + 300)));
    await until(() => api.state.warmups.stopped.length === 1, 'the stop');
    await until(() => (q('warmup-plan-gone') ? true : !q('warmup-plan-stop')), 'the plan to say so');
    expect((await db.chats.get(chat.id))?.stage).not.toBe('warming');
  }, 20_000);

  it('after the request went: when it was sent, the note as it went, and the follow-up still editable', async () => {
    const { chat, run } = await startRun();
    const went = advanceWarmup(api, api.state.warmups.runs[0]!.id, { steps: 3 });
    expect(went.status).toBe('done');
    await pullNow(user.id);
    // the follow-up the server kept for after the accept
    const body = run.followUp ?? 'Thanks for connecting, Priya.';
    // the one this test writes stands in for it: a second one would take over when the first is cancelled
    await db.outbound.where('personId').equals(P).delete();
    await db.outbound.put({
      id: 'o-follow',
      userId: user.id,
      personId: P,
      chatId: chat.id,
      channel: 'linkedin',
      kind: 'outreach',
      bodyDraft: body,
      generatedBy: 'template',
      status: 'draft',
      error: DRAFT_AFTER_ACCEPT,
      afterAccept: { hash: await afterAcceptHash(body), approvedAt: AT },
      createdAt: AT,
      updatedAt: AT,
    } as OutboundMessage);
    await openPlan(chat.id);
    expect(q('warmup-plan-lead')?.textContent).toBe('Request sent · waiting for Priya to accept');
    await until(() => stepTexts().length === 4, 'the follow-up row');
    expect(stepTexts()).toEqual(['Viewed profile', 'Liked a post', 'Request sent', 'Follow-up']);
    expect(q('warmup-plan-when', step('connect')!)?.textContent).toMatch(
      /^(Today|Yesterday|\w{3}), \w{3} \d{1,2} · \d{1,2}:\d{2} (am|pm)$/,
    );
    // the note has gone: it is shown, and is no longer a field
    expect(q('warmup-note')?.textContent).toContain('Note sent with the request');
    expect(q('warmup-note-text')?.tagName).toBe('P');
    // the follow-up waits for the accept and can still be changed
    await until(() => q('warmup-follow-up-text')?.textContent === body, 'the follow-up');
    expect(q('warmup-follow-up-text')?.tagName).toBe('BUTTON');
    // nothing left to send now, to stop or to write instead
    for (const id of ['warmup-send-now', 'warmup-plan-stop', 'warmup-write-instead'])
      expect(q(id), id).toBeNull();
    expect(q('warmup-plan-view')?.textContent).not.toMatch(BANNED);
    // a button, not a sentence, cancels it: it is dropped like a draft deleted in Drafts, with Undo
    expect(q('warmup-plan-view')?.textContent).not.toContain('delete it in Drafts');
    const cancel = q('warmup-follow-up-cancel');
    expect(cancel?.textContent).toBe('Cancel follow-up');
    await click(cancel);
    await until(() => !q('warmup-follow-up-cancel'), 'the follow-up to go');
    expect((await db.outbound.get('o-follow'))?.status).toBe('cancelled');
    expect(q('warmup-plan-step-follow_up')).toBeNull();
    const undo = [...document.querySelectorAll<HTMLElement>('[data-testid="toasts"] button')].find(
      (b) => b.textContent === 'Undo',
    );
    await click(undo ?? null);
    await until(() => !!q('warmup-follow-up-cancel'), 'the follow-up to come back');
    expect((await db.outbound.get('o-follow'))?.status).toBe('draft');
  });
});

describe('a by-hand warm-up', () => {
  it('lists the steps as the student’s, one at a time with its link, and Orbit can run it with one press', async () => {
    await putChat(buildWarmUpPlan('priya-rao', new Date(Date.now() - 60_000), TZ, { needsRequest: true }));
    await openPlan();
    expect(stepTexts()).toEqual([
      'Look at their profile',
      'React to one recent post',
      'Comment on a post, if one is worth it',
      'Send the connection request',
      'Follow-up',
    ]);
    expect(step('view_profile')?.dataset.who).toBe('you');
    expect(q('warmup-step-open', step('view_profile')!)?.getAttribute('href')).toContain(
      'linkedin.com/in/priya-rao',
    );
    // only the step that is next has its link and Done
    expect(document.body.querySelectorAll('[data-testid="warmup-step-open"]')).toHaveLength(1);
    expect(q('warmup-send-now')?.textContent).toBe('Send request now');
    // no words to edit yet: the note is written when the request is opened
    expect(q('warmup-words')).toBeNull();
    // Orbit can run it: one line, one press, and the run starts on the same chat
    await until(() => !!q('warmup-run-it'), 'Run it');
    expect(q('warmup-run-it-line')?.textContent).toContain('Orbit can run this for you.');
    expect(q('warmup-connect')).toBeNull();
    await click(q('warmup-run-it'));
    await until(() => api.state.warmups.went.length === 1, 'the run to start');
    expect(api.state.warmups.went[0]).toMatchObject({ needsRequest: true });
    await until(() => !!q('warmup-words'), 'the words of the run');
    const chat = (await db.chats.get(C))!;
    expect(chat.warmUp?.auto?.status).toBe('running');
    expect(q('warmup-run-it')).toBeNull();
    expect(q('warmup-step-open')).toBeNull();
    expect(q('warmup-plan-view')?.textContent).not.toMatch(BANNED);
  });

  it('Done marks a step, and Send the request now skips to the last one', async () => {
    await putChat(buildWarmUpPlan('priya-rao', new Date(Date.now() - 60_000), TZ, { needsRequest: true }));
    await openPlan();
    await click(q('warmup-step-done'));
    await until(() => step('view_profile')?.dataset.status === 'done', 'the step done');
    await click(q('warmup-send-now'));
    await until(() => step('comment_post')?.dataset.status === 'skipped', 'the steps skipped');
    const plan = (await db.chats.get(C))!.warmUp!;
    expect(plan.actions.map((a) => [a.kind, !!a.doneAt, !!a.skippedAt])).toEqual([
      ['view_profile', true, false],
      ['react_post', false, true],
      ['comment_post', false, true],
      ['connect', false, false],
    ]);
    expect(Date.parse(plan.actions[3]!.dueAt)).toBeLessThanOrEqual(Date.now());
    expect(q('warmup-plan-lead')?.textContent).toBe('Your turn · send the request');
    // nothing went to Orbit's server: a by-hand plan sends nothing
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
  });

  it('with LinkedIn not connected it says how Orbit would run it, with Connect', async () => {
    api.state.linkedin.status = 'not_connected';
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a0' };
    await refreshSyncStatus();
    await putChat(buildWarmUpPlan('priya-rao', new Date(Date.now() - 60_000), TZ, { needsRequest: true }));
    await openPlan();
    await until(() => !!q('warmup-connect-line'), 'the line');
    expect(q('warmup-connect-line')?.textContent).toContain('Connect LinkedIn and Orbit runs this for you.');
    expect(q('warmup-connect')?.getAttribute('href')).toBe('/settings/integrations');
    expect(q('warmup-run-it')).toBeNull();
    expect(q('warmup-plan-view')?.textContent).not.toMatch(BANNED);
  });
});
