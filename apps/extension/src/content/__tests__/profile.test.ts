import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mutualNames, readProfile } from '../profile';
import { Watch } from '../watch';
import { classic, modern, show } from './layouts';

const ana = {
  slug: 'ana-li',
  name: 'Ana Li',
  headline: 'Analyst at Beacon | Ex-Harbor',
  degree: '2nd',
  company: 'Beacon Inc.',
  mutual: 'Harris Rao, Mia Chen and 12 other mutual connections',
} as const;

describe('what the card says', () => {
  it('reads the older layout', () => {
    show(classic(ana), 'Ana Li');
    expect(readProfile(document, 'ana-li')).toEqual({
      own: false,
      cardSlug: 'ana-li',
      profile: {
        slug: 'ana-li',
        name: 'Ana Li',
        headline: 'Analyst at Beacon | Ex-Harbor',
        company: 'Beacon Inc.',
        photoUrl: 'https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-shrink_200_200/0/1',
        degree: 2,
        mutuals: [{ name: 'Harris Rao' }, { name: 'Mia Chen' }],
      },
    });
  });

  it('reads the newer layout, with the member id its Message link carries', () => {
    show(modern(ana), 'Ana Li');
    expect(readProfile(document, 'ana-li')).toEqual({
      own: false,
      cardSlug: 'ana-li',
      profile: {
        slug: 'ana-li',
        memberId: 'ACoAAB1234567890123456789xyz',
        name: 'Ana Li',
        headline: 'Analyst at Beacon | Ex-Harbor',
        company: 'Beacon Inc.',
        photoUrl: 'https://media.licdn.com/dms/image/v2/abc/profile-displayphoto-scale_200/1',
        degree: 2,
        mutuals: [{ name: 'Harris Rao' }, { name: 'Mia Chen' }],
      },
    });
  });

  it('finds the member id in the line about shared connections when Message does not carry it', () => {
    const id = 'ACoAAB1234567890123456789xyz';
    const linked = (href: string) => {
      show(classic(ana), 'Ana Li');
      document
        .querySelector('main section')!
        .insertAdjacentHTML('beforeend', `<a href="${href}">14 mutual connections</a>`);
      return readProfile(document, 'ana-li')!.profile.memberId;
    };
    const list = (...ids: string[]) => encodeURIComponent(JSON.stringify(ids));
    const search = '/search/results/people/?origin=MEMBER_PROFILE_CANNED_SEARCH&network=%5B%22F%22%5D';
    expect(linked(`${search}&connectionOf=${list(id)}`)).toBe(id);
    expect(linked(`/search/results/people/?facetConnectionOf=${list(id)}&x=1`)).toBe(id);
    expect(linked(`${search}&connectionOf=${list(id, `${id}2`)}`)).toBeUndefined();
    expect(linked(`${search}&connectionOf=${list('nobody')}`)).toBeUndefined();
  });

  it('does without whatever is missing, and never takes the place for a headline', () => {
    for (const layout of [classic, modern]) {
      show(layout({ slug: 'bo-ek', name: 'Bo Ek', photo: false }), 'Bo Ek', '/in/bo-ek/');
      const { profile } = readProfile(document, 'bo-ek')!;
      expect(profile.headline).toBeUndefined();
      expect(profile.company).toBeUndefined();
      expect(profile.degree).toBeUndefined();
      expect(profile.mutuals).toBeUndefined();
    }
  });

  it("tells the student's own card, and not from someone who is open to work", () => {
    for (const layout of [classic, modern]) {
      show(layout({ ...ana, own: true }), 'Ana Li');
      expect(readProfile(document, 'ana-li')!.own).toBe(true);
    }
    show(classic(ana), 'Ana Li');
    document
      .querySelector('main section')!
      .insertAdjacentHTML('beforeend', '<a href="#">Open to work Analyst roles</a>');
    expect(readProfile(document, 'ana-li')!.own).toBe(false);
  });
});

it('reads every form of the line about shared connections', () => {
  const cases: [string, string[]][] = [
    ['Harris Rao, Ana Li and 12 other mutual connections', ['Harris Rao', 'Ana Li']],
    ['Harris Rao, Ana Li, and 1,204 other mutual connections', ['Harris Rao', 'Ana Li']],
    ['Harris Rao, Ana Li and 1 other mutual connection', ['Harris Rao', 'Ana Li']],
    ['Harris Rao and Ana Li are mutual connections', ['Harris Rao', 'Ana Li']],
    ['Harris Rao is a mutual connection', ['Harris Rao']],
    ['Harris Rao, PhD, Ana Li, MBA and 3 other mutual connections', ['Harris Rao', 'Ana Li']],
    ['Harris Rao and 3 other mutual connections', ['Harris Rao']],
    ['Andy Sanders and Alexandra Bland are mutual connections', ['Andy Sanders', 'Alexandra Bland']],
    ['12 mutual connections', []],
    ['Harris Rao, Ana Li', []],
  ];
  for (const [line, names] of cases) expect(mutualNames(line), line).toEqual(names);
});

