/**
 * Finds the thing the mascot points at, on whatever page is up. It is given what to look for (a link's address, a
 * setting's selector, or just the words the student used) and looks at the page as it is now: the names of its
 * buttons, fields, tabs, links and headings, the same names a screen reader says. There is no list of places here: a
 * button added tomorrow is found by its name.
 */
import { type Box, onScreen, shared } from './geometry';

export interface Look {
  /** a CSS selector, where the app already has one (a setting's own spot) */
  selector?: string;
  /** a link to this address */
  href?: string;
  /** words on it or naming it */
  words?: string;
  /** the page's own title, when nothing closer is known */
  title?: boolean;
}

/** The mascot's own parts, which it never points at or bumps into. */
export const OWN = '[data-mascot]';

const CONTROLS =
  'button,a[href],input:not([type="hidden"]),select,textarea,summary,[role="button"],[role="tab"],[role="switch"],[role="checkbox"],[role="radio"],[role="menuitem"],[role="option"],[role="slider"],[contenteditable="true"]';
const NAMED = `${CONTROLS},label,legend,h1,h2,h3,h4,h5,th,dt,[role="heading"],[aria-label],[data-testid]`;

/** Words that say nothing about which thing is meant. */
const FILLER = new Set(
  'a an the my your this that these those is are was be do does did can could would should i me we you it its to of on in at for from with and or button buttons link tab page field box option options icon thing place section area here there please show find where what which how point circle highlight click press tap see get go'.split(
    ' ',
  ),
);

const stem = (w: string) => (w.length > 3 ? w.replace(/(ies|es|s)$/, (m) => (m === 'ies' ? 'y' : '')) : w);
export function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]s\b/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(stem);
}
const FILLER_STEMS = new Set([...FILLER].map(stem));
/** The words of a request that name a thing. */
export const telling = (text: string) => wordsOf(text).filter((w) => !FILLER_STEMS.has(w));

export function visible(el: Element): boolean {
  if (el.closest(OWN)) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  if (el.closest('[aria-hidden="true"],[inert]')) return false;
  const check = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility;
  return check ? check.call(el, { opacityProperty: true, visibilityProperty: true }) : true;
}

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Every name a thing goes by, the best first. */
export function namesOf(el: Element): { name: string; weak?: boolean }[] {
  const out: { name: string; weak?: boolean }[] = [];
  const add = (s: string | null | undefined, weak?: boolean) => {
    const name = clean(s);
    if (name && name.length <= 90) out.push(weak ? { name, weak } : { name });
  };
  add(el.getAttribute('aria-label'));
  const by = el.getAttribute('aria-labelledby');
  if (by)
    add(
      by
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' '),
    );
  if ('labels' in el) for (const l of (el as HTMLInputElement).labels ?? []) add(l.textContent);
  if (!el.matches('input,select,textarea')) add(el.textContent);
  add(el.getAttribute('placeholder'));
  add(el.getAttribute('title'));
  add(el.querySelector('img[alt]')?.getAttribute('alt'), true);
  add(el.getAttribute('data-testid')?.replace(/[-_:]/g, ' '), true);
  return out;
}

const alike = (a: string, b: string) =>
  a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** How well a name answers the words, 0 to about 140; 0 when a word is missing. */
export function matchName(wanted: string[], name: string): number {
  const has = wordsOf(name);
  if (!wanted.length || !has.length) return 0;
  let exact = 0;
  for (const w of wanted) {
    if (has.includes(w)) exact++;
    else if (!has.some((h) => alike(h, w))) return 0;
  }
  const said = has.filter((h) => !FILLER_STEMS.has(h)).length || has.length;
  return 100 + (exact / wanted.length) * 20 + (said === wanted.length ? 20 : 0) - (said - wanted.length) * 6;
}

function byWords(words: string, root: ParentNode): HTMLElement | undefined {
  const wanted = telling(words);
  if (!wanted.length) return undefined;
  let best: HTMLElement | undefined;
  let top = 40;
  for (const el of root.querySelectorAll<HTMLElement>(NAMED)) {
    if (el.closest(OWN)) continue;
    let score = 0;
    for (const n of namesOf(el)) score = Math.max(score, matchName(wanted, n.name) - (n.weak ? 25 : 0));
    if (score <= 0) continue;
    if (el.matches(CONTROLS)) score += 12;
    // the thing itself, not the menu that leads to it, when the page has both
    if (el.closest('main')) score += 4;
    if (score <= top || !visible(el)) continue;
    top = score;
    best = el;
  }
  // a label stands for its field
  if (best instanceof HTMLLabelElement && best.control && visible(best.control)) return best.control;
  return best;
}

const path = (href: string) => {
  const u = new URL(href, window.location.origin);
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const p = base && u.pathname.startsWith(base) ? u.pathname.slice(base.length) : u.pathname;
  return `${p.replace(/\/$/, '') || '/'}${u.search}`;
};

