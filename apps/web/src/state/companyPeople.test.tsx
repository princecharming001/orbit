/**
 * useCompanyPeople, the hook every place with no warm path shares: it looks by itself once, keeps the answer a week,
 * stays within today's searches, says when LinkedIn is not connected or nobody was found, and ranks for the goals.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import type { LinkedInFound } from '../integrations/unipile';
import type { CompanyPeople } from './companyPeople';

const h = vi.hoisted(() => ({
  user: undefined as unknown,
  ready: true,
  calls: 0,
  result: [] as LinkedInFound[],
}));
vi.mock('./session', () => ({
  useSession: () => ({ user: h.user, userId: (h.user as { id?: string } | undefined)?.id }),
}));
vi.mock('../engine/linkedinSearch', async (orig) => {
  const real = await orig<typeof import('../engine/linkedinSearch')>();
  return {
    ...real,
    linkedInLookupReady: async () => h.ready,
    searchLinkedInLive: async () => {
      h.calls++;
      return {
        ok: true,
        people: h.result.map((p) => ({ ...p, id: real.rememberFound(p), knownPersonId: undefined })),
      };
    },
  };
});

const { useCompanyPeople } = await import('./companyPeople');
const { resetCompanyFindsForTests } = await import('../engine/companyFinds');
const { DISCOVER_SEARCHES_PER_DAY, readFeedState } = await import('../engine/discoverFeed');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAID: LinkedInFound[] = [
  { memberId: 'p1', name: 'Rhea Stone', headline: 'Head of Marketing at Plaid', distance: 2 },
  { memberId: 'p2', name: 'Jon Vale', headline: 'Software Engineer at Plaid', distance: 3 },
  { memberId: 'p3', name: 'Ada Brooks', headline: 'Software Engineer at Plaid', distance: 2 },
];

let host: HTMLDivElement;
let root: Root;
let seen: CompanyPeople | undefined;
function Probe({ company, enabled, search }: { company: string; enabled?: boolean; search?: boolean }) {
  seen = useCompanyPeople(company, { enabled, search });
  return null;
}
const settle = async (until: () => boolean = () => false) => {
  for (let i = 0; i < 200 && !until(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};
async function mount(props: { company: string; enabled?: boolean; search?: boolean }) {
  await act(async () => root.render(<Probe {...props} />));
  await settle(
    () => !!seen && seen.status !== 'searching' && (seen.status !== 'found' || seen.people.length > 0),
  );
  return seen!;
}

let user: User;
beforeEach(async () => {
  await wipeDatabase();
  resetCompanyFindsForTests();
  h.ready = true;
  h.calls = 0;
  h.result = PLAID;
  user = await createLocalUser({
    fullName: 'Ravi Jain',
    email: 'ravi@umich.edu',
    school: 'University of Michigan',
  });
  h.user = user;
  await db.goals.put({
    userId: user.id,
    cycleLabel: 'Summer 2027 internship',
    targetRoles: ['Software Engineer Intern'],
    targetFunctions: ['swe'],
    targetIndustries: [],
    targetLocations: [],
    ambition: 2,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  seen = undefined;
}, 60_000);
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('useCompanyPeople', { timeout: 60_000 }, () => {
  it('looks by itself and ranks for the goals: target role first, then 2nd degree before 3rd', async () => {
    const r = await mount({ company: 'Plaid' });
    expect(r.status).toBe('found');
    expect(r.people.map((p) => p.name)).toEqual(['Ada Brooks', 'Jon Vale', 'Rhea Stone']);
    expect(r.canSearchAgain).toBe(true);
    expect(h.calls).toBe(1);
    // looking added nobody
    expect(await db.people.count()).toBe(0);
  });

  it('keeps the answer a week: another view of the company searches nothing', async () => {
    await mount({ company: 'Plaid' });
    await act(async () => root.render(null));
    const again = await mount({ company: 'plaid' });
    expect(again.status).toBe('found');
    expect(again.people).toHaveLength(3);
    expect(h.calls).toBe(1);
    expect((await readFeedState(user.id)).searches).toBe(1);
  });

  it("stays within today's searches", async () => {
    const s = await readFeedState(user.id);
    await db.kv.put({ key: `discoverFeed:${user.id}`, value: { ...s, searches: DISCOVER_SEARCHES_PER_DAY } });
    const r = await mount({ company: 'Plaid' });
    expect(r.status).toBe('budget');
    expect(r.canSearchAgain).toBe(false);
    expect(h.calls).toBe(0);
  });

  it('LinkedIn not connected: says so and searches nothing', async () => {
    h.ready = false;
    const r = await mount({ company: 'Plaid' });
    expect(r.status).toBe('not_connected');
    expect(r.canSearchAgain).toBe(false);
    expect(h.calls).toBe(0);
  });

  it('nobody found, and Search again looks once more', async () => {
    h.result = [];
    const r = await mount({ company: 'Plaid' });
    expect(r.status).toBe('none');
    expect(r.people).toEqual([]);
    expect(r.canSearchAgain).toBe(true);
    h.result = PLAID;
    await act(async () => seen!.searchAgain());
    await settle(() => seen!.status === 'found' && seen!.people.length > 0);
    expect(seen!.status).toBe('found');
    expect(h.calls).toBe(2);
  });

  it('a warm path (enabled: false) reads and searches nothing; search: false never searches by itself', async () => {
    const idle = await mount({ company: 'Plaid', enabled: false });
    expect(idle.status).toBe('idle');
    const kept = await mount({ company: 'Plaid', search: false });
    expect(kept.status).toBe('not_looked');
    expect(h.calls).toBe(0);
  });
});
