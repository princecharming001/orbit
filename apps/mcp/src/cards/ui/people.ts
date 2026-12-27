import type { PersonCard } from '../people.ts';
import { connect, h, openLink, say } from './bridge.ts';

const MOST = 8;
const root = document.getElementById('card')!;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .filter((_, i, all) => i === 0 || i === all.length - 1)
    .join('');

function face(p: PersonCard) {
  const blank = () => h('span', { className: 'face', aria: { hidden: 'true' } }, initials(p.name));
  if (!p.photo) return blank();
  const img = h('img', { className: 'face', src: p.photo, alt: '', referrerPolicy: 'no-referrer' });
  img.onerror = () => img.replaceWith(blank());
  return img;
}

const row = (p: PersonCard) =>
  h(
    'li',
    { className: 'row person' },
    face(p),
    h(
      'div',
      { className: 'grow' },
      p.linkedin
        ? h('button', { className: 'name link', onclick: () => void openLink(p.linkedin!) }, p.name)
        : h('div', { className: 'name' }, p.name),
      p.role && h('div', { className: 'quiet cut' }, p.role),
      p.note && h('div', { className: 'quiet cut' }, p.note),
    ),
    h(
      'button',
      {
        className: 'plain',
        aria: { label: `Write to ${p.name}` },
        onclick: () => void say(`Write to ${p.name}${p.role ? `, ${p.role}` : ''}`),
      },
      'Write',
    ),
  );

connect('orbit-people', (card) => {
  const people = (card?.people ?? []) as PersonCard[];
  const more = Math.max(Number(card?.total) || 0, people.length) - Math.min(people.length, MOST);
  root.replaceChildren(
    ...(people.length ? [h('ul', { className: 'list' }, ...people.slice(0, MOST).map(row))] : []),
    ...(more > 0 ? [h('p', { className: 'quiet' }, `and ${more} more`)] : []),
  );
});
