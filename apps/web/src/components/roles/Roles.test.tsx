/**
 * Plan 44 §13, the browser's components: the Roles page against the fake orbit-api (the real client, the real
 * shapes). The profile screen (edit a skill, untick a kind, widen the level, answer once), the table (sort, filters,
 * range pick, keyboard, keeps its place on return), the panel (parts, quotes, gaps, the way in), every state in §2.5,
 * the narrow layout, and the chat's card and the posting card's score.
 */
import type { Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ user: undefined as unknown, userId: undefined as string | undefined }));
vi.mock('../../state/session', () => ({
  useSession: () => ({ user: session.user, userId: session.userId }),
}));
// a logo is a lookup of its own; the rows only need the name beside it
vi.mock('../CompanyLogo', () => ({ CompanyLogo: () => null }));
// who could introduce them is the company page's graph: not what these tests are about
vi.mock('../../engine/graph', async (orig) => ({
  ...(await orig<typeof import('../../engine/graph')>()),
  reachCompany: vi.fn(async () => ({
    people: [],
    direct: [],
    saved: [],
    former: [],
    alumni: [],
    twoHop: [],
    twoHopAll: [],
  })),
}));

import { PlanFit } from '../../chat/ui/cards/PlanFit';
import { RolesCard } from '../../chat/ui/cards/RolesCard';
import { db, wipeDatabase } from '../../db/schema';
import { resetCompanyFindsForTests } from '../../engine/companyFinds';
import { setFeatureForTests } from '../../engine/features';
import { reachCompany } from '../../engine/graph';
import {
  keptMatches,
  keptProfile,
  keptSearch,
  refreshMatches,
  resetRolesForTests,
  rolesSettledForTests,
  setCompanyPollForTests,
  tableMatches,
} from '../../engine/roles';
import { SAMPLE_JOBS, SAMPLE_MORE, type SampleJob } from '../../engine/rolesSample';
import { createRolesSim, NOT_READ_NOTE } from '../../engine/rolesSim';
import { forgetIntros } from '../../engine/rolesWayIn';
import { forgetReads, refreshAccount, setOrbitApiFetchForTests } from '../../integrations/orbitApi';
import { RolesPage } from '../../pages/Roles';
import { forgetViews } from '../../state/viewState';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { ToastProvider } from '../../ui';
import { RolesTable, whyWords } from './RolesTable';

const T0 = '2026-11-24T12:00:00.000Z';

/**
 * The year the made-up student graduates: two years from now, so they are a student (graduating more than a year
 * away) whenever the suite runs. The level comes from dates by the server's own rule (core `profileLevelOf`): a
 * graduation within a year is a new grad, who is shown entry roles and not internships.
 */
const GRAD = new Date().getFullYear() + 2;

async function seedResume(userId: string) {
  await db.resumes.put({
    id: `r_${userId}`,
    userId,
    filename: 'Resume.pdf',
    text: '',
    isCurrent: true,
    createdAt: T0,
    parsedAt: T0,
  });
  await db.resumeFacets.bulkPut([
    {
      id: `f1_${userId}`,
      resumeId: `r_${userId}`,
      kind: 'experience',
      title: 'Software Engineering Intern',
      organizationName: 'Brex',
      startDate: '2026-06-01',
      endDate: '2026-08-15',
      text: 'Built a reconciliation service in Go; wrote SQL reports for the finance team.',
      keywords: [],
      confirmed: true,
    },
    {
      id: `f2_${userId}`,
      resumeId: `r_${userId}`,
      kind: 'project',
      title: 'Campus marketplace',
      text: 'React and Postgres marketplace used by 800 students.',
      keywords: [],
      confirmed: true,
    },
    {
      id: `f3_${userId}`,
      resumeId: `r_${userId}`,
      kind: 'education',
      title: 'BS Computer Science',
      organizationName: 'Cornell University',
      endDate: `${GRAD}-05-31`,
      text: 'BS Computer Science.',
      keywords: [],
      confirmed: true,
    },
    {
      id: `f4_${userId}`,
      resumeId: `r_${userId}`,
      kind: 'skill_group',
      text: 'Go, Python, SQL, React, TypeScript',
      keywords: [],
      confirmed: true,
    },
  ]);
}

let api: FakeOrbitApi;
let user: User;
let host: HTMLDivElement;
let root: Root;
let where = '';

