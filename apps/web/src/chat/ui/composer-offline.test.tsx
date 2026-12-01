/**
 * The composer while there is no connection (launch audit item 7): it says why Send waits and keeps the message, and
 * what is typed and not sent survives a reload, per chat.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetOnlineForTests } from '../../state/useOnline';
import { Composer, OFFLINE_HINT } from './Composer';
import { readComposerDraft, writeComposerDraft } from './composerDraft';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let sent: string[];

function browser(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const input = () => $('composer-input') as HTMLTextAreaElement;

/** Types into a React-controlled field the way a person would. */
function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(input(), value);
  input().dispatchEvent(new Event('input', { bubbles: true }));
}

async function render(props: { draftKey?: string; needsNetwork?: boolean; mode?: 'llm' | 'router' } = {}) {
  if (root) act(() => root!.unmount());
  host?.remove();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <Composer
          onSend={(t) => sent.push(t)}
          onStop={() => {}}
          onAttach={() => {}}
          running={false}
          mode={props.mode ?? 'llm'}
          draftKey={props.draftKey}
          needsNetwork={props.needsNetwork ?? true}
        />
      </MemoryRouter>,
    );
  });
}

beforeEach(() => {
  sent = [];
  sessionStorage.clear();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  resetOnlineForTests();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  resetOnlineForTests();
});

describe('the composer offline', () => {
  it('says why Send waits, keeps the message, and sends it once the connection is back', async () => {
    await render();
    await act(async () => type('did Priya reply?'));
    expect($('composer-offline')).toBeNull();
    await act(async () => browser(false));
    expect($('composer-offline')!.textContent).toBe(
      "You're offline. What you type stays here until you're back.",
    );
    expect(OFFLINE_HINT).not.toMatch(/[—–!]/);
    const send = $('composer-send') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.title).toBe(OFFLINE_HINT);
    // Enter does not send it into an error either: it stays in the box
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(sent).toEqual([]);
    expect(input().value).toBe('did Priya reply?');
    await act(async () => browser(true));
    expect($('composer-offline')).toBeNull();
    expect(($('composer-send') as HTMLButtonElement).disabled).toBe(false);
    await act(async () => $('composer-send')!.click());
    expect(sent).toEqual(['did Priya reply?']);
    expect(input().value).toBe('');
  });

  it('a chat that answers from this browser alone keeps working offline', async () => {
    await render({ needsNetwork: false, mode: 'router' });
    await act(async () => browser(false));
    await act(async () => type('show my pipeline'));
    expect($('composer-offline')).toBeNull();
    await act(async () => $('composer-send')!.click());
    expect(sent).toEqual(['show my pipeline']);
  });
});

describe('what is typed and not sent', () => {
  it('survives a reload, and is gone once it is sent', async () => {
    await render({ draftKey: 'u1:conv_a' });
    await act(async () => type('half a thought about Evercore'));
    expect(readComposerDraft('u1:conv_a')).toBe('half a thought about Evercore');
    // the page reloads: a new composer for the same chat
    await render({ draftKey: 'u1:conv_a' });
    expect(input().value).toBe('half a thought about Evercore');
    await act(async () => $('composer-send')!.click());
    expect(sent).toEqual(['half a thought about Evercore']);
    expect(readComposerDraft('u1:conv_a')).toBe('');
    await render({ draftKey: 'u1:conv_a' });
    expect(input().value).toBe('');
  });

  it('is kept per chat: opening another chat shows that chat’s own words', async () => {
    writeComposerDraft('u1:conv_b', 'for the other chat');
    await render({ draftKey: 'u1:conv_a' });
    await act(async () => type('for this chat'));
    // the same composer, another chat
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <Composer
            onSend={() => {}}
            onStop={() => {}}
            onAttach={() => {}}
            running={false}
            mode="llm"
            draftKey="u1:conv_b"
          />
        </MemoryRouter>,
      );
    });
    expect(input().value).toBe('for the other chat');
    expect(readComposerDraft('u1:conv_a')).toBe('for this chat');
  });

  it('a temporary chat keeps nothing', async () => {
    await render({ draftKey: undefined });
    await act(async () => type('not to be kept'));
    expect(sessionStorage.length).toBe(0);
  });

  it('storage that is blocked or full never breaks typing', async () => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    try {
      await render({ draftKey: 'u1:conv_a' });
      await act(async () => type('still typing'));
      expect(input().value).toBe('still typing');
      expect(() => writeComposerDraft('k', 'x')).not.toThrow();
    } finally {
      Storage.prototype.setItem = real;
    }
    expect(readComposerDraft(undefined)).toBe('');
  });
});
