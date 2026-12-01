import { type CoffeeChat, WARMUP_STEP_NOTE_WORDS } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ProgressStep, WarmUpProgress, warmUpProgressSteps } from './WarmUpProgress';

/**
 * The warm-up's segmented bar: one segment and one node per step; a node names its step, its day and where it stands,
 * on hover and on keyboard focus, and carries the same words as its name; a click on a node opens the plan.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TZ = 'America/New_York';
/** Wednesday 18 November 2026, 10:00 in New York */
const NOW = new Date('2026-11-18T15:00:00.000Z');
const MON = '2026-11-16T15:20:00.000Z';
const WED = '2026-11-18T18:00:00.000Z';
const THU = '2026-11-19T16:00:00.000Z';
const FRI = '2026-11-20T16:00:00.000Z';

type Plan = NonNullable<CoffeeChat['warmUp']>;
const action = (o: Partial<Plan['actions'][number]> & Pick<Plan['actions'][number], 'kind' | 'dueAt'>) => ({
  id: `w-${o.kind}`,
  label: o.kind,
  url: 'https://www.linkedin.com/in/sean-park',
  ...o,
});
const running = (over: Partial<NonNullable<Plan['auto']>> = {}, actions?: Plan['actions']): Plan => ({
  startedAt: MON,
  readyAt: FRI,
  actions: actions ?? [
    action({ kind: 'view_profile', dueAt: MON, doneAt: MON }),
    action({ kind: 'react_post', dueAt: WED }),
    action({ kind: 'comment_post', dueAt: THU }),
  ],
  auto: {
    runId: 'run-1',
    status: 'running',
    comment: null,
    commentDraft: 'Did it hold at twenty people?',
    ...over,
  },
});
const texts = (steps: ProgressStep[]) => steps.map((s) => s.text);

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
});

async function render(steps: ProgressStep[], onOpen?: () => void) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () => root.render(<WarmUpProgress steps={steps} auto onOpen={onOpen} />));
  return host;
}
const tooltip = () => document.body.querySelector<HTMLElement>('[role="tooltip"]');

describe('the steps of the bar', () => {
  it('names each step with its day, and the comment that waits for the OK', () => {
    const steps = warmUpProgressSteps({ plan: running(), firstName: 'Sean', now: NOW, tz: TZ });
    expect(steps.map((s) => s.state)).toEqual(['done', 'next', 'later']);
    expect(texts(steps)).toEqual([
      "Viewed Sean's profile · Mon",
      'Like their post · today',
      'Comment on that post · waiting for your OK',
    ]);
  });

  it('gives the day once the comment is approved, and the past tense once each step ran', () => {
    const approved = running({ comment: 'Mine', commentDraft: undefined, commentApprovedAt: MON });
    expect(texts(warmUpProgressSteps({ plan: approved, firstName: 'Sean', now: NOW, tz: TZ }))[2]).toBe(
      'Comment on that post · Thu',
    );
    const done = running({ status: 'done', comment: 'Mine', commentApprovedAt: MON }, [
      action({ kind: 'view_profile', dueAt: MON, doneAt: MON }),
      action({ kind: 'react_post', dueAt: WED, doneAt: WED }),
      action({ kind: 'comment_post', dueAt: THU, doneAt: THU }),
    ]);
    const steps = warmUpProgressSteps({ plan: done, firstName: 'Sean', now: NOW, tz: TZ });
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'done']);
    expect(texts(steps)).toEqual([
      "Viewed Sean's profile · Mon",
      'Liked their post · Wed',
      'Commented on that post · Thu',
    ]);
  });

  it('says why a step was skipped, and why a plan with no post is short', () => {
    const skipped = running({}, [
      action({ kind: 'view_profile', dueAt: MON, doneAt: MON }),
      action({ kind: 'react_post', dueAt: WED, skippedAt: WED, autoNote: WARMUP_STEP_NOTE_WORDS.post_gone }),
      action({
        kind: 'comment_post',
        dueAt: THU,
        skippedAt: THU,
        autoNote: WARMUP_STEP_NOTE_WORDS.not_approved,
      }),
    ]);
    const steps = warmUpProgressSteps({ plan: skipped, firstName: 'Sean', now: NOW, tz: TZ });
    expect(steps.map((s) => s.state)).toEqual(['done', 'skipped', 'skipped']);
    expect(texts(steps).slice(1)).toEqual(['Skipped: the post is gone', 'Skipped: the comment had no OK']);
    const noPost = running({ commentDraft: undefined }, [action({ kind: 'view_profile', dueAt: WED })]);
    expect(texts(warmUpProgressSteps({ plan: noPost, firstName: 'Sean', now: NOW, tz: TZ }))).toEqual([
      "View Sean's profile · today",
      'Skipped: no recent post to like',
      'Skipped: no recent post to comment on',
    ]);
  });

  it('with the chat, the first message is the last node: later, then next once the steps are over, then done', () => {
    const plan = running();
    const later = warmUpProgressSteps({
      plan,
      firstName: 'Sean',
      now: NOW,
      tz: TZ,
      chat: {},
      connected: true,
    });
    expect(later.at(-1)).toEqual({ key: 'message', state: 'later', text: 'Then your first message · Fri' });
    const over = running({ status: 'done' }, [
      action({ kind: 'view_profile', dueAt: MON, doneAt: MON }),
      action({ kind: 'react_post', dueAt: WED, doneAt: WED }),
      action({ kind: 'comment_post', dueAt: THU, skippedAt: THU }),
    ]);
    const ready = warmUpProgressSteps({ plan: over, firstName: 'Sean', now: NOW, tz: TZ, chat: {} });
    expect(ready.at(-1)).toEqual({
      key: 'message',
      state: 'next',
      text: 'Your connection request and first message · ready for you to send',
    });
    const sent = warmUpProgressSteps({
      plan: over,
      firstName: 'Sean',
      now: NOW,
      tz: TZ,
      chat: { firstOutreachAt: WED },
      connected: true,
    });
    expect(sent.at(-1)).toEqual({ key: 'message', state: 'done', text: 'Sent your first message · Wed' });
  });

  it('a hand-run plan: the student skipped one; no words with dashes or exclamation marks anywhere', () => {
    const manual: Plan = {
      startedAt: MON,
      readyAt: FRI,
      actions: [
        action({ kind: 'view_profile', dueAt: MON, doneAt: MON }),
        action({ kind: 'react_post', dueAt: WED, skippedAt: WED }),
        action({ kind: 'comment_post', dueAt: THU }),
      ],
    };
    const steps = warmUpProgressSteps({ plan: manual, firstName: 'Jess', now: NOW, tz: TZ });
    expect(texts(steps)).toEqual([
      "Viewed Jess' profile · Mon",
      'Skipped: you skipped it',
      'Comment on that post · Thu',
    ]);
    for (const t of texts(steps)) expect(t).not.toMatch(/[–—!]/);
  });
});

