import type { FriendIntroAsk, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../ui';
import { AsksCard } from './AsksCard';

const me = { id: 'me' } as unknown as User;
const ask = (id: string, p: Partial<FriendIntroAsk> = {}): FriendIntroAsk => ({
  id,
  friendshipId: 'f1',
  askerUserId: 'me',
  askerName: 'Maya Chen',
  friendUserId: 'ana',
  friendName: 'Ana Okafor',
  targetPersonId: `t-${id}`,
  targetName: 'Dan Lee',
  targetCompany: 'Stripe',
  askerPersonId: null,
  note: 'Fifteen minutes on payments?',
  status: 'asked',
  createdAt: new Date().toISOString(),
  answeredAt: null,
  forwardedDraftId: null,
  ...p,
});
const toMe = (id: string, p: Partial<FriendIntroAsk> = {}) =>
  ask(id, { askerUserId: 'ana', askerName: 'Ana Okafor', friendUserId: 'me', friendName: 'Maya Chen', ...p });

let root: Root;
let box: HTMLDivElement;
const q = (id: string) => [...box.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const show = (
  received: FriendIntroAsk[],
  mine: FriendIntroAsk[],
  onRespond = vi.fn(async () => undefined),
  onSend = vi.fn(async (_: FriendIntroAsk) => undefined),
) => {
  act(() =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <AsksCard
            received={received}
            mine={mine}
            friends={[]}
            user={me}
            onRespond={onRespond}
            onSend={onSend}
          />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  return onRespond;
};
const on = () => box.querySelector('[aria-selected="true"]')?.textContent;

describe('AsksCard', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    box = document.body.appendChild(document.createElement('div'));
    root = createRoot(box);
  });
  afterEach(() => {
    act(() => root.unmount());
    box.remove();
  });

  it('opens on what the student asked when nobody asked them, and the other tab says so', () => {
    show([], [ask('a')]);
    expect(on()).toBe('You asked 1');
    expect(q('friend-ask-mine')[0]!.textContent).toContain('Stripe, through Ana');
    act(() => q('friend-asks-tab-received')[0]!.click());
    expect(q('friend-asks-empty')[0]!.textContent).toBe('No one yet');
  });

  it('opens on an ask that waits for the student, and stays there once it is answered', () => {
    const respond = show([toMe('r')], [ask('a')]);
    expect(on()).toBe('Asked you 1');
    act(() => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Not this one')!.click());
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ id: 'r' }), 'decline');
    show([toMe('r', { status: 'declined', answeredAt: new Date().toISOString() })], [ask('a')]);
    expect(on()).toBe('Asked you 1');
    expect(q('friend-ask-status')[0]!.textContent).toContain('Not this time');
  });

  // a row read "Asked" for an ask that had only been saved in Orbit: nothing had gone anywhere the friend would see it
  it('says where the ask went: Orbit only, with LinkedIn one press away, or sent on LinkedIn', async () => {
    const onSend = vi.fn(async (_: FriendIntroAsk) => undefined);
    show([], [ask('a')], undefined, onSend);
    expect(q('friend-ask-status')[0]!.textContent).toMatch(/^In Orbit only/);
    await act(async () => q('friend-ask-linkedin-send')[0]!.click());
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    // the press sends; it does not open the note
    expect(q('friend-ask-note-text')).toHaveLength(0);
    show([], [ask('a', { sent: { channel: 'linkedin', at: new Date().toISOString() } })]);
    expect(q('friend-ask-status')[0]!.textContent).toMatch(/^Sent on LinkedIn/);
    expect(q('friend-ask-linkedin-send')).toHaveLength(0);
  });

  it('says forwarded only of a forward that left, on both sides', () => {
    const yes = { status: 'forwarded' as const, answeredAt: new Date().toISOString(), forwardedDraftId: 'd' };
    show([toMe('r', { ...yes, forwardSent: false })], [ask('a', { ...yes, forwardSent: false })]);
    expect(q('friend-ask-status')[0]!.textContent).toBe('Said yes, not sent yet');
    act(() => q('friend-asks-tab-received')[0]!.click());
    expect(q('friend-ask-status')[0]!.textContent).toBe('In your Drafts, not sent');
    show([], [ask('a', { ...yes, forwardSent: true })]);
    act(() => q('friend-asks-tab-mine')[0]!.click());
    expect(q('friend-ask-status')[0]!.textContent).toMatch(/^Forwarded/);
    expect(q('friend-ask-mine')[0]!.textContent).toContain('Thank Ana when Dan replies');
  });

  it('a settled row opens on its note, and a long list shows six first', () => {
    show(
      [],
      Array.from({ length: 9 }, (_, i) => ask(`a${i}`)),
    );
    expect(q('friend-ask-mine')).toHaveLength(6);
    expect(q('friend-ask-note-text')).toHaveLength(0);
    act(() => q('friend-ask-open')[0]!.click());
    expect(q('friend-ask-note-text')[0]!.textContent).toBe('Fifteen minutes on payments?');
    act(() => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Show all 9')!.click());
    expect(q('friend-ask-mine')).toHaveLength(9);
  });
});