function Where() {
  const loc = useLocation();
  where = `${loc.pathname}${loc.search}`;
  return null;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await wipeDatabase();
  resetRolesForTests();
  forgetIntros();
  resetCompanyFindsForTests();
  ({ api, user } = await signInToFakeApi());
  api.state.features = ['roles'];
  // four a step, so the sample roles take several steps as the server's sixty would
  api.state.roles = createRolesSim({ step: 4 });
  await refreshAccount();
  await seedResume(user.id);
  session.user = user;
  session.userId = user.id;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
/** Answers a test held back on purpose: let go first thing after every test, so one that ran out of time cannot leave
 * a read waiting that the next test's teardown would wait on forever. */
const heldAnswers = new Set<() => void>();
/** Counts tests torn down. A test that ran out of time goes on running in the background; its waits see this move and
 * stop, rather than clicking through the next test's page. */
let testsOver = 0;
const NO_REACH = async () => ({
  people: [],
  direct: [],
  saved: [],
  former: [],
  alumni: [],
  twoHop: [],
  twoHopAll: [],
});
afterEach(async () => {
  testsOver++;
  for (const letGo of heldAnswers) letGo();
  heldAnswers.clear();
  vi.mocked(reachCompany).mockImplementation(NO_REACH);
  act(() => root.unmount());
  // a refresh the page started on arriving finishes here: its writes belong to this test's database, not the next
  await rolesSettledForTests();
  host.remove();
  document.body.innerHTML = '';
  resetRolesForTests();
  forgetViews();
  setFeatureForTests('roles', undefined);
  await leaveFakeApi();
});

const $ = (id: string, within: ParentNode = document.body) =>
  within.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const $$ = (id: string, within: ParentNode = document.body) => [
  ...within.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const click = (el: Element | null, init: MouseEventInit = {}) =>
  act(async () => {
    if (!el) throw new Error('nothing to click');
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  });
async function until(fn: () => unknown, ms = 5000) {
  const t = Date.now();
  const test = testsOver;
  while (!fn()) {
    if (testsOver !== test) throw new Error('the test is over');
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${fn.toString()}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}
/** Like until, for a check that reads the database. */
async function untilAsync(fn: () => Promise<boolean>, ms = 5000) {
  const t = Date.now();
  const test = testsOver;
  while (!(await fn())) {
    if (testsOver !== test) throw new Error('the test is over');
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${fn.toString()}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}
async function choose(select: HTMLElement | null, value: string) {
  await act(async () => {
    const s = select as HTMLSelectElement;
    s.value = value;
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function key(el: Element | null, k: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    el!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
  });
}

async function show(path = '/roles') {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider>
          <Where />
          <Routes>
            <Route path="/roles" element={<RolesPage />} />
            <Route path="/companies/:id" element={<div data-testid="company-page" />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
  });
}

/** The first visit through to the table: read the resume, accept what Orbit read, Find roles, every role read. */
/** LinkedIn changed on the server since Orbit opened: the sync status says so, and the app asks again. */
const linkedInMoved = () => forgetReads('linkedin');

async function buildAndSearch() {
  await show();
  await until(() => $('roles-first-visit') && $('profile-use-resume'));
  await click($('profile-read'));
  await until(() => $('roles-profile'));
  await click($('profile-find'));
  await until(() => $$('role-row').length > 0 && !$('roles-reading'));
}

const titles = () => $$('role-title').map((b) => b.textContent);

describe('the first visit and the profile screen', () => {
  it('reads a resume only: where they are, skills as chips, kinds with why, sponsorship not guessed', async () => {
    await show();
    await until(() => $('profile-use-resume'));
    expect($('roles-first-visit')!.textContent).toContain('Use my resume');
    // LinkedIn is not connected: it is not offered
    expect($('profile-use-linkedin')).toBeNull();
    expect(($('profile-use-resume') as HTMLInputElement).checked).toBe(true);
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    expect($('profile-where-line')!.textContent).toBe(
      `Student, B.S. Computer Science, Cornell University, graduating May ${GRAD}`,
    );
    expect($$('profile-skills-chip').map((c) => c.textContent)).toEqual(
      expect.arrayContaining(['Go', 'Python', 'SQL', 'React', 'TypeScript']),
    );
    const kinds = $$('profile-kind');
    expect(kinds.length).toBeGreaterThanOrEqual(3);
    expect(kinds.length).toBeLessThanOrEqual(6);
    expect(kinds[0]!.textContent).toContain('Software engineer');
    expect(kinds[0]!.textContent).toContain('From your Brex internship');
    // levels to look at default from the profile's level: a student looks at internships
    expect($('profile-level-chip-intern')!.getAttribute('aria-pressed')).toBe('true');
    expect($('profile-level-chip-entry')!.getAttribute('aria-pressed')).toBe('false');
    // asked once, never guessed
    expect($('profile-sponsorship-yes')!.getAttribute('aria-pressed')).toBe('false');
    expect($('profile-sponsorship-no')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('the server leaves the levels to the profile: they show ticked, and Find roles is ready at once', async () => {
    await show();
    await until(() => $('profile-use-resume'));
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    // what the server sent has no levels picked (it means the ones that fit a student)
    expect(api.state.roles.state().proposed?.wants.levels).toEqual([]);
    expect($('profile-level-chip-intern')!.getAttribute('aria-pressed')).toBe('true');
    expect(($('profile-find') as HTMLButtonElement).disabled).toBe(false);
  });

  it('the first screen is the kinds of role, where, and Find roles; the rest is behind More about you (audit F-14)', async () => {
    await show();
    await until(() => $('profile-use-resume'));
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    const more = $('profile-more') as HTMLDetailsElement;
    expect(more.open).toBe(false);
    // what matters is outside it: the kinds, the places, remote, and the button
    for (const id of ['profile-kinds', 'profile-places-field', 'profile-remote', 'profile-find']) {
      expect(more.contains($(id)), id).toBe(false);
    }
    // stage, levels, skills, places not wanted and work authorization are inside it
    for (const id of [
      'profile-where',
      'profile-levels',
      'profile-skills-field',
      'profile-not-places-field',
      'profile-eligibility',
    ]) {
      expect(more.contains($(id)), id).toBe(true);
    }
    // the button is the last thing, kept in view at the foot of the screen
    expect($('profile-actions')!.className).toContain('sticky');
    expect($('profile-actions')!.contains($('profile-find'))).toBe(true);
  });

  it('Where starts from the places and remote in the goals, not Anywhere with remote off (audit F-14)', async () => {
    await db.goals.put({
      userId: user.id,
      cycleLabel: 'Fall 2026',
      targetRoles: [],
      targetFunctions: [],
      targetIndustries: [],
      targetLocations: ['New York', 'San Francisco', 'Remote'],
      ambition: 2,
    });
    await show();
    await until(() => $('profile-use-resume'));
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    expect($$('profile-places-chip').map((c) => c.textContent)).toEqual([
      'New York, NY',
      'San Francisco, CA',
    ]);
    expect($('profile-remote')!.getAttribute('aria-checked')).toBe('true');
  });

  it('left before Find roles, then a reload: the review opens on what Orbit read, with no second read and no search', async () => {
    await show();
    await until(() => $('profile-use-resume'));
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    const reads = () => api.state.roleCalls.filter((c) => c.route === '/roles/profile' && 'read' in c.body);
    expect(reads()).toHaveLength(1);
    // the reload: the page's own memory is gone, the server still has what it read
    act(() => root.unmount());
    forgetViews();
    resetRolesForTests();
    root = createRoot(host);
    await show();
    await until(() => $('roles-profile'));
    expect($('profile-where-line')!.textContent).toBe(
      `Student, B.S. Computer Science, Cornell University, graduating May ${GRAD}`,
    );
    expect(reads()).toHaveLength(1);
    // nothing was searched on a profile the student never confirmed
    expect(api.state.roleCalls.some((c) => c.route === '/roles/search')).toBe(false);
    expect(await keptProfile(user.id)).toBeUndefined();
    await click($('profile-find'));
    await until(() => $$('role-row').length > 0);
    expect(api.state.roles.state().profile).toBeTruthy();
  });

  it('the profile chip opens the profile itself, also on a new browser and after a Read again given up', async () => {
    await buildAndSearch();
    // a new browser: the profile is only on the server, so the page opens before it arrives
    act(() => root.unmount());
    forgetViews();
    resetRolesForTests();
    await db.kv.delete(`roles:profile:${user.id}`);
    root = createRoot(host);
    await show();
    await until(() => $('roles-edit-profile'));
    await click($('roles-edit-profile'));
    await until(() => $('roles-profile'));
    expect($('roles-first-visit')).toBeNull();
    // Read again, then Cancel: the next press of the chip is the profile again
    await click($('profile-reread'));
    await until(() => $('roles-first-visit'));
    const cancel = [...$('roles-first-visit')!.querySelectorAll('button')].find(
      (b) => b.textContent === 'Cancel',
    );
    await click(cancel ?? null);
    await until(() => $('roles-edit-profile'));
    await click($('roles-edit-profile'));
    await until(() => $('roles-profile'));
    expect($('roles-first-visit')).toBeNull();
  });

  it('edit a skill, untick a kind, widen the level and answer sponsorship: the saved profile has each', async () => {
    await show();
    await until(() => $('profile-use-resume'));
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    await click(document.querySelector('[aria-label="Remove Python"]'));
    await type($('profile-skills-input') as HTMLInputElement, 'Rust');
    await key($('profile-skills-input'), 'Enter');
    const fullStack = $$('profile-kind').find((k) => k.textContent?.includes('Full stack engineer'))!;
    await click($('profile-kind-tick', fullStack));
    await click($('profile-level-chip-entry'));
    await click($('profile-sponsorship-no'));
    await click($('profile-find'));
    await until(() => api.state.roles.state().profile);
    const saved = api.state.roles.state().profile!;
    expect(saved.skills.map((s) => s.name)).not.toContain('Python');
    expect(saved.skills.find((s) => s.name === 'Rust')).toMatchObject({ from: 'added' });
    expect(saved.kinds.find((k) => k.title === 'Full stack engineer')?.on).toBe(false);
    expect(saved.wants.levels).toEqual(['intern', 'entry']);
    expect(saved.eligibility).toEqual({ needsSponsorship: false });
    // the widened level reaches the search: a new grad role is listed too
    await until(() => $$('role-row').length > 0 && !$('roles-reading'));
    expect(titles()).toContain('Software Engineer, New Grad');
  });

  it('LinkedIn only, with titles but no descriptions: it reads, and says so above the table', async () => {
    await db.resumes.clear();
    await db.kv.put({
      key: `self:linkedin:${user.id}`,
      value: {
        readAt: T0,
        v: 2,
        profile: {
          experience: [
            {
              title: 'Software Engineering Intern',
              company: 'Brex',
              current: false,
              start: '2026-06',
              end: '2026-08',
            },
          ],
          education: [
            { school: 'Cornell University', degree: 'BS', field: 'Computer Science', end: String(GRAD) },
          ],
          throttled: [],
          skills: ['Go', 'SQL', 'TypeScript'],
        },
      },
    });
    await show();
    await until(() => $('profile-use-linkedin'));
    expect($('profile-use-resume')).toBeNull();
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    expect($('profile-note')!.textContent).toBe(
      'Your LinkedIn profile lists your roles but not what you did in them. Add a resume for a closer read.',
    );
    await click($('profile-find'));
    await until(() => $$('role-row').length > 0 && !$('roles-reading'));
    expect($('roles-note-linkedin')!.textContent).toContain('lists your roles but not what you did in them');
  });
});

/** Someone the student knows, at a company with open roles (a close tie unless said otherwise). */
async function knows(userId: string, id: string, name: string, org: string, extra: Partial<Person> = {}) {
  const now = new Date().toISOString();
  await db.people.put({
    id,
    userId,
    displayName: name,
    firstName: name.split(' ')[0]!,
    lastName: name.split(' ')[1] ?? '',
    nameNormalized: name.toLowerCase(),
    emails: [],
    primaryEmail: `${id}@example.com`,
    currentOrganizationRaw: org,
    currentTitle: 'Engineer',
    relationshipType: 'friend',
    strength: 0.7,
    tieScore: 80,
    interactionCount: 5,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: now,
    updatedAt: now,
    ...extra,
  } as Person);
}

const BONUS: Record<string, number> = { close: 1.5, known: 1, intro: 0.75 };

describe('the roles, as cards', () => {
  it('lists every read role best match first, with its facts; search, sort and filters change it', async () => {
    await buildAndSearch();
    const scores = $$('role-fit').map((f) => Number(f.dataset.score));
    expect(scores.length).toBeGreaterThan(3);
    // no one known anywhere: best match is the fit
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    // the least fit shown is 6 by default
    expect(scores.every((s) => s >= 6)).toBe(true);
    for (const r of $$('role-row')) {
      expect($('role-company', r)!.textContent!.length).toBeGreaterThan(1);
      expect($('role-facts', r)!.textContent).toMatch(/\w/);
    }
    // no way in anywhere: no way-in line, never "No one yet"
    expect($$('role-path')).toHaveLength(0);
    expect(document.body.textContent).not.toContain('No one yet');
    // newest first
    await choose($('roles-sort'), 'newest');
    expect($('role-time', $$('role-row')[0]!)!.textContent).toMatch(/^Posted (today|yesterday)$/);
    // remote only
    await click($('roles-remote'));
    expect($$('role-row').length).toBeGreaterThan(0);
    for (const r of $$('role-row')) expect($('role-facts', r)!.textContent).toContain('Remote');
    await click($('roles-filters-clear'));
    // search by company
    await type($('roles-search') as HTMLInputElement, 'stripe');
    expect($$('role-row').length).toBeGreaterThan(0);
    for (const r of $$('role-row')) expect($('role-company', r)!.textContent).toBe('Stripe');
    await click($('roles-filters-clear'));
    const n = $$('role-row').length;
    await choose($('roles-min-fit'), '80');
    expect($$('role-row').length).toBeLessThan(n);
    expect($$('role-fit').every((f) => Number(f.dataset.score) >= 80)).toBe(true);
  });

  it('the way in: someone they know lifts a role in Best match, shows on the card, and the filter keeps only those', async () => {
    await knows(user.id, 'p_dana', 'Dana Whitfield', 'Stripe');
    await buildAndSearch();
    await choose($('roles-min-fit'), '1');
    // who they know at each company is read just after the roles show
    await until(() => $$('role-path').length > 0);
    const stripe = $$('role-row').filter((r) => $('role-company', r)!.textContent === 'Stripe');
    expect(stripe.length).toBeGreaterThan(0);
    const line = $('role-path', stripe[0]!)!;
    expect(line.dataset.way).toBe('close');
    // (the face before the words is their initials until a photo loads)
    expect(line.lastElementChild!.textContent).toBe('Dana at Stripe can refer you');
    // best match is the fit plus the way in: never out of order
    const best = $$('role-row').map((r) => {
      const fit = Number($('role-fit', r)?.dataset.score ?? 0);
      return fit + (BONUS[$('role-path', r)?.dataset.way ?? ''] ?? 0);
    });
    expect([...best].sort((a, b) => b - a)).toEqual(best);
    // easiest way in first: Stripe leads
    await choose($('roles-sort'), 'warmest');
    expect($('role-company', $$('role-row')[0]!)!.textContent).toBe('Stripe');
    // only where they know someone
    await choose($('roles-way-in-filter'), 'known');
    expect($$('role-row').every((r) => $('role-company', r)!.textContent === 'Stripe')).toBe(true);
    await choose($('roles-way-in-filter'), 'none');
    expect($$('role-row').some((r) => $('role-company', r)!.textContent === 'Stripe')).toBe(false);
  });

  it('a card is a glance, in order: title and company, the ring, the way in, place and pay, one time signal, status', async () => {
    await knows(user.id, 'p_dana', 'Dana Whitfield', 'Stripe');
    await buildAndSearch();
    await choose($('roles-min-fit'), '1');
    await until(() => $$('role-path').length > 0);
    const rows = $$('role-row');
    const stripe = rows.find((r) => $('role-company', r)!.textContent === 'Stripe')!;
    // the title, then the company on its own line
    expect($('role-title', stripe)!.textContent).toMatch(/Software Engineer/);
    // the parts, in the order the owner asked for
    const order = ['role-title', 'role-company', 'role-fit', 'role-path', 'role-facts', 'role-time'];
    const at = order.map((id) => [...stripe.querySelectorAll('[data-testid]')].indexOf($(id, stripe)!));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // the way in in one line, then the place and the pay on one line
    expect($('role-path', stripe)!.lastElementChild!.textContent).toBe('Dana at Stripe can refer you');
    expect($('role-facts', stripe)!.textContent).toBe('New York +1 · $52 to $58/hr');
    // pay only when the posting gives it
    const noPay = rows.find((r) => !/\$/.test($('role-facts', r)?.textContent ?? ''))!;
    expect($('role-facts', noPay)!.textContent).toMatch(/^[^·]+$/);
    // the fit is the ring's number alone; the words are its hover
    const ring = $('role-fit', stripe)!;
    expect(ring.textContent).toBe(ring.dataset.score);
    expect(ring.title).toMatch(/out of 100, (strong|good) fit/);
    // one time signal: the deadline where the posting gives one, otherwise when it was posted
    expect($('role-time', stripe)!.textContent).toBe('Posted 3 days ago');
    const datadog = rows.find((r) => $('role-company', r)!.textContent === 'Datadog')!;
    expect($('role-time', datadog)!.textContent).toMatch(/^Closes [A-Z][a-z]{2} \d{1,2}(, \d{4})?$/);
    expect($('role-time', datadog)!.dataset.kind).toBe('closes');
    expect(datadog.textContent).not.toContain('Posted');
    for (const r of rows) expect($$('role-time', r)).toHaveLength(1);
    // nothing acted on yet: no status, and no way in means no line for it (never a "No way in")
    expect($$('role-status')).toHaveLength(0);
    const cold = rows.find((r) => $('role-company', r)!.textContent !== 'Stripe')!;
    expect($('role-path', cold)).toBeNull();
    // every role has a number: never a question mark
    expect($$('role-fit')).toHaveLength(rows.length);
    expect($$('role-fit-rough')).toHaveLength(0);
    expect($('roles-list')!.textContent).not.toContain('?');
    // what a card no longer carries: the reason sentence, skill and level chips, sponsorship, a second grey line
    expect($$('role-why')).toHaveLength(0);
    expect($$('role-skill')).toHaveLength(0);
    const list = $('roles-list')!.textContent!;
    for (const gone of [
      'Internship',
      'Entry level',
      'Full time',
      'from your',
      'The posting says little',
      'Asks for',
      'sponsor',
      'Summer 2027',
      'Payments infrastructure',
    ])
      expect(list).not.toContain(gone);
    expect(list).not.toMatch(/[—–!]/);
    // Saved is a status once the student saves it
    await click($('role-save', stripe));
    await until(() => $('role-status', stripe));
    expect($('role-status', stripe)!.textContent).toBe('Saved');
  });

  it('works from the keyboard: arrows move, Enter opens, S saves, X says not for me', async () => {
    await buildAndSearch();
    const list = $('roles-list')!;
    await key(list, 'ArrowDown');
    await key(list, 'ArrowDown');
    const second = $$('role-row')[1]!;
    expect(second.dataset.active).toBe('true');
    const id = second.dataset.id!;
    await key(list, 's');
    await until(() => api.state.roles.state().matches[id]?.status === 'saved');
    await key(list, 'Enter');
    await until(() => $('role-panel'));
    expect(where).toContain(`role=${id}`);
    await click($('role-drawer-close'));
    await key($('roles-list'), 'x');
    await until(() => api.state.roles.state().matches[id]?.status === 'dismissed');
    await until(() => !$$('role-row').some((r) => r.dataset.id === id));
  });

  it('keeps its view, filters and place when the student leaves and comes back', async () => {
    await buildAndSearch();
    await click($('roles-remote'));
    const remote = $$('role-row').length;
    await click(document.querySelectorAll('[role="tab"]')[3]!);
    expect($('roles-companies')).toBeTruthy();
    act(() => root.unmount());
    root = createRoot(host);
    await show();
    await until(() => $('roles-companies'));
    await click(document.querySelectorAll('[role="tab"]')[0]!);
    expect($('roles-remote')!.getAttribute('aria-pressed')).toBe('true');
    expect($$('role-row')).toHaveLength(remote);
  });
});

describe('one role, opened', () => {
  it('opens in the order a student decides in: the header with Apply, the way in, why the score, what the job is', async () => {
    await buildAndSearch();
    const stripe = $$('role-row').find((r) => r.textContent?.includes('Stripe'))!;
    await click($('role-title', stripe));
    await until(() => $('role-panel'));
    // the header: the title, the company, where it is and what it pays as the card says them, when it was posted,
    // and Apply alone (no line beside it)
    expect($('role-panel-title')!.textContent).toBe('Software Engineer Intern');
    expect($('role-panel-company')!.textContent).toBe('Stripe');
    expect($('role-panel-facts')!.textContent).toBe(
      `${$('role-facts', stripe)!.textContent} · ${$('role-time', stripe)!.textContent}`,
    );
    expect($('role-panel-facts')!.textContent).toBe('New York +1 · $52 to $58/hr · Posted 3 days ago');
    expect($('role-panel-open-posting')!.textContent).toBe('Apply ');
    expect($('role-apply-where')).toBeNull();
    expect($('role-panel')!.textContent).not.toContain('Applies on');
    // then the way in, why this score, and what the job is, in that order
    expect(
      [...$('role-panel')!.querySelectorAll('section')].map((x) => x.getAttribute('aria-label')),
    ).toEqual(['Your way in', 'Why this score', "What you'd do"]);
    // no one there: the way in says so, and Orbit looks on LinkedIn by itself (not connected here: it says how)
    await until(() => $('role-find-connect'));
    expect($('role-panel-way-none')!.textContent).toBe(
      'No one you know is at Stripe yet. Connect LinkedIn and Orbit finds people at Stripe.',
    );
    expect($('role-find-connect')!.textContent).toBe('Connect LinkedIn and Orbit finds people at Stripe.');
    expect($('role-way-in')).toBeNull();
    // why this score (plan 48): one line of fact, then the posting's own lines as it writes them, each checked when
    // the student's profile shows it; nothing written about the student by a model
    expect($('role-panel-reason')!.textContent).toBe('Matches 3 of 3 listed requirements');
    const lines = (id: string) =>
      $$('role-panel-line', $(id)!).map((l) => [
        l.textContent!.replace('Your profile shows this: ', ''),
        l.dataset.met,
      ]);
    expect(lines('role-panel-ask')).toEqual([
      ['Experience with Go, Java or Ruby', 'met'],
      ['Comfortable writing SQL', 'met'],
      [`Pursuing a BS in Computer Science or a related field, graduating ${GRAD - 1} or ${GRAD}`, 'met'],
    ]);
    expect(lines('role-panel-nice')).toEqual([
      ['Coursework in distributed systems is a plus', undefined],
      ['Interest in payments and financial infrastructure', undefined],
    ]);
    expect($('role-fit', $('role-panel-fit')!)!.title).toContain('not a chance of an offer');
    // the parts of the score are one click away, closed until asked for
    expect($$('role-panel-part')).toHaveLength(0);
    expect($('role-breakdown-toggle')!.textContent).toBe('See the breakdown');
    expect($('role-breakdown-toggle')!.getAttribute('aria-expanded')).toBe('false');
    await click($('role-breakdown-toggle'));
    expect($$('role-panel-part').map((p) => p.dataset.part)).toEqual([
      'skills',
      'experience',
      'education',
      'level',
    ]);
    // one slim bar a part: its name and its share, and no words under it
    for (const part of $$('role-panel-part')) {
      expect(part.textContent).toMatch(
        /^(Skills|Experience|Education|Level|Your goals)(\d{1,3}%|Not asked)$/,
      );
      expect(part.querySelector('p')).toBeNull();
    }
    await click($('role-breakdown-toggle'));
    expect($$('role-panel-part')).toHaveLength(0);
    // what you would do, in the posting's own two or three lines
    expect([...$('role-panel-work')!.querySelectorAll('li')].map((l) => l.textContent)).toEqual([
      'Build the services that move money between banks and Stripe.',
      'Write and review Go and SQL with a team of six engineers.',
      'Ship one project to production by the end of the summer.',
    ]);
    // no dealbreaker applies to this student here, and nothing applied to yet: no such sections
    expect($('role-panel-dealbreakers')).toBeNull();
    expect($('role-panel-after')).toBeNull();
    // what the pane leaves out: gaps, quotes of the student, chips for level, team and term, sponsorship, the company
    // card, and any line telling the student what is not on their resume
    expect($('role-panel-gaps')).toBeNull();
    const pane = $('role-panel')!.textContent!;
    for (const gone of [
      'Internship',
      'Summer 2027',
      'Payments infrastructure',
      'is asked for and not on your',
      'is not on your',
      'You have ',
      'sponsor',
      'applicants',
      'Benefits',
      'Similar roles',
    ])
      expect(pane).not.toContain(gone);
    expect(pane).not.toMatch(/[—–!]/);
  });

  it('a dealbreaker shows when it applies to this student, and a posting that says little has no work to describe', async () => {
    await buildAndSearch();
    await choose($('roles-min-fit'), '1');
    // citizenship is asked, and this student has not said whether they hold it
    const palantir = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Palantir')!;
    await click($('role-title', palantir));
    await until(() => $('role-panel-dealbreakers'));
    expect($$('role-panel-dealbreaker').map((d) => [d.dataset.kind, d.textContent])).toEqual([
      ['citizenship_ask', 'Asks for US citizenship. Do you hold it?'],
    ]);
    expect(
      [...$('role-panel')!.querySelectorAll('section')].map((x) => x.getAttribute('aria-label')).at(-1),
    ).toBe('Dealbreakers');
    await click($('role-drawer-close'));
    // a posting that says little: no must-haves to check, no lines about the work, and that is not a dealbreaker
    const airtable = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Airtable')!;
    await click($('role-title', airtable));
    await until(() => $('role-panel-thin'));
    expect($('role-panel-thin')!.textContent).toBe(
      'The posting says little, so there is little to check you against.',
    );
    expect($('role-panel-work')).toBeNull();
    expect($('role-panel-dealbreakers')).toBeNull();
  });

  it('Find a way in, from the companies: the role opens here, Roles is not left, and nothing becomes a target', async () => {
    await buildAndSearch();
    await click(document.querySelectorAll('[role="tab"]')[3]!);
    await until(() => $('roles-companies'));
    const stripe = $$('roles-company-row').find((r) => $('roles-company-name', r)!.textContent === 'Stripe')!;
    await click($('roles-company-way-in', stripe));
    await until(() => $('role-panel'));
    expect($('role-panel-company')!.textContent).toBe('Stripe');
    expect($('role-panel-way-in')).toBeTruthy();
    expect(where.startsWith('/roles')).toBe(true);
    expect(await db.targetCompanies.where('userId').equals(user.id).count()).toBe(0);
  });

  /** Open the best Stripe role, with LinkedIn (linked on the server) knowing a recruiter and someone in the role. */
  async function openStripeWithLinkedIn() {
    await buildAndSearch();
    const stripe = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Stripe')!;
    const title = $('role-title', stripe)!.textContent!;
    api.state.linkedin = {
      status: 'active',
      relations: 120,
      found: [
        {
          memberId: 'li_rae',
          name: 'Rae Lin',
          headline: 'Technical Recruiter at Stripe',
          profileUrl: 'https://www.linkedin.com/in/rae-lin',
        },
        { memberId: 'li_tom', name: 'Tom Bay', headline: `${title} at Stripe`, mutualCount: 2 },
        { memberId: 'li_max', name: 'Max Ode', headline: 'Recruiter at Google' },
      ],
    };
    linkedInMoved();
    await click($('role-title', stripe));
    await until(() => $('role-panel'));
  }

  it('no way in: Orbit finds people there by itself as the pane opens, with no click; looking adds nobody', async () => {
    await openStripeWithLinkedIn();
    // no button was pressed: the look ran by itself, once, for the company
    await until(() => $$('role-panel-found').length > 0);
    expect(api.state.linkedin.searches).toEqual(['stripe']);
    // the student never left Roles, and the plan page was not opened
    expect(where.startsWith('/roles')).toBe(true);
    expect($('role-panel-way-none')!.textContent).toBe(
      'No one you know is at Stripe yet. These people work there.',
    );
    const rows = $$('role-panel-found');
    // the one they share connections with first, then the recruiter; the recruiter at another company is not there
    expect(rows.map((r) => r.querySelector('a, span.font-medium')!.textContent)).toEqual([
      'Tom Bay',
      'Rae Lin',
    ]);
    expect(rows[0]!.textContent).toContain('2 mutual connections');
    expect(rows[1]!.textContent).toContain('Recruits there · Technical Recruiter at Stripe');
    // the name opens their LinkedIn profile until they are in Orbit
    const profile = $('role-find-profile', rows[1]!) as HTMLAnchorElement;
    expect(profile.href).toBe('https://www.linkedin.com/in/rae-lin');
    expect(profile.target).toBe('_blank');
    expect(profile.textContent).toBe('Rae Lin');
    expect($('linkedin-logo', profile)).toBeTruthy();
    // one action each: a first message where there is something to open with, a warm-up for a stranger
    expect($('role-find-write', rows[0]!)!.textContent).toBe('Write first message');
    expect($('role-find-warm', rows[1]!)!.textContent).toBe('Warm up');
    // Search again is the one button for the look; there is no Find people to press
    expect($('role-way-in')).toBeNull();
    expect($('role-find-again')!.textContent).toBe('Search again');
    // looking added nobody to People or the pipeline, and no company became a target
    expect(await db.people.where('userId').equals(user.id).count()).toBe(0);
    expect(await db.chats.count()).toBe(0);
    expect(await db.outbound.count()).toBe(0);
    expect(await db.targetCompanies.count()).toBe(0);
    expect($('role-panel-way-in')!.textContent).not.toMatch(/[—–!]/);

    // Write first message: they join Orbit and the message is written under their row, in the pane
    await click($('role-find-write', rows[0]!));
    await until(() => $('role-way-draft'), 8000);
    const people = await db.people.where('userId').equals(user.id).toArray();
    expect(people.map((p) => [p.displayName, p.linkedinMemberId])).toEqual([['Tom Bay', 'li_tom']]);
    const drafts = await db.outbound.where('personId').equals(people[0]!.id).toArray();
    expect(drafts.map((d) => [d.kind, d.status])).toEqual([['outreach', 'draft']]);
    // no warm-up was started, and still no target
    expect((await db.chats.where('personId').equals(people[0]!.id).first())?.stage).not.toBe('warming');
    expect(await db.targetCompanies.count()).toBe(0);
    // their name is their page in Orbit now
    await until(() => $$('role-panel-found')[0]!.querySelector(`a[href="/people/${people[0]!.id}"]`));
    expect(where.startsWith('/roles')).toBe(true);

    // closed and opened again: the same people, and LinkedIn is not asked a second time
    await click($('role-drawer-close'));
    const stripe = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Stripe')!;
    await click($('role-title', stripe));
    await until(() => $$('role-panel-found').length === 2);
    expect(api.state.linkedin.searches).toEqual(['stripe']);

    // Search again is the student asking: it looks again, in the pane
    await click($('role-find-again'));
    await until(() => api.state.linkedin.searches!.length > 1);
    expect(where.startsWith('/roles')).toBe(true);
  }, 20_000);

  it('Warm up on someone found adds that one person, and only then', async () => {
    await openStripeWithLinkedIn();
    await until(() => $$('role-panel-found').length === 2);
    const rae = $$('role-panel-found')[1]!;
    await click($('role-find-warm', rae));
    await until(() => $('role-way-note', rae) || $('role-way-draft', rae), 8000);
    const people = await db.people.where('userId').equals(user.id).toArray();
    expect(people.map((p) => p.displayName)).toEqual(['Rae Lin']);
    expect(await db.targetCompanies.count()).toBe(0);
  }, 15_000);

  it('with a way in, More people at Stripe lists more in the pane: Roles is not left, and Stripe is not a target', async () => {
    await knows(user.id, 'p_dana', 'Dana Whitfield', 'Stripe');
    await openStripeWithLinkedIn();
    await until(() => $('role-panel-known'));
    // someone they know is there: no search by itself
    expect(api.state.linkedin.searches ?? []).toEqual([]);
    expect($('role-way-in')!.textContent).toBe('More people at Stripe');
    await click($('role-way-in'));
    await until(() => $$('role-panel-found').length === 2);
    // the list grew in place, under the people they know
    expect($$('role-panel-known')).toHaveLength(1);
    expect($$('role-panel-found').map((r) => r.querySelector('a, span.font-medium')!.textContent)).toEqual([
      'Tom Bay',
      'Rae Lin',
    ]);
    expect($('role-way-in')).toBeNull();
    expect(where.startsWith('/roles')).toBe(true);
    expect(await db.targetCompanies.count()).toBe(0);
    expect(await db.people.where('userId').equals(user.id).count()).toBe(1);
  }, 15_000);

  it('Add to targets is its own button, and Undo takes it back', async () => {
    await buildAndSearch();
    const stripe = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Stripe')!;
    await click($('role-title', stripe));
    await until(() => $('role-add-target'));
    expect($('role-add-target')!.textContent).toBe('Add Stripe to targets');
    await click($('role-add-target'));
    await untilAsync(async () => (await db.targetCompanies.count()) === 1);
    expect(await db.targetCompanies.where('userId').equals(user.id).first()).toMatchObject({
      nameRaw: 'Stripe',
      role: 'Software Engineer Intern',
    });
    await until(() => $('role-add-target') === null);
    const undo = [...$('toasts')!.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!;
    expect(undo).toBeTruthy();
    await click(undo);
    await untilAsync(async () => (await db.targetCompanies.count()) === 0);
    await until(() => $('role-add-target'));
  });

  it('LinkedIn not connected: one line, with the way to connect it, and no search', async () => {
    await buildAndSearch();
    const ramp = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Ramp')!;
    await click($('role-title', ramp));
    await until(() => $('role-find-connect'));
    expect($('role-find-connect')!.textContent).toBe('Connect LinkedIn and Orbit finds people at Ramp.');
    expect($('role-find-connect')!.querySelector('a')!.getAttribute('href')).toBe('/settings/integrations');
    expect($('role-way-in')).toBeNull();
    expect($('role-find-again')).toBeNull();
    expect(where.startsWith('/roles')).toBe(true);
  });

  it('LinkedIn not connected but the LinkedIn file is in: Connect says what it adds, never that the upload did nothing', async () => {
    await db.integrations.put({
      id: 'int_file',
      userId: user.id,
      provider: 'linkedin_csv',
      status: 'active',
      syncState: { rows: 41 },
    } as never);
    await buildAndSearch();
    const ramp = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Ramp')!;
    await click($('role-title', ramp));
    await until(() => $('role-find-connect'));
    await until(() => $('role-find-connect')!.textContent!.includes('also search'));
    expect($('role-panel-way-none')!.textContent).toBe(
      'No one you know is at Ramp yet. Connect LinkedIn to also search people you are not connected to.',
    );
    expect($('role-find-connect')!.querySelector('a')!.getAttribute('href')).toBe('/settings/integrations');
    expect($('role-find-again')).toBeNull();
  });

  it('LinkedIn has nobody there: says so, with the Map as the way on and Search again', async () => {
    api.state.linkedin = { status: 'active', relations: 120, found: [] };
    linkedInMoved();
    await buildAndSearch();
    const ramp = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Ramp')!;
    await click($('role-title', ramp));
    await until(() => $('role-find-none'));
    // one sentence after the first: nobody they know, and nobody LinkedIn shows either
    expect($('role-panel-way-none')!.textContent).toBe(
      'No one you know is at Ramp yet. LinkedIn shows nobody there Orbit can reach yet. Open the Map',
    );
    expect($('role-find-map')!.getAttribute('href')).toBe('/map?reach=1&company=Ramp');
    expect($('role-find-again')).toBeTruthy();
    expect(where.startsWith('/roles')).toBe(true);
  });

  it('at the daily limit, and when LinkedIn does not answer: Search again looks again', async () => {
    api.state.linkedin = { status: 'active', relations: 120, searchReason: 'limit' };
    linkedInMoved();
    await buildAndSearch();
    const figma = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Figma')!;
    await click($('role-title', figma));
    await until(() => $('role-find-limit'));
    expect($('role-find-limit')!.textContent).toBe(
      "Orbit has used today's LinkedIn searches. It looks again tomorrow.",
    );
    // LinkedIn's limit holds every lookup for the rest of the day (engine/companyFinds.ts); the next day, another
    // role, LinkedIn failing: the error, and a second try that works
    await click($('role-drawer-close'));
    await db.kv.delete(`discoverFeed:${user.id}`);
    api.state.linkedin = { status: 'active', relations: 120, searchReason: 'error' };
    linkedInMoved();
    const other = $$('role-row').find((r) => $('role-company', r)!.textContent !== 'Figma')!;
    const company = $('role-company', other)!.textContent!;
    await click($('role-title', other));
    await until(() => $('role-find-error'));
    expect($('role-find-error')!.textContent).toBe('Orbit could not reach LinkedIn just now.');
    api.state.linkedin = {
      status: 'active',
      relations: 120,
      found: [{ memberId: 'li_noa', name: 'Noa Reed', headline: `Recruiter at ${company}` }],
    };
    linkedInMoved();
    await click($('role-find-again'));
    await until(() => $$('role-panel-found').length === 1);
    expect($('role-panel-found')!.textContent).toContain('Noa Reed');
    expect($('role-find-error')).toBeNull();
  }, 15_000);

  it('Apply, then "Yes, I applied": After applying holds the status and a note, last in the pane', async () => {
    await buildAndSearch();
    const first = $$('role-row')[0]!;
    const id = first.dataset.id!;
    await click($('role-title', first));
    await until(() => $('role-panel'));
    const apply = $('role-panel-open-posting') as HTMLAnchorElement;
    expect(apply.href).toMatch(/^https?:/);
    expect(apply.target).toBe('_blank');
    await click(apply);
    await until(() => $('role-applied-ask'));
    // the same place asked; answering turns it into when they applied, with a place for a note
    expect($('role-panel-open-posting')).toBeNull();
    await click($('role-applied-yes'));
    await until(() => api.state.roles.state().matches[id]?.status === 'applied');
    // the day they applied comes from this browser, a moment after the status
    await until(() => /^Applied [A-Z]/.test($('role-applied-when')?.textContent ?? ''));
    expect($('role-applied-when')!.textContent).toMatch(/^Applied [A-Z][a-z]{2} \d{1,2}(, \d{4})?$/);
    expect($('role-applied-ask')).toBeNull();
    expect(
      [...$('role-panel')!.querySelectorAll('section')].map((x) => x.getAttribute('aria-label')).at(-1),
    ).toBe('After applying');
    const note = $('role-applied-note') as HTMLInputElement;
    expect(note.placeholder).toBe('Add a note, like who you spoke to');
    await type(note, 'Dana passed my resume on');
    await act(async () => {
      note.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await until(async () => true);
    expect((await db.kv.get(`roles:applied:${user.id}:${id}`))?.value).toMatchObject({
      note: 'Dana passed my resume on',
    });
    await click($('role-drawer-close'));
    await click(document.querySelectorAll('[role="tab"]')[2]!);
    await until(() => $$('role-row').some((r) => r.dataset.id === id));
    expect($('role-status', $$('role-row')[0]!)!.textContent).toBe('Applied');
  });

  it('someone they know there: Ask Dana to refer you writes the ask in place, naming the role, adding no target', async () => {
    await knows(user.id, 'p_dana', 'Dana Whitfield', 'Stripe');
    await buildAndSearch();
    const stripe = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Stripe')!;
    const title = $('role-title', stripe)!.textContent!;
    await click($('role-title', stripe));
    await until(() => $('role-panel-known'));
    // how close they are comes first on their line, their name is their page, and one action
    expect($('role-panel-known')!.textContent).toContain(
      'Dana WhitfieldClose tie · EngineerAsk Dana to refer you',
    );
    expect($('role-person-link', $('role-panel-known')!)!.getAttribute('href')).toBe('/people/p_dana');
    await click($('role-ask-referral'));
    await until(() => $('role-way-draft'), 8000);
    const drafts = await db.outbound.where('personId').equals('p_dana').toArray();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.kind).toBe('referral_ask');
    expect(drafts[0]!.bodyDraft).toContain(title);
    // the student never left Roles, and Stripe did not quietly become a target
    expect(where.startsWith('/roles')).toBe(true);
    expect(await db.targetCompanies.count()).toBe(0);
  }, 12_000);

  it('a faint tie is named as one, and is written to, not asked to refer: only a Warm tie or closer is asked', async () => {
    await knows(user.id, 'p_dana', 'Dana Whitfield', 'Stripe');
    await knows(user.id, 'p_faint', 'Fay Nolan', 'Stripe', { tieScore: 8, strength: 0.08 });
    await buildAndSearch();
    const stripe = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Stripe')!;
    // the card counts only people who can refer
    expect($('role-path', stripe)!.textContent).toMatch(/Dana at Stripe can refer you$/);
    expect($('role-path', stripe)!.textContent).not.toMatch(/more|Fay/);
    await click($('role-title', stripe));
    await until(() => $$('role-panel-known').length === 2);
    const [close, faint] = $$('role-panel-known');
    expect(close!.textContent).toContain('Close tie · Engineer');
    expect(close!.textContent).toContain('Ask Dana to refer you');
    // the words of the Map and the person page: Faint, not Light
    expect(faint!.textContent).toContain('Faint tie · Engineer');
    expect(faint!.textContent).toContain('Write to Fay');
    expect(faint!.textContent).not.toContain('refer you');
  }, 12_000);

  it('no one there, but a friend knows someone: the card says so, and the ask is written in place', async () => {
    await knows(user.id, 'p_kenji', 'Kenji Mori', 'Acme');
    await knows(user.id, 'p_priya', 'Priya Shah', 'Ramp', {
      tieScore: 0,
      strength: 0,
      interactionCount: 0,
      relationshipType: 'unknown',
    });
    const priya = (await db.people.get('p_priya'))!;
    vi.mocked(reachCompany).mockImplementation(async (_u, company) => ({
      people:
        company === 'Ramp'
          ? [
              {
                person: priya,
                team: 'engineering',
                alum: false,
                action: 'ask',
                route: {
                  kind: 'warm',
                  score: 0.6,
                  line: 'via Kenji',
                  via: { id: 'p_kenji', name: 'Kenji Mori' },
                },
              },
            ]
          : [],
      direct: [],
      saved: [],
      former: [],
      alumni: [],
      twoHop: [],
      twoHopAll: [],
    }));
    await buildAndSearch();
    await choose($('roles-min-fit'), '1');
    await until(() => $$('role-path').some((p) => p.dataset.way === 'intro'));
    const ramp = $$('role-row').find((r) => $('role-path', r)?.dataset.way === 'intro')!;
    expect($('role-company', ramp)!.textContent).toBe('Ramp');
    expect($('role-path', ramp)!.lastElementChild!.textContent).toBe('Kenji can introduce you');
    await click($('role-title', ramp));
    await until(() => $('role-panel-intro'));
    expect($('role-panel-intro')!.textContent).toContain('Priya Shah');
    expect($('role-ask-intro')!.textContent).toBe('Ask Kenji to introduce you');
    await click($('role-ask-intro'));
    await until(() => $('role-way-draft') || /Drafts/.test($('role-panel-intro')?.textContent ?? ''), 8000);
    const ask = await db.suggestions.where('personId').equals('p_kenji').first();
    expect(ask).toMatchObject({ kind: 'intro_request' });
    expect(where.startsWith('/roles')).toBe(true);
  }, 12_000);

  it('Not for me asks why, and the reason reaches the server', async () => {
    await buildAndSearch();
    const first = $$('role-row')[0]!;
    const id = first.dataset.id!;
    await click($('role-title', first));
    await until(() => $('role-panel'));
    await click($('role-panel-dismiss'));
    await click($('role-dismiss-company'));
    await until(() => api.state.roles.state().matches[id]?.status === 'dismissed');
    expect(api.state.roles.state().matches[id]?.dismissReason).toBe('company');
  });

  it('the three-dot menu on a card says not for me, with a reason', async () => {
    await buildAndSearch();
    const first = $$('role-row')[0]!;
    const id = first.dataset.id!;
    await click($('role-card-menu', first));
    await click($('role-card-dismiss-level', first));
    await until(() => api.state.roles.state().matches[id]?.dismissReason === 'level');
  });
});

describe('every state in plan 44 §2.5', () => {
  it('no resume and no LinkedIn: the first visit, nothing guessed', async () => {
    await db.resumes.clear();
    await show();
    await until(() => $('roles-first-visit'));
    expect($('profile-use-resume')).toBeNull();
    expect($('profile-use-linkedin')).toBeNull();
    expect(($('profile-read') as HTMLButtonElement).disabled).toBe(true);
    expect(api.state.roleCalls.filter((c) => c.route === '/roles/search')).toHaveLength(0);
  });

  it('a search running: the skeleton, "Reading N roles", and rows appearing as they are scored', async () => {
    let release: () => void = () => {};
    let gate = new Promise<void>((r) => {
      release = r;
    });
    heldAnswers.add(() => release());
    // the search's first answer is held too, so the skeleton stays until it has been seen, however slow the machine
    let listed: () => void = () => {};
    const listing = new Promise<void>((r) => {
      listed = r;
    });
    heldAnswers.add(() => listed());
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/roles/search')) await listing;
      if (String(input).endsWith('/roles/more')) await gate;
      return api.fetch(input, init);
    });
    await show();
    await until(() => $('profile-use-resume'));
    await click($('profile-read'));
    await until(() => $('roles-profile'));
    await click($('profile-find'));
    await until(() => $('roles-skeleton'));
    listed();
    await until(() => /^Reading \d+ roles against your profile/.test($('roles-reading')?.textContent ?? ''));
    // listed at once, before anything is read: every card has a number, the estimate from its listing
    await until(() => $$('role-row').length > 0);
    expect($$('role-fit-rough')).toHaveLength(0);
    expect($$('role-fit').length).toBe($$('role-row').length);
    expect($$('role-fit').every((f) => f.dataset.estimated === 'true')).toBe(true);
    expect($('roles-reading')!.textContent).toMatch(/0 of \d+ read/);
    // one step answers: its rows firm up while the rest are read
    const first = release;
    gate = new Promise<void>((r) => {
      release = r;
    });
    first();
    await until(() => /4 of \d+ read/.test($('roles-reading')?.textContent ?? ''));
    expect($('roles-reading')).toBeTruthy();
    expect($$('role-fit').filter((f) => f.dataset.estimated !== 'true').length).toBeGreaterThan(0);
    expect($$('role-fit').some((f) => f.dataset.estimated === 'true')).toBe(true);
    setOrbitApiFetchForTests(api.fetch);
    release();
    await until(() => !$('roles-reading'));
    // a search in several steps, each awaited: more than the default five seconds on a busy machine
  }, 20_000);

  it('nothing scores 6 or more: "No strong fits yet", the best five as stretches', async () => {
    api.state.roles = createRolesSim({
      jobs: SAMPLE_JOBS.map((j) => ({
        ...j,
        caps: [{ kind: 'years', quote: '5+ years', label: 'Asks for 5 years' }],
      })),
    });
    await buildAndSearch();
    expect($('roles-no-strong')!.textContent).toContain('No strong fits yet');
    expect($$('role-row')).toHaveLength(5);
    expect($$('role-fit').every((f) => f.title.includes('a stretch'))).toBe(true);
    // what holds the score down is not on the card: it is the open role's dealbreaker
    expect($$('role-why')).toHaveLength(0);
    expect($('roles-list')!.textContent).not.toContain('Asks for 5 years');
    await click($('role-title', $$('role-row')[0]!));
    await until(() => $('role-panel-dealbreaker'));
    expect($$('role-panel-dealbreaker').map((d) => d.textContent)).toEqual(['Asks for 5 years']);
  });

  it('a posting taken down leaves the table; in Saved it stays, no longer listed', async () => {
    await buildAndSearch();
    const first = $$('role-row')[0]!;
    const id = first.dataset.id!;
    await click($('role-save', first));
    await until(() => api.state.roles.state().matches[id]?.status === 'saved');
    await api.state.roles.close(id.replace(/^rm_/, ''));
    act(() => root.unmount());
    root = createRoot(host);
    resetRolesForTests();
    await show();
    await until(() => $$('role-row').length > 0 && !$$('role-row').some((r) => r.dataset.id === id));
    await click(document.querySelectorAll('[role="tab"]')[1]!);
    await until(() => $$('role-row').some((r) => r.dataset.id === id));
    const card = $$('role-row').find((r) => r.dataset.id === id)!;
    expect($('role-closed', card)!.textContent).toBe('No longer listed');
  });

  it('the model unavailable: every card still has a number, an estimate that says so, and a line that says why', async () => {
    await api.state.roles.setModelOff(true);
    await buildAndSearch();
    // no "?" anywhere: each ring shows the estimate from the listing, told apart quietly
    expect($$('role-fit-rough')).toHaveLength(0);
    expect($$('role-row').length).toBeGreaterThan(0);
    expect($$('role-fit').length).toBe($$('role-row').length);
    for (const ring of $$('role-fit')) {
      expect(ring.dataset.estimated).toBe('true');
      expect(Number(ring.dataset.score)).toBeGreaterThanOrEqual(50);
      expect(ring.title).toContain(
        'Estimated from the listing. Orbit reads the posting closely when you open it.',
      );
      expect(ring.getAttribute('aria-label')).toMatch(
        /^Fit about \d+ out of 100, estimated from the listing$/,
      );
      expect(ring.textContent).toBe(ring.dataset.score);
    }
    expect($('roles-note-model')!.textContent).toBe(
      `${NOT_READ_NOTE} Until it has, each shows an estimate from its listing.`,
    );
  });

  it('offline, or reloaded: the last matches from the browser copy, with when they were read', async () => {
    await buildAndSearch();
    const shown = titles();
    act(() => root.unmount());
    root = createRoot(host);
    resetRolesForTests();
    forgetViews();
    setOrbitApiFetchForTests(async () => {
      throw new TypeError('offline');
    });
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      await show();
      await until(() => $$('role-row').length > 0);
      expect(titles()).toEqual(shown);
      expect($('roles-read-when')!.textContent).toMatch(
        /^You are offline\. These are the roles Orbit read before: read/,
      );
    } finally {
      onLine.mockRestore();
    }
  });

  it('the demo student: sample roles, read and scored in the browser, no server', async () => {
    const demo = { ...user, id: 'demo-user' } as User;
    session.user = demo;
    session.userId = 'demo-user';
    await seedResume('demo-user');
    const before = api.state.roleCalls.length;
    await buildAndSearch();
    expect($$('role-row').length).toBeGreaterThan(3);
    expect(api.state.roleCalls.length).toBe(before);
    const search = await keptSearch('demo-user');
    expect(tableMatches(await keptMatches('demo-user'), search).length).toBe(search!.listed);
  });

  it('switch off: no page, nothing offered', async () => {
    api.state.features = [];
    await refreshAccount();
    await show();
    await until(() => $('roles-off'));
    expect($('roles-off')!.textContent).toContain('Roles is not on for you yet');
    expect(api.state.roleCalls).toHaveLength(0);
  });

  it('a local copy with no Orbit account has no Roles', async () => {
    session.user = { ...user, id: 'local-user' } as User;
    session.userId = 'local-user';
    await show();
    await until(() => $('roles-off'));
  });
});

describe('narrow: Role, Company and Fit stay; Why and Path fold under the role', () => {
  it('a compact table (a chat card, the side panel) hides the other columns and folds the reason and path', async () => {
    await buildAndSearch();
    const rows = tableMatches(await keptMatches(user.id), await keptSearch(user.id));
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RolesTable
            rows={rows}
            picked={new Set()}
            onPick={() => {}}
            onPickAll={() => {}}
            onActive={() => {}}
            onOpen={() => {}}
            onSave={() => {}}
            onDismiss={() => {}}
            compact
          />
        </MemoryRouter>,
      );
    });
    const ths = [...host.querySelectorAll('thead th')];
    // shown in a card: not hidden, or hidden only below a phone's width
    const shown = ths
      .filter(
        (th) => !th.className.split(' ').includes('hidden') || th.className.includes('@[36rem]:table-cell'),
      )
      .map((th) => th.textContent?.trim());
    expect(shown).toEqual(['Role', 'Company', 'Fit', 'Actions']);
    const fold = $('role-fold', host)!;
    expect(fold.className).not.toContain('@[64rem]:hidden');
    // no Why: the reason is in the open role, not on the row
    const why = whyWords(rows[0]!).text;
    if (why) expect(host.textContent).not.toContain(why);
    expect($('role-path', fold)).toBeTruthy();
  });

  it('on the page the roles are cards, not the table', async () => {
    await buildAndSearch();
    expect($('roles-table')).toBeNull();
    expect($('roles-list')).toBeTruthy();
  });
});

describe('in the chat', () => {
  it('the roles card draws the same table, folded, and nothing while Roles is off', async () => {
    await buildAndSearch();
    const rows = tableMatches(await keptMatches(user.id), await keptSearch(user.id));
    act(() => root.unmount());
    root = createRoot(host);
    const env = {
      kind: 'roles' as const,
      summary: 'Found roles',
      href: '/roles',
      data: { ui: { query: 'What roles fit me?', matches: rows.slice(0, 5) }, forModel: {} },
    };
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RolesCard env={env} />
        </MemoryRouter>,
      );
    });
    await until(() => $('roles-card-table', host));
    expect($$('role-row', host)).toHaveLength(5);
    expect($('result-roles', host)!.textContent).toContain('What roles fit me?');
    setFeatureForTests('roles', false);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RolesCard env={{ ...env }} />
        </MemoryRouter>,
      );
    });
    await until(() => !$('result-roles', host));
  });

  // CH-23: the chat card's rows had a tick box and nothing to do with a tick
  it('ticking roles on the chat card offers Save and Not for me for the ones ticked', async () => {
    await buildAndSearch();
    const rows = tableMatches(await keptMatches(user.id), await keptSearch(user.id));
    act(() => root.unmount());
    root = createRoot(host);
    const env = {
      kind: 'roles' as const,
      summary: 'Found roles',
      href: '/roles',
      data: { ui: { query: 'What roles fit me?', matches: rows.slice(0, 5) }, forModel: {} },
    };
    await act(async () => {
      root.render(
        <MemoryRouter>
          <RolesCard env={env} />
        </MemoryRouter>,
      );
    });
    await until(() => $('roles-card-table', host));
    // nothing ticked: no bar
    expect($('roles-selection-bar', host)).toBeNull();
    const ids = $$('role-row', host).map((r) => r.dataset.id!);
    const ticks = () => $$('role-pick', host);
    await click(ticks()[0]!);
    await click(ticks()[1]!);
    await until(() => $('roles-selection-bar', host));
    expect($('selection-count', host)!.textContent).toBe('2 picked');
    // All ticks every row, then None clears them
    await click($('selection-all', host));
    expect($('selection-count', host)!.textContent).toBe('5 picked');
    await click($('selection-all', host));
    expect($('roles-selection-bar', host)).toBeNull();
    // two ticked: Save keeps both, and clears the ticks
    await click(ticks()[0]!);
    await click(ticks()[1]!);
    await click($('roles-save-picked', host));
    await until(
      () =>
        api.state.roles.state().matches[ids[0]!]?.status === 'saved' &&
        api.state.roles.state().matches[ids[1]!]?.status === 'saved',
    );
    expect(api.state.roles.state().matches[ids[2]!]?.status).not.toBe('saved');
    await until(() => !$('roles-selection-bar', host));
    // one ticked: Not for me takes it off the card
    await click(ticks()[2]!);
    await click($('roles-dismiss-picked', host));
    await until(() => api.state.roles.state().matches[ids[2]!]?.status === 'dismissed');
    await until(() => $$('role-row', host).length === 4);
    expect($$('role-row', host).map((r) => r.dataset.id)).not.toContain(ids[2]);
    expect($('roles-selection-bar', host)).toBeNull();
  });

  it('the posting card gains the fit score and its reason', async () => {
    await buildAndSearch();
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <PlanFit url="https://boards.greenhouse.io/stripe/jobs/6120000" />
        </MemoryRouter>,
      );
    });
    await until(() => $('plan-fit', host));
    expect($('plan-fit-score', host)!.textContent).toMatch(/^\d{1,3}$/);
    expect($('plan-fit-reason', host)!.textContent?.length).toBeGreaterThan(3);
  });
});

