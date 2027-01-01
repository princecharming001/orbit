/** Where things are on Orbit's pages, for the notes about them. Each is found when it is needed. */
import { visible } from '../mascot/find';

export const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].filter(visible);
export const id = (name: string) => `[data-testid="${name}"]`;
export const one = (name: string) => () => all(id(name))[0];
/** the first of these that says `words` */
export const saying = (sel: string, words: string) => () =>
  all(sel).find((e) => e.textContent?.includes(words));
export const send = () =>
  all(`${id('composer')} button`).find((b) => /send/i.test(b.getAttribute('aria-label') ?? ''));
export const STRIPE = '/map?reach=1&company=Stripe';
export const COMPOSER = `${id('composer')} textarea, ${id('composer')} [contenteditable]`;
export const jonah = saying('[data-testid^="chat-card-"]:not([data-testid="chat-card-move"])', 'Jonah Reyes');
export const LOOKING_FOR = 'Software engineers in New York who went to Cornell';
/** someone in the answer to write to, past the closest ones at the top. Never by name: who is in it changes with the date */
export const writable = () => {
  const rows = all(id('find-result')).filter((r) => r.querySelector(id('find-email')));
  return rows[2] ?? rows.at(-1);
};
export const mailOf = (row: HTMLElement | undefined) =>
  row?.querySelector<HTMLElement>(id('find-email')) ?? undefined;
/** the circle drawn round a checkbox, which is there but not seen */
export const pickAll = () =>
  [...document.querySelectorAll<HTMLElement>(id('find-pick-all'))].at(-1)?.parentElement ?? undefined;
export const closeDraft = () =>
  one('draft-panel')()?.querySelector<HTMLElement>('button[aria-label^="Close"]')?.click();
/** the button that sends them all, once every one is written; then the one that says yes to it */
export const sendAll = () =>
  one('send-many-confirm-send')() ?? all(`${id('send-many-schedule')}:not(:disabled)`)[0];
