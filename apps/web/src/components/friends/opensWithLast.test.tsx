/**
 * The parts of the Friends tab that ask the server open with what they showed last time. Each is opened, closed and
 * opened again with the server's answers held back: the second opening shows its rows before the server has said a
 * word, the server is still asked, and its answer takes the place of what was kept. What belongs to someone else (a
 * friend's people, a group's members, forum and bounties) is kept for the visit only, never in the browser's
 * database, and one person's or one group's answer never stands in for another's. The student's own people as a
 * friend sees them are kept across visits.
 */
import type { Friend, SchoolGroup, User } from '@orbit/core';
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { listGroups } from '../../engine/friends';
import { flushQueue } from '../../engine/serverSync';
import { resetLastAnswersForTests } from '../../lib/lastAnswer';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeBounty } from '../../test/fakeBounties';
import { member } from '../../test/fakeCommunity';
import { ANA_USER_ID, type FakeOrbitApi, withFriend, withSchoolGroup } from '../../test/fakeOrbitApi';
import { holdAnswers } from '../../test/held';
import { ToastProvider } from '../../ui';
import { AskIntroBox } from './AskIntroBox';
import { FriendNetwork } from './FriendNetwork';
import { useFriendRoutes } from './FriendWays';
import { BountiesTab } from './GroupCommunity';
import { ForumTab } from './GroupForum';
import { type Picked, pickFriend } from './NetworkPicker';
import { GroupMembersPanel } from './Schools';
import { FriendSharePreview } from './SharePreview';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let api: FakeOrbitApi;
let user: User;

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  withFriend(api, { id: user.id, firstName: 'Maya' }, [
    { id: 'p_maya_chen', displayName: 'Maya Chen', currentOrganizationRaw: 'Stripe' },
    { id: 'p_lena_novak', displayName: 'Lena Novak', currentOrganizationRaw: 'Ramp' },
  ]);
  withSchoolGroup(api, 'berkeley', {
    members: [
      { name: 'Dev Shah', gradYear: 2027, shares: 4 },
      { name: 'Priya Raman', gradYear: 2026, shares: 2 },
    ],
    proof: 'email',
    joined: true,
  });
  withSchoolGroup(api, 'stanford', {
    members: [{ name: 'Sol Reyes', shares: 1 }],
    proof: 'email',
    joined: true,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  await flushQueue().catch(() => undefined);
  await leaveFakeApi();
});

const all = (id: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const q = (id: string) => all(id)[0] ?? null;
/** Who friends can reach at a company, as the Map and the company page read it. */
function FriendsAt({ company }: { company: string }) {
  const routes = useFriendRoutes(user, { company });
  return (routes ?? []).map((r) => (
    <p key={r.pathId} data-testid="reach-friend-route">
      {r.friend.first} {r.phrase}
    </p>
  ));
}
const text = (id: string) => all(id).map((e) => e.textContent ?? '');
const settle = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
async function until(ok: () => boolean, tries = 80) {
  for (let i = 0; i < tries && !ok(); i++) await settle(15);
  expect(ok()).toBe(true);
}
const tap = (el: HTMLElement) => act(async () => el.click());

const open = (ui: ReactNode) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>{ui}</ToastProvider>
      </MemoryRouter>,
    ),
  );
const close = () => act(async () => root.render(null));
/** The first opening has nothing kept: it shows its loading rows until the server answers. */
async function firstOpening(ui: ReactNode, loading: string) {
  const held = holdAnswers(api);
  await open(ui);
  expect(q(loading)).not.toBeNull();
  held.release();
}
/** Every row of this browser's database that keeps a last answer. */
const keptOnDisk = async () => (await db.kv.toArray()).map((r) => r.key).filter((k) => k.startsWith('last:'));

const group = async (slug: string): Promise<SchoolGroup> => {
  const r = await listGroups(user);
  if (!r.ok) throw new Error(r.message);
  return r.value.find((g) => g.slug === slug)!;
};
const ana = () =>
  ({
    friendshipId: 'fr_ana',
    userId: ANA_USER_ID,
    name: 'Ana Okafor',
    shares: api.state.friends[0]!.people.length,
  }) as Friend;

