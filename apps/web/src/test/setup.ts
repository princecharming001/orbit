import 'fake-indexeddb/auto';
import { afterEach } from 'vitest';
import { forgetScrolls, forgetViews } from '../state/viewState';

// the demo student keeps Roles in tests (visitors to the demo do not see it while it waits on the owner's account)
(globalThis as { __ORBIT_DEMO_FEATURES__?: string[] }).__ORBIT_DEMO_FEATURES__ = ['roles'];

// what a page keeps while it is off the screen belongs to one visit: a test starts with none of it
afterEach(() => {
  forgetViews();
  forgetScrolls();
});
