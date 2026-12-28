/**
 * Orbit's button on a profile: one dark pill beside LinkedIn's own, the same height and roundness, in a shadow root
 * so neither page's styles reach the other. ButtonHost puts it in place and keeps it there while LinkedIn redraws
 * around it; when the card has no row of buttons to join, it becomes a small pill at the right edge of the page.
 */

import { actionsIn, hasLayout } from './page';
import { findPlace, type Place } from './placement';

export const HOST = 'data-orbit-button';

const CSS = `
:host { all: initial; }
button {
  all: unset;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 100%;
  padding: 0 16px 0 12px;
  border-radius: 9999px;
  background: #0a0a0a;
  color: #fff;
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: background-color 150ms;
}
button:hover { background: #333; }
button:active { background: #444; }
button:focus-visible { outline: 2px solid #0a0a0a; outline-offset: 2px; }
svg { flex: none; width: 18px; height: 18px; }
:host([data-dark]) button { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.75); }
:host([data-dark]) button:hover { background: #2b2b2b; }
:host([data-dark]) button:focus-visible { outline-color: #fff; }
:host([data-compact]) button { padding: 0; width: 100%; }
:host([data-compact]) span { display: none; }
:host([data-edge]) button { box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.6), 0 2px 10px rgba(0, 0, 0, 0.25); }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
`;

/** As a sheet of our own, which LinkedIn's rules about inline styles have no say over. */
function dress(root: ShadowRoot) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = root.ownerDocument.createElement('style');
    style.textContent = CSS;
    root.append(style);
  }
}

const SVG = 'http://www.w3.org/2000/svg';

/** Orbit's mark in the button's own ink. Built node by node: LinkedIn's page may refuse markup from a string. */
function mark(doc: Document): SVGSVGElement {
  const make = (name: string, attrs: Record<string, string>) => {
    const e = doc.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const svg = make('svg', { viewBox: '0 0 32 32', fill: 'none', 'aria-hidden': 'true' }) as SVGSVGElement;
  svg.append(
    make('ellipse', {
      cx: '16',
      cy: '16',
      rx: '13',
      ry: '6.2',
      transform: 'rotate(-25 16 16)',
      stroke: 'currentColor',
      'stroke-width': '2.4',
    }),
    make('circle', { cx: '16', cy: '16', r: '4', fill: 'currentColor' }),
    make('circle', { cx: '23.4', cy: '8.3', r: '3', fill: 'currentColor' }),
  );
  return svg;
}

/** Whether what lies behind an element is dark: the first background up the tree that is not see-through. */
export function onDark(el: Element | null): boolean {
  const win = el?.ownerDocument.defaultView;
  for (let e = el; e && win; e = e.parentElement) {
    const m = win.getComputedStyle(e).backgroundColor.match(/rgba?\(([^)]+)\)/);
    if (!m) continue;
    const [r = 0, g = 0, b = 0, a = 1] = m[1]!.split(/[\s,/]+/).map(Number);
    if (a < 0.5) continue;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 110;
  }
  return false;
}

const px = (v: string) => Number.parseFloat(v) || 0;

export class ButtonHost {
  private host: HTMLElement;
  private button: HTMLButtonElement;
  private text: HTMLSpanElement;
  private edge = false;
  /** the place it last failed to fit in, and the window's width then: not tried again until either changes */
  private refused?: { row: Element; width: number };
  /** the window's width when it was last fitted: another width may have room for the words, or no longer */
  private fitted = 0;
  private moves: number[] = [];

  constructor(
    private doc: Document,
    onPress: () => void,
  ) {
    // left behind by an earlier copy of the extension, before it was updated
    for (const old of doc.querySelectorAll(`[${HOST}]`)) old.remove();
    this.host = doc.createElement('div');
    this.host.setAttribute(HOST, '');
    const root = this.host.attachShadow({ mode: 'open' });
    this.button = doc.createElement('button');
    this.button.type = 'button';
    this.text = doc.createElement('span');
    this.button.append(mark(doc), this.text);
    dress(root);
    root.append(this.button);
    this.button.addEventListener('click', (e) => {
      // LinkedIn's own handlers have no business with it, and only a real press counts: a script on the page cannot
      e.stopPropagation();
      e.preventDefault();
      if (e.isTrusted) onPress();
    });
    this.label(false);
  }

  label(signedIn: boolean) {
    const text = signedIn ? 'Warm paths' : 'Sign in';
    if (this.text.textContent === text) return;
    this.text.textContent = text;
    this.button.setAttribute('aria-label', signedIn ? 'Warm paths in Orbit' : 'Sign in to Orbit');
    this.refused = undefined;
    // the words changed width: fit it again where it stands
    if (this.host.isConnected && !this.edge) this.remove();
  }

  remove() {
    this.host.remove();
    this.edge = false;
  }

  get connected() {
    return this.host.isConnected;
  }

  /** Puts the button where it belongs, or leaves it when it is there already. `patient`: no row yet, wait for one. */
  place(patient: boolean) {
    const place = findPlace(this.doc);
    const there = this.host.isConnected && !this.edge && place?.after.nextElementSibling === this.host;
    if (place && there && this.fitted === this.width()) {
      this.measure(place);
      return;
    }
    if (place && !this.wasRefused(place) && !this.restless()) {
      if (this.join(place)) return;
      this.refused = { row: place.row, width: this.width() };
    }
    if (place || !patient) this.toEdge();
    else if (!this.edge) this.host.remove();
  }

