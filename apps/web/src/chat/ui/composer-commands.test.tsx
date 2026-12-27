/**
 * Commands in the message box (docs/plan/47-outreach-commands.md §4.1 to §4.3): the list over the box while a name is
 * typed, the fixed token once it is a command, and what is stored and sent, which is always the whole text.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SLASH_COMMANDS, type SlashCommand } from '../commands';
import { Composer } from './Composer';
import { readComposerDraft, writeComposerDraft } from './composerDraft';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'u1:new';
let host: HTMLDivElement;
let root: Root | undefined;
let sent: string[];

const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const box = () => $('composer-input') as HTMLTextAreaElement;
const menu = () => $('command-menu');
const token = () => $('command-token');
const stored = () => readComposerDraft(KEY);
const click = (el: Element | null) => act(() => (el as HTMLElement).click());
const rows = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const activeRow = () => rows().find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.testid;

/** the box as a browser leaves it after an edit: its whole value, and the caret (at the end unless said) */
function type(value: string, at = value.length) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(box(), value);
    box().setSelectionRange(at, at);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
/** true when nothing took the key, so the browser would do what it always does with it */
function press(key: string, init: KeyboardEventInit = {}) {
  let left = true;
  act(() => {
    left = box().dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  });
  return left;
}
const compose = (kind: 'compositionstart' | 'compositionend') =>
  act(() => {
    box().dispatchEvent(new CompositionEvent(kind, { bubbles: true }));
  });

async function mount(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <Composer
          onSend={(t) => sent.push(t)}
          onStop={() => {}}
          onAttach={() => {}}
          running={false}
          mode="llm"
          draftKey={KEY}
          autoFocus
          {...props}
        />
      </MemoryRouter>,
    );
  });
}

beforeEach(async () => {
  sessionStorage.clear();
  sent = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  await mount();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host.remove();
  vi.restoreAllMocks();
});

