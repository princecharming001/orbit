import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_HOME_LINE,
  findPeopleChip,
  firstRunChips,
  firstStepId,
  withFirstStep,
} from '../../components/onboarding/firstStep';
import { setCurrentUserId } from '../../db/repo';
import { db } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { addTargetCompanies } from '../../engine/targets';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { CHIPS, starterChips } from '../agent/chips';
import { ChatEngineProvider } from '../engineContext';
import { createFakeChatEngine, type FakeChatEngine } from '../testing/fakeEngine';
import { fixturePerson } from '../testing/fixtures';
import { ChatHome } from './ChatHome';
import { resetHomeStatusCache } from './homeStatus';
import { resetThread } from './threadStore';
// the app downloads this after the first page; here it is there from the start
import './Thread';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let engine: FakeChatEngine;
let userId: string;

async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
}
async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ChatEngineProvider engine={engine}>
            <ToastProvider>
              <ChatHome />
            </ToastProvider>
          </ChatEngineProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}
const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const primaries = () => [...host.querySelectorAll<HTMLElement>('[data-primary]')];

describe('the first screen after setup: one thing to do first', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    resetThread();
    resetHomeStatusCache();
    const u = await createLocalUser({
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      onboardingCompletedAt: new Date().toISOString(),
    });
    userId = u.id;
    await setCurrentUserId(u.id);
    engine = createFakeChatEngine({ delay: 0 });
  });
  afterEach(() => {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = undefined;
    resetThread();
  });

  it('is built from the company typed in setup: the first chip, filled, asks who to reach there', async () => {
    await addTargetCompanies(userId, 'Goldman Sachs, Stripe');
    await mount();
    const first = primaries();
    expect(first).toHaveLength(1);
    expect(first[0]!.dataset.testid).toBe('chip-find-people');
    expect(first[0]!.textContent).toBe('Find people at Goldman Sachs');
    // the LinkedIn import stays as the second step, in plain words
    expect($('[data-testid="chip-linkedin"]')?.textContent).toBe('Import your LinkedIn connections');
    expect($('[data-testid="linkedin-chip-hint"]')?.textContent).toMatch(/on a computer/);
    expect($('[data-testid="linkedin-chip-hint"]')?.textContent).toMatch(/about\s+ten minutes/);
    await act(async () => first[0]!.click());
    await settle();
    expect($('[data-testid="turn-user"]')?.textContent).toBe('Who should I reach out to at Goldman Sachs?');
    expect(
      engine.calls.some(
        (c) => c.method === 'send' && c.args.includes('Who should I reach out to at Goldman Sachs?'),
      ),
    ).toBe(true);
  });

  it('with no company named, the plain first step is the filled one: add someone they met', async () => {
    await mount();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]!.dataset.testid).toBe('chip-add-person');
    expect(primaries()[0]!.textContent).toBe('Add your first person');
  });

  it('is not there once the account has people: the everyday chips are all plain', async () => {
    await addTargetCompanies(userId, 'Stripe');
    await db.people.bulkPut([0, 1].map((i) => fixturePerson(i, { userId })));
    await mount();
    expect(primaries()).toHaveLength(0);
    expect($('[data-testid="chip-find-people"]')).toBeNull();
  });
});

describe('first step chips', () => {
  const starters = starterChips(CHIPS);

  it('say what the two ways in do on an empty account, and are left alone otherwise', () => {
    const labelled = firstRunChips(starters, true);
    expect(labelled.map((c) => c.label)).toEqual([
      'Import your LinkedIn connections',
      'Add your first person',
      'What can you do?',
    ]);
    // the ids, tools and messages are the chips' own: only the words change
    expect(labelled.map((c) => c.id)).toEqual(starters.map((c) => c.id));
    expect(labelled[1]!.message).toBe('Add someone I met');
    expect(firstRunChips(starters, false)).toEqual(starters);
    expect(labelled.map((c) => c.label).join(' ') + EMPTY_HOME_LINE).not.toMatch(/[—!]/);
  });

  it('put the company chip first for an empty account only', () => {
    expect(withFirstStep(starters, true, 'Stripe')[0]!.id).toBe('find-people');
    expect(withFirstStep(starters, true, 'Stripe')).toHaveLength(starters.length + 1);
    expect(withFirstStep(starters, true, undefined)).toEqual(starters);
    expect(withFirstStep(starters, false, 'Stripe')).toEqual(starters);
  });

  it('name the filled one: the company chip, else add someone, and nothing once there are people', () => {
    expect(firstStepId(withFirstStep(starters, true, 'Stripe'), true)).toBe('find-people');
    expect(firstStepId(starters, true)).toBe('add-person');
    expect(firstStepId(starters, false)).toBeUndefined();
  });

  it('cut a long company name in the label and keep it whole in the message', () => {
    const long = 'The Very Long Named Holding Company of Springfield Limited';
    const chip = findPeopleChip(long);
    expect(chip.label.length).toBeLessThan(long.length);
    expect(chip.label.endsWith('…')).toBe(true);
    expect(chip.message).toBe(`Who should I reach out to at ${long}?`);
    expect(chip.label + chip.message).not.toMatch(/[—!]/);
  });
});
