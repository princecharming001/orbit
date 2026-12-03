/**
 * PP-10: someone with no email and no LinkedIn link cannot be written to. Write to asks for one first and saves no
 * draft until it has one (so the Drafts count never moves); the chat says the same instead of drafting.
 */
import type { Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NeedWayToReach } from '../../components/NeedWayToReach';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { composeDraft } from '../../engine/drafts';
import { canReach, readWayToReach, saveWayToReach } from '../../engine/reach';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { execute } from '../registry';
import { makeCtx, nextToolUseId } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = '2026-10-01T12:00:00.000Z';
let user: User;

async function person(id: string, name: string, extra: Partial<Person> = {}): Promise<Person> {
  const [first, ...rest] = name.split(' ');
  const p = {
    id,
    userId: user.id,
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.3,
    tieScore: 30,
    tieBand: 'faint',
    tieExplanation: [],
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    currentTitle: 'Analyst',
    currentOrganizationRaw: 'Evercore',
    createdAt: at,
    updatedAt: at,
    ...extra,
  } as Person;
  await db.people.put(p);
  return p;
}

beforeEach(async () => {
  await wipeDatabase();
  setOrbitApiBaseForTests(null);
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
});

describe('a way to reach someone', () => {
  it('is an email or a LinkedIn profile, nothing else', () => {
    expect(canReach({})).toBe(false);
    expect(canReach({ primaryEmail: 'a@b.com' })).toBe(true);
    expect(canReach({ linkedinUrl: 'https://www.linkedin.com/in/a' })).toBe(true);
    expect(canReach({ linkedinSlug: 'a' })).toBe(true);
    expect(canReach({ linkedinMemberId: 'ACoAAxxxxxxxxxxxxxxxxxxxxxx' })).toBe(true);
  });

  it('reads what a student types as an address or a profile, and turns the rest away', () => {
    expect(readWayToReach(' Nobody@Example.com ')).toEqual({ email: 'nobody@example.com' });
    expect(readWayToReach('Nobody Contact <nobody@example.com>')).toEqual({ email: 'nobody@example.com' });
    expect(readWayToReach('linkedin.com/in/Nobody-Contact')).toEqual({
      linkedinUrl: 'https://www.linkedin.com/in/nobody-contact',
    });
    expect(readWayToReach('https://www.linkedin.com/company/evercore')).toBeUndefined();
    expect(readWayToReach('nobody@')).toBeUndefined();
    expect(readWayToReach('call me')).toBeUndefined();
    expect(readWayToReach('   ')).toBeUndefined();
  });
});

