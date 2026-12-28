/**
 * Follows LinkedIn as it moves from page to page without loading a new one: which profile is on screen, when its
 * card has finished drawing, and when to look at the button again. It looks only after the page has changed and been
 * quiet for a moment, so a page that redraws all the time costs next to nothing.
 */
import { isMemberId } from '../shared/ids';
import type { PageView } from '../shared/messages';
import { profileSlug, titleName } from './page';
import { type ProfileOnPage, readProfile } from './profile';

/** quiet for this long before looking, and never later than MAX_WAIT after the first change */
const QUIET = 120;
const MAX_WAIT = 500;
/** what was read must read the same again this much later */
const SETTLE = 300;
/** a card that never stops changing is taken as it is after this */
const RESTLESS = 1500;
/** a card still naming the last person after this long really is someone of the same name */
const SAME_NAME = 6000;
/** no name on the page by now: say so, and stop asking the student to wait */
const GIVE_UP = 8000;

export interface WatchEvents {
  /** another page, or the card reads differently: whoever wants the profile should ask again */
  onView(): void;
  /** the page changed and has been quiet for a moment; `age` is the time since this page came on screen */
  onLook(slug: string | undefined, own: boolean | undefined, age: number): void;
  /** false once the extension has been updated or removed under this page */
  alive(): boolean;
}

export class Watch {
  private slug?: string;
  private since = 0;
  private lastName?: string;
  /** the last few profiles this tab was on, whose cards may still be hanging about */
  private before: string[] = [];
  private titleThen = '';
  private seen?: { json: string; first: number; at: number };
  private current?: { json: string; read: ProfileOnPage };
  private told = '';
  private timer?: ReturnType<typeof setTimeout>;
  private firstChange = 0;
  private observer?: MutationObserver;
  private nav = () => this.changed();

  constructor(
    private win: Window & typeof globalThis,
    private on: WatchEvents,
  ) {}

  start() {
    this.observer = new this.win.MutationObserver((list) => {
      // our own button coming and going is not news
      if (list.every((m) => (m.target as Element).hasAttribute?.('data-orbit-button'))) return;
      this.changed();
    });
    this.observer.observe(this.win.document.body, { childList: true, subtree: true });
    (this.win as { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', this.nav);
    this.win.addEventListener('popstate', this.nav);
    this.win.addEventListener('resize', this.nav);
    this.look();
  }

  stop() {
    this.observer?.disconnect();
    clearTimeout(this.timer);
    this.timer = undefined;
    (this.win as { navigation?: EventTarget }).navigation?.removeEventListener(
      'currententrychange',
      this.nav,
    );
    this.win.removeEventListener('popstate', this.nav);
    this.win.removeEventListener('resize', this.nav);
  }

  /** Look again soon: something other than the page changed. */
  poke() {
    this.changed();
  }

  view(): PageView {
    const slug = profileSlug(this.win.location.href);
    if (!slug) return { kind: 'other' };
    if (slug === this.slug && this.current) {
      return { kind: 'profile', profile: this.current.read.profile, own: this.current.read.own };
    }
    if (slug === this.slug && Date.now() - this.since > GIVE_UP) return { kind: 'other' };
    return { kind: 'loading' };
  }

  private changed() {
    const now = Date.now();
    if (!this.timer) this.firstChange = now;
    else clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(QUIET, this.firstChange + MAX_WAIT - now));
    this.timer = setTimeout(() => this.look(), wait);
  }

  private again(ms: number) {
    if (!this.timer) {
      this.firstChange = Date.now();
      this.timer = setTimeout(() => this.look(), ms);
    }
  }

  private look() {
    this.timer = undefined;
    if (!this.on.alive()) return;
    const now = Date.now();
    const doc = this.win.document;
    const slug = profileSlug(this.win.location.href);
    if (slug !== this.slug) {
      this.lastName = this.current?.read.profile.name ?? this.lastName;
      this.titleThen = doc.title;
      if (this.slug) this.before = [...this.before, this.slug.toLowerCase()].slice(-5);
      this.slug = slug;
      this.since = now;
      this.seen = undefined;
      this.current = undefined;
    }
    if (slug) this.read(doc, slug, now);
    this.on.onLook(slug, this.current?.read.own, now - this.since);

    const view = this.view();
    const says = view.kind === 'profile' ? this.current!.json : view.kind === 'other' ? 'other' : '';
    // while a card is still drawing there is nothing to say yet
    if (says && says !== this.told) {
      this.told = says;
      this.on.onView();
    }
  }

  private read(doc: Document, slug: string, now: number) {
    const read = readProfile(doc, slug);
    const age = now - this.since;
    if (!read || !this.fresh(read, slug, doc.title, age)) {
      if (!this.current) this.again(age < GIVE_UP ? SETTLE : 3000);
      return;
    }
    const json = JSON.stringify([read.profile, read.own]);
    if (json === this.current?.json) {
      this.seen = undefined;
      return;
    }
    const steady = this.seen?.json === json && now - this.seen.at >= SETTLE - 20;
    const tired = !!this.seen && now - this.seen.first > RESTLESS;
    if (steady || tired) {
      this.current = { json, read };
      this.seen = undefined;
      return;
    }
    if (this.seen?.json !== json) this.seen = { json, first: this.seen?.first ?? now, at: now };
    this.again(SETTLE);
  }

  /** Whether the card on screen is this page's, not the last one's still waiting to be replaced. */
  private fresh(read: ProfileOnPage, slug: string, title: string, age: number): boolean {
    const card = read.cardSlug?.toLowerCase();
    if (card && card !== slug.toLowerCase()) {
      // the card says it is someone else's. That is so for an address with LinkedIn's id in it, or an old public
      // name; it is also what a slow page looks like, with the last person still on it, and that one is never taken
      const { memberId, name } = read.profile;
      if (isMemberId(slug)) {
        if (memberId === slug) return true;
        return age > SAME_NAME && !(memberId && name === this.lastName);
      }
      return age > SAME_NAME && name !== this.lastName && !this.before.includes(card);
    }
    if (card) return true;
    if (read.profile.name !== this.lastName) return true;
    if (title !== this.titleThen && titleName(title) === read.profile.name) return true;
    return age > SAME_NAME;
  }
}
