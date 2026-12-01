/**
 * Clickjacking: another site could draw Orbit in an invisible frame over its own page and get a signed-in student to
 * click Approve or Send without seeing it. The header that forbids framing (`frame-ancestors`) cannot be set from a
 * meta tag, and GitHub Pages sends no headers of ours, so the app checks for itself before it starts: inside another
 * site's frame it draws nothing but a plain link that opens Orbit on its own, and never starts.
 *
 * Orbit frames nothing of its own (the chat's side panel is part of the page, Google sign-in is a redirect and
 * LinkedIn's is a popup: neither is a frame), so nothing legitimate is affected. A frame of Orbit's own origin is let
 * through.
 */

/** True when this window is drawn inside a frame that belongs to another site. */
export function framedByAnotherSite(win: Window = window): boolean {
  try {
    if (win.top === win.self || !win.top) return false;
    // reading the top window's address works only from the same origin; from another site's frame it throws
    return win.top.location.origin !== win.location.origin;
  } catch {
    return true;
  }
}

/** Replace the page with one link that opens Orbit as the whole tab. Nothing else on the page can be clicked. */
export function showOpenOrbitLink(doc: Document = document, base = '/'): void {
  const root = doc.getElementById('root') ?? doc.body;
  root.replaceChildren();
  const link = doc.createElement('a');
  // Orbit's own address, with nothing from the framed address carried over (no path, query or fragment)
  link.href = new URL(base, doc.location?.href ?? 'https://invalid.example/').href;
  link.target = '_top';
  link.rel = 'noopener';
  link.textContent = 'Open Orbit';
  link.setAttribute('data-testid', 'open-orbit');
  Object.assign(link.style, {
    display: 'inline-block',
    margin: '24px',
    font: '15px/1.4 Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#0a0a0a',
    textDecoration: 'underline',
    textUnderlineOffset: '4px',
  });
  root.append(link);
}
