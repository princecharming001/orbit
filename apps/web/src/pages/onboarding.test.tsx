import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { AGE_TERMS_TEXT, adultConfirmedAt, confirmAdult } from '../engine/ageTerms';
import type { LiveConnectResult } from '../engine/linkedinLive';
import { SessionProvider } from '../state/session';
import { Onboarding } from './Onboarding';
import {
  OPTIONAL_STEPS,
  QUESTION_STEPS,
  resolveStep,
  STEP,
  stepAddress,
  stepFromAddress,
  stepPath,
  stepStatuses,
  visibleSteps,
} from './onboardingSteps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// each step scrolls to its top; jsdom has no scrolling
window.scrollTo = () => {};

const live = vi.hoisted(() => ({
  available: false,
  result: {
    ok: false,
    reason: 'unconfigured',
    message: 'Live LinkedIn is not switched on yet.',
  } as LiveConnectResult,
}));
vi.mock('../engine/linkedinLive', () => ({
  liveLinkedInAvailable: () => live.available,
  connectLinkedInLive: async () => live.result,
}));

describe('setup steps', () => {
  it('shows Gmail only when Google sign-in is set up', () => {
    expect(visibleSteps(true)).toEqual([1, 2, 3, ...QUESTION_STEPS, 4, 4.5, 5, 6]);
    expect(visibleSteps(false)).toEqual([1, 2, 3, ...QUESTION_STEPS, 4, 4.5, 6]);
    expect(visibleSteps(false)).not.toContain(STEP.gmail);
    // signed in: no Gmail step (sign-in connected it) and no Rate step (a popup days later asks)
    expect(visibleSteps(false, true)).toEqual([1, 2, 3, ...QUESTION_STEPS, 4, 4.5, 6]);
  });

  it('puts an optional Texts step after LinkedIn, only when texts are shown (plan 43)', () => {
    expect(visibleSteps(false, false, true)).toEqual([1, 2, 3, ...QUESTION_STEPS, 4, STEP.texts, 4.5, 6]);
    expect(visibleSteps(false, true, true)).toEqual([1, 2, 3, ...QUESTION_STEPS, 4, STEP.texts, 4.5, 6]);
    expect(OPTIONAL_STEPS.has(STEP.texts)).toBe(true);
    expect(stepAddress(STEP.texts)).toBe('texts');
    expect(stepFromAddress('texts')).toBe(STEP.texts);
    // hidden (not a Mac, or not offered): its address moves on to the next step shown
    expect(resolveStep(STEP.texts, false)).toBe(STEP.phone);
    expect(resolveStep(STEP.texts, false, false, true)).toBe(STEP.texts);
  });

  it('puts the five written questions between Goals and LinkedIn, at word addresses', () => {
    expect(QUESTION_STEPS).toEqual([STEP.aim, STEP.story, STEP.people, STEP.style, STEP.job]);
    expect(QUESTION_STEPS.map(stepAddress)).toEqual(['aim', 'story', 'people', 'style', 'job']);
    for (const s of QUESTION_STEPS) {
      expect(s).toBeGreaterThan(STEP.goals);
      expect(s).toBeLessThan(STEP.linkedin);
      expect(stepFromAddress(stepAddress(s))).toBe(s);
    }
    // the numbered addresses are as before
    expect(stepAddress(STEP.welcome)).toBe('0');
    expect(stepAddress(STEP.gmail)).toBe('4');
    // the old Rate step's address lands on Ready
    expect(resolveStep(stepFromAddress('4.5'), true, true)).toBe(STEP.ready);
    expect(stepFromAddress('2')).toBe(STEP.goals);
    expect(stepFromAddress(undefined)).toBe(STEP.welcome);
    expect(stepFromAddress('nope')).toBeNaN();
    // Goals is followed by the first question; someone stored past Goals in the older setup is not sent back
    expect(resolveStep(3.1, false)).toBe(STEP.aim);
    expect(resolveStep(4, false)).toBe(STEP.linkedin);
    expect(stepPath(3.2, false)).toBe('/onboarding/aim');
  });

  it('opens a new profile on Welcome, at /onboarding/0', () => {
    expect(resolveStep(1, true)).toBe(STEP.welcome);
    expect(stepPath(1, false)).toBe('/onboarding/0');
    // nothing below the first step
    expect(resolveStep(0, true)).toBe(STEP.welcome);
    expect(resolveStep(-3, false)).toBe(STEP.welcome);
    expect(resolveStep(Number.NaN, false)).toBe(STEP.welcome);
  });

  it('moves a step of the older, longer setup forward to the step that comes next', () => {
    // old 2 About you, 3 Goals: the same content
    expect(resolveStep(2, true)).toBe(STEP.you);
    expect(resolveStep(3, true)).toBe(STEP.goals);
    // old 4 Resume (no longer a step): LinkedIn comes next
    expect(resolveStep(4, true)).toBe(STEP.linkedin);
    // old 5 Google: Gmail, or Ready on a build without Google
    expect(resolveStep(5, true)).toBe(STEP.gmail);
    expect(resolveStep(5, false)).toBe(STEP.ready);
    // old 6 LinkedIn, 7 meeting notes, 8 preferences, and anything past the end: Ready
    for (const old of [6, 7, 8, 10, 99]) {
      expect(resolveStep(old, true)).toBe(STEP.ready);
      expect(resolveStep(old, false)).toBe(STEP.ready);
    }
    expect(stepPath(8, false)).toBe('/onboarding/5');
  });

  it('never moves a stored step backwards', () => {
    for (const google of [true, false])
      for (const s of [1, 2, 3, 3.2, 3.5, 3.9, 4, 5, 5.5, 6, 7, 8, 9, 10, 11]) {
        const r = resolveStep(s, google);
        expect(visibleSteps(google)).toContain(r);
        if (s <= STEP.ready) expect(r).toBeGreaterThanOrEqual(s);
      }
  });

  it('marks an optional step passed without doing it as skipped, never done', () => {
    const steps = visibleSteps(false);
    expect(stepStatuses(steps, STEP.ready, { [STEP.aim]: true, [STEP.linkedin]: false })).toEqual([
      'done',
      'done',
      'done',
      'done',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
      'current',
    ]);
    expect(stepStatuses(steps, STEP.ready, { [STEP.linkedin]: true })[8]).toBe('done');
    expect(stepStatuses(steps, STEP.ready, { [STEP.phone]: true })[9]).toBe('done');
    expect(stepStatuses(steps, STEP.you, {}).slice(0, 4)).toEqual(['done', 'current', 'todo', 'todo']);
  });
});

