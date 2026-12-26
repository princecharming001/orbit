import 'fake-indexeddb/auto';
import { afterEach } from 'vitest';
import { resetLastAnswersForTests } from '../lib/lastAnswerMemory';
import { forgetScrolls, forgetViews } from '../state/viewState';

// the demo student keeps Roles in tests (visitors to the demo do not see it while it waits on the owner's account)
(globalThis as { __ORBIT_DEMO_FEATURES__?: string[] }).__ORBIT_DEMO_FEATURES__ = ['roles', 'comments'];

// a test never reaches Anthropic (model calls go through fakes): a call no fake answered fails as if offline. Without
// this, a test with a made-up key that a path no fake covers calls the real API, which answers 401, and Orbit now
// takes that to mean the saved key is no good and stops using it for the rest of the file.
const realFetch = globalThis.fetch;
if (realFetch)
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (/^https:\/\/api\.anthropic\.com(\/|$)/.test(url))
      return Promise.reject(new TypeError('fetch failed (no model calls in tests)'));
    return realFetch(input, init);
  }) as typeof fetch;

// what a page keeps while it is off the screen belongs to one visit: a test starts with none of it, and with no
// answer from the test before (what a test wrote to the browser's database is the test's own to wipe)
afterEach(() => {
  forgetViews();
  forgetScrolls();
  resetLastAnswersForTests();
});
