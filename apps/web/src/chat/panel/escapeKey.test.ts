/**
 * CH-34: who keeps Escape. The e2e run failed now and then because the 12th Tab, which lands on a different control
 * depending on how much of the Map has loaded, sometimes came to rest on the Map canvas or its search field, and in
 * the phone sheet Escape did nothing from there.
 */
import { describe, expect, it } from 'vitest';
import { escapeKeptByFocus } from './escapeKey';

const el = (html: string) => {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.firstElementChild as HTMLElement;
};

describe('Escape in the side panel and in the phone sheet (CH-34)', () => {
  const canvas = el('<canvas aria-label="Orbit map"></canvas>');
  const search = el('<input role="combobox" aria-label="Name, company or role" />');
  const area = el('<textarea aria-label="Message"></textarea>');
  const select = el('<select><option>a</option></select>');
  const editor = el('<div contenteditable="true"></div>');
  const button = el('<button type="button">Close</button>');
  const link = el('<a href="/people/p1">Maya</a>');

  it('the side panel leaves Escape to a field, a text area, a select, an editor and the map canvas', () => {
    for (const focused of [canvas, search, area, select, editor])
      expect(escapeKeptByFocus(focused, false)).toBe(true);
  });

  it('the side panel lets Escape close it from a button, a link, or nowhere in particular', () => {
    for (const focused of [button, link, null]) expect(escapeKeptByFocus(focused, false)).toBe(false);
  });

  it('the sheet closes from the map canvas and from a search field: the Map stands down while a dialog is open', () => {
    expect(escapeKeptByFocus(canvas, true)).toBe(false);
    expect(escapeKeptByFocus(search, true)).toBe(false);
  });

  it('the sheet still leaves Escape to a place the student is writing in, and to a select', () => {
    for (const focused of [area, select, editor]) expect(escapeKeptByFocus(focused, true)).toBe(true);
  });

  it('the sheet closes from a button, a link, or nowhere in particular', () => {
    for (const focused of [button, link, null]) expect(escapeKeptByFocus(focused, true)).toBe(false);
  });
});