describe('following the page', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('never names the last person on the next one’s address', async () => {
    show(classic(ana), 'Ana Li');
    const onView = vi.fn();
    const watch = new Watch(window, { alive: () => true, onView, onLook: vi.fn() });
    watch.start();
    expect(watch.view().kind).toBe('loading');
    await vi.advanceTimersByTimeAsync(700);
    expect(watch.view()).toMatchObject({ kind: 'profile', profile: { slug: 'ana-li', name: 'Ana Li' } });
    expect(onView).toHaveBeenCalledTimes(1);

    // the address changes first; the card stays Ana's for two seconds
    history.pushState(null, '', '/in/bo-ek/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(100);
      expect(watch.view().kind).toBe('loading');
    }
    show(classic({ slug: 'bo-ek', name: 'Bo Ek', headline: 'Engineer' }), 'Bo Ek', '/in/bo-ek/');
    await vi.advanceTimersByTimeAsync(1000);
    expect(watch.view()).toMatchObject({ kind: 'profile', profile: { slug: 'bo-ek', name: 'Bo Ek' } });

    history.pushState(null, '', '/feed/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.advanceTimersByTimeAsync(300);
    expect(watch.view().kind).toBe('other');
    expect(onView).toHaveBeenCalledTimes(3);
    watch.stop();
  });

  /** another address, with whatever is drawn left as it is */
  const to = (path: string) => {
    history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };
  const following = async () => {
    show(classic(ana), 'Ana Li');
    const watch = new Watch(window, { alive: () => true, onView: vi.fn(), onLook: vi.fn() });
    watch.start();
    await vi.advanceTimersByTimeAsync(700);
    expect(watch.view()).toMatchObject({ profile: { name: 'Ana Li' } });
    return watch;
  };

  it('a page that never draws the next person: the last one is never taken for them', async () => {
    const watch = await following();
    to('/in/bo-ek/');
    for (let i = 0; i < 200; i++) {
      await vi.advanceTimersByTimeAsync(100);
      expect(watch.view().kind).not.toBe('profile');
    }
    show(classic({ slug: 'bo-ek', name: 'Bo Ek' }), 'Bo Ek', '/in/bo-ek/');
    await vi.advanceTimersByTimeAsync(4000);
    expect(watch.view()).toMatchObject({ profile: { slug: 'bo-ek', name: 'Bo Ek' } });
    watch.stop();
  });

  it('nor is someone passed on the way whose card was never read', async () => {
    const watch = await following();
    to('/in/bo-ek/');
    await vi.advanceTimersByTimeAsync(200);
    to('/in/cy-dow/');
    show(classic({ slug: 'bo-ek', name: 'Bo Ek' }), 'Bo Ek', '/in/cy-dow/');
    for (let i = 0; i < 120; i++) {
      await vi.advanceTimersByTimeAsync(100);
      expect(watch.view().kind).not.toBe('profile');
    }
    watch.stop();
  });

  it('an old public name, or LinkedIn’s id, in the address: read under it after a while', async () => {
    const watch = await following();
    to('/in/bo-old-name/');
    show(classic({ slug: 'bo-ek', name: 'Bo Ek' }), 'Bo Ek', '/in/bo-old-name/');
    await vi.advanceTimersByTimeAsync(4000);
    expect(watch.view().kind).toBe('loading');
    await vi.advanceTimersByTimeAsync(4000);
    expect(watch.view()).toMatchObject({ profile: { slug: 'bo-old-name', name: 'Bo Ek' } });

    // the card carries the very id: no waiting
    const id = 'ACoAAB1234567890123456789xyz';
    to(`/in/${id}/`);
    show(modern(ana), 'Ana Li', `/in/${id}/`);
    await vi.advanceTimersByTimeAsync(1000);
    expect(watch.view()).toMatchObject({ profile: { slug: id, name: 'Ana Li' } });
    watch.stop();
  });

  it('looks a few times a second at most, however busy the page', async () => {
    show(classic(ana), 'Ana Li');
    const onLook = vi.fn();
    const watch = new Watch(window, { alive: () => true, onView: vi.fn(), onLook });
    watch.start();
    await vi.advanceTimersByTimeAsync(1000);
    onLook.mockClear();
    for (let i = 0; i < 200; i++) {
      document.querySelector('aside')!.append(document.createElement('i'));
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(onLook.mock.calls.length).toBeLessThanOrEqual(5);
    watch.stop();
  });

  it('does nothing more once the extension is gone', async () => {
    show(classic(ana), 'Ana Li');
    const onLook = vi.fn();
    const watch = new Watch(window, { alive: () => false, onView: vi.fn(), onLook });
    watch.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onLook).not.toHaveBeenCalled();
    watch.stop();
  });
});