/** Renders setup at an address for a profile that has reached `stored`, and lets its live queries settle. */
async function renderSetup(address: string, stored: number) {
  const u = await createLocalUser({ fullName: 'Sam Okafor', school: 'Michigan', onboardingStep: stored });
  await setCurrentUserId(u.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[address]}>
        <SessionProvider>
          <Routes>
            <Route path="/onboarding/:step" element={<Onboarding />} />
            <Route path="/" element={<p data-testid="home">home</p>} />
            <Route path="/welcome" element={<p data-testid="landing">landing</p>} />
          </Routes>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  await settle();
  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  return { host, q, done: () => act(() => root.unmount()) };
}

async function settle() {
  for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
}

describe('the LinkedIn step', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    live.available = false;
  });

  it('offers the export upload, and no live button, while live LinkedIn is not available', async () => {
    const { q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    expect(q('ob-linkedin-live')).toBeNull();
    expect(q('ob-linkedin')).not.toBeNull();
    expect(q('ob-skip')?.textContent).toMatch(/do this later/);
    done();
  });

  it('makes live connect the only way in, with no export anywhere', async () => {
    live.available = true;
    const { host, q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    expect(q('ob-linkedin-live')?.textContent).toBe('Connect LinkedIn');
    expect(q('ob-linkedin')).toBeNull();
    expect(q('ob-linkedin-upload')).toBeNull();
    expect(host.textContent).not.toMatch(/export/i);
    done();
  });

  it('says so, without offering an export, when live LinkedIn turns out not to be switched on', async () => {
    live.available = true;
    const { host, q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    await act(async () => q('ob-linkedin-live')!.click());
    await settle();
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/not switched on yet/);
    expect(q('ob-linkedin')).toBeNull();
    expect(host.textContent).not.toMatch(/export/i);
    // the skip stays, so setup can carry on
    expect(q('ob-skip')).not.toBeNull();
    done();
  });

  it('shows what a live connect imported', async () => {
    live.available = true;
    live.result = { ok: true, rows: 120, added: 118 };
    const { q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    await act(async () => q('ob-linkedin-live')!.click());
    await settle();
    expect(q('ob-linkedin-done')?.textContent).toMatch(/120 connections imported/);
    done();
  });

  it('a file that is not the export is not "connected": the error shows and the upload stays for a retry', async () => {
    const { host, q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    const input = q('ob-linkedin') as HTMLInputElement;
    const file = new File(['hello,world\n'], 'x.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(q('ob-linkedin-done')).toBeNull();
    expect(host.textContent).not.toMatch(/Connected/);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/found nobody/);
    // the box is still there, and Continue is not offered in place of the skip
    expect(q('ob-linkedin')).not.toBeNull();
    expect(q('ob-skip')).not.toBeNull();
    expect(await db.integrations.count()).toBe(0);
    done();
  });

  it('an empty record from before the fix reads as not connected, on this step and on Ready', async () => {
    const { q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    const user = (await db.users.toArray())[0]!;
    await db.integrations.put({
      id: 'int_stuck',
      userId: user.id,
      provider: 'linkedin_csv',
      status: 'active',
      scopes: [],
      syncState: { rows: 0 },
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    await settle();
    expect(q('ob-linkedin-done')).toBeNull();
    expect(q('ob-linkedin')).not.toBeNull();
    done();
    const ready = await renderSetup('/onboarding/5', STEP.ready);
    const again = (await db.users.toArray()).at(-1)!;
    await db.integrations.put({
      id: 'int_stuck2',
      userId: again.id,
      provider: 'linkedin_csv',
      status: 'active',
      scopes: [],
      syncState: { rows: 0 },
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    await settle();
    expect(ready.q('ob-ready-linkedin')?.getAttribute('data-status')).toBe('skipped');
    expect(ready.q('ob-ready-linkedin')?.textContent).not.toMatch(/Connected/);
    ready.done();
  });
});

describe('setup addresses', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  it('opens a new profile on Welcome, even from the address of the step after it', async () => {
    const { q, done } = await renderSetup('/onboarding/1', 1);
    expect(q('ob-welcome')).not.toBeNull();
    done();
  });

  it('takes the Orbit logo back to the landing page, from any step of setup', async () => {
    const { host, q, done } = await renderSetup('/onboarding/0', 1);
    expect(q('ob-welcome')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Back"]')).toBeNull();
    await act(async () => q('ob-home')!.click());
    await settle();
    expect(q('landing')).not.toBeNull();
    done();
  });

  it('moves a profile left on the older Resume step to LinkedIn', async () => {
    const { host, done } = await renderSetup('/onboarding/3', 4);
    expect(host.querySelector('h1')?.textContent).toMatch(/LinkedIn/);
    done();
  });

  it('moves a profile left on the older Google step to Ready on a build without Google', async () => {
    const { q, done } = await renderSetup('/onboarding/4', 5);
    expect(q('ob-ready')).not.toBeNull();
    expect(q('ob-ready-gmail')).toBeNull();
    done();
  });
});

/** Types into a field the way a person does, so React sees the change. */
function type(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('the phone step (plan 40)', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('comes after LinkedIn at /onboarding/phone, optional, and every step after it moves forward', () => {
    expect(STEP.phone).toBeGreaterThan(STEP.linkedin);
    expect(STEP.phone).toBeLessThan(STEP.gmail);
    expect(stepAddress(STEP.phone)).toBe('phone');
    expect(stepFromAddress('phone')).toBe(STEP.phone);
    expect(resolveStep(STEP.phone, false, true)).toBe(STEP.phone);
    // the old Rate step (a stored 5.5) still lands on Ready, never back on Phone
    expect(resolveStep(5.5, false, true)).toBe(STEP.ready);
  });

  it('saves a whole number with its country and moves on; Continue waits for a whole one', async () => {
    const { host, q, done } = await renderSetup('/onboarding/phone', STEP.phone);
    expect(q('ob-phone')!.textContent).toContain('Get a text when Orbit is ready');
    expect(q('ob-phone')!.textContent).not.toMatch(/[—!]/);
    const input = q('phone-input') as HTMLInputElement;
    const save = q('ob-phone-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, '4155550123');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('(415) 555-0123');
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    for (let i = 0; i < 20 && host.querySelector('[data-testid="ob-phone"]'); i++)
      await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(q('ob-phone')).toBeNull();
    const users = await db.users.toArray();
    const kv = await db.kv.get(`notify:contact:${users[0]!.id}`);
    expect(kv?.value).toMatchObject({ phone: '+14155550123', country: 'US', smsOn: true });
    done();
  });

  it('Skip saves nothing', async () => {
    const { host, q, done } = await renderSetup('/onboarding/phone', STEP.phone);
    await act(async () => q('ob-phone-skip')!.click());
    for (let i = 0; i < 20 && host.querySelector('[data-testid="ob-phone"]'); i++)
      await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(q('ob-phone')).toBeNull();
    const users = await db.users.toArray();
    expect(await db.kv.get(`notify:contact:${users[0]!.id}`)).toBeUndefined();
    done();
  });
});

describe('the written questions (plan 24)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  it('saves what is written on Continue and opens the next question', async () => {
    const { q, done } = await renderSetup('/onboarding/aim', STEP.aim);
    expect(q('ob-q')?.dataset.step).toBe('aim');
    expect(q('ob-eyebrow')?.textContent).toBe('In your words · 1 of 5');
    await act(async () =>
      type(q('ob-q-aim') as HTMLTextAreaElement, '  Product roles at fintech startups.  '),
    );
    await act(async () => q('ob-q-next')!.click());
    await settle();
    expect(q('ob-q')?.dataset.step).toBe('story');
    const [g] = await db.goals.toArray();
    expect(g?.aim).toBe('Product roles at fintech startups.');
    expect(g?.success).toBeUndefined();
    done();
  });

  it('changes nothing on Skip', async () => {
    const { q, done } = await renderSetup('/onboarding/story', STEP.story);
    await act(async () => type(q('ob-q-story') as HTMLTextAreaElement, 'I am a junior.'));
    await act(async () => q('ob-q-skip')!.click());
    await settle();
    expect(q('ob-q')?.dataset.step).toBe('people');
    expect((await db.goals.toArray())[0]?.story).toBeUndefined();
    done();
  });

  it('tells the posting link from the words in the job box', async () => {
    const { host, q, done } = await renderSetup('/onboarding/job', STEP.job);
    await act(async () =>
      type(q('ob-q-job') as HTMLInputElement, 'Stripe, PM intern https://jobs.lever.co/stripe/123'),
    );
    expect(q('ob-job-preview')?.textContent).toMatch(/Stripe, PM intern.*jobs\.lever\.co\/stripe/);
    await act(async () => q('ob-q-next')!.click());
    await settle();
    expect((await db.goals.toArray())[0]?.currentJob).toEqual({
      url: 'https://jobs.lever.co/stripe/123',
      text: 'Stripe, PM intern',
    });
    // the next step is LinkedIn
    expect(host.querySelector('h1')?.textContent).toMatch(/LinkedIn/);
    done();
  });
});

describe('18 or older, and the terms (launch audit item 15)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
  });
  const primary = (host: HTMLElement, label: RegExp) =>
    [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '')) as HTMLButtonElement;
  const fillYou = async (q: (id: string) => HTMLElement | null) => {
    await act(async () => type(q('ob-email') as HTMLInputElement, 'sam@umich.edu'));
    const year = q('ob-year') as HTMLSelectElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(year, year.options[1]!.value);
      year.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  it('the first step a student sees asks, with links to the Terms and the Privacy Policy, and waits for the tick', async () => {
    const { host, q, done } = await renderSetup('/onboarding/1', 2);
    await fillYou(q);
    const box = q('ob-age-terms') as HTMLInputElement;
    expect(box.type).toBe('checkbox');
    expect(box.required).toBe(true);
    expect(box.checked).toBe(false);
    const label = box.closest('label')!;
    expect(label.textContent).toBe('I am 18 or older and agree to the Terms and Privacy Policy.');
    expect([...label.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Terms', '/terms/'],
      ['Privacy Policy', '/privacy/'],
    ]);
    // everything else is filled in: only the box holds Continue back, and the page says so
    const go = primary(host, /^Continue$/);
    expect(go.disabled).toBe(true);
    expect(host.textContent).toContain('Tick the box to continue.');
    await act(async () => box.click());
    expect(go.disabled).toBe(false);
    expect(host.textContent).not.toContain('Tick the box to continue.');
    const before = Date.now();
    await act(async () => go.click());
    await settle();
    // setup moved on, and the time they confirmed is on their settings in this browser
    expect(host.querySelector('h1')?.textContent).not.toMatch(/Tell us about you/);
    const user = (await db.users.toArray())[0]!;
    const at = ((await db.settings.get(user.id)) as { adultConfirmedAt?: string }).adultConfirmedAt!;
    expect(Date.parse(at)).toBeGreaterThanOrEqual(before - 1000);
    expect(await adultConfirmedAt(user.id)).toBe(at);
    done();
  });

  it('is asked once: a student who ticked it never sees it again', async () => {
    const first = await renderSetup('/onboarding/1', 2);
    await fillYou(first.q);
    await act(async () => (first.q('ob-age-terms') as HTMLInputElement).click());
    await act(async () => primary(first.host, /^Continue$/).click());
    await settle();
    first.done();
    const user = (await db.users.toArray())[0]!;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/onboarding/1']}>
          <SessionProvider>
            <Routes>
              <Route path="/onboarding/:step" element={<Onboarding />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    await settle();
    expect(user.id).toBeTruthy();
    expect(host.querySelector('[data-testid="ob-name"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="ob-age-terms"]')).toBeNull();
    act(() => root.unmount());
  });

  it('Welcome asks too when that is where they start, and does not go on without it', async () => {
    const { host, q, done } = await renderSetup('/onboarding/0', 1);
    expect(q('ob-welcome')).not.toBeNull();
    const start = primary(host, /^Get started$/);
    expect(start.disabled).toBe(true);
    await act(async () => start.click());
    await settle();
    expect(q('ob-welcome')).not.toBeNull();
    await act(async () => (q('ob-age-terms') as HTMLInputElement).click());
    expect(start.disabled).toBe(false);
    await act(async () => start.click());
    await settle();
    expect(q('ob-welcome')).toBeNull();
    // the next step does not ask a second time
    expect(q('ob-name')).not.toBeNull();
    expect(q('ob-age-terms')).toBeNull();
    done();
  });

  it('a tick given just before signing in with Google goes with them to the account profile, once', async () => {
    const before = await createLocalUser({ fullName: 'Sam Okafor' });
    const at = await confirmAdult(before.id, { carry: true });
    // signing in makes them another profile in this browser
    const account = await createLocalUser({ fullName: 'Sam Okafor', email: 'sam@umich.edu' });
    expect(await adultConfirmedAt(account.id)).toBe(at);
    // it was theirs alone: the next new profile in this browser is asked
    const other = await createLocalUser({ fullName: 'Someone Else' });
    expect(await adultConfirmedAt(other.id)).toBeUndefined();
    // and one given without that hop stays with the profile it was given on
    const plain = await createLocalUser({ fullName: 'Plain' });
    await confirmAdult(plain.id);
    const next = await createLocalUser({ fullName: 'Next' });
    expect(await adultConfirmedAt(next.id)).toBeUndefined();
  });

  it('back from Google sign-in, the step opens with the tick they gave, keeps it, and never asks again', async () => {
    const before = await createLocalUser({ fullName: 'Sam Okafor' });
    const at = await confirmAdult(before.id, { carry: true });
    // signing in made them another profile in this browser; the step reads the tick in a live query, which only reads
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { q, done } = await renderSetup('/onboarding/1', 2);
    expect(q('ob-name')).not.toBeNull();
    expect(q('ob-age-terms')).toBeNull();
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/ReadOnlyError|liveQuery/);
    // and it is kept on this profile, and the carry is over
    const account = (await db.users.toArray()).find((u) => u.id !== before.id)!;
    await vi.waitFor(async () =>
      expect(((await db.settings.get(account.id)) as { adultConfirmedAt?: string }).adultConfirmedAt).toBe(
        at,
      ),
    );
    expect(localStorage.getItem('orbit:adult-confirmed')).toBeNull();
    errors.mockRestore();
    done();
  });

  it('the words have no em dash and no exclamation mark', () => {
    expect(AGE_TERMS_TEXT).toBe('I am 18 or older and agree to the Terms and Privacy Policy');
    expect(AGE_TERMS_TEXT).not.toMatch(/[—–!]/);
  });
});
