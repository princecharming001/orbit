/**
 * Settings, Integrations, the AI row's panel: this month's use, the student's own key from any provider (pick, paste, test, remove) and the monthly
 * limit on it. The network is mocked; no key here is real.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { clearPrefs, flushPrefs, readPrefs, savedAiKey, writePrefs } from '../integrations/prefs';
import { setSharedClaudeUrlForTests } from '../integrations/shared-claude';
import { SessionProvider, useSession } from '../state/session';
import { ToastProvider } from '../ui';
import { SettingsPage } from './Settings';
import { failureText, fmtTokens, MONTHLY_STEPS, monthlyStepIndex } from './settings/AiSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPENAI_KEY = 'sk-proj-test-not-a-real-key-0000000000';

let host: HTMLDivElement;
let root: Root | undefined;
let where = '';

const settle = async (n = 25) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 8)));
};
// the panel is a drawer, drawn outside the page's own box
const q = (sel: string) => document.querySelector<HTMLElement>(sel);

function Ready({ children }: { children: React.ReactNode }) {
  return useSession().user ? children : null;
}
function Where() {
  const l = useLocation();
  where = `${l.pathname}${l.search}${l.hash}`;
  return null;
}

async function mount(path: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <ToastProvider>
            <Ready>
              <Where />
              <Routes>
                <Route path="/settings/:section?" element={<SettingsPage />} />
              </Routes>
            </Ready>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

function type(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
});
beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await clearPrefs();
  const u = await createLocalUser({
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    email: 'alex@umich.edu',
    school: 'University of Michigan',
    onboardingCompletedAt: new Date().toISOString(),
  });
  await setCurrentUserId(u.id);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  setSharedClaudeUrlForTests(undefined);
});

describe('Settings, Integrations: the AI panel', () => {
  it('is not a section of its own, and every older address for the AI opens the panel', async () => {
    await mount('/settings/ai');
    expect(where).toBe('/settings/integrations#ai-usage');
    expect(q('[data-testid="settings-ai"]')).not.toBeNull();
    const options = [...host.querySelectorAll('[data-testid="settings-section-select"] option')].map(
      (o) => o.textContent,
    );
    expect(options).toContain('Integrations');
    expect(options).not.toContain('AI');
  });

  it("shows this month's included AI from Orbit's server as a meter", async () => {
    setSharedClaudeUrlForTests('https://claude.example.test');
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        asked.push(String(url));
        return new Response(
          JSON.stringify({
            day: { spentUsd: 0.6, capUsd: 3, resetsAt: '2026-12-11T00:00:00.000Z' },
            month: { spentUsd: 4.2, capUsd: 10, resetsAt: '2027-01-01T00:00:00.000Z' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    await mount('/settings/integrations#ai-usage');
    expect(asked).toEqual(['https://claude.example.test/usage']);
    expect(q('[data-testid="ai-usage-month-value"]')?.textContent).toBe('42%');
    expect(q('[data-testid="ai-usage-month"]')?.textContent).toMatch(/Resets January 1/);
    expect(q('[data-testid="ai-usage-month"] [role="meter"]')?.getAttribute('aria-valuenow')).toBe('42');
    // the day's amount is only worth a line once it is nearly gone
    expect(q('[data-testid="ai-usage-day"]')).toBeNull();
  });

  it("shows the count kept on this device when the server can't tell", async () => {
    setSharedClaudeUrlForTests('https://claude.example.test');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not found', { status: 404 })),
    );
    await mount('/settings/integrations#ai-usage');
    expect(q('[data-testid="ai-usage-local"]')?.textContent).toMatch(/on this device/);
  });

  it('picks OpenAI, saves and tests a key, says it works, and never shows the key back', async () => {
    const sent: { url: string; auth?: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), auth: (init?.headers as Record<string, string>)?.authorization });
        return new Response(
          JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }),
    );
    await mount('/settings/integrations#ai-usage');
    act(() => q('[data-testid="ai-provider-openai"]')!.click());
    expect(q('[data-testid="ai-provider-openai"]')?.getAttribute('aria-checked')).toBe('true');
    const input = q('[data-testid="ai-key-input"]') as HTMLInputElement;
    expect(input.type).toBe('password');
    act(() => q('[data-testid="ai-key-show"]')!.click());
    expect((q('[data-testid="ai-key-input"]') as HTMLInputElement).type).toBe('text');
    act(() => type(q('[data-testid="ai-key-input"]') as HTMLInputElement, OPENAI_KEY));
    await settle(2);
    await act(async () => q('[data-testid="ai-key-save"]')!.click());
    await settle(20);
    expect(sent.map((s) => s.url)).toEqual(['https://api.openai.com/v1/chat/completions']);
    expect(q('[data-testid="ai-key-result"]')?.textContent).toMatch(
      /^Works\. Orbit will use your OpenAI key/,
    );
    await flushPrefs();
    expect(savedAiKey(readPrefs())).toEqual({ provider: 'openai', key: OPENAI_KEY });
    expect(document.body.innerHTML).not.toContain(OPENAI_KEY);
    expect(q('[data-testid="ai-key-saved"]')?.textContent).toMatch(/OpenAI key ending in 0000/);
    // this month's use now reads from the student's own key
    expect(q('[data-testid="ai-usage-own"]')).not.toBeNull();
    act(() => q('[data-testid="ai-key-remove"]')!.click());
    await settle(4);
    expect(savedAiKey(readPrefs())).toBeUndefined();
    expect(q('[data-testid="ai-key-saved"]')).toBeNull();
  });

  it('the monthly limit slider stores the limit on this device, and its end is no limit', async () => {
    writePrefs({ aiKey: { provider: 'gemini', key: 'AIzaTestNotARealKey00000000000000000' } });
    await mount('/settings/integrations#ai-usage');
    expect(q('[data-testid="ai-monthly-limit-value"]')?.textContent).toBe('No limit');
    const slider = q('[data-testid="ai-monthly-limit-slider"]') as HTMLInputElement;
    act(() => {
      type(slider, String(MONTHLY_STEPS.indexOf(5_000_000)));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(4);
    expect(readPrefs().ownKeyMonthlyTokens).toBe(5_000_000);
    expect(q('[data-testid="ai-monthly-limit-value"]')?.textContent).toBe('5M tokens');
    expect(q('[data-testid="ai-usage-own-value"]')?.textContent).toBe('0 of 5M');
  });

  it('copy is plain: no dashes, no exclamation marks, and an unreachable provider is named as the cause', () => {
    const lines = [
      failureText('openai', { rejected: true }),
      failureText('compatible', { reason: 'network' }),
      failureText('gemini', { reason: 'rate_limit' }),
      failureText('anthropic', {
        reason: 'other',
        error: 'Anthropic could not complete the request.',
        kept: true,
      }),
    ];
    for (const l of lines) expect(l).not.toMatch(/[—–!]/);
    expect(lines[1]).toMatch(/couldn't reach that service.*may not accept requests from web pages/);
    expect(fmtTokens(1_234_567)).toBe('1.2M');
    expect(fmtTokens(950_000)).toBe('950K');
    expect(monthlyStepIndex(undefined)).toBe(MONTHLY_STEPS.length - 1);
    expect(monthlyStepIndex(4_000_000)).toBe(MONTHLY_STEPS.indexOf(5_000_000));
  });
});
