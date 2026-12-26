/**
 * The card for a message started and not sent: a kept follow-up shows three steps and one sentence, any other draft
 * keeps one plain line, and both show the words as a quote.
 */
import { afterAcceptHash, DRAFT_ACCEPTED, DRAFT_AFTER_ACCEPT, type OutboundMessage } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DraftWaitCard, keptSteps } from './DraftWaitCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const BODY = 'Thanks for connecting, Stella. Would you have 15 minutes?';
const draft = (over: Partial<OutboundMessage> = {}) =>
  ({
    id: 'o1',
    channel: 'linkedin',
    status: 'draft',
    error: DRAFT_AFTER_ACCEPT,
    bodyDraft: BODY,
    ...over,
  }) as OutboundMessage;
const stella = { firstName: 'Stella', linkedinConnectedOn: undefined };

function draw(d: OutboundMessage, person = stella) {
  const onOpen = vi.fn();
  const onDiscard = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <DraftWaitCard
        draft={d}
        person={person}
        plainLine="Message you started 3 days ago, not sent yet."
        openLabel="Open it"
        onOpen={onOpen}
        onDiscard={onDiscard}
      />,
    ),
  );
  return { el: host, onOpen, onDiscard };
}

describe('keptSteps', () => {
  it('a request sent and approved: they accept next, then it goes on its own', () => {
    const d = draft({
      afterAccept: { hash: afterAcceptHash(BODY), approvedAt: new Date().toISOString() },
    } as Partial<OutboundMessage>);
    const k = keptSteps(d, stella)!;
    expect(k.steps.map((s) => [s.label, s.state])).toEqual([
      ['Request sent', 'done'],
      ['Stella accepts', 'now'],
      ['Goes on its own', 'next'],
    ]);
    expect(k.caption).toBe('Goes on its own about 5 minutes after Stella accepts.');
  });

  it('taken off the pipeline: approved or not, it waits for the student, and says why', () => {
    const d = draft({
      afterAccept: { hash: afterAcceptHash(BODY), approvedAt: new Date().toISOString() },
    } as Partial<OutboundMessage>);
    const k = keptSteps(d, stella, true)!;
    expect(k.steps[2]).toEqual({ label: 'You send it', state: 'next' });
    expect(k.caption).toBe('Off your pipeline, so you send it once Stella accepts.');
    expect(k.tone).toBe('tap');
  });

  it('never approved: it waits for the student after they accept', () => {
    const k = keptSteps(draft(), stella)!;
    expect(k.steps[2]).toEqual({ label: 'You send it', state: 'next' });
    expect(k.caption).toBe('Waits until Stella accepts.');
  });

  it('accepted: the message is the step that is on', () => {
    const k = keptSteps(draft({ error: DRAFT_ACCEPTED }), stella)!;
    expect(k.steps.map((s) => s.state)).toEqual(['done', 'done', 'now']);
    expect(k.caption).toBe('Stella accepted your request. Your message is ready.');
  });

  it('is nothing for an ordinary draft', () => {
    expect(keptSteps(draft({ error: undefined }), stella)).toBeUndefined();
  });

  it('says no dash and no exclamation mark', () => {
    for (const d of [draft(), draft({ error: DRAFT_ACCEPTED })]) {
      const k = keptSteps(d, stella)!;
      for (const t of [k.caption, ...k.steps.map((s) => s.label)]) expect(t).not.toMatch(/[—–!]/);
    }
  });
});

describe('the card', () => {
  it('shows the steps, the sentence and the words as a quote', () => {
    const { el } = draw(draft());
    expect(el.querySelector('[data-testid="person-wait-steps"]')?.textContent).toContain('Stella accepts');
    expect(el.querySelector('[data-testid="person-wait-caption"]')?.textContent).toBe(
      'Waits until Stella accepts.',
    );
    expect(el.querySelector('blockquote')?.textContent).toBe(BODY);
  });

  it('keeps one plain line for an ordinary draft', () => {
    const { el } = draw(draft({ error: undefined }));
    expect(el.querySelector('[data-testid="person-wait-steps"]')).toBeNull();
    expect(el.textContent).toContain('Message you started 3 days ago, not sent yet.');
    expect(el.querySelector('blockquote')?.textContent).toBe(BODY);
  });

  it('opens on a click and discards on its own link', () => {
    const { el, onOpen, onDiscard } = draw(draft());
    act(() => el.querySelector<HTMLElement>('[data-testid="person-continue-draft"]')!.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
    act(() => el.querySelector<HTMLElement>('[data-testid="person-discard-draft"]')!.click());
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});
