/**
 * Where Orbit's button goes on a profile: in the row of buttons on the person's card, right after "More". Several
 * ways to find the place, from the surest to the last resort; no place at all means the small pill at the edge of
 * the page (button.ts).
 */
import { actionsIn, cardActions, clean, isMore, nameHeading } from './page';

export interface Place {
  /** the row LinkedIn's buttons sit in */
  row: Element;
  /** the row's own child our button goes after */
  after: Element;
  /** the button ours is measured against */
  beside: HTMLElement;
}

/** Words on LinkedIn's main buttons, for a card whose "More" cannot be told from its label. */
const MAIN = /^(message|connect|follow|following|pending|invite .+ to connect|follow .+|message .+)$/i;
const isMain = (b: Element) =>
  MAIN.test(clean(b.getAttribute('aria-label'))) ||
  MAIN.test(clean(b.textContent)) ||
  /\/messaging\/compose\b/.test(b.getAttribute('href') ?? '');

/**
 * The row a button stands in: LinkedIn wraps some of them (More comes with its menu), so climb until another button
 * is beside it. A button on its own is its own row.
 */
function rowOf(button: HTMLElement, heading: Element): Place {
  let child: Element = button;
  for (let i = 0; i < 6 && child.parentElement; i++) {
    const parent = child.parentElement;
    if (parent.contains(heading)) break;
    if (actionsIn(parent).some((b) => !child.contains(b)))
      return { row: parent, after: child, beside: button };
    child = parent;
  }
  return { row: button.parentElement!, after: button, beside: button };
}

export function findPlace(doc: Document): Place | undefined {
  const heading = nameHeading(doc);
  if (!heading) return undefined;
  const actions = cardActions(doc, heading);
  const section = heading.closest('section');
  const near = section ? actions.filter((b) => section.contains(b)) : [];

  // 1. "More", by its label or its word: on the card itself first
  const more = near.find(isMore) ?? actions.find(isMore);
  if (more) return rowOf(more, heading);

  // 2. another language: a button that opens a menu, in a row with others
  const opens = actions.filter((b) => b.hasAttribute('aria-expanded') || b.hasAttribute('aria-haspopup'));
  for (const b of opens) {
    const place = rowOf(b, heading);
    if (actionsIn(place.row).length > 1) return place;
  }

  // 3. the row Message, Connect or Follow stands in: after its last button
  const main = actions.find(isMain);
  if (main) {
    const { row } = rowOf(main, heading);
    const last = actionsIn(row).at(-1) ?? main;
    let child: Element = last;
    while (child.parentElement && child.parentElement !== row) child = child.parentElement;
    return child.parentElement === row
      ? { row, after: child, beside: last }
      : { row: main.parentElement!, after: main, beside: main };
  }
  return undefined;
}
