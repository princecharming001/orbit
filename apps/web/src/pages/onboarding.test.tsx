import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { AGE_TERMS_TEXT, adultConfirmedAt, confirmAdult } from '../engine/ageTerms';
import { listGoals } from '../engine/goals';
import type { LiveConnectResult } from '../engine/linkedinLive';
import { saveOwnWords } from '../engine/ownWords';
import { SessionProvider } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { Onboarding } from './Onboarding';
import {
  countedSteps,
  OPTIONAL_STEPS,
  resolveStep,
  STEP,
  starFor,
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
// orbit-notify is a second server function the fake account API does not serve: what the Phone step sends is recorded
const notifyMock = vi.hoisted(() => ({ saves: [] as unknown[] }));
vi.mock('../engine/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../engine/notify')>()),
  saveContact: async (_user: unknown, req: unknown) => {
    notifyMock.saves.push(req);
    return { ok: true, contact: { email: null, phone: null, country: null, emailOn: false, smsOn: true } };
  },
}));
vi.mock('../engine/linkedinLive', () => ({
  liveLinkedInAvailable: () => live.available,
  connectLinkedInLive: async () => live.result,
}));

/** Not to be pressed yet: off, or waiting for something it names once it is pressed. */
const held = (b: HTMLButtonElement) => b.disabled || b.getAttribute('aria-disabled') === 'true';

describe('setup steps', () => {
  it('asks one thing a screen between a welcome and a last screen: about you, the work, companies, add people', () => {
    expect(visibleSteps(false)).toEqual([
      STEP.welcome,
      STEP.you,
      STEP.goals,
      STEP.companies,
      STEP.linkedin,
      STEP.ready,
    ]);
    expect(countedSteps(false)).toEqual([STEP.you, STEP.goals, STEP.companies, STEP.linkedin]);
    // the framing screens are not steps of the setup
    expect(countedSteps(false)).not.toContain(STEP.welcome);
    expect(countedSteps(false)).not.toContain(STEP.ready);
  });

  it('asks for a phone number only with an Orbit account: a browser-only setup has nothing to text or email with', () => {
    expect(visibleSteps(false)).not.toContain(STEP.phone);
    expect(visibleSteps(true)).toEqual([
      STEP.welcome,
      STEP.you,
      STEP.goals,
      STEP.companies,
      STEP.pay,
      STEP.linkedin,
      STEP.phone,
      STEP.ready,
    ]);
    expect(countedSteps(true)).toEqual([
      STEP.you,
      STEP.goals,
      STEP.companies,
      STEP.pay,
      STEP.linkedin,
      STEP.phone,
    ]);
    // the membership is an Orbit account's alone: the server knows who paid
    expect(visibleSteps(false)).not.toContain(STEP.pay);
    // an address left on the Phone step moves on to the step after it
    expect(resolveStep(STEP.phone, false)).toBe(STEP.ready);
    expect(resolveStep(STEP.phone, true)).toBe(STEP.phone);
  });

  it('keeps the addresses people have: numbers, with Phone and the older written questions as words', () => {
    expect(stepAddress(STEP.welcome)).toBe('0');
    expect(stepAddress(STEP.you)).toBe('1');
    expect(stepAddress(STEP.goals)).toBe('2');
    expect(stepAddress(STEP.companies)).toBe('companies');
    expect(stepFromAddress('companies')).toBe(STEP.companies);
    expect(stepAddress(STEP.linkedin)).toBe('3');
    expect(stepAddress(STEP.phone)).toBe('phone');
    expect(stepAddress(STEP.pay)).toBe('pay');
    expect(stepFromAddress('pay')).toBe(STEP.pay);
    expect(stepFromAddress('2')).toBe(STEP.goals);
    expect(stepFromAddress(undefined)).toBe(STEP.welcome);
    expect(stepFromAddress('nope')).toBeNaN();
    // the old Rate step's address lands on Ready
    expect(resolveStep(stepFromAddress('4.5'), true)).toBe(STEP.ready);
    // the older written questions are part of Goals and Settings now: their addresses move on to what comes next
    expect(resolveStep(stepFromAddress('aim'), false)).toBe(STEP.companies);
    for (const word of ['story', 'people', 'style', 'job'])
      expect(resolveStep(stepFromAddress(word), false)).toBe(
        stepFromAddress(word) <= STEP.companies ? STEP.companies : STEP.linkedin,
      );
    // the old optional source steps came after LinkedIn and are gone: their addresses go on to what is next
    for (const word of ['texts', 'instagram', 'x']) {
      expect(resolveStep(stepFromAddress(word), false)).toBe(STEP.ready);
      expect(resolveStep(stepFromAddress(word), true)).toBe(STEP.phone);
    }
    expect(stepPath(3.2, false)).toBe('/onboarding/companies');
    expect(stepPath(3.5, false)).toBe('/onboarding/3');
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
    // the written questions (3.1 to 3.9) are part of Goals and Settings now: what comes next is companies, then LinkedIn
    for (const q of [3.1, 3.2]) expect(resolveStep(q, false)).toBe(STEP.companies);
    for (const q of [3.5, 3.9]) expect(resolveStep(q, false)).toBe(STEP.linkedin);
    // old 4 Resume (no longer a step): LinkedIn comes next
    expect(resolveStep(4, true)).toBe(STEP.linkedin);
    // old 5 Google (Gmail is in Settings now) and everything past it: Ready
    for (const old of [5, 6, 7, 8, 10, 99]) {
      expect(resolveStep(old, true)).toBe(STEP.ready);
      expect(resolveStep(old, false)).toBe(STEP.ready);
    }
    expect(stepPath(8, false)).toBe('/onboarding/5');
  });

  it('never moves a stored step backwards', () => {
    for (const account of [true, false])
      for (const s of [1, 2, 3, 3.2, 3.5, 3.9, 4, 4.2, 4.5, 5, 5.5, 6, 7, 8, 9, 10, 11]) {
        const r = resolveStep(s, account);
        expect(visibleSteps(account)).toContain(r);
        if (s <= STEP.ready) expect(r).toBeGreaterThanOrEqual(s);
      }
  });

  it('marks an optional step passed without doing it as skipped, never done', () => {
    const steps = visibleSteps(true);
    expect(OPTIONAL_STEPS.has(STEP.linkedin)).toBe(true);
    expect(OPTIONAL_STEPS.has(STEP.phone)).toBe(true);
    expect(OPTIONAL_STEPS.has(STEP.you)).toBe(false);
    // welcome, you, goals, companies, membership (never skippable), linkedin, phone, ready
    expect(stepStatuses(steps, STEP.ready, { [STEP.linkedin]: false })).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'skipped',
      'skipped',
      'current',
    ]);
    expect(stepStatuses(steps, STEP.ready, { [STEP.linkedin]: true, [STEP.phone]: true })).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'done',
      'done',
      'current',
    ]);
    expect(stepStatuses(countedSteps(false), STEP.you, {})).toEqual(['current', 'todo', 'todo', 'todo']);
  });

  it('reads every counted step as passed on the last screen and as to do on the first', () => {
    const counted = countedSteps(false);
    expect(counted).not.toContain(STEP.ready);
    expect(counted).not.toContain(STEP.welcome);
    // the last screen is not one of the counted steps: a skipped one still reads skipped, not "to do"
    expect(stepStatuses(counted, STEP.ready, { [STEP.linkedin]: false })).toEqual([
      'done',
      'done',
      'done',
      'skipped',
    ]);
    expect(stepStatuses(counted, STEP.ready, { [STEP.linkedin]: true })).toEqual([
      'done',
      'done',
      'done',
      'done',
    ]);
    expect(stepStatuses(counted, STEP.welcome, {})).toEqual(['todo', 'todo', 'todo', 'todo']);
  });

  it('gives the star one more colour a step, the same one whichever steps a setup has, and opens it on the last', () => {
    const account = visibleSteps(true).map(starFor);
    expect(account.map((t) => t.colors)).toEqual([0, 1, 2, 3, 4, 5, 6, 6]);
    expect(account.map((t) => t.finale)).toEqual([false, false, false, false, false, false, false, true]);
    // no membership and no phone in a browser-only setup: their colours come in with the step after
    expect(visibleSteps(false).map((x) => starFor(x).colors)).toEqual([0, 1, 2, 3, 5, 6]);
  });
});