const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
function seedForum() {
  const dev = member('u_dev', 'Dev Shah', 1062);
  const thread = (
    id: string,
    slug: 'berkeley' | 'stanford',
    company: string,
    body: string,
    hours: number,
  ) => ({
    id,
    slug,
    track: 'banking',
    company,
    title: `${company} recruiting`,
    startedBy: 'Dev Shah',
    createdAt: ago(hours),
    list: [{ id: `po_${id}`, author: dev, body, createdAt: ago(hours), voters: new Set<string>(['u_x']) }],
  });
  api.state.community.threads.push(
    thread('th_gs', 'berkeley', 'Goldman Sachs', 'Superday is two rounds of three.', 72),
    thread('th_ms', 'berkeley', 'Morgan Stanley', 'First round is a HireVue.', 2),
    thread('th_st', 'stanford', 'Jane Street', 'Expect mental math.', 5),
  );
}
const bounty = (id: string, slug: 'berkeley' | 'stanford', ask: string): FakeBounty => ({
  slug,
  id,
  ask,
  company: 'Figma',
  reward: 40,
  status: 'open',
  author: member('u_priya', 'Priya Raman', 1030),
  createdAt: ago(24),
  expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString(),
  urgency: 3,
  extended: 0,
  hidden: false,
  reporters: new Set(),
  claims: [],
});

/** what the bounties tab is given to reach the rest of the page */
const people = { onAsk: async () => true, onAdd: async () => true, onOpenAsks: () => undefined };