describe('the list of commands', () => {
  it('opens on a slash with every command, the first one highlighted, and says little', () => {
    expect(menu()).toBeNull();
    type('/');
    expect(menu()!.getAttribute('role')).toBe('listbox');
    expect(rows().map((r) => r.textContent)).toEqual([
      '/emailEmail a list of people',
      '/linkedinMessage a list on LinkedIn',
      '/fbTell us what you think of Orbit',
    ]);
    expect(menu()!.textContent).toBe(
      '/emailEmail a list of people/linkedinMessage a list on LinkedIn/fbTell us what you think of Orbit',
    );
    expect(menu()!.querySelector('svg')).toBeNull();
    expect(menu()!.textContent).not.toMatch(/[—–!]/);
    expect(activeRow()).toBe('command-row-email');
  });

  it('filters as the name is typed, in any case, and closes at a space or a name nobody has', () => {
    type('/li');
    expect(rows().map((r) => r.dataset.testid)).toEqual(['command-row-linkedin']);
    type('/LI');
    expect(rows()).toHaveLength(1);
    type('/lx');
    expect(menu()).toBeNull();
    type('/li ');
    expect(menu()).toBeNull();
    type('see /li');
    expect(menu()).toBeNull();
  });

  it('a command without words of its own in the list shows its description', () => {
    const extra: SlashCommand = {
      name: 'zed',
      title: 'Zed',
      description: 'What zed does',
      argHint: '',
      needsArgs: false,
      run: async () => {},
    };
    (SLASH_COMMANDS as SlashCommand[]).push(extra);
    try {
      type('/z');
      expect(rows()[0]!.textContent).toBe('/zedWhat zed does');
      // one that needs no words runs as it is picked
      press('Enter');
      expect(sent).toEqual(['/zed']);
      expect(box().value).toBe('');
      expect(token()).toBeNull();
    } finally {
      (SLASH_COMMANDS as SlashCommand[]).pop();
    }
  });

  it('Up and Down move the highlight and go round, and the box points at the row', () => {
    type('/');
    const points = () => document.getElementById(box().getAttribute('aria-activedescendant')!);
    expect(box().getAttribute('aria-controls')).toBe(menu()!.id);
    expect(points()).toBe($('command-row-email'));
    expect(press('ArrowDown')).toBe(false);
    expect(activeRow()).toBe('command-row-linkedin');
    expect(points()).toBe($('command-row-linkedin'));
    expect($('command-row-linkedin')!.className).toContain('bg-canvas-2');
    expect($('command-row-email')!.className).not.toContain('bg-canvas-2');
    press('ArrowDown');
    expect(activeRow()).toBe('command-row-fb');
    press('ArrowDown');
    expect(activeRow()).toBe('command-row-email');
    press('ArrowUp');
    expect(activeRow()).toBe('command-row-fb');
    type('/l');
    expect(activeRow()).toBe('command-row-linkedin');
    type('');
    expect(box().hasAttribute('aria-activedescendant')).toBe(false);
  });

  it.each(['Enter', 'Tab'])('%s picks the highlighted command and sends nothing', (key) => {
    type('/');
    press('ArrowDown');
    expect(press(key)).toBe(false);
    expect(sent).toEqual([]);
    expect(stored()).toBe('/linkedin ');
    expect(token()!.textContent).toBe('/linkedin');
    expect(box().value).toBe('');
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it('a click picks too, and the press leaves the focus in the box', () => {
    type('/em');
    const row = $('command-row-email')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => {
      row.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    click(row);
    expect(stored()).toBe('/email ');
    expect(document.activeElement).toBe(box());
  });

  it('Shift and Tab still leaves the box', () => {
    type('/em');
    expect(press('Tab', { shiftKey: true })).toBe(true);
    expect(stored()).toBe('/em');
  });

  it('Escape closes it, keeps the text, and it stays closed for that name', () => {
    type('/e');
    press('Escape');
    expect(menu()).toBeNull();
    expect(box().value).toBe('/e');
    type('/em');
    expect(menu()).toBeNull();
    type('');
    type('/e');
    expect(menu()).not.toBeNull();
  });

  it('a press elsewhere on the page closes it', () => {
    type('/e');
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(menu()).toBeNull();
    expect(box().value).toBe('/e');
  });

  it('with no match Enter sends the text as an ordinary message', () => {
    type('/etc/hosts');
    expect(menu()).toBeNull();
    press('Enter');
    type('/nope');
    press('Enter');
    expect(sent).toEqual(['/etc/hosts', '/nope']);
    expect(stored()).toBe('');
  });

  it('Enter that ends a composition picks nothing', () => {
    type('/em');
    press('Enter', { isComposing: true });
    press('Enter', { keyCode: 229 } as KeyboardEventInit);
    expect(stored()).toBe('/em');
    expect(menu()).not.toBeNull();
  });
});

describe('the "+" menu', () => {
  const openFromPlus = () => {
    click($('composer-add'));
    expect($('attach-commands')!.textContent!.trim()).toBe('Commands');
    click($('attach-commands'));
  };

  it('Commands types the slash and opens the list', () => {
    openFromPlus();
    expect($('attach-menu')).toBeNull();
    expect(box().value).toBe('/');
    expect(menu()).not.toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it('words already in the box become the words of the command', () => {
    type('20 investors');
    openFromPlus();
    expect(rows()).toHaveLength(3);
    expect(box().selectionStart).toBe(1);
    press('Enter');
    expect(stored()).toBe('/email 20 investors');
    expect(box().value).toBe('20 investors');
    // and one command can be changed for the other
    openFromPlus();
    press('ArrowDown');
    press('Enter');
    expect(stored()).toBe('/linkedin 20 investors');
  });

  it('closing it loses none of those words', () => {
    type('20 investors');
    openFromPlus();
    press('Escape');
    expect(menu()).toBeNull();
    expect(box().value).toBe('/ 20 investors');
    openFromPlus();
    expect(box().value).toBe('/ 20 investors');
    expect(menu()).not.toBeNull();
  });
});

describe('the command in the box', () => {
  const LOOK = ['font-semibold', 'text-accent'];
  const has = (el: HTMLElement) => LOOK.every((c) => el.classList.contains(c));

  it('a name being typed takes the look, and a slash that is no command does not', () => {
    type('/em');
    expect(has(box())).toBe(true);
    expect(token()).toBeNull();
    type('/etc');
    expect(has(box())).toBe(false);
    type('hello');
    expect(has(box())).toBe(false);
  });

  it('with its space it is a token: the box holds the words, the text is stored whole', () => {
    type('/email ');
    expect(has(token()!)).toBe(true);
    expect(token()!.textContent).toBe('/email');
    expect(has(box())).toBe(false);
    expect(box().value).toBe('');
    expect(box().placeholder).toBe('20 seed investors in fintech');
    type('20 investors\nin fintech');
    expect(box().value).toBe('20 investors\nin fintech');
    expect(stored()).toBe('/email 20 investors\nin fintech');
    press('Enter');
    expect(sent).toEqual(['/email 20 investors\nin fintech']);
    expect(token()).toBeNull();
    expect(box().placeholder).toBe('Message Orbit');
  });

  it('the first line starts where the token ends, again once the font is in, and not after it is gone', async () => {
    let width = 48.5;
    let fontIn = () => {};
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: new Promise<void>((done) => (fontIn = done)) },
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ width, top: 0 }) as DOMRect,
    );
    try {
      type('/email ');
      expect(box().style.textIndent).toBe('48.5px');
      width = 52;
      await act(async () => fontIn());
      expect(box().style.textIndent).toBe('52px');
      press('Backspace');
      expect(box().style.textIndent).toBe('');
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('it scrolls away with the first line', () => {
    type('/email a');
    act(() => {
      box().scrollTop = 30;
      box().dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(token()!.parentElement!.style.transform).toBe('translateY(-30px)');
  });

  it('is not sent without words: not by Enter, and there is no Send', () => {
    type('/email ');
    expect(press('Enter')).toBe(false);
    expect($('composer-send')).toBeNull();
    type('   ');
    press('Enter');
    expect($('composer-send')).toBeNull();
    // nor as a bare name, with the list closed
    press('Backspace');
    type('');
    expect(sent).toEqual([]);
    type('who');
    expect($('composer-send')).not.toBeNull();
  });

  it('a bare name is not sent either once the list is closed', () => {
    type('/email');
    press('Escape');
    press('Enter');
    expect(sent).toEqual([]);
    expect(box().value).toBe('/email');
    expect($('composer-send')).toBeNull();
  });

  it('Backspace at the very start turns it back into typed text, and the list opens again', () => {
    type('/email ');
    expect(press('Backspace')).toBe(false);
    expect(token()).toBeNull();
    expect(box().value).toBe('/email');
    expect(box().selectionStart).toBe(6);
    expect(menu()).not.toBeNull();
    expect(stored()).toBe('/email');
  });

  it('with words after it, Backspace takes only the space, and a space brings the token back', () => {
    type('/email 20 investors');
    // anywhere else it is an ordinary Backspace
    expect(press('Backspace')).toBe(true);
    box().setSelectionRange(0, 2);
    expect(press('Backspace')).toBe(true);
    box().setSelectionRange(0, 0);
    expect(press('Backspace')).toBe(false);
    expect(box().value).toBe('/email20 investors');
    expect(box().selectionStart).toBe(6);
    type('/email 20 investors', 7);
    expect(token()!.textContent).toBe('/email');
    expect(box().value).toBe('20 investors');
    expect(box().selectionStart).toBe(0);
  });

  it('a whole command pasted after the token does not double the name', () => {
    type('/email ');
    type('/email 20 investors');
    expect(stored()).toBe('/email 20 investors');
    expect(box().value).toBe('20 investors');
    type('/linkedin alumni');
    expect(stored()).toBe('/linkedin alumni');
    expect(token()!.textContent).toBe('/linkedin');
    // in front of words, the caret stays after what was pasted
    type('/email new alumni', 11);
    expect(box().value).toBe('new alumni');
    expect(box().selectionStart).toBe(4);
  });

  it('nothing changes under an open composition, and the token comes when it ends', () => {
    type('/email');
    compose('compositionstart');
    type('/email に');
    expect(token()).toBeNull();
    expect(box().value).toBe('/email に');
    compose('compositionend');
    expect(token()!.textContent).toBe('/email');
    expect(box().value).toBe('に');
    expect(box().selectionStart).toBe(1);
    expect(stored()).toBe('/email に');
    // and one begun after the token keeps it
    compose('compositionstart');
    type('に日');
    expect(token()).not.toBeNull();
    expect(box().value).toBe('に日');
    press('Backspace', { isComposing: true });
    compose('compositionend');
    expect(stored()).toBe('/email に日');
  });

  it('an unsent command comes back as a token after a reload', async () => {
    act(() => root!.unmount());
    writeComposerDraft(KEY, '/linkedin 10 alumni');
    await mount();
    expect(token()!.textContent).toBe('/linkedin');
    expect(box().value).toBe('10 alumni');
  });
});