  private width() {
    return this.doc.defaultView?.innerWidth ?? 0;
  }

  private wasRefused(p: Place) {
    return this.refused?.row === p.row && this.refused.width === this.width();
  }

  /** LinkedIn puts it out of place again and again: stop taking part */
  private restless() {
    const now = Date.now();
    this.moves = this.moves.filter((t) => now - t < 5000);
    return this.moves.length >= 12;
  }

  private join(place: Place): boolean {
    if (place.after.nextElementSibling !== this.host) this.moves.push(Date.now());
    this.fitted = this.width();
    const laid = hasLayout(this.doc);
    if (laid) this.host.remove();
    const theirs = [...place.row.children].filter((c) => c !== this.host);
    const before = theirs.map((c) => c.getBoundingClientRect());
    this.edge = false;
    this.host.removeAttribute('data-edge');
    this.host.removeAttribute('data-compact');
    place.after.after(this.host);
    this.measure(place);
    if (!laid) return true;
    const fits = () => this.fits(place, theirs, before);
    if (fits()) return true;
    // no room for the words: the mark alone, as round as the buttons beside it
    this.host.setAttribute('data-compact', '');
    this.measure(place);
    if (fits()) return true;
    this.host.remove();
    return false;
  }

  /** LinkedIn's buttons before ours stand exactly where they stood, none got narrower, and ours is in full view. */
  private fits(place: Place, theirs: Element[], before: DOMRect[]): boolean {
    const mine = this.host.getBoundingClientRect();
    if (mine.width < 8) return false;
    const at = theirs.indexOf(place.after);
    for (let i = 0; i < theirs.length; i++) {
      const now = theirs[i]!.getBoundingClientRect();
      if (Math.abs(now.width - before[i]!.width) > 1) return false;
      if (i <= at && (Math.abs(now.left - before[i]!.left) > 1 || Math.abs(now.top - before[i]!.top) > 1)) {
        return false;
      }
    }
    let right = this.doc.documentElement.clientWidth;
    for (let e: Element | null = place.row; e; e = e.parentElement) {
      const s = this.doc.defaultView!.getComputedStyle(e);
      if (s.overflowX !== 'visible' || e.tagName === 'SECTION') {
        right = Math.min(right, e.getBoundingClientRect().right);
      }
    }
    return mine.right <= right + 0.5;
  }

  /** Same height and type as the button beside it, and the row's own space between the two. */
  private measure(place: Place) {
    const win = this.doc.defaultView!;
    const s = this.host.style;
    const theirs = win.getComputedStyle(place.beside);
    const box = place.beside.getBoundingClientRect();
    const height = Math.round(Math.min(48, Math.max(24, box.height || 32)) * 100) / 100;
    const size = Math.min(16, Math.max(14, px(theirs.fontSize) || 16));
    const compact = this.host.hasAttribute('data-compact');

    const rowStyle = win.getComputedStyle(place.row);
    const gap = px(rowStyle.columnGap);
    const row = actionsIn(place.row);
    const prev = row[row.indexOf(place.beside) - 1]?.getBoundingClientRect();
    const sameLine = prev && prev.width > 0 && Math.abs(prev.top - box.top) < height / 2;
    const between = sameLine ? box.left - prev.right : 8;
    const nextTo = Math.min(16, Math.max(4, between || 8));
    // space there already: the row's own gap, and what More or its wrapper keeps free on its right
    const wrapper = place.after.getBoundingClientRect().right - box.right;
    const outside = px(win.getComputedStyle(place.after).marginRight);
    const margin = Math.max(0, nextTo - gap - outside - Math.max(0, wrapper));

    const want: Record<string, string> = {
      all: 'initial',
      display: 'inline-flex',
      flex: 'none',
      'align-self': 'center',
      'vertical-align': 'middle',
      'box-sizing': 'border-box',
      height: `${height}px`,
      width: compact ? `${height}px` : 'auto',
      margin: `0 0 0 ${margin}px`,
      'font-family': theirs.fontFamily || 'system-ui, sans-serif',
      'font-size': `${size}px`,
      'font-weight': '600',
      'line-height': '1',
      'pointer-events': 'auto',
    };
    const css = Object.entries(want)
      .map(([k, v]) => `${k}: ${v}`)
      .join('; ');
    if (this.host.dataset.css !== css) {
      s.cssText = css;
      this.host.dataset.css = css;
    }
    this.shade(place.row);
  }

  private toEdge() {
    if (this.edge && this.host.isConnected) {
      this.shade(this.doc.body);
      return;
    }
    this.edge = true;
    this.host.removeAttribute('data-compact');
    this.host.setAttribute('data-edge', '');
    delete this.host.dataset.css;
    // above the page, under LinkedIn's own dialogs
    this.host.style.cssText =
      'all: initial; position: fixed; right: 12px; top: 45vh; z-index: 90; display: inline-flex; height: 36px; ' +
      'font-family: system-ui, sans-serif; font-size: 14px; font-weight: 600; line-height: 1';
    this.doc.body.append(this.host);
    this.shade(this.doc.body);
  }

  private shade(behind: Element) {
    this.host.toggleAttribute('data-dark', onDark(behind));
  }
}