describe('the second opening shows what the first one did, before the server answers', () => {
  it('the forum of a group, for each sort, and never one group’s threads in another', async () => {
    seedForum();
    const berkeley = await group('berkeley');
    const stanford = await group('stanford');
    await firstOpening(<ForumTab user={user} group={berkeley} />, 'forum-loading');
    await until(() => all('forum-thread').length === 2);
    const hot = text('forum-thread-company');
    await close();

    const held = holdAnswers(api);
    await open(<ForumTab user={user} group={berkeley} />);
    expect(q('forum-loading')).toBeNull();
    expect(text('forum-thread-company')).toEqual(hot);
    expect(held.asked()).toContain('/friends/groups/forum');
    // a sort not opened before keeps the rows on screen while its own are fetched, as it always did
    await tap(q('forum-sort-new')!);
    expect(q('forum-loading')).toBeNull();
    expect(all('forum-thread')).toHaveLength(2);
    await close();
    // another group has nothing kept: it never opens with these threads
    await open(<ForumTab user={user} group={stanford} />);
    expect(all('forum-thread')).toHaveLength(0);
    expect(q('forum-loading')).not.toBeNull();
    // what the server says takes the place of what was kept
    api.state.community.threads.find((t) => t.id === 'th_ms')!.company = 'Evercore';
    held.release();
    await until(() => text('forum-thread-company').join() === 'Jane Street');
    await close();
    await open(<ForumTab user={user} group={berkeley} />);
    await until(() => text('forum-thread-company').includes('Evercore'));
    expect(text('forum-thread-company')).not.toContain('Morgan Stanley');
  });

  it('the forum and the bounties are kept for this visit only: nothing of them is in the database', async () => {
    seedForum();
    api.state.community.bounties.push(bounty('bo_1', 'berkeley', 'An intro to a PM at Figma'));
    const berkeley = await group('berkeley');
    await open(<ForumTab user={user} group={berkeley} />);
    await until(() => all('forum-thread').length === 2);
    await open(<BountiesTab user={user} group={berkeley} people={people} />);
    await until(() => all('bounty').length === 1);
    await close();
    await settle(30);
    expect(await keptOnDisk()).toEqual([]);
    // a reload has nothing kept: the forum shows its loading rows until the server answers
    resetLastAnswersForTests();
    await firstOpening(<ForumTab user={user} group={berkeley} />, 'forum-loading');
    await until(() => all('forum-thread').length === 2);
  });

  it('a thread, kept for this visit only', async () => {
    seedForum();
    const berkeley = await group('berkeley');
    await open(<ForumTab user={user} group={berkeley} />);
    await until(() => all('forum-thread').length === 2);
    const row = () => all('forum-thread').find((t) => t.textContent?.includes('Goldman Sachs'))!;
    await tap(row());
    await until(() => all('forum-post-item').length === 1);
    await tap(q('forum-back')!);
    await until(() => all('forum-thread').length === 2);

    const held = holdAnswers(api);
    await tap(row());
    expect(all('forum-post-item')).toHaveLength(1);
    expect(q('forum-thread-view')!.textContent).toContain('Superday is two rounds of three.');
    expect(held.asked()).toContain('/friends/groups/forum/posts');
    held.release();
    await settle(30);
    expect((await keptOnDisk()).filter((k) => k.includes('thread'))).toEqual([]);
  });

  it('the bounties of a group, and never one group’s bounties in another', async () => {
    api.state.community.bounties.push(bounty('bo_1', 'berkeley', 'An intro to a PM at Figma'));
    const berkeley = await group('berkeley');
    const stanford = await group('stanford');
    await open(<BountiesTab user={user} group={berkeley} people={people} />);
    await until(() => text('bounty-text').join() === 'An intro to a PM at Figma');
    await close();

    const held = holdAnswers(api);
    await open(<BountiesTab user={user} group={berkeley} people={people} />);
    expect(text('bounty-text')).toEqual(['An intro to a PM at Figma']);
    expect(held.asked()).toContain('/friends/groups/bounties');
    await close();
    await open(<BountiesTab user={user} group={stanford} people={people} />);
    expect(all('bounty')).toHaveLength(0);
    await close();
    api.state.community.bounties[0]!.ask = 'An intro to a designer at Figma';
    held.release();
    await open(<BountiesTab user={user} group={berkeley} people={people} />);
    await until(() => text('bounty-text').join() === 'An intro to a designer at Figma');
  });

  it('the members of a group, kept for this visit only and dropped when they cannot be read', async () => {
    const berkeley = await group('berkeley');
    const stanford = await group('stanford');
    const panel = (g: SchoolGroup) => (
      <GroupMembersPanel
        user={user}
        group={g}
        onClose={() => undefined}
        onAsk={async () => true}
        onAdd={async () => true}
        onLeave={() => undefined}
        onCopied={() => undefined}
        onOpenAsks={() => undefined}
      />
    );
    const names = () => all('group-member').map((m) => m.textContent ?? '');
    await firstOpening(panel(berkeley), 'group-members-loading');
    await until(() => names().some((n) => n.includes('Dev Shah')));
    await close();

    const held = holdAnswers(api);
    await open(panel(berkeley));
    expect(q('group-members-loading')).toBeNull();
    expect(names().some((n) => n.includes('Dev Shah'))).toBe(true);
    expect(held.asked()).toContain('/friends/groups/members');
    // the same panel moved to another group shows that group's loading rows, never these members
    await open(panel(stanford));
    expect(names().some((n) => n.includes('Dev Shah'))).toBe(false);
    expect(q('group-members-loading')).not.toBeNull();
    held.release();
    await until(() => names().some((n) => n.includes('Sol Reyes')));
    await close();
    expect((await keptOnDisk()).filter((k) => k.includes('group:members'))).toEqual([]);

    // the student is no longer in the group: the server refuses, the line says so, and nothing is shown from memory
    api.state.groups.find((g) => g.slug === 'berkeley')!.joined = false;
    await open(panel(berkeley));
    await until(() => !!q('group-members-failed'));
    expect(names()).toEqual([]);
    await close();
    const again = holdAnswers(api);
    await open(panel(berkeley));
    expect(names()).toEqual([]);
    expect(q('group-members-loading')).not.toBeNull();
    again.release();
  });

  it('what a friend sees, asked for once as the panel opens', async () => {
    const person = (id: string, name: string, company: string) => ({
      id,
      userId: user.id,
      displayName: name,
      firstName: name.split(' ')[0],
      lastName: name.split(' ')[1],
      nameNormalized: name.toLowerCase(),
      currentOrganizationRaw: company,
      emails: [],
      relationshipType: 'unknown',
      strength: 0.5,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });
    await db.people.bulkPut([
      person('p_maya_chen', 'Maya Chen', 'Stripe'),
      person('p_lena_novak', 'Lena Novak', 'Ramp'),
    ] as never[]);
    const rows = () => text('share-preview-row');
    const before = api.calls.length;
    await firstOpening(<FriendSharePreview user={user} friend={ana()} />, 'share-preview-loading');
    await until(() => rows().length === 2);
    await settle(30);
    // one question, not two: the panel used to ask for the same list twice as it opened
    expect(api.calls.slice(before).filter((c) => c.route === '/friends/preview')).toHaveLength(1);
    await close();

    const held = holdAnswers(api);
    await open(<FriendSharePreview user={user} friend={ana()} />);
    expect(q('share-preview-loading')).toBeNull();
    expect(rows()).toHaveLength(2);
    expect(held.asked().filter((r) => r === '/friends/preview')).toHaveLength(1);
    // another friend's panel never opens with this one's list
    await open(<FriendSharePreview user={user} friend={{ ...ana(), friendshipId: 'fr_other' }} />);
    expect(rows()).toHaveLength(0);
    held.release();
    await close();
    // the student's own people: kept across visits, so the panel has them after a reload too
    await settle(30);
    expect(await keptOnDisk()).toContain(`last:friends:sees:${user.id}:fr_ana`);
    resetLastAnswersForTests();
    const reload = holdAnswers(api);
    await open(<FriendSharePreview user={user} friend={ana()} />);
    await until(() => rows().length === 2);
    expect(reload.asked()).toContain('/friends/preview');
    reload.release();
  });

  it('who a friend knows best, in the ask box: kept for this visit only', async () => {
    const box = (
      <AskIntroBox user={user} friend={ana()} onSend={async () => true} onClose={() => undefined} />
    );
    await firstOpening(box, 'friend-ask-loading');
    await until(() => all('friend-ask-match').length > 0);
    const first = text('friend-ask-match');
    await close();

    const held = holdAnswers(api);
    await open(box);
    expect(q('friend-ask-loading')).toBeNull();
    expect(text('friend-ask-match')).toEqual(first);
    expect(held.asked()).toContain('/friends/shares');
    await close();
    held.release();
    expect((await keptOnDisk()).filter((k) => k.includes('closest'))).toEqual([]);

    // the friend stops sharing: the server refuses, and the people are not shown from memory the next time
    api.state.friends.length = 0;
    await open(box);
    await until(() => !!q('friend-ask-failed'));
    await close();
    const again = holdAnswers(api);
    await open(box);
    expect(all('friend-ask-match')).toHaveLength(0);
    expect(q('friend-ask-loading')).not.toBeNull();
    again.release();
  });

  it('a friend’s network: the whole list only, kept for this visit only', async () => {
    function Panel() {
      const [picked, setPicked] = useState<Picked[]>([pickFriend(ana())]);
      return (
        <FriendNetwork
          user={user}
          picked={picked}
          friends={[ana()]}
          onPick={setPicked}
          onAsk={async () => true}
        />
      );
    }
    const names = () => text('friend-network-name');
    await firstOpening(<Panel />, 'friend-network-loading');
    await until(() => names().length === 50);
    const whole = names();
    await close();

    const held = holdAnswers(api);
    await open(<Panel />);
    expect(q('friend-network-loading')).toBeNull();
    expect(names()).toEqual(whole);
    expect(held.asked()).toContain('/friends/network');
    // the next page is never asked for from what was kept
    const asked = held.asked().length;
    await tap(q('friend-network-more')!);
    expect(held.asked()).toHaveLength(asked);
    held.release();
    await settle(30);
    await close();
    expect((await keptOnDisk()).filter((k) => k.includes('network'))).toEqual([]);
  });

  it('the routes through friends to a company, kept for this visit only', async () => {
    const through = <FriendsAt company="Stripe" />;
    await open(through);
    await until(() => all('reach-friend-route').length > 0);
    const routes = text('reach-friend-route');
    await close();

    const held = holdAnswers(api);
    await open(through);
    expect(text('reach-friend-route')).toEqual(routes);
    expect(held.asked()).toContain('/friends/routes');
    // another company has nothing kept
    await open(<FriendsAt company="Ramp" />);
    expect(all('reach-friend-route')).toHaveLength(0);
    held.release();
    await settle(30);
    expect((await keptOnDisk()).filter((k) => k.includes('routes'))).toEqual([]);
  });
});