/**
 * Renders setup at an address for a profile that has reached `stored`, and lets its live queries settle. With
 * `account`, the profile is signed in to an Orbit account (a fake server): `api` is that server.
 */
async function renderSetup(
  address: string,
  stored: number,
  opts: { account?: boolean; graduationYear?: number } = {},
) {
  let api: FakeOrbitApi | undefined;
  let u: { id: string };
  if (opts.account) {
    const signed = await signInToFakeApi();
    api = signed.api;
    u = signed.user;
    await db.users.update(u.id, { onboardingStep: stored });
  } else {
    u = await createLocalUser({
      fullName: 'Sam Okafor',
      school: 'Michigan',
      onboardingStep: stored,
      graduationYear: opts.graduationYear,
    });
  }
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
  return { host, q, api, done: () => act(() => root.unmount()) };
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
    expect(q('ob-skip')?.textContent).toBe('Skip for now');
    done();
  });

  it('is called Upload your LinkedIn connections file, gives the three export steps, and says where to come back', async () => {
    const { host, q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    expect(host.querySelector('h1')?.textContent).toBe('Upload your LinkedIn connections file');
    // the three steps to get the file (the progress list, which is for a screen reader, is another list)
    const steps = host.querySelector('ol.list-decimal')!;
    expect(steps.querySelectorAll('li').length).toBe(3);
    expect(steps.textContent).toMatch(/Settings, Data privacy, Get a copy of your data/);
    // Skip carries no note about where the connections are found again
    expect(q('ob-note')).toBeNull();
    expect(host.textContent).not.toMatch(/[\u2014!]/);
    done();
  });

  it('says how many people were added and how many rows had no name, and the Ready screen says the same', async () => {
    const { host, q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    const csv =
      'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n' +
      'Priya,Raman,https://www.linkedin.com/in/priya-raman-a1,,Stripe,Software Engineer,12 Mar 2026\n' +
      'Marcus,Lee,https://www.linkedin.com/in/marcus-lee-b2,,Goldman Sachs,Analyst,02 Feb 2026\n' +
      ',,,,Ramp,Intern,01 Jan 2026\n';
    const input = q('ob-linkedin') as HTMLInputElement;
    const file = new File([csv], 'Connections.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(q('ob-linkedin-done')?.textContent).toBe('2 added, 1 skipped (no name).');
    expect(await db.people.count()).toBe(2);
    expect(host.textContent).not.toMatch(/Keep this tab open/);
    done();
    const ready = await renderSetup('/onboarding/5', STEP.ready);
    const user = (await db.users.toArray()).find((u) => u.onboardingStep === STEP.ready)!;
    await db.integrations.put({
      id: 'int_file',
      userId: user.id,
      provider: 'linkedin_csv',
      status: 'active',
      scopes: [],
      syncState: { rows: 8, skipped: 1 },
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    await settle();
    expect(ready.q('ob-ready-linkedin')?.textContent).toContain('8 added, 1 skipped (no name).');
    ready.done();
  });

  it('says how many of the people added are hidden for want of a usable name, so the line adds up to People (V-19)', async () => {
    const { q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    const csv =
      'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n' +
      'Priya,Raman,https://www.linkedin.com/in/priya-raman-a1,,Stripe,Software Engineer,12 Mar 2026\n' +
      'Marcus,Lee,https://www.linkedin.com/in/marcus-lee-b2,,Goldman Sachs,Analyst,02 Feb 2026\n' +
      'Team7,Fan2,https://www.linkedin.com/in/team7-c3,,Figma,Designer,01 Feb 2026\n' +
      'Y,Q,https://www.linkedin.com/in/yq-d4,,Ramp,Intern,01 Jan 2026\n';
    const input = q('ob-linkedin') as HTMLInputElement;
    const file = new File([csv], 'Connections.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(q('ob-linkedin-done')?.textContent).toBe('4 added, 2 hidden because they have no usable name.');
    // the file's own count is kept for the last screen, which says the same
    const [li] = await db.integrations.toArray();
    expect(li?.syncState).toMatchObject({ rows: 4, skipped: 0, hidden: 2 });
    done();
    const ready = await renderSetup('/onboarding/5', STEP.ready);
    const user = (await db.users.toArray()).find((u) => u.onboardingStep === STEP.ready)!;
    await db.integrations.put({
      id: 'int_file2',
      userId: user.id,
      provider: 'linkedin_csv',
      status: 'active',
      scopes: [],
      syncState: li?.syncState ?? {},
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    await settle();
    expect(ready.q('ob-ready-linkedin')?.textContent).toContain(
      '4 added, 2 hidden because they have no usable name.',
    );
    ready.done();
  });

  it('makes live connect the only way in, with no export anywhere', async () => {
    live.available = true;
    const { host, q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    expect(q('ob-linkedin-live')?.textContent?.trim()).toBe('Connect LinkedIn');
    // LinkedIn's own mark is on the button
    expect(q('ob-linkedin-live')?.querySelector('svg')).not.toBeNull();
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

describe('what is typed in setup is kept (drafts)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
  });
  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
  /** A reload: the same profile at the same address, in a fresh page. */
  async function reload(address: string) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[address]}>
          <SessionProvider>
            <Routes>
              <Route path="/onboarding/:step" element={<Onboarding />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    await settle();
    const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    return { host, q, done: () => act(() => root.unmount()) };
  }

  it('brings back a name, email and school typed on About you after a reload, before Continue', async () => {
    const first = await renderSetup('/onboarding/1', 2);
    await act(async () => type(first.q('ob-name') as HTMLInputElement, 'Jordan Reyes'));
    await act(async () => type(first.q('ob-email') as HTMLInputElement, 'jordan@umich.edu'));
    await act(async () => type(first.q('ob-school') as HTMLInputElement, 'Michigan State'));
    // the draft is written a moment after the typing stops
    await wait(400);
    first.done();
    // a reload: the same profile, the same address, a fresh page
    const user = (await db.users.toArray())[0]!;
    expect(user.fullName).toBe('Sam Okafor');
    const again = await reload('/onboarding/1');
    const val = (id: string) => (again.q(id) as HTMLInputElement).value;
    expect(val('ob-name')).toBe('Jordan Reyes');
    expect(val('ob-email')).toBe('jordan@umich.edu');
    expect(val('ob-school')).toBe('Michigan State');
    again.done();
  });

  it('forgets the draft once Continue has saved the step, so the saved answer is what shows next time', async () => {
    const { host, q, done } = await renderSetup('/onboarding/1', 2);
    await act(async () => type(q('ob-name') as HTMLInputElement, 'Jordan Reyes'));
    await act(async () => type(q('ob-email') as HTMLInputElement, 'jordan@umich.edu'));
    await act(async () => type(q('ob-school') as HTMLInputElement, 'University of Michigan'));
    const year = q('ob-year') as HTMLSelectElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(year, year.options[1]!.value);
      year.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => (q('ob-age-terms') as HTMLInputElement).click());
    await wait(400);
    const user = (await db.users.toArray())[0]!;
    expect(await db.kv.get(`setup:draft:${user.id}:you`)).toBeTruthy();
    await act(async () =>
      (
        [...host.querySelectorAll('button')].find((b) =>
          /^Continue$/.test(b.textContent ?? ''),
        ) as HTMLElement
      ).click(),
    );
    await settle();
    expect(host.querySelector('h1')?.textContent).not.toMatch(/Tell us about you/);
    expect(await db.kv.get(`setup:draft:${user.id}:you`)).toBeUndefined();
    expect((await db.users.get(user.id))?.fullName).toBe('Jordan Reyes');
    done();
  });

  it('keeps a goal typed and left behind by a reload, and shows it again', async () => {
    const first = await renderSetup('/onboarding/2', STEP.goals);
    await act(async () => type(first.q('ob-aim') as HTMLTextAreaElement, 'Product roles at fintech.'));
    await wait(400);
    first.done();
    const again = await reload('/onboarding/2');
    expect((again.q('ob-aim') as HTMLTextAreaElement).value).toBe('Product roles at fintech.');
    // nothing was saved for real: the draft is only a copy of the form
    expect((await db.goals.toArray())[0]?.aim).toBeUndefined();
    again.done();
  });

  it('keeps the kind of work picked on Goals across a reload (Continue stays available)', async () => {
    const first = await renderSetup('/onboarding/2', STEP.goals);
    await act(async () => first.q('ob-fn-pm')!.click());
    await wait(400);
    first.done();
    const again = await reload('/onboarding/2');
    expect(again.q('ob-fn-pm')?.getAttribute('aria-pressed')).toBe('true');
    const cont = [...again.host.querySelectorAll('button')].find((b) =>
      /^Continue$/.test(b.textContent ?? ''),
    );
    expect((cont as HTMLButtonElement).disabled).toBe(false);
    again.done();
  });
});

describe('target companies in setup', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
  });

  it('adds a name as a chip, refuses a pasted paragraph with a note, and warns about a name it does not know', async () => {
    const { host, q, done } = await renderSetup('/onboarding/companies', STEP.companies);
    const add = async (text: string) => {
      await act(async () => type(q('ob-company') as HTMLInputElement, text));
      const btn = [...host.querySelectorAll('button')].find((b) => /^Add$/.test(b.textContent ?? ''))!;
      await act(async () => btn.click());
      await settle();
    };
    await add('x'.repeat(200));
    expect(host.textContent).toContain('too long for a company name');
    expect(host.querySelectorAll('[aria-label^="Remove "]').length).toBe(0);
    await add('asdfqwer');
    expect(host.textContent).toContain('Orbit does not know asdfqwer. Check the spelling');
    // it is on the list all the same, with its name cut and the remove button kept beside it
    const remove = host.querySelector('[aria-label="Remove asdfqwer"]') as HTMLElement;
    expect(remove).toBeTruthy();
    expect(remove.className).toContain('shrink-0');
    expect(remove.parentElement?.className).toContain('max-w-full');
    expect(remove.parentElement?.querySelector('.truncate')?.textContent).toBe('asdfqwer');
    await add('Stripe');
    expect(host.textContent).not.toContain('Orbit does not know Stripe');
    done();
  });

  it('does not take a LinkedIn link or an email address as a company: one plain line, nothing added, Continue waits (V-7)', async () => {
    const { host, q, done } = await renderSetup('/onboarding/companies', STEP.companies);
    const cont = () =>
      [...host.querySelectorAll('button')].find((b) =>
        /^Continue$/.test(b.textContent ?? ''),
      ) as HTMLButtonElement;
    const addBtn = () =>
      [...host.querySelectorAll('button')].find((b) =>
        /^Add$/.test(b.textContent ?? ''),
      ) as HTMLButtonElement;
    await act(async () =>
      type(q('ob-company') as HTMLInputElement, 'https://www.linkedin.com/in/sam-okafor-123'),
    );
    expect(q('ob-company-error')?.textContent).toBe(
      'That looks like a LinkedIn link. Add it in Settings, Profile instead.',
    );
    expect(addBtn().disabled).toBe(true);
    expect(cont().disabled).toBe(true);
    // Enter does not add it either, and the box keeps what was typed so the student can fix it
    await act(async () => {
      (q('ob-company') as HTMLInputElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(await db.targetCompanies.count()).toBe(0);
    expect((q('ob-company') as HTMLInputElement).value).toBe('https://www.linkedin.com/in/sam-okafor-123');
    await act(async () => type(q('ob-company') as HTMLInputElement, 'sam@example.com'));
    expect(q('ob-company-error')?.textContent).toBe(
      'That looks like an email address. Type the name of the company instead.',
    );
    // a company name clears the line and Continue goes on
    await act(async () => type(q('ob-company') as HTMLInputElement, 'Stripe'));
    expect(q('ob-company-error')).toBeNull();
    expect(cont().disabled).toBe(false);
    await act(async () => addBtn().click());
    await settle();
    expect((await db.targetCompanies.toArray()).map((t) => t.nameRaw)).toEqual(['Stripe']);
    done();
  });
});

describe('the email on the About you step', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
  });
  const pickYear = async (q: (id: string) => HTMLElement | null) => {
    const year = q('ob-year') as HTMLSelectElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(year, year.options[1]!.value);
      year.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => (q('ob-age-terms') as HTMLInputElement).click());
  };
  const goButton = (host: HTMLElement) =>
    [...host.querySelectorAll('button')].find((b) =>
      /^Continue$/.test(b.textContent ?? ''),
    ) as HTMLButtonElement;

  it('holds Continue back for an address that is not shaped like one, and says why once the field is left', async () => {
    const { host, q, done } = await renderSetup('/onboarding/1', 2);
    await pickYear(q);
    const email = q('ob-email') as HTMLInputElement;
    for (const bad of ['sam@umich', 'sam@', '@umich.edu', 'sam umich.edu', 'a@b@c.edu', 'sam@umich..edu']) {
      await act(async () => type(email, bad));
      expect(held(goButton(host)), bad).toBe(true);
    }
    // nothing is said while they are still typing
    expect(q('ob-email-error')).toBeNull();
    await act(async () => email.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    // it says what is wrong with this one, not just that something is
    expect(q('ob-email-error')?.textContent).toBe(
      'That does not look like an email address: it has two dots in a row.',
    );
    expect(email.getAttribute('aria-invalid')).toBe('true');
    await act(async () => type(email, 'sam@umich.edu'));
    expect(q('ob-email-error')).toBeNull();
    expect(held(goButton(host))).toBe(false);
    done();
  });

  it('offers the fix for a mistyped provider, and takes it only when it is chosen', async () => {
    const { q, done } = await renderSetup('/onboarding/1', 2);
    const email = q('ob-email') as HTMLInputElement;
    await act(async () => type(email, 'sam@gmial.com'));
    const hint = q('email-typo-hint')!;
    expect(hint.textContent).toContain('sam@gmail.com');
    expect(email.value).toBe('sam@gmial.com');
    await act(async () => (hint.querySelector('button') as HTMLButtonElement).click());
    expect(email.value).toBe('sam@gmail.com');
    expect(q('email-typo-hint')).toBeNull();
    done();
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
    await act(async () => q('ob-home')!.click());
    await settle();
    expect(q('landing')).not.toBeNull();
    done();
  });

  it('takes Back from Welcome to the landing page it came from, and shows no step count on Welcome or Ready', async () => {
    const welcome = await renderSetup('/onboarding/0', 1);
    expect(welcome.q('ob-progress')).toBeNull();
    await act(async () => (welcome.host.querySelector('button[aria-label="Back"]') as HTMLElement).click());
    await settle();
    expect(welcome.q('landing')).not.toBeNull();
    welcome.done();
    const you = await renderSetup('/onboarding/1', STEP.you);
    expect(you.q('ob-progress')?.textContent).toBe('Step 1 of 4');
    you.done();
    const ready = await renderSetup('/onboarding/5', STEP.ready);
    expect(ready.q('ob-ready')).not.toBeNull();
    expect(ready.q('ob-progress')).toBeNull();
    ready.done();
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
    notifyMock.saves.length = 0;
    await db.delete();
    await db.open();
  });
  afterEach(async () => {
    await leaveFakeApi();
  });

  it('comes after LinkedIn at /onboarding/phone, optional, and every step after it moves forward', () => {
    expect(STEP.phone).toBeGreaterThan(STEP.linkedin);
    expect(STEP.phone).toBeLessThan(STEP.ready);
    expect(stepAddress(STEP.phone)).toBe('phone');
    expect(stepFromAddress('phone')).toBe(STEP.phone);
    expect(resolveStep(STEP.phone, true)).toBe(STEP.phone);
    // the old Rate step (a stored 5.5) still lands on Ready, never back on Phone
    expect(resolveStep(5.5, true)).toBe(STEP.ready);
  });

  it('saves a whole number with its country and moves on; Continue waits for a whole one', async () => {
    const { host, q, done } = await renderSetup('/onboarding/phone', STEP.phone, { account: true });
    expect(q('ob-phone')!.textContent).toContain('Where should we text you?');
    expect(q('ob-phone')!.textContent).not.toMatch(/[\u2014!]/);
    const input = q('phone-input') as HTMLInputElement;
    const save = q('ob-phone-save') as HTMLButtonElement;
    expect(held(save)).toBe(true);
    // it says why once it is pressed, and stays
    expect(q('ob-missing')).toBeNull();
    await act(async () => save.click());
    expect(q('ob-missing')?.textContent).toBe('Enter the whole number, with its area code.');
    expect(notifyMock.saves).toEqual([]);
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, '4155550123');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('(415) 555-0123');
    expect(held(save)).toBe(false);
    expect(q('ob-missing')).toBeNull();
    await act(async () => save.click());
    for (let i = 0; i < 20 && host.querySelector('[data-testid="ob-phone"]'); i++)
      await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(q('ob-phone')).toBeNull();
    // the account's server keeps the number: it is what sends the text
    expect(notifyMock.saves).toEqual([{ phone: '+14155550123', country: 'US', smsOn: true }]);
    done();
  });

  it('has a Gmail step only where the sign-in does not bring the mail', () => {
    expect(visibleSteps(true)).not.toContain(STEP.mail);
    expect(visibleSteps(false, true)).not.toContain(STEP.mail);
    expect(countedSteps(true, true)).toEqual([
      STEP.you,
      STEP.goals,
      STEP.companies,
      STEP.pay,
      STEP.mail,
      STEP.linkedin,
      STEP.phone,
    ]);
    expect(stepFromAddress(stepAddress(STEP.mail))).toBe(STEP.mail);
    // left on it when the switch goes off: on to adding people
    expect(resolveStep(STEP.mail, true)).toBe(STEP.linkedin);
  });

  it('Skip saves nothing', async () => {
    const { host, q, done } = await renderSetup('/onboarding/phone', STEP.phone, { account: true });
    await act(async () => q('ob-phone-skip')!.click());
    for (let i = 0; i < 20 && host.querySelector('[data-testid="ob-phone"]'); i++)
      await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(q('ob-phone')).toBeNull();
    expect(notifyMock.saves).toEqual([]);
    done();
  });

  it('is not a step at all without an account: the address moves on, and nothing about a text or email is promised', async () => {
    const { host, q, done } = await renderSetup('/onboarding/phone', STEP.phone);
    expect(q('ob-phone')).toBeNull();
    expect(q('phone-input')).toBeNull();
    expect(host.textContent).not.toMatch(/text you|email you|Get a text/i);
    done();
  });
});

describe('what you want (the work, the goal, the companies)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
  });
  const cont = (host: HTMLElement) =>
    [...host.querySelectorAll('button')].find((b) => /^Continue$/.test(b.textContent ?? '')) as HTMLElement;

  it('keeps the goal as the goal and makes no target company out of it', async () => {
    const { host, q, done } = await renderSetup('/onboarding/2', STEP.goals);
    await act(async () =>
      type(q('ob-aim') as HTMLTextAreaElement, '  A summer internship at a bank or a startup  '),
    );
    await act(async () => cont(host).click());
    await settle();
    const [g] = await db.goals.toArray();
    expect(g?.aim).toBe('A summer internship at a bank or a startup');
    expect(await db.targetCompanies.count()).toBe(0);
    // the pace is not asked: a new student starts at four a week
    const u = (await db.users.toArray())[0]!;
    expect((await db.settings.get(u.id))?.weeklyOutreachTarget).toBe(4);
    // the next step is the companies
    expect(host.querySelector('h1')?.textContent).toBe('Where would you love to work?');
    done();
  });

  it('refuses a pasted LinkedIn link with a plain line, and keeps Continue from saving it', async () => {
    const { host, q, done } = await renderSetup('/onboarding/2', STEP.goals);
    await act(async () =>
      type(q('ob-aim') as HTMLTextAreaElement, 'https://www.linkedin.com/in/sam-okafor-1a2b3c'),
    );
    expect(q('ob-aim-error')?.textContent).toBe(
      'That looks like a LinkedIn link. Add it in Settings, Profile instead.',
    );
    expect((cont(host) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => type(q('ob-aim') as HTMLTextAreaElement, 'Product roles at fintech'));
    expect(q('ob-aim-error')).toBeNull();
    expect((cont(host) as HTMLButtonElement).disabled).toBe(false);
    done();
  });

  it('names companies in their own labelled field, with a few to tap, and a tap adds one', async () => {
    const { host, q, done } = await renderSetup('/onboarding/companies', STEP.companies);
    expect(q('ob-company')?.getAttribute('aria-label')).toBe('Companies');
    const starters = [...host.querySelectorAll('[data-testid="ob-company-starter"]')].map((b) =>
      b.textContent?.trim(),
    );
    expect(starters).toEqual(['Stripe', 'JPMorgan', 'Goldman Sachs']);
    await act(async () => (host.querySelector('[data-testid="ob-company-starter"]') as HTMLElement).click());
    await settle();
    expect((await db.targetCompanies.toArray()).map((t) => t.nameRaw)).toEqual(['Stripe']);
    // the chips go once there is a company, and the company shows as a chip
    expect(host.querySelector('[data-testid="ob-company-starter"]')).toBeNull();
    expect(host.querySelector('[aria-label="Remove Stripe"]')).not.toBeNull();
    expect(q('ob-company')).not.toBeNull();
    done();
  });

  it('never changes a pace that was set before (it is in Settings now)', async () => {
    const { host, done } = await renderSetup('/onboarding/2', STEP.goals);
    const u = (await db.users.toArray())[0]!;
    await db.settings.update(u.id, { weeklyOutreachTarget: 12 });
    await act(async () => cont(host).click());
    await settle();
    expect((await db.settings.get(u.id))?.weeklyOutreachTarget).toBe(12);
    done();
  });

  it('makes the recruiting goal as the companies are left, with what was typed but not added', async () => {
    const { host, q, done } = await renderSetup('/onboarding/companies', STEP.companies);
    await act(async () => (host.querySelector('[data-testid="ob-company-starter"]') as HTMLElement).click());
    await settle();
    await act(async () => type(q('ob-company') as HTMLInputElement, 'Figma'));
    await act(async () => cont(host).click());
    await settle();
    const u = (await db.users.toArray())[0]!;
    const goals = await listGoals(u.id);
    expect(goals.map((g) => g.kind)).toEqual(['recruiting']);
    expect([...(goals[0]!.targets?.organizations ?? [])].sort()).toEqual(['Figma', 'Stripe']);
    expect(host.querySelector('h1')?.textContent).toMatch(/LinkedIn/);
    done();
  });

  it('offers no written questions and no note about where other goals went', async () => {
    const { host, q, done } = await renderSetup('/onboarding/2', STEP.goals);
    expect(q('ob-note')).toBeNull();
    expect(host.querySelector('[data-testid="ob-q"]')).toBeNull();
    done();
  });
});

describe('About you: the name, the email and the resume', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
  });
  const continueButton = (host: HTMLElement) =>
    [...host.querySelectorAll('button')].find((b) =>
      /^Continue$/.test(b.textContent ?? ''),
    ) as HTMLButtonElement;

  it('keeps a name to 60 characters, with a count once it gets long', async () => {
    const { q, host, done } = await renderSetup('/onboarding/1', 2);
    const name = q('ob-name') as HTMLInputElement;
    expect(name.maxLength).toBe(60);
    await act(async () => type(name, 'A'.repeat(45)));
    expect(host.textContent).toContain('45 of 60');
    done();
  });

  it('refuses a link as a name, and says so once the field is left', async () => {
    const { q, host, done } = await renderSetup('/onboarding/1', 2);
    const name = q('ob-name') as HTMLInputElement;
    await act(async () => type(name, 'https://www.linkedin.com/in/sam'));
    await act(async () => name.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(q('ob-name-error')?.textContent).toBe('That looks like a link. Type your name instead.');
    expect(held(continueButton(host))).toBe(true);
    // what is missing is said once Continue is pressed
    expect(q('ob-missing')).toBeNull();
    await act(async () => continueButton(host).click());
    expect(host.textContent).toContain('a name, not a link');
    done();
  });

  it('does not ask for a resume, and carries no note about where it goes', async () => {
    const { q, host, done } = await renderSetup('/onboarding/1', 2);
    expect(host.querySelector('input[type="file"]')).toBeNull();
    expect(q('ob-note')).toBeNull();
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
    // everything else is filled in: only the box holds Continue back, and a press says so
    const go = primary(host, /^Continue$/);
    expect(held(go)).toBe(true);
    expect(host.textContent).not.toContain('Tick the box to continue.');
    await act(async () => go.click());
    expect(host.textContent).toContain('Tick the box to continue.');
    await act(async () => box.click());
    expect(held(go)).toBe(false);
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
    expect(held(start)).toBe(true);
    expect(q('ob-missing')).toBeNull();
    await act(async () => start.click());
    await settle();
    // the reason is under the box it is about, above the button and not grey (F-22)
    const reason = q('ob-missing')!;
    expect(reason.textContent).toBe('Tick the box to continue.');
    expect(reason.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      reason.compareDocumentPosition(q('ob-age-terms')!) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(reason.className).not.toMatch(/text-ink-3/);
    expect(q('ob-welcome')).not.toBeNull();
    await act(async () => (q('ob-age-terms') as HTMLInputElement).click());
    expect(held(start)).toBe(false);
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

describe('About you: school and graduation year', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    live.available = false;
  });
  const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

  const academic = (now: Date) => (now.getMonth() >= 7 ? now.getFullYear() + 1 : now.getFullYear());

  it('offers recent graduates and seniors as well as the years ahead', async () => {
    const { q, done } = await renderSetup('/onboarding/1', 2);
    const options = [...(q('ob-year') as HTMLSelectElement).options].map((o) => [
      o.value,
      o.textContent ?? '',
    ]);
    const first = academic(new Date());
    // the two classes before this school year's are recent graduates; this year's class and the next ones follow
    expect(options.map(([v]) => v)).toEqual([
      '',
      ...Array.from({ length: 8 }, (_, i) => String(first - 2 + i)),
    ]);
    expect(options[1]![1]).toBe(`${first - 2} (graduated)`);
    expect(options[2]![1]).toBe(`${first - 1} (graduated)`);
    expect(options[3]![1]).toMatch(new RegExp(`^${first} \\((senior|graduated)\\)$`));
    done();
  });

  /** Fills the step the way a student does and presses Continue; the saved profile comes back. */
  async function continueWith(email: string, school: string) {
    const { host, q, done } = await renderSetup('/onboarding/1', 2);
    await act(async () => type(q('ob-name') as HTMLInputElement, 'Jordan Reyes'));
    await act(async () => type(q('ob-email') as HTMLInputElement, email));
    await act(async () => type(q('ob-school') as HTMLInputElement, school));
    const year = q('ob-year') as HTMLSelectElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(year, year.options[4]!.value);
      year.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => (q('ob-age-terms') as HTMLInputElement | null)?.click());
    await wait(100);
    await act(async () =>
      (
        [...host.querySelectorAll('button')].find((b) =>
          /^Continue$/.test(b.textContent ?? ''),
        ) as HTMLElement
      ).click(),
    );
    await settle();
    await wait(200);
    const saved = (await db.users.toArray())[0]!;
    done();
    return saved;
  }

  it('takes the school domain from a school address', async () => {
    const saved = await continueWith('jordan@umich.edu', 'University of Michigan - Ann Arbor');
    expect(saved.schoolDomain).toBe('umich.edu');
  });

  it('takes it from the school itself when the address is a gmail one, never gmail.com', async () => {
    const saved = await continueWith('jordan@gmail.com', 'University of Michigan - Ann Arbor');
    expect(saved.email).toBe('jordan@gmail.com');
    expect(saved.schoolDomain).toBe('umich.edu');
  });

  it('starts the recruiting cycle on full-time work for a senior and on a summer for everyone else', async () => {
    const cycleAfterGoals = async (graduationYear?: number) => {
      await Promise.all(db.tables.map((t) => t.clear()));
      const { host, q, done } = await renderSetup('/onboarding/2', STEP.goals, { graduationYear });
      await act(async () => q('ob-fn-pm')!.click());
      await act(async () =>
        (
          [...host.querySelectorAll('button')].find((b) =>
            /^Continue$/.test(b.textContent ?? ''),
          ) as HTMLElement
        ).click(),
      );
      await settle();
      await wait(200);
      const u = (await db.users.toArray())[0]!;
      const cycle = (await db.goals.get(u.id))?.cycleLabel;
      done();
      return cycle;
    };
    const year = academic(new Date());
    expect(await cycleAfterGoals(year)).toMatch(/^Full-time \d{4} new grad$/);
    expect(await cycleAfterGoals(year + 2)).toMatch(/^Summer \d{4} internship$/);
    expect(await cycleAfterGoals(undefined)).toMatch(/^Summer \d{4} internship$/);
  });
});

