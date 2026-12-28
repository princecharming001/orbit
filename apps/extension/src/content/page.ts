/**
 * Finds its way around a LinkedIn profile without LinkedIn's class names, which are generated and change with every
 * release: by the heading with the person's name, roles, aria-labels, the words on buttons and the shape of the
 * tree. Shared by the button (placement.ts) and the reading of the profile (profile.ts).
 */

/** The profile an address is about, on its own page or with one of LinkedIn's overlays on top of it. */
export function profileSlug(href: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  const m = url.pathname.match(/^\/in\/([^/]+)(?:\/(?:overlay\/.*)?)?$/);
  if (!m) return undefined;
  let slug = m[1]!;
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // an address with a stray % in it: as written
  }
  return slug === 'me' ? undefined : slug;
}

const view = (el: Element) => el.ownerDocument.defaultView!;

/** jsdom lays nothing out; there, everything not hidden by style counts as drawn. */
export function hasLayout(doc: Document): boolean {
  return doc.documentElement.getBoundingClientRect().width > 0;
}

export function visible(el: Element): boolean {
  if (hasLayout(el.ownerDocument)) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    return view(el).getComputedStyle(el).visibility !== 'hidden';
  }
  for (let e: Element | null = el; e; e = e.parentElement) {
    const s = view(e).getComputedStyle(e);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
  }
  return true;
}

export function clean(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** The words of an element as seen: LinkedIn writes many of them twice, once for the eye and once for readers. */
export function words(el: Element): string {
  const seen = el.querySelector('[aria-hidden="true"]');
  const t = seen && clean(seen.textContent);
  return t || clean(el.textContent);
}

/** The person LinkedIn's tab title names: "(3) Ana Li | LinkedIn" → "Ana Li". */
export function titleName(title: string): string | undefined {
  const m = title.match(/^(?:\(\d+\+?\)\s*)?(.+?)\s*\|\s*LinkedIn\s*$/);
  return clean(m?.[1]) || undefined;
}

export function mainOf(doc: Document): Element {
  return doc.querySelector('main, [role="main"]') ?? doc.body;
}

/** Inside a bar that stays on screen while the page scrolls: LinkedIn repeats the name and the buttons there. */
export function inStickyBar(el: Element, main: Element): boolean {
  for (let e: Element | null = el; e && e !== main && e !== el.ownerDocument.body; e = e.parentElement) {
    const p = view(e).getComputedStyle(e).position;
    if (p === 'fixed' || p === 'sticky') return true;
  }
  return false;
}

const ELSEWHERE = 'aside, header, nav, footer, [role="dialog"], [role="banner"], [role="complementary"]';

/** The heading with the person's name, on the card at the top of the profile. */
export function nameHeading(doc: Document): HTMLElement | undefined {
  const main = mainOf(doc);
  const fits = (h: Element) => {
    const out = h.closest(ELSEWHERE);
    return !!clean(h.textContent) && !(out && main.contains(out)) && visible(h) && !inStickyBar(h, main);
  };
  const h1 = [...main.querySelectorAll<HTMLElement>('h1, [role="heading"][aria-level="1"]')].find(fits);
  if (h1) return h1;
  // a layout without a first heading: whatever carries the name in the tab's title
  const name = titleName(doc.title);
  if (!name) return undefined;
  const same = (e: Element) => words(e) === name || clean(e.textContent) === name;
  return (
    [...main.querySelectorAll<HTMLElement>('h2, h3, [role="heading"]')].find((h) => same(h) && fits(h)) ??
    [...main.querySelectorAll<HTMLElement>('p, span, div')].find(
      (e) => e.childElementCount === 0 && same(e) && fits(e),
    )
  );
}

const MORE = /^more(?: actions)?(?: for .+)?$/i;
const IN_MENU = '[role="menu"], [role="listbox"], [role="dialog"], [aria-hidden="true"]';

/** What a student can press: buttons, and links that act as buttons. */
export function actionsIn(el: Element): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>('button, a[href], [role="button"]')].filter(
    (b) => !b.closest(IN_MENU) && !b.closest('[data-orbit-button]') && visible(b),
  );
}

const label = (b: Element) => clean(b.getAttribute('aria-label')) || clean(b.textContent);
export const isMore = (b: Element) => MORE.test(label(b)) || MORE.test(clean(b.textContent));

const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/**
 * The buttons of the person's own card, in page order: after the name, before the next heading, and never the ones
 * of the bar that sticks, of the column at the side or of a post further down.
 */
export function cardActions(doc: Document, heading: HTMLElement): HTMLElement[] {
  const main = mainOf(doc);
  const section = heading.closest('section');
  const next = [...main.querySelectorAll('h2, [role="heading"][aria-level="2"]')].find(
    (h) => h !== heading && after(heading, h) && !section?.contains(h) && visible(h),
  );
  return actionsIn(main).filter((b) => {
    const out = b.closest(ELSEWHERE);
    if (out && main.contains(out)) return false;
    if (!after(heading, b) || heading.contains(b)) return false;
    if (next && !after(b, next)) return false;
    return !inStickyBar(b, main);
  });
}

/** The whole card at the top: the section around the name, or the part of the page that holds the name and its buttons. */
export function topCard(doc: Document, heading: HTMLElement, actions: HTMLElement[]): Element {
  const section = heading.closest('section');
  if (section && mainOf(doc).contains(section)) return section;
  const main = mainOf(doc);
  const last = actions.at(-1);
  let card: Element = heading;
  while (card.parentElement && card.parentElement !== main && !(last && card.contains(last))) {
    card = card.parentElement;
  }
  // the photo is above the name: on up to the last part that is about this person alone
  const others = [...main.querySelectorAll('h1, h2, [role="heading"]')].filter((h) => h !== heading);
  while (
    card.parentElement &&
    card.parentElement !== main &&
    !others.some((h) => card.parentElement!.contains(h))
  ) {
    card = card.parentElement;
  }
  return card;
}
