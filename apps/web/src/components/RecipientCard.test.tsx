/**
 * The recipient card on a draft: for someone not in Orbit yet, the name is the link to their LinkedIn with LinkedIn's
 * small logo after it, never a separate "LinkedIn profile" button.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { RecipientCard } from './RecipientCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
});

async function open(props: Parameters<typeof RecipientCard>[0]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <RecipientCard {...props} />
      </MemoryRouter>,
    ),
  );
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-testid="recipient-chip"]')!.click());
  return (id: string) => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

describe('the recipient card', () => {
  it('someone not in Orbit: the name opens their LinkedIn, with the logo, and no separate button', async () => {
    const q = await open({ name: 'Jo Park', linkedinUrl: 'https://www.linkedin.com/in/jo-park' });
    const name = q('recipient-name') as HTMLAnchorElement;
    expect(name.tagName).toBe('A');
    expect(name.href).toBe('https://www.linkedin.com/in/jo-park');
    expect(name.target).toBe('_blank');
    expect(name.textContent).toBe('Jo Park');
    expect(name.querySelector('[data-testid="linkedin-logo"]')).toBeTruthy();
    expect(q('recipient-card')!.textContent).not.toMatch(/LinkedIn profile/);
  });

  it('someone in Orbit: the name is plain and Open profile goes to their page here', async () => {
    const q = await open({
      name: 'Jo Park',
      email: 'jo@beta.io',
      personId: 'p1',
      linkedinUrl: 'https://www.linkedin.com/in/jo-park',
    });
    expect(q('recipient-name')!.tagName).toBe('SPAN');
    expect(q('recipient-profile')!.getAttribute('href')).toBe('/people/p1');
  });
});