describe('the last screen of setup (F-22)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    live.available = false;
  });

  /** Renders the last screen with the saved answers already there, recording every state of the People row. */
  async function readyWith(aim?: string, withFile = false) {
    const u = await createLocalUser({
      fullName: 'Sam Okafor',
      school: 'Cornell University',
      onboardingStep: STEP.ready,
    });
    await setCurrentUserId(u.id);
    if (aim) await saveOwnWords({ id: u.id }, { aim });
    if (withFile)
      await db.integrations.put({
        id: 'int_file3',
        userId: u.id,
        provider: 'linkedin_csv',
        status: 'active',
        scopes: [],
        syncState: { rows: 5, skipped: 0, hidden: 0 },
        connectedAt: '2026-01-01T00:00:00.000Z',
      });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const seen: string[] = [];
    const watch = new MutationObserver(() => {
      const t = host.querySelector('[data-testid="ob-ready-linkedin"]')?.textContent;
      if (t) seen.push(t);
    });
    watch.observe(host, { childList: true, subtree: true, characterData: true });
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/onboarding/5']}>
          <SessionProvider>
            <Routes>
              <Route path="/onboarding/:step" element={<Onboarding />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    await settle();
    watch.disconnect();
    return { host, seen, done: () => act(() => root.unmount()) };
  }

  it('does not say "Nobody yet" for a moment before it has read the people it was given', async () => {
    const { host, seen, done } = await readyWith(undefined, true);
    expect(host.querySelector('[data-testid="ob-ready-linkedin"]')?.textContent).toContain('5 added');
    expect(seen.length).toBeGreaterThan(0);
    for (const t of seen) expect(t).not.toMatch(/Nobody yet/);
    done();
  });

  it('says "Nobody yet" once it has read that there is nobody', async () => {
    const { host, done } = await readyWith();
    expect(host.querySelector('[data-testid="ob-ready-linkedin"]')?.textContent).toContain('Nobody yet');
    expect(host.querySelector('[data-testid="ob-ready-linkedin"]')?.getAttribute('data-status')).toBe(
      'skipped',
    );
    done();
  });

  it('is the name, one line and one way on: no list of what was answered', async () => {
    const { host, done } = await readyWith('A summer internship at a bank or a startup');
    expect(host.querySelector('h1')?.textContent).toBe('This is your orbit, Sam');
    expect(host.querySelector('[data-testid="ob-ready-open"]')?.textContent).toBe('Step inside');
    expect(host.textContent).not.toContain('A summer internship');
    // nobody is in yet, so the way to bring them in is there
    expect(host.querySelector('[data-testid="ob-ready-connect"]')?.textContent).toBe('Connect LinkedIn');
    done();
  });
});