describe('plan 47: a number on every card, two a company, and a long list for a filter', () => {
  beforeEach(() => {
    // the wider sample too (what a filter and "2 more at Stripe" reach), every listed role read in one step
    api.state.roles = createRolesSim({ step: 60, more: SAMPLE_MORE });
  });

  const companies = () => $$('role-company').map((c) => c.textContent ?? '');
  const most = () => {
    const n = new Map<string, number>();
    for (const c of companies()) n.set(c, (n.get(c) ?? 0) + 1);
    return Math.max(...n.values());
  };
  const calls = (route: string) => api.state.roleCalls.filter((c) => c.route === route);

  it('For you lists at most two roles a company, with "N more at X" under the list; opening it shows the rest', async () => {
    await buildAndSearch();
    expect($$('role-row').length).toBeGreaterThan(5);
    expect(most()).toBeLessThanOrEqual(2);
    // every card has a number: nothing shows "?"
    expect($$('role-fit-rough')).toHaveLength(0);
    expect($$('role-fit').length).toBe($$('role-row').length);
    // under the list, quietly: the companies with more roles than the two shown
    const row = $$('roles-more-at-row').find((r) => r.dataset.company === 'Stripe')!;
    expect(row.textContent).toMatch(/^\d+ more at Stripe$/);
    const more = Number(/^\d+/.exec(row.textContent!)![0]);
    const before = companies().filter((c) => c === 'Stripe').length;
    await click(row);
    await until(() => companies().filter((c) => c === 'Stripe').length === before + more);
    // its line is gone, the others keep to two, and the ones revealed carry an estimate that says so
    expect($$('roles-more-at-row').some((r) => r.dataset.company === 'Stripe')).toBe(false);
    expect(
      companies()
        .filter((c) => c !== 'Stripe')
        .every((c, _i, all) => all.filter((x) => x === c).length <= 2),
    ).toBe(true);
    const stripe = $$('role-row').filter((r) => $('role-company', r)!.textContent === 'Stripe');
    expect(stripe.some((r) => $('role-fit', r)!.dataset.estimated === 'true')).toBe(true);
    expect($$('role-fit-rough')).toHaveLength(0);
    // asked for by name, with no close read made for it
    expect(calls('/roles/list').at(-1)!.body).toEqual({
      view: 'matches',
      filter: { minFit: 50, company: 'Stripe' },
    });
    expect(calls('/roles/score')).toHaveLength(0);
  });

  it('searching for a company by name shows all of its roles; Saved is never cut to two', async () => {
    await buildAndSearch();
    const row = $$('roles-more-at-row').find((r) => r.dataset.company === 'Stripe')!;
    const more = Number(/^\d+/.exec(row.textContent!)![0]);
    const before = companies().filter((c) => c === 'Stripe').length;
    await type($('roles-search') as HTMLInputElement, 'stripe');
    // plan 48: a company named in the search box lists every one of its roles at the student's level, whatever the
    // fit, and only that company's
    await until(() => companies().length >= before + more, 8000);
    expect(companies().every((c) => c === 'Stripe')).toBe(true);
    expect(companies().length).toBeGreaterThan(2);
    expect($('roles-more-at')).toBeNull();
    expect(calls('/roles/company').map((c) => c.body)).toEqual([{ company: 'Stripe' }]);
    // save three of them: Saved lists all three
    for (const r of $$('role-row').slice(0, 3)) await click($('role-save', r));
    await click(document.querySelectorAll('[role="tab"]')[1]!);
    await until(() => $$('role-row').length === 3);
    expect(companies()).toEqual(['Stripe', 'Stripe', 'Stripe']);
    expect($('roles-more-at')).toBeNull();
  });

  it('a place leaves a long list: more roles in that metro are brought in, each with a number', async () => {
    await buildAndSearch();
    // one label a metro among the places to pick
    const options = [...($('roles-place') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toContain('SF Bay Area');
    expect(options).not.toContain('San Francisco');
    expect(options).not.toContain('SF');
    await choose($('roles-place'), 'SF Bay Area');
    await until(() => $$('role-row').length >= 20, 8000);
    expect(most()).toBeLessThanOrEqual(2);
    // every card is in the Bay Area, under one label however its board wrote it (a role in two places names the
    // first and says there are more), and has a number
    expect($$('role-facts').every((f) => /SF Bay Area| \+\d+\b/.test(f.textContent!))).toBe(true);
    expect(
      $$('role-facts').filter((f) => f.textContent!.includes('SF Bay Area')).length,
    ).toBeGreaterThanOrEqual(15);
    expect(
      $$('role-facts').some((f) => /San Francisco|San Jose|Palo Alto|\bSF\b(?! Bay)/.test(f.textContent!)),
    ).toBe(false);
    expect($$('role-fit-rough')).toHaveLength(0);
    expect($$('role-fit').length).toBe($$('role-row').length);
    expect($$('role-fit').every((f) => Number(f.dataset.score) >= 50)).toBe(true);
    expect($$('role-fit').some((f) => f.dataset.estimated === 'true')).toBe(true);
    // free: the list was asked for once, and nothing was read closely for it
    expect(
      calls('/roles/list')
        .filter((c) => c.body.filter)
        .map((c) => c.body.filter),
    ).toEqual([{ minFit: 50, place: 'SF Bay Area' }]);
    expect(calls('/roles/score')).toHaveLength(0);
  });

  it('opening a role that only has an estimate firms it up: the close read is asked for that one role', async () => {
    await buildAndSearch();
    await choose($('roles-place'), 'SF Bay Area');
    await until(() => $$('role-fit').some((f) => f.dataset.estimated === 'true'), 8000);
    const card = $$('role-row').find((r) => $('role-fit', r)!.dataset.estimated === 'true')!;
    const id = card.dataset.id!;
    await click($('role-title', card));
    await until(() => calls('/roles/score').length === 1, 8000);
    expect(calls('/roles/score')[0]!.body).toEqual({ matchId: id });
    await until(() => {
      const now = $$('role-row').find((r) => r.dataset.id === id);
      return now && $('role-fit', now)!.dataset.estimated !== 'true';
    }, 8000);
    const ring = $('role-fit', $$('role-row').find((r) => r.dataset.id === id)!)!;
    expect(ring.title).toContain('Fit on paper');
    expect(ring.getAttribute('aria-label')).toMatch(/^Fit \d+ out of 100, /);
  });
});

// ---- plan 48 --------------------------------------------------------------------------------------------------------

/** A role elsewhere whose posting names Google as a skill: what a search for "google" must never list as Google's. */
const BASK: SampleJob = {
  id: 'j_bask_growth_eng',
  company: 'Bask Health',
  title: 'Software Engineer Intern, Growth',
  family: 'engineering',
  level: 'intern',
  places: ['New York, NY'],
  remote: 'on_site',
  url: 'https://boards.greenhouse.io/baskhealth/jobs/5550001',
  source: 'greenhouse',
  postedDaysAgo: 2,
  skills: [
    { name: 'Google Analytics', need: 'must', quote: 'Experience with Google Analytics' },
    { name: 'SQL', need: 'must', quote: 'Comfortable writing SQL' },
  ],
};

describe('plan 48: the search box takes a job link or a company', () => {
  const calls = (route: string) => api.state.roleCalls.filter((c) => c.route === route);
  const search = (text: string) => type($('roles-search') as HTMLInputElement, text);
  const line = () => $('roles-search-line')?.textContent ?? '';
  const companies = () => $$('role-company').map((c) => c.textContent ?? '');

  it('the placeholder says a job link may be pasted', async () => {
    await buildAndSearch();
    expect(($('roles-search') as HTMLInputElement).placeholder).toBe(
      'Search title, company or skill, or paste a job link',
    );
  });

  it('a pasted link to a role already theirs finds it, its tracking and trailing slash ignored, alone and opened', async () => {
    await buildAndSearch();
    await search('https://boards.greenhouse.io/stripe/jobs/6120000/?utm_source=linkedin&gh_src=a1b2c3');
    await until(() => line() === 'The role at that link' && $$('role-row').length === 1);
    expect(titles()).toEqual(['Software Engineer Intern']);
    expect(companies()).toEqual(['Stripe']);
    expect($('roles-search-line')!.dataset.kind).toBe('link');
    // opened at once: the pane is the role's
    await until(() => $('role-panel-title')?.textContent === 'Software Engineer Intern');
    expect(where).toMatch(/[?&]role=/);
    // found among theirs: nothing was read for it
    expect(calls('/roles/score').filter((c) => c.body.url)).toHaveLength(0);
    // the filters never hide the role at the link
    await choose($('roles-min-fit'), '80');
    expect($$('role-row')).toHaveLength(1);
  });

  it('a link Orbit has not seen is read and scored: "Reading the posting…", then the role with its number', async () => {
    await buildAndSearch();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    heldAnswers.add(() => release());
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/roles/score') && String(init?.body ?? '').includes('"url"')) await held;
      return api.fetch(input, init);
    });
    const link = 'https://boards.greenhouse.io/acme-robotics/jobs/4242?utm_campaign=fall';
    await search(link);
    await until(() => line() === 'Reading the posting…');
    expect($$('role-row')).toHaveLength(0);
    release();
    await until(() => line() === 'The role at that link' && $$('role-row').length === 1);
    expect(companies()).toEqual(['Acme Robotics']);
    expect(Number($('role-fit', $$('role-row')[0]!)!.dataset.score)).toBeGreaterThanOrEqual(0);
    expect(
      calls('/roles/score')
        .filter((c) => c.body.url)
        .map((c) => c.body),
    ).toEqual([{ url: link }]);
    // it can be saved like any role
    await click($('role-save', $$('role-row')[0]!));
    await untilAsync(async () =>
      (await keptMatches(user.id)).some(
        (r) => r.match.job.companyName === 'Acme Robotics' && r.match.status === 'saved',
      ),
    );
  });

  it('a link that does not open as a posting: one calm line, and the normal search still works', async () => {
    await buildAndSearch();
    await search('https://www.example.com/about-us');
    await until(() => line() === "That link did not open as a job posting. Try the posting's own page.");
    expect($$('role-row')).toHaveLength(0);
    expect($('roles-filtered-empty')).toBeNull();
    expect(line()).not.toMatch(/[—!]/);
    await search('react');
    await until(() => $$('role-row').length > 0 && !$('roles-search-line'));
  });

  it('a company: the line while Orbit fetches its roles, then its roles only, never a role elsewhere that names it', async () => {
    api.state.roles = createRolesSim({ step: 4, jobs: [...SAMPLE_JOBS, BASK] });
    setCompanyPollForTests(20);
    await buildAndSearch();
    await choose($('roles-min-fit'), '0');
    // ordinary words still find a skill a posting names
    await search('analytics');
    await until(() => companies().includes('Bask Health'));
    // Google is a company (one with its own careers site): its roles are fetched, and only its roles are listed
    await search('google');
    await until(() => line() === 'Fetching open roles at Google…');
    expect(companies()).not.toContain('Bask Health');
    await until(() => $$('role-row').length > 0 && !$('roles-search-line'), 8000);
    expect(new Set(companies())).toEqual(new Set(['Google']));
    expect(calls('/roles/company').map((c) => c.body)).toEqual([
      { company: 'Google' },
      { company: 'Google' },
    ]);
    // the roles are kept: back to the list, then searched again, they are there at once with no new look
    await search('');
    await search('Google');
    await until(() => companies().length > 0 && companies().every((c) => c === 'Google'));
    expect(calls('/roles/company')).toHaveLength(2);
  }, 20_000);

  it('searching a company never changes For you: its count and its list are the same after, Companies too', async () => {
    api.state.roles = createRolesSim({ step: 4, jobs: [...SAMPLE_JOBS, BASK] });
    setCompanyPollForTests(20);
    await buildAndSearch();
    await choose($('roles-min-fit'), '0');
    const tab = (i: number) => document.querySelectorAll('[role="tab"]')[i]!.textContent;
    const before = { forYou: tab(0), companies: tab(3), rows: $$('role-row').length };
    await search('google');
    await until(() => $$('role-row').length > 0 && !$('roles-search-line'), 8000);
    expect(new Set(companies())).toEqual(new Set(['Google']));
    // what was found lists while they search, and the count of For you stays what it was
    expect(tab(0)).toBe(before.forYou);
    expect(tab(3)).toBe(before.companies);
    await search('');
    await until(() => !companies().includes('Google') && $$('role-row').length === before.rows);
    expect(tab(0)).toBe(before.forYou);
    expect(tab(3)).toBe(before.companies);
    // the next visit brings the list up to date: the server lists what was searched for with the search's own roles,
    // and For you is still what the search listed
    await refreshMatches(user);
    await rolesSettledForTests();
    await until(() => tab(0) === before.forYou && $$('role-row').length === before.rows);
    expect(tab(3)).toBe(before.companies);
  }, 20_000);

  it('a company with no open roles says so plainly, and lists no other company', async () => {
    api.state.roles = createRolesSim({ step: 4, jobs: [...SAMPLE_JOBS, BASK], fetchable: [] });
    setCompanyPollForTests(20);
    await buildAndSearch();
    await choose($('roles-min-fit'), '0');
    await search('google');
    await until(() => line() === 'No open roles found at Google right now.', 8000);
    expect($$('role-row')).toHaveLength(0);
    expect($('roles-filtered-empty')).toBeNull();
  }, 20_000);

  it('words no role has and a board that says it is that company: its roles are found', async () => {
    setCompanyPollForTests(20);
    await buildAndSearch();
    await search('duolingo');
    await until(() => companies().length > 0 && companies().every((c) => c === 'Duolingo'), 8000);
    expect(calls('/roles/company').map((c) => c.body)).toEqual([
      { company: 'duolingo', guess: true },
      { company: 'duolingo', guess: true },
    ]);
  }, 20_000);
});