describe('Write to someone with no email and no LinkedIn', () => {
  it('writes nothing: no draft, no chat, until there is a way to reach them', async () => {
    await person('p1', 'Nobody Contact');
    const r = await composeDraft(user, 'p1', 'outreach');
    expect(r.kind).toBe('no_way_to_reach');
    expect(await db.outbound.count()).toBe(0);
    expect(await db.chats.count()).toBe(0);
    expect(await db.suggestions.count()).toBe(0);
  });

  it('an email added then lets the message be written', async () => {
    await person('p1', 'Nobody Contact');
    const saved = await saveWayToReach('p1', 'nobody@example.com');
    expect(saved.ok).toBe(true);
    const p = await db.people.get('p1');
    expect(p?.primaryEmail).toBe('nobody@example.com');
    expect(p?.emails).toEqual(['nobody@example.com']);
    const r = await composeDraft(user, 'p1', 'outreach', { confirmed: true, skipWarmUp: true });
    expect(r.kind).toBe('draft');
    expect(await db.outbound.count()).toBe(1);
  });

  it('a LinkedIn link added is saved with its profile name', async () => {
    await person('p1', 'Nobody Contact');
    const saved = await saveWayToReach('p1', 'https://linkedin.com/in/Nobody-Contact/');
    expect(saved.ok).toBe(true);
    const p = await db.people.get('p1');
    expect(p?.linkedinUrl).toBe('https://www.linkedin.com/in/nobody-contact');
    expect(p?.linkedinSlug).toBe('nobody-contact');
    expect(canReach(p!)).toBe(true);
  });

  it('something that is not an email or a LinkedIn link is not saved', async () => {
    await person('p1', 'Nobody Contact');
    const r = await saveWayToReach('p1', 'my friend');
    expect(r).toEqual({ ok: false, error: 'That is not an email or a LinkedIn link. Try again.' });
    expect(canReach((await db.people.get('p1'))!)).toBe(false);
  });

  it('an address another person already has is not copied onto this one, and says whose it is', async () => {
    await person('p1', 'Nobody Contact');
    await person('p2', 'Priya Shah', { emails: ['priya@example.com'], primaryEmail: 'priya@example.com' });
    const r = await saveWayToReach('p1', 'Priya@example.com');
    expect(r).toEqual({ ok: false, error: 'Priya Shah in People already has that address.' });
    expect((await db.people.get('p1'))?.primaryEmail).toBeUndefined();
  });

  it('a draft already started is still reopened (it was written when there was a way)', async () => {
    await person('p1', 'Priya Shah', { emails: ['priya@example.com'], primaryEmail: 'priya@example.com' });
    const first = await composeDraft(user, 'p1', 'outreach', { confirmed: true, skipWarmUp: true });
    expect(first.kind).toBe('draft');
    await db.people.update('p1', { emails: [], primaryEmail: undefined });
    const again = await composeDraft(user, 'p1', 'outreach');
    expect(again.kind).toBe('draft');
    if (again.kind === 'draft') expect(again.reopened).toBe(true);
    expect(await db.outbound.count()).toBe(1);
  });
});

describe('the chat does not draft to someone it cannot reach', () => {
  it('create_draft says there is nothing to write to yet and saves no draft', async () => {
    await person('p1', 'Nobody Contact');
    const env = await execute(
      'create_draft',
      { personId: 'p1' },
      makeCtx(user, { toolUseId: nextToolUseId() }),
    );
    expect(env.kind).toBe('error');
    expect(env.summary).toMatch(
      /^Add an email or a LinkedIn link so Orbit can reach Nobody\. No draft was saved\./,
    );
    expect(await db.outbound.count()).toBe(0);
  });
});

describe('the box that asks for one', () => {
  let host: HTMLDivElement;
  let root: Root | undefined;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    host?.remove();
  });
  const dialog = () => document.body.querySelector<HTMLElement>('[data-testid="need-way-to-reach"]');
  const type = async (value: string) => {
    const input = document.body.querySelector<HTMLInputElement>('[data-testid="need-way-input"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const save = () =>
    act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="need-way-save"]')!.click();
      await new Promise((r) => setTimeout(r, 30));
    });

  async function mount(onSaved: () => void) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <NeedWayToReach
          open
          person={{ id: 'p1', firstName: 'Nobody' }}
          onClose={() => {}}
          onSaved={onSaved}
        />,
      );
    });
  }

  it('says what to add in one line, refuses a wrong entry, and carries on once it is saved', async () => {
    await person('p1', 'Nobody Contact');
    const onSaved = vi.fn();
    await mount(onSaved);
    expect(dialog()?.textContent).toContain('Add an email or a LinkedIn link so Orbit can reach Nobody.');
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="need-way-save"]')?.disabled).toBe(
      true,
    );
    await type('not an address');
    await save();
    // the database answers when it answers: wait for what the box says rather than a fixed pause
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="need-way-error"]')?.textContent).toContain(
        'not an email',
      ),
    );
    expect(onSaved).not.toHaveBeenCalled();
    await type('nobody@example.com');
    await save();
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect((await db.people.get('p1'))?.primaryEmail).toBe('nobody@example.com');
    expect(await db.outbound.count()).toBe(0);
  });
});
