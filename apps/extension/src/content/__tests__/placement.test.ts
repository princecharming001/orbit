import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ButtonHost } from '../button';
import { profileSlug } from '../page';
import { findPlace } from '../placement';
import { classic, modern, show } from './layouts';

const ana = { slug: 'ana-li', name: 'Ana Li', headline: 'Analyst at Beacon' };
const hosts = () => [...document.querySelectorAll<HTMLElement>('[data-orbit-button]')];
const label = () => hosts()[0]?.shadowRoot?.querySelector('span')?.textContent;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('where the button goes', () => {
  it('after More and its menu, in the older layout', () => {
    show(classic(ana), 'Ana Li');
    const place = findPlace(document)!;
    expect(place.row.className).toBe('row');
    expect(place.after.className).toBe('x9');
    expect(place.beside.getAttribute('aria-label')).toBe('More actions');
  });

  it('after More in the newer layout, with no h1, no section and links as buttons', () => {
    show(modern(ana), 'Ana Li');
    const place = findPlace(document)!;
    expect(place.row.className).toBe('_row');
    expect(place.after).toBe(place.row.lastElementChild);
  });

  it('never beside the More of the top bar, the bar that sticks, a post or the people at the side', () => {
    show(classic({ ...ana, more: '' }), 'Ana Li');
    const place = findPlace(document)!;
    // no More on the card: after the last of the card's own buttons
    expect(place.row.className).toBe('row');
    expect(place.after.textContent).toContain('Follow');
  });

  it('finds More in another language by the menu it opens', () => {
    show(classic({ ...ana, more: 'Plus' }), 'Ana Li');
    expect(findPlace(document)!.after.className).toBe('x9');
  });

  it('nowhere while the card has no buttons yet', () => {
    show(
      `<main><section><h1>Ana Li</h1></section><section><h2>Activity</h2><button>More</button></section></main>`,
      'Ana Li',
    );
    expect(findPlace(document)).toBeUndefined();
  });

  it('a More on its own is a row of its own', () => {
    show('<main><section><h1>Ana Li</h1><div id="r"><button>More</button></div></section></main>', 'Ana Li');
    expect(findPlace(document)!.row.id).toBe('r');
  });
});

describe('the button', () => {
  it('is one real button in its own shadow root, right after More, and says what it does', () => {
    show(classic(ana), 'Ana Li');
    const b = new ButtonHost(document, vi.fn());
    b.place(true);
    b.place(true);
    expect(hosts()).toHaveLength(1);
    expect(hosts()[0]!.previousElementSibling!.className).toBe('x9');
    const button = hosts()[0]!.shadowRoot!.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Sign in to Orbit');
    expect(label()).toBe('Sign in');
    b.label(true);
    b.place(true);
    expect(label()).toBe('Warm paths');
    expect(hosts()).toHaveLength(1);
  });

  it('comes back, once, when LinkedIn draws the row again', () => {
    show(classic(ana), 'Ana Li');
    const b = new ButtonHost(document, vi.fn());
    b.place(true);
    const row = document.querySelector('.row')!;
    row.outerHTML = row.outerHTML.replace(/<div data-orbit-button[\s\S]*?<\/div>/, '');
    expect(hosts()).toHaveLength(0);
    b.place(true);
    expect(hosts()).toHaveLength(1);
    // something put between More and ours
    const more = document.querySelector('.x9')!;
    more.after(document.createElement('i'));
    b.place(true);
    expect(more.nextElementSibling).toBe(hosts()[0]);
  });

  it('waits for the row, then stands at the edge of the page, and joins the row when it comes', () => {
    show('<main><section><h1>Ana Li</h1></section></main>', 'Ana Li');
    const b = new ButtonHost(document, vi.fn());
    b.place(true);
    expect(hosts()).toHaveLength(0);
    b.place(false);
    expect(hosts()[0]!.hasAttribute('data-edge')).toBe(true);
    expect(hosts()[0]!.style.position).toBe('fixed');
    document
      .querySelector('section')!
      .insertAdjacentHTML('beforeend', '<div><button>Message</button><button>More</button></div>');
    b.place(false);
    expect(hosts()).toHaveLength(1);
    expect(hosts()[0]!.hasAttribute('data-edge')).toBe(false);
    expect(hosts()[0]!.previousElementSibling!.textContent).toBe('More');
  });

  it('takes away one left by an earlier copy of the extension', () => {
    show(classic(ana), 'Ana Li');
    new ButtonHost(document, vi.fn()).place(true);
    const second = new ButtonHost(document, vi.fn());
    expect(hosts()).toHaveLength(0);
    second.place(true);
    expect(hosts()).toHaveLength(1);
  });

  it('gives up fighting a page that keeps throwing it out, and stands at the edge', () => {
    // the clock stands still: how fast the page does it counts, and a busy machine is slow
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    show(classic(ana), 'Ana Li');
    const b = new ButtonHost(document, vi.fn());
    for (let i = 0; i < 20; i++) {
      for (const h of hosts()) h.remove();
      b.place(true);
    }
    expect(hosts()[0]!.hasAttribute('data-edge')).toBe(true);
    vi.restoreAllMocks();
  });

  it('is not pressed by a script on the page', () => {
    show(classic(ana), 'Ana Li');
    const onPress = vi.fn();
    new ButtonHost(document, onPress).place(true);
    hosts()[0]!.shadowRoot!.querySelector('button')!.click();
    expect(onPress).not.toHaveBeenCalled();
  });

  it('gets a light edge on a dark page', () => {
    show(`<div style="background-color: rgb(27, 31, 35)">${classic(ana)}</div>`, 'Ana Li');
    new ButtonHost(document, vi.fn()).place(true);
    expect(hosts()[0]!.hasAttribute('data-dark')).toBe(true);
  });
});

it('knows a profile by its address', () => {
  const at = (p: string) => profileSlug(`https://www.linkedin.com${p}`);
  expect(at('/in/ana-li/')).toBe('ana-li');
  expect(at('/in/ana-li?x=1')).toBe('ana-li');
  expect(at('/in/jos%C3%A9/overlay/contact-info/')).toBe('josé');
  for (const p of [
    '/feed/',
    '/in/',
    '/in/me/',
    '/in/ana-li/details/skills/',
    '/in/ana-li/recent-activity/all/',
    '/company/x/',
  ]) {
    expect(at(p)).toBeUndefined();
  }
});
