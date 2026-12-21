import { isKnownContact, type User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { mockLinkedInSearchPage, setConnectorsMockForTests } from '../integrations/connectorsMock';
import { setUnipileUrlForTests } from '../integrations/unipile';
import {
  actOnFound,
  DISCOVER_SEARCHES_PER_DAY,
  discoverView,
  dismissFound,
  FOUND_PER_COMPANY,
  type LoadMoreOutcome,
  limitPerScreen,
  loadMoreDiscover,
  readFeedState,
  restoreFound,
  rotateDiscover,
  spreadByCompany,
  undoFoundSave,
  unrotateDiscover,
} from './discoverFeed';
import { addPersonByHand } from './people';

const BASE = 'https://proxy.test/functions/v1/orbit-connectors';
const NOW = new Date('2026-10-06T15:00:00.000Z');
const user: User = {
  id: 'u1',
  email: 'ravi.jain@umich.edu',
  fullName: 'Ravi Jain',
  firstName: 'Ravi',
  lastName: 'Jain',
  school: 'University of Michigan',
  majors: ['Computer Science'],
  timezone: 'America/Detroit',
  onboardingStep: 11,
  createdAt: '2026-01-01T00:00:00.000Z',
};

/** A LinkedIn of 30 people: a third at Stripe, the rest elsewhere; five a page, cursor = the next offset. */
const FIRSTS = ['Maya', 'Omar', 'Lena', 'Caleb', 'Priya', 'Jordan'];
const LASTS = ['Haddad', 'Novak', 'Weber', 'Shah', 'Okafor'];
const POOL = Array.from({ length: 30 }, (_, i) => {
  const company = i % 3 === 0 ? 'Stripe' : i % 3 === 1 ? 'Figma' : 'Acme';
  const title = ['Software Engineer', 'Product Manager', 'Senior Software Engineer', 'Engineering Manager'][
    i % 4
  ]!;
  return {
    id: `m${i}`,
    // real names (Discover never suggests a profile without one): six first names by five last names, all different
    name: `${FIRSTS[i % 6]} ${LASTS[Math.floor(i / 6)]}`,
    headline: `${title} at ${company}`,
    location: i % 2 ? 'New York' : 'Seattle',
    public_profile_url: `https://www.linkedin.com/in/person-${i}`,
    network_distance: i % 4 === 3 ? 'DISTANCE_3' : 'DISTANCE_2',
    company,
    title,
  };
});

let calls: Record<string, unknown>[];
let searchAnswer: (body: Record<string, unknown>) => { status?: number; body: unknown };

/** What the proxy's /search answers (connectors.ts): filtered by company, five a page. */
function fakeSearch(body: Record<string, unknown>) {
  const rows = POOL.filter((p) => !body.company || p.company === body.company);
  const from = Number(String(body.cursor ?? '0').replace('c', '')) || 0;
  const page = rows.slice(from, from + 5);
  return {
    body: {
      ok: true,
      people: page.map((p) => ({
        memberId: p.id,
        name: p.name,
        headline: p.headline,
        location: p.location,
        profileUrl: p.public_profile_url,
        distance: p.network_distance === 'DISTANCE_3' ? 3 : 2,
        mutualCount: p.network_distance === 'DISTANCE_3' ? undefined : Number(p.id.slice(1)) % 7,
      })),
      cursor: from + 5 < rows.length ? `c${from + 5}` : null,
      total: rows.length,
    },
  };
}

beforeEach(async () => {
  await wipeDatabase();
  await db.users.put(user);
  await db.goals.put({
    userId: user.id,
    cycleLabel: 'Summer 2027',
    targetRoles: ['Software Engineering Intern'],
    targetFunctions: ['swe'],
    targetIndustries: [],
    targetLocations: ['New York'],
    ambition: 2,
  });
  await db.targetCompanies.put({
    id: 'tc1',
    userId: user.id,
    nameRaw: 'Stripe',
    priority: 1,
    status: 'researching',
  } as never);
  await db.integrations.put({
    id: 'int_li',
    userId: user.id,
    provider: 'linkedin_live',
    externalAccountId: 'acc_1',
    accessToken: 'tok',
    status: 'active',
    scopes: [],
    syncState: {},
    connectedAt: NOW.toISOString(),
  } as never);
  setUnipileUrlForTests(BASE);
  setConnectorsMockForTests(false);
  calls = [];
  searchAnswer = fakeSearch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace(BASE, '');
    const body = JSON.parse((init.body as string) || '{}') as Record<string, unknown>;
    if (path !== '/search') return new Response('{}', { status: 404 });
    calls.push(body);
    const a = searchAnswer(body);
    return new Response(JSON.stringify(a.body), {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setUnipileUrlForTests(undefined);
  setConnectorsMockForTests(undefined);
});

describe('the Discover feed of new people', () => {
  it('searches with filters from the goals, pages with the cursor, and never repeats anyone', async () => {
    const r = await loadMoreDiscover(user, { now: NOW });
    expect(r).toMatchObject({ status: 'ok' });
    // filters, not just keywords: a target company, the school, a target role
    expect(calls[0]).toMatchObject({ accountId: 'acc_1', token: 'tok', distance: [2, 3] });
    expect(calls.some((c) => c.company === 'Stripe')).toBe(true);
    expect(calls.some((c) => c.school === 'University of Michigan')).toBe(true);
    expect(calls.some((c) => c.title === 'Software Engineer')).toBe(true);
    expect(calls.every((c) => c.cursor === undefined)).toBe(true);
    let s = await readFeedState(user.id, NOW);
    const ids = s.people.map((p) => p.memberId);
    expect(new Set(ids).size).toBe(ids.length);
    // the next load continues a search from its saved cursor
    calls = [];
    await loadMoreDiscover(user, { now: NOW });
    expect(calls.some((c) => typeof c.cursor === 'string' && /^c\d+$/.test(c.cursor as string))).toBe(true);
    s = await readFeedState(user.id, NOW);
    const all = s.people.map((p) => p.memberId);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(ids.length);
    // the search filtered on the student's school is evidence they went there
    const viaSchool = s.people.filter((p) => p.schoolEvidence);
    expect(viaSchool.length).toBeGreaterThan(0);
  });

  it('a page is a mix of companies: two from one at most, the others wait and come with the next set', async () => {
    // two target companies: one search at Stripe is never the whole page
    await db.targetCompanies.put({
      id: 'tc2',
      userId: user.id,
      nameRaw: 'Figma',
      priority: 1,
      status: 'researching',
    } as never);
    await loadMoreDiscover(user, { now: NOW });
    // the load did not stop at the first company's page of people
    expect(calls.some((c) => c.company === 'Stripe')).toBe(true);
    expect(calls.some((c) => c.company === 'Figma')).toBe(true);
    const whole = await discoverView(user, NOW, { perCompany: Number.POSITIVE_INFINITY, fill: false });
    const per = (cards: { entry: { company?: string } }[]) => {
      const m = new Map<string, number>();
      for (const c of cards) m.set(c.entry.company ?? '', (m.get(c.entry.company ?? '') ?? 0) + 1);
      return m;
    };
    // more than a page's share was found at a company
    expect(Math.max(...per(whole.found).values())).toBeGreaterThan(FOUND_PER_COMPANY);
    const page = await discoverView(user, NOW, { fill: false });
    expect(per(page.found).size).toBeGreaterThan(1);
    expect(Math.max(...per(page.found).values())).toBeLessThanOrEqual(FOUND_PER_COMPANY);
    // the ones kept back show once the page's people moved out, with no new search
    const shownIds = page.found.map((c) => c.entry.memberId);
    await rotateDiscover(user.id, { memberIds: shownIds, recIds: [] }, NOW);
    const next = await discoverView(user, NOW, { fill: false });
    expect(next.found.length).toBeGreaterThan(0);
    expect(next.found.some((c) => shownIds.includes(c.entry.memberId))).toBe(false);
    expect(Math.max(...per(next.found).values())).toBeLessThanOrEqual(FOUND_PER_COMPANY);
  });

  it('spreadByCompany keeps the best of each company, and fills a short page from the ones kept back', () => {
    const cards = ['a1', 'a2', 'a3', 'b1', 'a4', 'x'].map((id) => ({ id, co: id === 'x' ? '' : id[0]! }));
    const ids = (per: number, min?: number) =>
      spreadByCompany(cards, (c) => c.co, { per, min }).map((c) => c.id);
    expect(ids(2)).toEqual(['a1', 'a2', 'b1', 'x']);
    // a short page fills in rank order from who was kept back
    expect(ids(2, 5)).toEqual(['a1', 'a2', 'a3', 'b1', 'x']);
    expect(ids(Number.POSITIVE_INFINITY)).toEqual(['a1', 'a2', 'a3', 'b1', 'a4', 'x']);
  });

  it('a card names an introducer only when its button asks them: someone the student knows is written to', async () => {
    const mk = (id: string, first: string, extra: Record<string, unknown> = {}) => ({
      id,
      userId: user.id,
      displayName: `${first} Test`,
      firstName: first,
      lastName: 'Test',
      nameNormalized: `${first.toLowerCase()} test`,
      emails: [],
      relationshipType: 'unknown',
      strength: 0.05,
      interactionCount: 0,
      sources: [],
      isHuman: true,
      tags: [],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      currentTitle: 'Software Engineer',
      currentOrganizationRaw: 'Stripe',
      ...extra,
    });
    await db.people.bulkPut([
      mk('ana', 'Ana', { currentOrganizationRaw: 'Figma', strength: 0.7, tieScore: 70, tieBand: 'strong' }),
      // known from LinkedIn only: asking Ana is the way in
      mk('cold', 'Cleo'),
      // the student has written to him: a first message, whoever else could introduce them
      mk('known', 'Kai', { strength: 0.3, tieScore: 30, tieBand: 'light', interactionCount: 3 }),
    ] as never);
    const path = (to: string) => ({
      score: 0.6,
      band: 'strong' as const,
      hops: [
        { fromId: 'user', toId: 'ana', weight: 0.7, type: 'strength' as const, text: 'You know Ana well.' },
        { fromId: 'ana', toId: to, weight: 0.5, type: 'coworker' as const, text: 'Ana worked with them.' },
      ],
    });
    const base = {
      userId: user.id,
      score: 0.8,
      fitScore: 0.8,
      reachScore: 0.6,
      responsePrior: 0.5,
      reasons: [],
      status: 'new',
      batchDate: NOW.toISOString(),
    };
    await db.recommendations.bulkPut([
      { ...base, id: 'r-cold', personId: 'cold', bestPath: path('cold') },
      { ...base, id: 'r-known', personId: 'known', bestPath: path('known') },
    ] as never);
    const v = await discoverView(user, NOW);
    const cold = v.network.find((c) => c.person.id === 'cold');
    const known = v.network.find((c) => c.person.id === 'known');
    expect(cold?.action).toBe('intro');
    expect(cold?.introducer?.firstName).toBe('Ana');
    expect(cold?.why.some((w) => w.kind === 'warm_path' && /Ana/.test(w.text))).toBe(true);
    expect(known?.action).toBe('write');
    // no line that says someone could introduce them while the button says write
    expect(known?.why.some((w) => /introduce|way in/i.test(w.text))).toBe(false);
  });

  it('limitPerScreen: no fourth card from one company in a screen; nobody is dropped, saved ones never wait', () => {
    const cards = ['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'c1', 'x'].map((id) => ({
      id,
      co: id === 'x' ? '' : id[0]!,
    }));
    const order = (o: { window?: number; per?: number }, keep?: (c: { id: string }) => boolean) =>
      limitPerScreen(cards, (c) => c.co, keep, o).map((c) => c.id);
    // a fourth Anthropic card waits for a gap; the others keep their order
    expect(order({ window: 5, per: 3 })).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'a4', 'a5', 'c1', 'x']);
    // everyone is still there
    expect(order({ window: 5, per: 3 }).sort()).toEqual(cards.map((c) => c.id).sort());
    // when only one company is left it fills the rest
    expect(
      limitPerScreen(['a1', 'a2', 'a3', 'a4', 'a5'], () => 'a', undefined, { window: 4, per: 2 }),
    ).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    // a saved person is the student's own choice: never held back
    expect(order({ window: 5, per: 1 }, (c) => c.id === 'a2')).toEqual([
      'a1',
      'a2',
      'b1',
      'c1',
      'x',
      'a3',
      'a4',
      'b2',
      'a5',
    ]);
    // in every screen of the default size, no company has more than three
    const big = Array.from({ length: 60 }, (_, i) => ({ co: i % 3 === 0 ? 'a' : `o${i}` }));
    const shown = limitPerScreen(big, (c) => c.co);
    for (let i = 0; i + 8 <= shown.length; i++)
      expect(shown.slice(i, i + 8).filter((c) => c.co === 'a').length).toBeLessThanOrEqual(3);
  });

  it('leaves out everyone already in Orbit: by member id, by profile link, and by name and company', async () => {
    const a = await addPersonByHand(user.id, { name: 'Someone Known', company: 'Stripe' }, user.school);
    await db.people.update(a!.person.id, { linkedinMemberId: 'm0' });
    await addPersonByHand(
      user.id,
      { name: 'Other Name', linkedinUrl: 'https://www.linkedin.com/in/person-3' },
      user.school,
    );
    await addPersonByHand(user.id, { name: POOL[6]!.name, company: 'Stripe' }, user.school);
    for (let i = 0; i < 4; i++) await loadMoreDiscover(user, { now: NOW });
    const v = await discoverView(user, NOW);
    const shown = v.found.map((c) => c.entry.memberId);
    expect(shown.length).toBeGreaterThan(5);
    expect(shown).not.toContain('m0');
    expect(shown).not.toContain('m3');
    expect(shown).not.toContain('m6');
  });

  it('stops at the day’s search limit and says more tomorrow, keeping the cursors for the next day', async () => {
    searchAnswer = (b) =>
      calls.length > 2
        ? {
            body: {
              ok: false,
              reason: 'limit',
              message: 'You have run as many LinkedIn searches as Orbit allows today.',
            },
          }
        : fakeSearch(b);
    const first = await loadMoreDiscover(user, { now: NOW });
    expect(first).toMatchObject({ status: 'ok' });
    const second = await loadMoreDiscover(user, { now: NOW });
    expect(second).toMatchObject({ status: 'limit' });
    const n = calls.length;
    // no more searches today once the proxy said so
    expect(await loadMoreDiscover(user, { now: NOW })).toMatchObject({ status: 'limit' });
    expect(calls.length).toBe(n);
    expect((await discoverView(user, NOW)).limitToday).toBe(true);
    // tomorrow it starts again, from the saved cursors
    searchAnswer = fakeSearch;
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    calls = [];
    expect(await loadMoreDiscover(user, { now: tomorrow })).toMatchObject({ status: 'ok' });
    expect((await readFeedState(user.id, tomorrow)).searches).toBe(calls.length);
  });

  it('uses at most its share of the day’s searches, then waits for tomorrow', async () => {
    let last: LoadMoreOutcome | undefined;
    for (let i = 0; i < 10; i++) last = await loadMoreDiscover(user, { now: NOW });
    expect(calls.length).toBeLessThanOrEqual(DISCOVER_SEARCHES_PER_DAY);
    expect(['budget', 'exhausted']).toContain(last!.status);
    const v = await discoverView(user, NOW);
    expect(v.searchesLeft === 0 || v.exhausted).toBe(true);
  });

  it('keeps its pages in this browser, scores them with spread, and asks LinkedIn nothing to show them again', async () => {
    await loadMoreDiscover(user, { now: NOW });
    calls = [];
    const v = await discoverView(user, NOW);
    expect(calls).toHaveLength(0);
    expect(v.found.length).toBeGreaterThan(4);
    expect(v.connected).toBe(true);
    const fits = v.found.map((c) => Math.round(c.scored.fit * 100));
    expect(new Set(fits).size).toBeGreaterThan(2);
    // best first, and a Stripe software engineer (a target company, a target role) near the top
    expect(v.found[0]!.scored.score).toBeGreaterThanOrEqual(v.found[v.found.length - 1]!.scored.score);
    expect(v.found.slice(0, 4).some((c) => c.entry.company === 'Stripe')).toBe(true);
    for (const c of v.found) expect(c.reason.text.length).toBeGreaterThan(3);
  });

  it('Refresh brings a new set: the people on screen move out for two weeks, and come back when nobody new turns up', async () => {
    await loadMoreDiscover(user, { now: NOW });
    const before = await discoverView(user, NOW);
    expect(before.found.length).toBeGreaterThan(0);
    const shownIds = before.found.map((c) => c.entry.memberId);
    const moved = await rotateDiscover(user.id, { memberIds: shownIds, recIds: [] }, NOW);
    expect(moved.memberIds).toEqual(shownIds);
    // none of the people on screen before are in the new set
    await loadMoreDiscover(user, { now: NOW });
    const after = await discoverView(user, NOW);
    expect(after.found.some((c) => shownIds.includes(c.entry.memberId))).toBe(false);
    // two weeks on they may be suggested again
    const later = new Date(NOW.getTime() + 15 * 86_400_000);
    // (read without the per-company cap: with more people found since, they may be waiting their turn)
    const back = await discoverView(user, later, { perCompany: Number.POSITIVE_INFINITY });
    expect(back.found.some((c) => shownIds.includes(c.entry.memberId))).toBe(true);
    // put back as it was
    await unrotateDiscover(user.id, moved);
    const restored = await discoverView(user, NOW, { perCompany: Number.POSITIVE_INFINITY });
    expect(shownIds.every((id) => restored.found.some((c) => c.entry.memberId === id))).toBe(true);
  });

  it('Refresh moves out network suggestions too, and only the new ones (saved ones stay)', async () => {
    const base = {
      userId: user.id,
      score: 0.8,
      fitScore: 0.8,
      reachScore: 0.8,
      responsePrior: 0.5,
      reasons: [],
      batchDate: NOW.toISOString(),
    };
    await db.recommendations.bulkPut([
      { ...base, id: 'r1', personId: 'p1', status: 'new' },
      { ...base, id: 'r2', personId: 'p2', status: 'saved' },
    ] as never);
    const moved = await rotateDiscover(user.id, { memberIds: [], recIds: ['r1', 'r2'] }, NOW);
    expect(moved.recIds).toEqual(['r1']);
    expect(await db.recommendations.get('r1')).toMatchObject({
      status: 'expired',
      rotatedAt: NOW.toISOString(),
    });
    expect((await db.recommendations.get('r2'))?.status).toBe('saved');
    await unrotateDiscover(user.id, moved);
    const r1 = await db.recommendations.get('r1');
    expect(r1?.status).toBe('new');
    expect(r1?.rotatedAt).toBeUndefined();
  });

  it('a dismissal made while more people are loading stays dismissed', async () => {
    await loadMoreDiscover(user, { now: NOW });
    const first = (await discoverView(user, NOW)).found[0]!;
    // the next search hangs until the dismissal is saved
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const answer = searchAnswer;
    searchAnswer = (b) => answer(b);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const path = url.replace(BASE, '');
      if (path !== '/search') return new Response('{}', { status: 404 });
      await gate;
      const a = answer(JSON.parse((init.body as string) || '{}'));
      return new Response(JSON.stringify(a.body), {
        status: a.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const loading = loadMoreDiscover(user, { now: NOW });
    expect(await dismissFound(user.id, first.entry.memberId, 'wrong_role', NOW)).toBe(true);
    release();
    await loading;
    const v = await discoverView(user, NOW);
    expect(v.found.some((c) => c.entry.memberId === first.entry.memberId)).toBe(false);
  });

  it('adds a person only when the student acts, and a dismissal removes the card and teaches the next pages', async () => {
    await loadMoreDiscover(user, { now: NOW });
    const before = await discoverView(user, NOW);
    expect(await db.people.count()).toBe(0);
    const pick = before.found[0]!;
    const r = await actOnFound(user, pick.entry.memberId, 'save', NOW);
    expect(r).toMatchObject({ ok: true, created: true });
    const added = (await db.people.toArray())[0]!;
    expect(added).toMatchObject({ displayName: pick.entry.name, linkedinMemberId: pick.entry.memberId });
    // saved is added: they are in People with one card at To contact (saving and the pipeline are one thing)
    const cards = await db.chats.toArray();
    expect(cards.map((c) => [c.personId, c.stage])).toEqual([[added.id, 'identified']]);
    expect(r).toMatchObject({ chatId: cards[0]!.id, chatAdded: true });
    // listed in People: a save is the student's own add, which the list reads from 'manual' as well as the card
    expect(added.sources).toContain('manual');
    expect(isKnownContact(added, { hasChat: false })).toBe(true);
    const after = await discoverView(user, NOW);
    expect(after.found.some((c) => c.entry.memberId === pick.entry.memberId)).toBe(false);
    // Undo: out of People and To contact again, and back among the people Discover suggests
    if (r.ok) await undoFoundSave(user, pick.entry.memberId, r, NOW);
    expect(await db.people.count()).toBe(0);
    expect(await db.chats.count()).toBe(0);
    expect(await db.stageEvents.count()).toBe(0);
    expect(await db.edges.count()).toBe(0);
    expect((await discoverView(user, NOW)).found.some((c) => c.entry.memberId === pick.entry.memberId)).toBe(
      true,
    );
    // and saving them again works as the first time
    const again = await actOnFound(user, pick.entry.memberId, 'save', NOW);
    expect(again).toMatchObject({ ok: true, created: true, chatAdded: true });
    expect(await db.people.count()).toBe(1);
    expect(await db.chats.count()).toBe(1);
    // someone already in Orbit (a look-up from the Map, say) is listed by a save, and off the list again on Undo
    if (again.ok) await db.people.update(again.personId, { sources: ['linkedin_search'] });
    if (again.ok)
      await undoFoundSave(user, pick.entry.memberId, { ...again, created: false, marked: false }, NOW);
    const looked = await actOnFound(user, pick.entry.memberId, 'save', NOW);
    expect(looked).toMatchObject({ ok: true, created: false, marked: true, chatAdded: true });
    if (looked.ok) {
      expect((await db.people.get(looked.personId))!.sources).toEqual(['linkedin_search', 'manual']);
      await undoFoundSave(user, pick.entry.memberId, looked, NOW);
      expect((await db.people.get(looked.personId))!.sources).toEqual(['linkedin_search']);
      expect(await db.chats.count()).toBe(0);
    }
    // someone who already has a card further along keeps it: a save neither moves it nor adds a second, and Undo
    // leaves it where it is
    const kept = await actOnFound(user, pick.entry.memberId, 'save', NOW);
    if (!kept.ok) throw new Error('expected a save');
    await db.chats.update(kept.chatId!, { stage: 'outreach_sent' });
    await undoFoundSave(user, pick.entry.memberId, kept, NOW);
    expect((await db.chats.get(kept.chatId!))?.stage).toBe('outreach_sent');
    const twice = await actOnFound(user, pick.entry.memberId, 'save', NOW);
    expect(twice).toMatchObject({ ok: true, chatId: kept.chatId, chatAdded: false });
    if (twice.ok) await undoFoundSave(user, pick.entry.memberId, twice, NOW);
    expect((await db.chats.toArray()).map((c) => c.stage)).toEqual(['outreach_sent']);
    await db.chats.clear();

    const stripe = after.found.find((c) => c.entry.company === 'Stripe')!;
    const fitBefore = stripe.scored.fit;
    await dismissFound(user.id, stripe.entry.memberId, 'wrong_company', NOW);
    const v = await discoverView(user, NOW);
    expect(v.found.some((c) => c.entry.memberId === stripe.entry.memberId)).toBe(false);
    const otherStripe = v.found.find((c) => c.entry.company === 'Stripe');
    if (otherStripe) expect(otherStripe.scored.fit).toBeLessThan(fitBefore);
    // the next searches leave Stripe out
    calls = [];
    await loadMoreDiscover(user, { now: NOW });
    expect(calls.some((c) => c.company === 'Stripe')).toBe(false);
    // undo brings the card back
    await restoreFound(user.id, stripe.entry.memberId);
    expect(
      (await discoverView(user, NOW)).found.some((c) => c.entry.memberId === stripe.entry.memberId),
    ).toBe(true);
  });

  it('a warm-up from a new person opens their chat as a warm-up; writing opens a first message', async () => {
    await loadMoreDiscover(user, { now: NOW });
    const v = await discoverView(user, NOW);
    const [a, b] = v.found;
    const w = await actOnFound(user, a!.entry.memberId, 'warm_up', NOW);
    expect(w.ok && (await db.chats.get(w.chatId!))?.stage).toBe('warming');
    const d = await actOnFound(user, b!.entry.memberId, 'write', NOW);
    expect(d.ok && d.draftId).toBeTruthy();
    const draft = d.ok ? await db.outbound.get(d.draftId!) : undefined;
    expect(draft).toMatchObject({ kind: 'outreach', channel: 'linkedin' });
    // writing to someone new puts them in People at To contact, and the first draft is on that one card
    const written = d.ok ? await db.chats.where('personId').equals(d.personId).toArray() : [];
    expect(written.map((x) => x.stage)).toEqual(['identified']);
    expect(d.ok && d.chatId).toBe(written[0]!.id);
    expect(draft?.chatId).toBe(written[0]!.id);
    // an intro ask adds them the same way: People, at To contact
    const c = v.found[2]!;
    const i = await actOnFound(user, c.entry.memberId, 'intro', NOW);
    expect(
      i.ok ? (await db.chats.where('personId').equals(i.personId).toArray()).map((x) => x.stage) : [],
    ).toEqual(['identified']);
    // one card each: the warm-up's moved on to Warming up, the others wait at To contact
    expect((await db.chats.toArray()).map((x) => x.stage).sort()).toEqual([
      'identified',
      'identified',
      'warming',
    ]);
  });

  it('names a friend as the way in at a small company, never at a big one', async () => {
    const friend = await addPersonByHand(user.id, { name: 'Maya Chen', company: 'Stripe' }, user.school);
    await db.people.update(friend!.person.id, { strength: 0.62, tieScore: 62, tieBand: 'strong' });
    for (let i = 0; i < 3; i++) await loadMoreDiscover(user, { now: NOW });
    const all = () => discoverView(user, NOW, { perCompany: Number.POSITIVE_INFINITY });
    // Stripe has thousands of people: Maya being there too says nothing
    expect((await all()).found.filter((c) => c.entry.company === 'Stripe').length).toBeGreaterThan(2);
    expect((await all()).found.some((c) => c.action === 'intro' || c.colleague || c.crew)).toBe(false);
    // the same people at a small company: she is the way in for a couple of them, not for all
    const row = (await db.kv.toArray()).find((r) => /Stripe/.test(JSON.stringify(r.value)));
    const small = JSON.parse(JSON.stringify(row).replaceAll('Stripe', 'Tiny Robotics'));
    await db.kv.put(small);
    await db.people.update(friend!.person.id, { currentOrganizationRaw: 'Tiny Robotics' });
    await db.targetCompanies.toCollection().modify((t) => {
      if (t.nameRaw === 'Stripe') t.nameRaw = 'Tiny Robotics';
    });
    const v = await all();
    const intros = v.found.filter((c) => c.action === 'intro');
    expect(intros.length).toBe(2);
    const way = intros[0]!.why.find((w) => w.kind === 'colleague');
    // the same employer is all the data says, so the line does not say she could introduce them
    expect(way?.text).toBe('Maya Chen, whom you know well, also works at Tiny Robotics.');
    expect(way?.people).toEqual([{ id: friend!.person.id, name: 'Maya Chen' }]);
    expect(v.suggestions.filter((c) => c.kind === 'found' && c.colleague).length).toBeLessThanOrEqual(1);
    // someone the student barely knows is never offered as the way in
    await db.people.update(friend!.person.id, { strength: 0.12, tieScore: 12, tieBand: 'faint' });
    expect((await all()).found.some((c) => c.action === 'intro')).toBe(false);
  });

  it('says LinkedIn is not connected when it is not, without searching', async () => {
    await db.integrations.clear();
    expect(await loadMoreDiscover(user, { now: NOW })).toEqual({ status: 'not_connected' });
    expect(calls).toHaveLength(0);
    expect((await discoverView(user, NOW)).connected).toBe(false);
  });
});

describe('the sample student’s mock search', () => {
  it('pages with a cursor through a large pool, and filters like LinkedIn', () => {
    const first = mockLinkedInSearchPage({ title: 'Software Engineer' });
    expect(first.people).toHaveLength(10);
    expect(first.cursor).toBe('mock:10');
    const second = mockLinkedInSearchPage({ title: 'Software Engineer' }, first.cursor);
    const ids = [...first.people, ...second.people].map((p) => p.memberId);
    expect(new Set(ids).size).toBe(ids.length);
    const stripe = mockLinkedInSearchPage({ company: 'Stripe', school: 'Cornell University' });
    expect(stripe.total).toBeGreaterThan(0);
    for (const p of stripe.people) expect(p.headline).toMatch(/Stripe/);
    expect(first.people.every((p) => p.memberId.startsWith('demo-search-') && p.pictureUrl)).toBe(true);
  });
});
