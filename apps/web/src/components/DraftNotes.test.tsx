import type { OutboundMessage, User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const writeOnServer = vi.fn(async (..._a: unknown[]) => undefined);
// one snapshot each, as a live value gives: a new one per read would re-render for ever
const still = vi.hoisted(() => ({ failed: new Set<string>(), writing: new Map<string, never>() }));

vi.mock('../engine/serverWords', () => ({
  awaitsWords: () => false,
  serverCanWrite: () => true,
  wordsFailed: { subscribe: () => () => undefined, get: () => still.failed },
  wordsWhenOpened: async () => undefined,
  writeOnServer: (...a: unknown[]) => writeOnServer(...a),
  wroteSince: async () => false,
}));
vi.mock('../engine/draftLater', () => ({
  draftsInWriting: { subscribe: () => () => undefined, get: () => still.writing },
}));
vi.mock('dexie-react-hooks', () => ({ useLiveQuery: () => undefined }));

import { DraftNotes } from './DraftNotes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let unmount: (() => void) | undefined;
beforeEach(() => writeOnServer.mockClear());
afterEach(() => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
});

const BODY =
  'Hi Tasha,\n\nI graduate in May 2028. I can go over work authorization on a call.\n\nThanks,\nDev';
const draft = (plan: OutboundMessage['plan']) =>
  ({ id: 'd1', personId: 'p1', status: 'draft', bodyDraft: BODY, plan }) as unknown as OutboundMessage;
const user = { id: 'u1' } as User;

async function mount(d: OutboundMessage, body = BODY) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => act(() => root.unmount());
  await act(async () =>
    root.render(<DraftNotes draft={d} user={user} first="Tasha" body={body} setBody={() => undefined} />),
  );
}
const q = (sel: string) => document.body.querySelector(sel) as HTMLElement | null;
const type = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('what Orbit did not know, under a draft that is whole', () => {
  const NOTE = "Orbit doesn't know whether you are authorized to work in the US, so this leaves it open";

  it('says what was left open and offers to add it, without asking for anything', async () => {
    await mount(draft({ note: NOTE } as OutboundMessage['plan']));
    const row = q('[data-testid="draft-unknown"]')!;
    expect(row.textContent).toContain(`${NOTE}.`);
    expect(row.textContent).toContain('Add it');
    // nothing to fill in until they choose to
    expect(q('[data-testid="draft-unknown-input"]')).toBeNull();
    expect(q('[data-testid="draft-question"]')).toBeNull();
    expect(writeOnServer).not.toHaveBeenCalled();
  });

  it('one line from the student has the draft written again with it', async () => {
    await mount(draft({ note: NOTE } as OutboundMessage['plan']));
    await act(async () => (q('[data-testid="draft-unknown"] button') as HTMLElement).click());
    await type(q('[data-testid="draft-unknown-input"]') as HTMLInputElement, 'yes, I am a US citizen');
    await act(async () => q('[data-testid="draft-unknown-add"]')!.click());
    expect(writeOnServer).toHaveBeenCalledTimes(1);
    expect(writeOnServer.mock.calls[0]![2]).toEqual({
      again: true,
      inputs: { answer: 'whether you are authorized to work in the US: yes, I am a US citizen' },
    });
  });

  it('is only a plain line once the student has edited the words themselves', async () => {
    await mount(draft({ note: NOTE } as OutboundMessage['plan']), `${BODY} Talk soon.`);
    expect(q('[data-testid="draft-unknown"]')).toBeNull();
    expect(q('[data-testid="draft-reason"]')!.textContent).toBe(`${NOTE}.`);
  });
});
