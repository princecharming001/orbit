/**
 * Clickjacking (launch audit item 5): inside another site's frame Orbit draws one plain link and nothing else.
 */
import { describe, expect, it } from 'vitest';
import { framedByAnotherSite, showOpenOrbitLink } from './frameGuard';

/** a window as the guard sees it: itself, its top, and both addresses */
function win(opts: { framed: boolean; sameOrigin?: boolean }): Window {
  const self = { location: { origin: 'https://tryorbit.today' } } as unknown as Window & {
    self: unknown;
    top: unknown;
  };
  const top = opts.framed
    ? opts.sameOrigin
      ? { location: { origin: 'https://tryorbit.today' } }
      : {
          // another site's window: reading its address throws, as the browser does
          get location(): Location {
            throw new DOMException(
              'Blocked a frame with origin from accessing a cross-origin frame.',
              'SecurityError',
            );
          },
        }
    : self;
  Object.assign(self, { self, top });
  return self;
}

describe('the frame guard', () => {
  it('lets Orbit start when it is the page itself', () => {
    expect(framedByAnotherSite(win({ framed: false }))).toBe(false);
    // the real window of this test is not framed either
    expect(framedByAnotherSite()).toBe(false);
  });

  it("stops Orbit inside another site's frame", () => {
    expect(framedByAnotherSite(win({ framed: true }))).toBe(true);
  });

  it("lets a frame of Orbit's own origin through", () => {
    expect(framedByAnotherSite(win({ framed: true, sameOrigin: true }))).toBe(false);
  });

  it('draws one plain link that opens Orbit as the whole tab, and nothing else to click', () => {
    document.body.innerHTML =
      '<div id="root"><div class="orbit-splash">loading</div><button>Approve</button></div>';
    showOpenOrbitLink(document, '/orbit/');
    const root = document.getElementById('root')!;
    expect(root.children).toHaveLength(1);
    const link = root.querySelector('a')!;
    expect(link.textContent).toBe('Open Orbit');
    expect(link.target).toBe('_top');
    // Orbit's own address, with nothing carried over from the framed one
    expect(new URL(link.href).pathname).toBe('/orbit/');
    expect(link.href).not.toMatch(/[?#]/);
    expect(root.querySelector('button')).toBeNull();
    expect(root.textContent).toBe('Open Orbit');
  });
});
