import type { Edge, Person, Touchpoint, TouchpointKind, User } from '@orbit/core';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { WarmPoolToggle } from '../components/map/WarmPoolToggle';
import { connectorPoolCurrent, recomputeAllStrengths, recomputePersonStrength } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { mapWarmPool, setMapWarmPool } from '../state/warmPool';
import { createLocalUser } from './account';
import { rateCloseness } from './closeness';
import { warmPathStrength } from './companyFinds';
import {
  bestPathStrength,
  buildReachGraph,
  connectorsIn,
  reachCompany,
  reachPerson,
  resetReachGraphForTests,
} from './graph';
import { forgetIntros, formerAt } from './rolesWayIn';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date('2026-12-01T15:00:00Z');
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let user: User;
beforeEach(async () => {
  await wipeDatabase();
  resetReachGraphForTests();
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', lastName: 'Rivera' });
});

const person = (id: string, extra: Partial<Person> = {}): Person => ({
  id,
  userId: user.id,
  displayName: `${id} Lee`,
  firstName: id,
  lastName: 'Lee',
  nameNormalized: `${id.toLowerCase()} lee`,
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['linkedin_csv'],
  isHuman: true,
  tags: [],
  createdAt: ago(400),
  updatedAt: ago(1),
  ...extra,
});

let tpn = 0;
const touch = (personId: string, kind: TouchpointKind, daysAgo: number): Touchpoint => ({
  id: `tp${++tpn}`,
  userId: user.id,
  personId,
  kind,
  occurredAt: ago(daysAgo),
  refTable: kind.startsWith('linkedin_comment') ? 'linkedin_posts' : 'linkedin_dm',
  refId: `${kind}:${tpn}`,
  weight: 0.5,
});

const edge = (a: string, b: string, weight: number): Edge => ({
  id: `${user.id}:${a}|${b}`,
  userId: user.id,
  personAId: a < b ? a : b,
  personBId: a < b ? b : a,
  type: 'co_tenure',
  weight,
  confidence: 0.9,
  kinds: ['co_tenure'],
  evidence: { text: 'worked together' },
});

describe('the pool is stored when the browser scores ties (local mode)', () => {
  it('a LinkedIn DM conversation, comments on posts and a coworker are in; a connection only is not', async () => {
    await db.people.bulkAdd([
      person('Mia', { linkedinConnectedOn: '2025-01-10' }),
      person('Cam', { linkedinConnectedOn: '2025-02-10' }),
      person('Kai', { linkedinConnectedOn: '2025-03-10', currentOrganizationRaw: 'Brex' }),
      person('Leo', { linkedinConnectedOn: '2024-05-01', currentOrganizationRaw: 'Stripe' }),
    ]);
    await db.touchpoints.bulkAdd([
      touch('Mia', 'linkedin_out', 30),
      touch('Mia', 'linkedin_in', 29),
      touch('Mia', 'linkedin_out', 27),
      touch('Cam', 'linkedin_comment_in', 60),
      touch('Cam', 'linkedin_comment_in', 30),
      touch('Cam', 'linkedin_reaction_in', 10),
      // Leo only ever wrote once
      touch('Leo', 'linkedin_in', 12),
    ]);
    // the student interned at Brex this summer (their resume), while Kai was there
    await db.resumes.put({
      id: 'r1',
      userId: user.id,
      filename: 'resume.pdf',
      text: '',
      isCurrent: true,
      createdAt: ago(100),
    });
    await db.resumeFacets.put({
      id: 'f1',
      resumeId: 'r1',
      kind: 'experience',
      organizationName: 'Brex',
      startDate: '2026-06-01',
      endDate: '2026-08-15',
      text: 'Payments intern',
      keywords: [],
      confirmed: true,
    });
    expect(await connectorPoolCurrent(user.id)).toBe(false);
    await recomputeAllStrengths(user.id, NOW);
    const got = Object.fromEntries(
      (await db.people.where('userId').equals(user.id).toArray()).map((p) => [p.id, p.connectorReason]),
    );
    expect(got).toEqual({ Mia: 'dm', Cam: 'engagement', Kai: 'coworker', Leo: undefined });
    expect((await db.people.get('Mia'))!.connectorStrength).toBeGreaterThan(0.7);
    // the whole pool was built under the current rule: the daily maintenance does not build it again
    expect(await connectorPoolCurrent(user.id)).toBe(true);
  });

  it('a new message, or a rating of 5, updates the stored entry at once', async () => {
    await db.people.bulkAdd([person('Mia', { linkedinConnectedOn: '2025-01-10' }), person('Leo')]);
    await db.touchpoints.bulkAdd([touch('Mia', 'linkedin_out', 30), touch('Mia', 'linkedin_in', 29)]);
    await recomputeAllStrengths(user.id, NOW);
    expect((await db.people.get('Mia'))!.connectorReason).toBeUndefined();
    // she writes again: the reader records the touch and rescores her, which stores the entry
    await db.touchpoints.add(touch('Mia', 'linkedin_in', 2));
    await recomputePersonStrength('Mia', NOW);
    expect((await db.people.get('Mia'))!.connectorReason).toBe('dm');
    // the student says they are very close to Leo
    const r = await rateCloseness(user, 'Leo', 5, NOW);
    expect(r.ok).toBe(true);
    expect((await db.people.get('Leo'))!.connectorReason).toBe('marked_close');
  });
});

