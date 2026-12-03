/**
 * CH-22: "Add a note" and "Paste an email" in the "+" menu open a box to type or paste into, not the file picker. A file
 * stays one tap away ("Choose a file instead"), and the resume and LinkedIn items still open the picker.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Composer } from './Composer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let attached: { file: File; kind: string; said?: string }[];
let picker: ReturnType<typeof vi.spyOn>;

const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(() => (el as HTMLElement).click());
/** jsdom has no File.text() */
const textOf = (f: Blob) =>
  new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.readAsText(f);
  });

function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function openMenuItem(name: string) {
  click($('composer-add'));
  const item = [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) =>
    b.textContent?.includes(name),
  );
  expect(item, name).toBeDefined();
  click(item!);
}

beforeEach(async () => {
  attached = [];
  picker = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <Composer
          onSend={() => {}}
          onStop={() => {}}
          onAttach={(file, kind, said) => attached.push({ file, kind, said })}
          running={false}
          mode="llm"
          needsNetwork={false}
        />
      </MemoryRouter>,
    );
  });
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host.remove();
  picker.mockRestore();
});

describe('the + menu: a note and an email are typed or pasted', () => {
  it('Add a note opens a box to type in, and no file picker', async () => {
    await openMenuItem('Add a note');
    expect(picker).not.toHaveBeenCalled();
    expect($('typed-box')).not.toBeNull();
    expect($('attach-menu')).toBeNull();
    expect(host.textContent).toContain('Add a note');
    expect(($('typed-input') as HTMLTextAreaElement).placeholder).toMatch(/Who you talked to/);
    // the box has the focus, so typing starts at once
    expect(document.activeElement).toBe($('typed-input'));
  });

  it('Save note waits for words, then hands them over as a typed note and closes the box', async () => {
    await openMenuItem('Add a note');
    const save = $('typed-save') as HTMLButtonElement;
    expect(save.textContent).toBe('Save note');
    expect(save.disabled).toBe(true);
    typeInto($('typed-input') as HTMLTextAreaElement, '   ');
    expect(save.disabled).toBe(true);
    typeInto($('typed-input') as HTMLTextAreaElement, 'Talked with Priya. She offered to refer me.');
    expect(save.disabled).toBe(false);
    click(save);
    expect(attached).toHaveLength(1);
    expect(attached[0]!.kind).toBe('note');
    expect(attached[0]!.said).toBe('Note: Talked with Priya. She offered to refer me.');
    expect(await textOf(attached[0]!.file)).toBe('Talked with Priya. She offered to refer me.');
    expect($('typed-box')).toBeNull();
  });

  it('Paste an email is the same box with its own words', async () => {
    await openMenuItem('Paste an email');
    expect($('typed-box')!.textContent).toContain('Paste the email');
    expect(($('typed-input') as HTMLTextAreaElement).placeholder).toBe('Paste the whole email here.');
    typeInto($('typed-input') as HTMLTextAreaElement, 'From: maya@example.com\n\nThanks for the chat.');
    click($('typed-save'));
    expect(attached[0]).toMatchObject({ kind: 'email', said: expect.stringMatching(/^Email: From: maya/) });
  });

  it('Cancel and Escape close the box and send nothing', async () => {
    await openMenuItem('Add a note');
    typeInto($('typed-input') as HTMLTextAreaElement, 'half a thought');
    click($('typed-cancel'));
    expect($('typed-box')).toBeNull();
    await openMenuItem('Add a note');
    act(() => {
      $('typed-input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect($('typed-box')).toBeNull();
    expect(attached).toHaveLength(0);
  });

  it('a file is still one tap away, and the resume and import items open the picker straight away', async () => {
    await openMenuItem('Add a note');
    click($('typed-file'));
    expect($('typed-box')).toBeNull();
    expect(picker).toHaveBeenCalledTimes(1);
    expect(($('composer-file') as HTMLInputElement).accept).toMatch(/\.txt/);
    await openMenuItem('Upload resume');
    expect(picker).toHaveBeenCalledTimes(2);
    expect($('typed-box')).toBeNull();
    await openMenuItem('Import LinkedIn connections');
    expect(picker).toHaveBeenCalledTimes(3);
  });

  it('the box says nothing with a dash or an exclamation mark', async () => {
    await openMenuItem('Add a note');
    expect($('typed-box')!.textContent).not.toMatch(/[—–!]/);
    expect(($('typed-input') as HTMLTextAreaElement).placeholder).not.toMatch(/[—–!]/);
  });
});
