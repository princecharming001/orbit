/**
 * Who owns Escape inside the panel (CH-34).
 *
 * The side panel sits beside the chat and the page does not stop working behind it, so a field, a select, an editor or
 * the Map canvas keeps the key: Escape there clears or lets go of something (the Map's own handler clears a search or
 * a route, and a dot the keyboard is on lets go first). The phone sheet is different: it is a modal dialog that covers
 * the page, and the Map's own handler stands down while any dialog is open. So a key the canvas or the search field
 * "owned" there did nothing at all, and a keyboard student who tabbed onto either could not leave with Escape. In the
 * sheet only a place the student is writing in (a text area or an editor) or a native select keeps the key, and a
 * widget that took Escape itself (the canvas letting go of a dot) has already marked the event as handled.
 */
const SIDE = 'input, textarea, select, canvas, [contenteditable="true"]';
const SHEET = 'textarea, select, [contenteditable="true"]';

export function escapeKeptByFocus(focused: Element | null, sheet: boolean): boolean {
  return !!focused?.matches(sheet ? SHEET : SIDE);
}