function byHref(href: string, root: ParentNode): HTMLElement | undefined {
  const want = path(href);
  const all = [...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(
    (a) => path(a.getAttribute('href')!) === want && visible(a),
  );
  // the app's own menu first: that is where the student will look for it next time
  return all.find((a) => a.closest('nav')) ?? all[0];
}

/** The best answer on the page right now, or nothing. */
export function find(look: Look, root: ParentNode = document): HTMLElement | undefined {
  if (look.selector) {
    for (const el of root.querySelectorAll<HTMLElement>(look.selector)) if (visible(el)) return el;
  }
  if (look.href) {
    const a = byHref(look.href, root);
    if (a) return a;
  }
  if (look.words) {
    const el = byWords(look.words, root);
    if (el) return el;
  }
  if (look.title) {
    for (const el of root.querySelectorAll<HTMLElement>(
      '[role="dialog"] h2,main h1,main h2,main [role="heading"]',
    ))
      if (visible(el)) return el;
  }
  return undefined;
}

/** The box of a thing as the eye sees it: a heading is its words, not the empty line beside them. */
export function measure(el: HTMLElement): { box: Box; radius: number; whole: number } {
  let r: DOMRect = el.getBoundingClientRect();
  if (/^(H\d|P|LEGEND|DT|LABEL)$/.test(el.tagName) && document.createRange) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const words = range.getBoundingClientRect?.();
    if (words && words.width > 2 && words.height > 2) r = words;
  }
  let box: Box = { x: r.left, y: r.top, w: r.width, h: r.height };
  // the part a scrolling row or panel lets through, so the outline never hangs outside it
  for (let p = el; p.parentElement && getComputedStyle(p).position !== 'fixed'; p = p.parentElement) {
    const over = p.parentElement;
    if (over === document.body) break;
    const s = getComputedStyle(over);
    if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    const o = over.getBoundingClientRect();
    if (o.width && o.height) box = onScreen(box, { x: o.left, y: o.top, w: o.width, h: o.height });
  }
  return {
    box,
    radius: Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0,
    whole: r.width * r.height,
  };
}

/** Whether nearly all of it can be seen: on screen, and not scrolled out of the row or panel it is in. */
export function inSight(el: HTMLElement): boolean {
  const { box, whole } = measure(el);
  const room = { x: 8, y: 8, w: window.innerWidth - 16, h: window.innerHeight - 16 };
  const seen = onScreen(box, room);
  return seen.w * seen.h >= Math.min(whole, room.w * room.h) * 0.85;
}

/** Waits for one of `looks` to be on the page and to stop moving; a page's own title is taken only late. */
export async function waitFor(
  looks: Look[],
  ms: number,
  stop: () => boolean,
): Promise<HTMLElement | undefined> {
  const began = performance.now();
  let last: { el: HTMLElement; x: number; y: number } | undefined;
  while (!stop()) {
    const spent = performance.now() - began;
    let el: HTMLElement | undefined;
    for (const l of looks) {
      if (l.title && looks.length > 1 && spent < Math.min(1400, ms * 0.4)) continue;
      el = find(l);
      if (el) break;
    }
    if (el) {
      const r = el.getBoundingClientRect();
      if (last?.el === el && Math.abs(last.x - r.left) < 1 && Math.abs(last.y - r.top) < 1) return el;
      last = { el, x: r.left, y: r.top };
    }
    if (spent > ms) return el;
    await new Promise((r) => setTimeout(r, 60));
  }
  return undefined;
}

/** The box that holds an element still while the page scrolls under it, or false when it scrolls with the page. */
function pinned(el: Element): boolean {
  for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.position === 'fixed') return true;
    if (/auto|scroll/.test(s.overflowY) && p.scrollHeight > p.clientHeight + 4) return false;
  }
  return true;
}

const TOUCHED = `${CONTROLS},[role="status"],[role="alert"],[aria-live] > *`;

/**
 * Whether something the student needs is in this box: a button or field that stays put there (what scrolls under it
 * can be scrolled clear), or a message. Asked of the page itself, a grid of points at a time.
 */
export const takenAt = (b: Box): boolean => touchedAt(b, pinned);

/** Whether any button or field but `el` is in this box. */
export const controlsAt = (b: Box, el: Element): boolean =>
  touchedAt(b, (x) => !x.contains(el) && !el.contains(x));

function touchedAt(b: Box, counts: (el: Element) => boolean): boolean {
  if (typeof document.elementsFromPoint !== 'function') return false;
  const seen = new Set<Element>();
  for (let i = 0; i <= 4; i++)
    for (let j = 0; j <= 4; j++) {
      const top = document
        .elementsFromPoint(b.x + (b.w * i) / 4, b.y + (b.h * j) / 4)
        .find((e) => !e.closest(OWN));
      const el = top?.closest(TOUCHED);
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      // something as big as the page (a clickable backdrop, a canvas) is not something to step off
      if (r.width * r.height > window.innerWidth * window.innerHeight * 0.5) continue;
      if (shared(b, { x: r.left, y: r.top, w: r.width, h: r.height }) > 0 && counts(el)) return true;
    }
  return false;
}

const FIELD = 'input:not([type="hidden"],[type="checkbox"],[type="radio"],[type="file"]):not(:disabled)';

/**
 * The search of the page that is up, or the button that opens it: the field that calls itself one, by what a screen
 * reader is told. One in a window over the page is that window's, and is left out.
 */
export function searchField(
  root: ParentNode = document.querySelector('main') ?? document,
): HTMLInputElement | HTMLButtonElement | undefined {
  const outside = (el: Element) => !el.closest(`${OWN},[role="dialog"],nav`);
  const says = (el: Element) => namesOf(el).some((n) => !n.weak && /\b(?:search|find)\b/i.test(n.name));
  let best: HTMLInputElement | undefined;
  let top = 0;
  for (const el of root.querySelectorAll<HTMLInputElement>(FIELD)) {
    if (!outside(el)) continue;
    const score =
      (el.type === 'search' ? 3 : 0) + (el.closest('[role="search"]') ? 3 : 0) + (says(el) ? 2 : 0);
    if (score > top && visible(el)) {
      top = score;
      best = el;
    }
  }
  if (best) return best;
  for (const b of root.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]'))
    if (outside(b) && says(b) && visible(b)) return b;
  return undefined;
}
