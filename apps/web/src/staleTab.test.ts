import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAfterOpenBusy } from './lib/afterOpen';
import { pageChanged } from './lib/pageChange';
import { watchForNewVersion } from './staleTab';

/** A tab left open across a deploy: the new version comes with the next page, never over what is being typed. */
describe('a newer version is live', () => {
  const reload = vi.fn();
  let page = 0;
  const go = () => pageChanged(`/page-${++page}`);
  let hidden = false;
  const show = (is: boolean) => {
    hidden = !is;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    reload.mockClear();
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
    document.body.innerHTML = '';
    document.head.innerHTML = '<script type="module" src="/assets/index-OLD.js"></script>';
    vi.stubGlobal(
      'fetch',
      async () => new Response('<script type="module" src="/assets/index-NEW.js"></script>'),
    );
    go();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setAfterOpenBusy(() => false);
    document.head.innerHTML = '';
  });

  const away = async (minutes: number) => {
    show(false);
    vi.setSystemTime(Date.now() + minutes * 60_000);
    show(true);
    await flush();
  };

  it('leaves the page they came back to alone, and loads with the next one', async () => {
    watchForNewVersion(reload);
    await away(10);
    expect(reload).not.toHaveBeenCalled();
    go();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits for a page change with nothing typed and no answer on its way', async () => {
    watchForNewVersion(reload);
    await away(10);
    reload.mockClear();
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = 'Hi Ana';
    go();
    box.value = '';
    setAfterOpenBusy(() => true);
    go();
    expect(reload).not.toHaveBeenCalled();
    setAfterOpenBusy(() => false);
    go();
    expect(reload).toHaveBeenCalled();
  });

  it('does not ask after a short time away', async () => {
    const asked = vi.fn(async () => new Response(''));
    vi.stubGlobal('fetch', asked);
    watchForNewVersion(reload);
    await away(1);
    expect(asked).not.toHaveBeenCalled();
  });

  it('looks by itself soon after opening, without the tab being left', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] });
    // its own spy: the tabs of the tests above are still listening
    const mine = vi.fn();
    watchForNewVersion(mine);
    go();
    vi.advanceTimersByTime(15_000);
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    expect(mine).not.toHaveBeenCalled();
    go();
    expect(mine).toHaveBeenCalledTimes(1);
  });
});