describe('the bar on screen', () => {
  it('draws one segment and one focusable node per step, each named by its words', async () => {
    const steps = warmUpProgressSteps({ plan: running(), firstName: 'Sean', now: NOW, tz: TZ });
    const host = await render(steps);
    expect(host.querySelectorAll('[data-testid="warmup-bar-segment"]')).toHaveLength(3);
    const nodes = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="warmup-bar-node"]')];
    expect(nodes).toHaveLength(3);
    expect(nodes.map((n) => n.getAttribute('aria-label'))).toEqual(texts(steps));
    expect(nodes.map((n) => n.dataset.state)).toEqual(['done', 'next', 'later']);
    expect(nodes.every((n) => n.tagName === 'BUTTON')).toBe(true);
    // the hit area is the 24px button around the 7px dot
    expect(nodes[0]!.className).toContain('size-6');
    expect(host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Warm-up steps, 1 of 3 done',
    );
  });

  it('shows the tooltip on hover and on keyboard focus, and hides it on leave, blur and Escape', async () => {
    const steps = warmUpProgressSteps({ plan: running(), firstName: 'Sean', now: NOW, tz: TZ });
    const host = await render(steps);
    const nodes = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="warmup-bar-node"]')];
    expect(tooltip()).toBeNull();
    await act(async () => {
      nodes[0]!.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(tooltip()?.textContent).toBe("Viewed Sean's profile · Mon");
    await act(async () => {
      nodes[0]!.parentElement!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(tooltip()).toBeNull();
    // keyboard: focus the comment's node
    await act(async () => nodes[2]!.focus());
    expect(document.activeElement).toBe(nodes[2]);
    expect(tooltip()?.textContent).toBe('Comment on that post · waiting for your OK');
    await act(async () => {
      nodes[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(tooltip()).toBeNull();
    await act(async () => nodes[1]!.focus());
    expect(tooltip()?.textContent).toBe('Like their post · today');
    await act(async () => nodes[1]!.blur());
    expect(tooltip()).toBeNull();
  });

  it('a click or tap on a node opens the plan', async () => {
    const onOpen = vi.fn();
    const host = await render(
      warmUpProgressSteps({ plan: running(), firstName: 'Sean', now: NOW, tz: TZ }),
      onOpen,
    );
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="warmup-bar-node"]')!.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