/**
 * Tara works at Stripe. Leo (a LinkedIn connection with a strong-looking tie) worked with her for years; Mia, whom the
 * student messages, knows her a little. Every warm-path consumer goes through Mia, and only the Map's "All
 * connections" goes through Leo. The pool is set on the rows as scoring stores it: these tests read it, nothing here
 * works it out.
 */
async function stripeNetwork() {
  await db.people.bulkAdd([
    person('Tara', { currentOrganizationRaw: 'Stripe', currentTitle: 'Engineering Manager' }),
    person('Leo', { strength: 0.62, linkedinConnectedOn: '2023-01-01', currentOrganizationRaw: 'Figma' }),
    person('Mia', { strength: 0.45, connectorReason: 'dm', connectorStrength: 0.8, connectorAt: ago(3) }),
  ]);
  await db.edges.bulkAdd([edge('Leo', 'Tara', 0.85), edge('Mia', 'Tara', 0.55)]);
}

describe('warm paths read the stored pool', () => {
  it('routes, the chat’s find_routes and the Map: only through close ties, unless all connections are asked for', async () => {
    await stripeNetwork();
    const close = await reachPerson(user.id, 'Tara', 3, { external: false });
    expect(close.filter((p) => p.hops.length > 1).map((p) => p.hops[0]!.toId)).toEqual(['Mia']);
    const all = await reachPerson(user.id, 'Tara', 3, { external: false, pool: 'all' });
    expect(all.filter((p) => p.hops.length > 1).map((p) => p.hops[0]!.toId)).toEqual(['Leo', 'Mia']);
    const { g } = await buildReachGraph(user.id, NOW);
    expect([...connectorsIn(g)]).toEqual(['Mia']);
    // Discover's path strength (recommendPeople reads bestPathStrength) is the close-ties one
    expect(bestPathStrength(g, 'Tara')).toBeLessThan(bestPathStrength(g, 'Tara', 'all'));
    expect(bestPathStrength(g, 'Tara')).toBeGreaterThan(0);
  });

  it('someone the student knows (a Warm tie or closer) is written to first; someone they know a little comes after the warm route', async () => {
    await stripeNetwork();
    await db.people.update('Tara', { strength: 0.81, tieScore: 81, tieBand: 'close' });
    resetReachGraphForTests();
    const close = await reachPerson(user.id, 'Tara', 3, { external: false });
    expect(close[0]!.hops.map((h) => h.toId)).toEqual(['Tara']);
    expect(close.some((p) => p.hops.length > 1)).toBe(true);
    // a Warm tie (44 with six interactions, the audit's Amara) is written to first too, not put behind an intro
    await db.people.update('Tara', { strength: 0.45, tieScore: 45, tieBand: 'warm' });
    resetReachGraphForTests();
    const warm = await reachPerson(user.id, 'Tara', 3, { external: false });
    expect(warm[0]!.hops.map((h) => h.toId)).toEqual(['Tara']);
    expect(warm.slice(1).every((p) => p.hops.length > 1 && !!p.other)).toBe(true);
    // a Faint tie (under 40) is a little: the warm route through Mia comes first, the note to Tara after it
    await db.people.update('Tara', { strength: 0.12, tieScore: 12, tieBand: 'faint' });
    resetReachGraphForTests();
    const faint = await reachPerson(user.id, 'Tara', 3, { external: false });
    expect(faint[0]!.hops.length).toBeGreaterThan(1);
    expect(faint.at(-1)!.hops.map((h) => h.toId)).toEqual(['Tara']);
    // the number a tie shows is the tie, never the chance they answer, and no higher number comes after a lower one
    expect(Math.round(faint.at(-1)!.score * 100)).toBe(12);
    const scores = faint.map((p) => p.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    // a Light tie that beats the route through Mia is written to before it, by the number it shows
    await db.people.update('Tara', { strength: 0.3, tieScore: 30, tieBand: 'light' });
    resetReachGraphForTests();
    const light = await reachPerson(user.id, 'Tara', 3, { external: false });
    const lightScores = light.map((p) => p.score);
    expect(lightScores).toEqual([...lightScores].sort((a, b) => b - a));
    expect(light.find((p) => p.hops.length === 1)!.score).toBeCloseTo(0.3, 6);
  });

  it('a company’s people, its ways in and Roles’ intros: through close ties only', async () => {
    await stripeNetwork();
    const close = await reachCompany(user.id, 'Stripe', NOW);
    const tara = close.people.find((c) => c.person.id === 'Tara')!;
    expect(tara.route).toMatchObject({ kind: 'warm', via: { id: 'Mia' } });
    expect(close.twoHop.map((t) => t.path.hops[0]!.toId)).toEqual(['Mia']);
    const all = await reachCompany(user.id, 'Stripe', NOW, { pool: 'all' });
    expect(all.people.find((c) => c.person.id === 'Tara')!.route.via?.id).toBe('Leo');
    expect(all.people.find((c) => c.person.id === 'Tara')!.route.score).toBeGreaterThan(tara.route.score);
  });

  it('with no close tie who knows anyone there, the company has no warm path (warmPathStrength)', async () => {
    await stripeNetwork();
    await db.people.update('Mia', { connectorReason: undefined, connectorStrength: undefined });
    const close = await reachCompany(user.id, 'Stripe', NOW);
    expect(warmPathStrength(close)).toBe('none');
    expect(close.people.find((c) => c.person.id === 'Tara')!.route.kind).toBe('cold');
    const all = await reachCompany(user.id, 'Stripe', NOW, { pool: 'all' });
    expect(warmPathStrength(all)).toBe('strong');
  });

  it('reads what is stored, never works it out: evidence with no stored entry does not count, an entry does', async () => {
    await stripeNetwork();
    // Leo messages the student both ways, but no score ran since: he is not in the stored pool yet
    await db.touchpoints.bulkAdd([
      touch('Leo', 'linkedin_out', 5),
      touch('Leo', 'linkedin_in', 4),
      touch('Leo', 'linkedin_out', 3),
    ]);
    const before = await reachPerson(user.id, 'Tara', 3, { external: false });
    expect(before.filter((p) => p.hops.length > 1).map((p) => p.hops[0]!.toId)).toEqual(['Mia']);
    // the score runs (as it does after the LinkedIn reader), and stores him
    await recomputePersonStrength('Leo', NOW);
    expect((await db.people.get('Leo'))!.connectorReason).toBe('dm');
    const after = await reachPerson(user.id, 'Tara', 3, { external: false });
    expect(after.filter((p) => p.hops.length > 1)[0]!.hops[0]!.toId).toBe('Leo');
  });

  it('Roles asks a former employee only when they are a close tie', async () => {
    await db.people.bulkAdd([
      person('Tara', { currentOrganizationRaw: 'Bask Health' }),
      person('Ola', { strength: 0.5, interactionCount: 4, tieScore: 50, currentOrganizationRaw: 'Figma' }),
    ]);
    await db.affiliations.add({
      id: 'a1',
      userId: user.id,
      personId: 'Ola',
      kind: 'employment',
      nameRaw: 'Bask Health',
      startDate: '2022-01-01',
      endDate: '2025-06-01',
      isCurrent: false,
      source: 'linkedin_csv',
    });
    expect(await formerAt(user.id, 'Bask Health')).toBeUndefined();
    // they email each other: scoring stored her in the pool, so she is the one asked
    await db.people.update('Ola', { connectorReason: 'email', connectorStrength: 0.7 });
    forgetIntros();
    expect(await formerAt(user.id, 'Bask Health')).toEqual({ id: 'Ola', name: 'Ola Lee', former: true });
  });
});

describe('the Map’s toggle', () => {
  it('remembers the choice per student, close ties by default', () => {
    expect(mapWarmPool('u1')).toBe('close');
    setMapWarmPool('u1', 'all');
    expect(mapWarmPool('u1')).toBe('all');
    expect(mapWarmPool('u2')).toBe('close');
    setMapWarmPool('u1', 'close');
    expect(mapWarmPool('u1')).toBe('close');
  });

  it('two flat choices, the open one pressed, switching on a click', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const seen: string[] = [];
    act(() => root.render(createElement(WarmPoolToggle, { pool: 'close', onChange: (p) => seen.push(p) })));
    const close = host.querySelector('[data-testid="map-pool-close"]')!;
    const all = host.querySelector('[data-testid="map-pool-all"]')!;
    expect(close.textContent).toBe('Close ties');
    expect(all.textContent).toBe('All connections');
    expect(close.getAttribute('aria-checked')).toBe('true');
    act(() => (all as HTMLButtonElement).click());
    act(() => (close as HTMLButtonElement).click());
    expect(seen).toEqual(['all']);
    act(() => root.unmount());
    host.remove();
  });
});
