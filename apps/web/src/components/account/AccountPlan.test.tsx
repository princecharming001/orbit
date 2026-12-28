// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db/schema';
import { SessionProvider } from '../../state/session';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import { ToastProvider } from '../../ui';
import { AccountSection } from './AccountSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the Account page', () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });
  afterEach(async () => {
    act(() => root.unmount());
    host.remove();
    await leaveFakeApi();
  });
  const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const open = async (state: Record<string, unknown>) => {
    const { api } = await signInToFakeApi();
    Object.assign(api.state, state);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SessionProvider>
            <ToastProvider>
              <AccountSection />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await vi.waitFor(() => expect(api.routes()).toContain('/membership'));
      await new Promise((r) => setTimeout(r, 50));
    });
  };

  it('says what they pay, where to cancel, and that deleting the account does not stop it', async () => {
    const manageUrl = 'https://billing.stripe.com/p/login/x';
    await open({ plan: { months: 6, cents: 15000, manageUrl } });
    expect(q('settings-plan')?.textContent).toBe('$150 every 6 months');
    expect(q('settings-plan-manage')?.getAttribute('href')).toBe(manageUrl);
    await act(async () => q('settings-delete-open')!.click());
    expect(q('settings-delete-plan')?.textContent).toBe(
      'It does not stop your payments. Cancel your plan first.',
    );
    expect(q('settings-delete-plan')?.querySelector('a')?.getAttribute('href')).toBe(manageUrl);
  });

  it('is one star for each thing to do, with the policies in the same row', async () => {
    await open({});
    const row = q('settings-sign-out')!.closest('ul')!;
    expect([...row.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Sign out',
      'My data',
      'Privacy',
      'Terms',
      'Delete',
    ]);
    expect(row.querySelectorAll('picture source[media*="reduced-motion"]')).toHaveLength(5);
    expect(q('settings-privacy-policy')?.getAttribute('href')).toMatch(/privacy\/$/);
    expect(q('settings-terms')?.getAttribute('href')).toMatch(/terms\/$/);
    // the chat's "delete my data" points here
    expect(document.querySelector('#danger-zone')?.contains(q('settings-delete-open'))).toBe(true);
    expect(q('settings-delete-open')?.getAttribute('aria-label')).toBe('Delete account');
  });

  it('shows nothing about paying to a member with no plan', async () => {
    await open({});
    expect(q('settings-plan')).toBeNull();
    await act(async () => q('settings-delete-open')!.click());
    expect(q('settings-delete-plan')).toBeNull();
  });
});
