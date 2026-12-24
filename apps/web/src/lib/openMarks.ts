/**
 * When Orbit opened, in the browser's own timeline: `orbit:frame` once the sidebar and the page's outline are on
 * screen, `orbit:usable` once the page itself is. The speed numbers (lib/speed.ts) read them later, and so does anyone
 * with the browser's performance panel open.
 */
let marked = false;

export function markOpening(): void {
  // a tab opened behind another is not drawn until it is looked at: its time says nothing
  if (marked || typeof performance.mark !== 'function' || document.hidden) return;
  marked = true;
  requestAnimationFrame(() => {
    performance.mark('orbit:frame');
    const look = () => {
      if (document.hidden) return;
      if (document.querySelector('main [data-testid="page-loading"]'))
        return void requestAnimationFrame(look);
      performance.mark('orbit:usable');
    };
    requestAnimationFrame(look);
  });
}
