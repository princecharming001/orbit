import { defineConfig } from '@playwright/test';

// E2E_PORT lets several checkouts run the suite at once without sharing a preview server.
const port = Number(process.env.E2E_PORT ?? 4173);
// The two benches that run the real model (the gallery and the chat quality bench) only run when given their shim or
// key, and skip all 70 of their tests without. On CI a skipped test still counts toward a machine's share of the
// tests (--shard splits by count), which left two of the four machines with half the work of the others: there, the
// benches that cannot run are left out of the list.
const benches = process.env.CI
  ? [
      ...(process.env.GALLERY_SHIM ? [] : [/gallery\.spec\.ts/]),
      ...(process.env.ORBIT_E2E_ANTHROPIC_KEY ? [] : [/chat-live\.spec\.ts/]),
    ]
  : [];
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: `http://localhost:${port}${process.env.ORBIT_BASE ?? '/orbit/'}`,
    headless: true,
    viewport: { width: 1280, height: 800 },
    // A failure keeps what led to it, so a red CI run can be read rather than re-run: every step with the page as it
    // stood, the console and the network. The film strip of screen captures is left out: recording it beside the rest
    // made the tests about a third slower (measured on a sample, three times), and the page at each step plus the
    // screenshot of the failure show the same thing. `screenshots: true` brings it back.
    trace: { mode: 'retain-on-failure', screenshots: false },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `pnpm exec vite preview --port ${port} --strictPort`,
    port,
    reuseExistingServer: !process.env.E2E_PORT,
    timeout: 60_000,
  },
  reporter: [['list']],
  projects: [
    { name: 'app', testIgnore: [/map-perf\.spec\.ts/, /(^|[\\/])speed\.spec\.ts/, ...benches] },
    // frame times and the speed walk only mean something on a quiet machine: they run after everything else, on their own
    { name: 'perf', testMatch: [/map-perf\.spec\.ts/, /(^|[\\/])speed\.spec\.ts/], dependencies: ['app'] },
  ],
});
