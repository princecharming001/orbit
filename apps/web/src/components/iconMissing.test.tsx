import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetLogoCache } from '../engine/logoImage';
import { AppMark } from './IntegrationRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * An app's mark asks the icon service for its picture. When the service has none (it answers 404), the mark falls back
 * to its initials, and the next visit to the page does not ask again (SH-07: five identical 404s in one session).
 */

async function visit() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<AppMark logo="instagram.com">IG</AppMark>));
  return {
    host,
    leave: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

beforeEach(() => resetLogoCache());

describe('an app mark whose icon the service does not have', () => {
  it('asks once, shows the initials, and asks again only after the week is over', async () => {
    const first = await visit();
    const img = first.host.querySelector('img');
    expect(img?.getAttribute('src')).toBe('https://icons.duckduckgo.com/ip3/instagram.com.ico');
    // the service answers 404
    await act(async () => {
      img!.dispatchEvent(new Event('error'));
    });
    expect(first.host.querySelector('img')).toBeNull();
    expect(first.host.textContent).toBe('IG');
    first.leave();

    // the page is opened again: no request for the same icon
    const second = await visit();
    expect(second.host.querySelector('img')).toBeNull();
    expect(second.host.textContent).toBe('IG');
    second.leave();

    // a week and a day later the icon is looked for again
    const real = Date.now;
    Date.now = () => real() + 8 * 86_400_000;
    try {
      const third = await visit();
      expect(third.host.querySelector('img')).not.toBeNull();
      third.leave();
    } finally {
      Date.now = real;
    }
  });
});

describe('an app mark whose logo ships with Orbit', () => {
  it("shows the app's own copy (X) and asks no icon service for it", async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<AppMark logo="x.com">X</AppMark>));
    const src = host.querySelector('img')?.getAttribute('src') ?? '';
    expect(src).toMatch(/logos\/x\.png$/);
    expect(src).not.toContain('duckduckgo');
    act(() => root.unmount());
    host.remove();
  });
});