describe('moving through setup faster than it settles', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    localStorage.clear();
    live.available = false;
  });
  const title = (host: HTMLElement) => host.querySelector('h1')?.textContent;
  const button = (host: HTMLElement, label: RegExp) =>
    [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '')) as HTMLElement;
  const arrow = (host: HTMLElement) => host.querySelector('button[aria-label="Back"]') as HTMLElement;

  it('a double press of Continue goes on one step, not two', async () => {
    const { host, done } = await renderSetup('/onboarding/2', STEP.goals);
    const go = button(host, /^Continue$/);
    await act(async () => {
      go.click();
      go.click();
    });
    await settle();
    expect(title(host)).toBe('Where would you love to work?');
    done();
  });

  it('a double press of Back goes back one step, with what was picked kept', async () => {
    const { host, q, done } = await renderSetup('/onboarding/companies', STEP.companies);
    await act(async () => type(q('ob-company') as HTMLInputElement, 'Figma'));
    await act(async () => {
      arrow(host).click();
      arrow(host).click();
    });
    await settle();
    expect(title(host)).toBe('What work do you want?');
    expect((await db.targetCompanies.toArray()).map((t) => t.nameRaw)).toEqual(['Figma']);
    done();
  });

  it('Back and Continue one after the other end where the last press went, and both still work after', async () => {
    const { host, q, done } = await renderSetup('/onboarding/3', STEP.linkedin);
    await act(async () => arrow(host).click());
    await settle();
    expect(title(host)).toBe('Where would you love to work?');
    expect(q('ob-star')?.dataset.colors).toBe('3');
    await act(async () => button(host, /^Continue$/).click());
    await settle();
    expect(title(host)).toMatch(/LinkedIn/);
    expect(q('ob-star')?.dataset.colors).toBe('5');
    await act(async () => q('ob-skip')!.click());
    await settle();
    expect(q('ob-ready')).not.toBeNull();
    expect(q('ob-star')?.dataset.finale).toBe('true');
    await act(async () => arrow(host).click());
    await settle();
    expect(title(host)).toMatch(/LinkedIn/);
    expect(q('ob-star')?.dataset.finale).toBeUndefined();
    done();
  });
});

