import { afterEach, describe, expect, it } from 'vitest';
import { featureOn } from './features';

const g = globalThis as { __ORBIT_DEMO_FEATURES__?: unknown };
const kept = g.__ORBIT_DEMO_FEATURES__;

afterEach(() => {
  g.__ORBIT_DEMO_FEATURES__ = kept;
});

describe('features in the demo', () => {
  it('a visitor trying the demo does not see Roles while it waits on the owner account', () => {
    delete g.__ORBIT_DEMO_FEATURES__;
    expect(featureOn('roles', 'demo-user')).toBe(false);
  });

  it('a test can turn Roles on for the demo', () => {
    g.__ORBIT_DEMO_FEATURES__ = ['roles'];
    expect(featureOn('roles', 'demo-user')).toBe(true);
  });

  it('names that are not features are ignored', () => {
    g.__ORBIT_DEMO_FEATURES__ = ['autopilot'];
    expect(featureOn('roles', 'demo-user')).toBe(false);
  });

  it('nobody signed in has no features', () => {
    g.__ORBIT_DEMO_FEATURES__ = ['roles'];
    expect(featureOn('roles', undefined)).toBe(false);
  });
});
