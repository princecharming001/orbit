/**
 * Builds the extension the tests load, twice: once with a bare page as its sidebar, which most tests use, and once
 * with Orbit's own, and Orbit's real server for real.spec.ts. Both are development builds that wait 20 ms between requests instead of seconds. The store's
 * build never has either (scripts/build.mjs refuses).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { bundleRealOrbit } from './realOrbit';

export default async function setup() {
  const build = (...args: string[]) =>
    execFileSync('node', ['scripts/build.mjs', '--dev', ...args], {
      cwd: path.resolve(import.meta.dirname, '..'),
      stdio: 'inherit',
      env: {
        ...process.env,
        ORBIT_APP: 'http://orbit.test:4979',
        ORBIT_API: 'http://orbit.test:4979/api',
        ORBIT_TEST_GAP_MS: '20',
      },
    });
  build('--out', 'dist-e2e', '--panel', 'e2e/harness.html');
  build('--out', 'dist-e2e-panel');
  await bundleRealOrbit();
}
