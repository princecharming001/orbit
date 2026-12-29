import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const stop = vi.hoisted(() => vi.fn());
vi.mock('../integrations/emailStop', () => ({ stopEmails: stop }));

import { EmailStopPage } from './EmailStop';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement;
async function open(search: string) {
  window.history.replaceState(null, '', `/email/stop${search}`);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <EmailStopPage />
      </MemoryRouter>,
    ),
  );
}
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  stop.mockReset();
});

describe('Unsubscribe', () => {
  it('turns the emails off as it opens, says so, and takes the code out of the address', async () => {
    stop.mockResolvedValue('friends');
    await open('?t=abc.def');
    expect(host.querySelector('h1')?.textContent).toBe('You’re unsubscribed');
    expect(stop.mock.calls).toEqual([['abc.def']]);
    expect(window.location.search).toBe('');
  });

  it('says every email is off when the code was for all of them', async () => {
    stop.mockResolvedValue('emails');
    await open('?t=abc.def');
    expect(host.textContent).toContain('Orbit won’t email you. To get some back');
    expect(host.querySelector('a[href="/settings/profile#emails"]')).toBeTruthy();
  });

  it('says when it did not work and where to do it instead', async () => {
    stop.mockResolvedValue(false);
    await open('');
    expect(host.querySelector('h1')?.textContent).toBe('That didn’t work');
    expect(host.querySelector('a[href="/settings"]')).toBeTruthy();
  });
});