describe('About you after Google sign-in', () => {
  afterEach(async () => {
    await leaveFakeApi();
  });

  it('asks only for the school and the year: Google gave the name and the email', async () => {
    const { host, q, done } = await renderSetup('/onboarding/1', 2, { account: true });
    expect(host.querySelector('h1')?.textContent).toMatch(/^Where do you study, \w+\?$/);
    expect(q('ob-name')).toBeNull();
    expect(q('ob-email')).toBeNull();
    expect(q('ob-school')).not.toBeNull();
    expect(q('ob-year')).not.toBeNull();
    done();
  });
});

describe('the membership step', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });
  afterEach(async () => {
    await leaveFakeApi();
  });
  const open = async (state: Record<string, unknown>) => {
    const { api, user } = await signInToFakeApi();
    Object.assign(api.state, { member: false, ...state });
    await db.users.update(user.id, { onboardingStep: STEP.pay });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/onboarding/pay']}>
          <SessionProvider>
            <Routes>
              <Route path="/onboarding/:step" element={<Onboarding />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    await settle();
    const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    return { host, q, done: () => act(() => root.unmount()) };
  };

  it('says what they get, the whole price and that it is paid once where the server names no plans', async () => {
    const { q, done } = await open({});
    const page = q('ob-pay')!;
    const features = [...q('ob-pay-features')!.querySelectorAll('li')];
    expect(features).toHaveLength(5);
    expect(features[0]!.textContent).toBe("Search your friends' networks all at once");
    // each has its own turning star, which says nothing to a screen reader and stands still where motion is not wanted
    const stars = features.map((f) => f.querySelector('img')!);
    expect(new Set(stars.map((s) => s.getAttribute('src'))).size).toBe(5);
    expect(stars.every((s) => s.alt === '')).toBe(true);
    expect(
      features.every((f) => f.querySelector('source')?.media === '(prefers-reduced-motion: reduce)'),
    ).toBe(true);
    expect(q('ob-pay-price')?.textContent).toContain('$30 once');
    expect(q('ob-pay-go')?.textContent).toBe('Unlock Orbit');
    expect(q('ob-pay-plans')).toBeNull();
    expect(page.textContent).not.toMatch(/[\u2014!]/);
    done();
  });

  it('offers the plans the server names, the cheaper a month picked, and the terms follow the pick', async () => {
    const { q, done } = await open({
      plans: [
        { id: 'half', months: 6, cents: 15000, payUrl: 'https://buy.stripe.com/a' },
        { id: 'month', months: 1, cents: 3000, payUrl: 'https://buy.stripe.com/b' },
      ],
    });
    const picked = (id: string) => q(`ob-pay-plan-${id}`)!.querySelector('input')!.checked;
    expect(q('ob-pay-price')).toBeNull();
    expect([picked('half'), picked('month')]).toEqual([true, false]);
    expect(q('ob-pay-plan-half')?.textContent).toBe('Save 17%6 months$25 a month');
    expect(q('ob-pay-plan-month')?.textContent).toBe('Monthly$30 a month');
    // what renews, and how often, is said where they pay
    expect(q('ob-pay')?.textContent).toContain('$150 every 6 months, until you cancel');
    await act(async () => q('ob-pay-plan-month')!.querySelector('input')!.click());
    expect([picked('half'), picked('month')]).toEqual([false, true]);
    expect(q('ob-pay')?.textContent).toContain('$30 a month, until you cancel');
    done();
  });

  it('offers to continue free only where the server does, and goes on to the next step', async () => {
    const without = await open({});
    expect(without.q('ob-pay-free')).toBeNull();
    without.done();
    await leaveFakeApi();
    await db.delete();
    await db.open();
    const { q, done } = await open({ freeTier: true });
    expect(q('ob-pay-free')?.textContent).toBe('Continue free');
    await act(async () => q('ob-pay-free')!.click());
    for (let i = 0; i < 30 && q('ob-pay'); i++) await settle();
    expect(q('ob-pay')).toBeNull();
    // the live LinkedIn is a member's: the free way in is the file
    expect(q('ob-linkedin-live')).toBeNull();
    localStorage.clear();
    done();
  });
});