describe('plan 48: the open role shows the posting as it says it', () => {
  it('a role with neither a place nor pay has no line under the company', async () => {
    const plain: SampleJob = {
      ...BASK,
      id: 'j_plain',
      company: 'Plain Co',
      places: [],
      remote: undefined,
      skills: [],
    };
    api.state.roles = createRolesSim({ step: 4, jobs: [...SAMPLE_JOBS, plain] });
    await buildAndSearch();
    await choose($('roles-min-fit'), '0');
    const row = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Plain Co')!;
    expect($('role-facts', row)).toBeNull();
    await click($('role-title', row));
    await until(() => $('role-panel-title'));
    expect($('role-panel-facts')).toBeNull();
  });

  it('a posting with no lists: its first paragraph and Show full posting; the work after four lines is Show all', async () => {
    await buildAndSearch();
    const row = $$('role-row').find((r) => $('role-company', r)!.textContent === 'Stripe')!;
    const id = row.dataset.id!;
    const kept = (await db.roleMatches.get(`${user.id}:${id}`))!;
    await db.roleMatches.put({
      ...kept,
      match: {
        ...kept.match,
        posting: {
          ask: [],
          nice: [],
          work: ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.'],
          intro: 'Stripe builds the payments rails. This internship works on the ledger.',
          full: 'Stripe builds the payments rails. This internship works on the ledger.\nYou will ship code.',
        },
      },
    });
    await click($('role-title', row));
    await until(() => $('role-panel-intro'));
    expect($('role-panel-intro')!.textContent).toContain('This internship works on the ledger.');
    expect($('role-panel-ask')).toBeNull();
    expect($('role-panel-reason')).toBeNull();
    await click($('role-panel-full-toggle'));
    expect($('role-panel-full')!.textContent).toContain('You will ship code.');
    const work = () => [...$('role-panel-work')!.querySelectorAll('li')].map((l) => l.textContent);
    expect(work()).toEqual(['One.', 'Two.', 'Three.', 'Four.']);
    await click($('role-panel-work-more'));
    expect(work()).toHaveLength(6);
  });

  it('the breakdown: a slim bar a part, and a part the posting does not ask about is "Not asked" on an empty track', async () => {
    await buildAndSearch();
    await choose($('roles-min-fit'), '0');
    const noSchool = SAMPLE_JOBS.find((j) => !j.education && !j.caps?.length && j.level === 'intern')!;
    const row = $$('role-row').find((r) => r.dataset.id === `rm_${noSchool.id}`)!;
    await click($('role-title', row));
    await until(() => $('role-breakdown-toggle'));
    await click($('role-breakdown-toggle'));
    const edu = $$('role-panel-part').find((p) => p.dataset.part === 'education')!;
    expect(edu.textContent).toBe('EducationNot asked');
    expect(edu.querySelector('.border-dashed')).not.toBeNull();
    for (const p of $$('role-panel-part')) expect(p.querySelector('p')).toBeNull();
  });
});
