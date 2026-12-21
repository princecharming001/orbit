import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { addPerson, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * The community inside a school group: forums by recruiting track with a thread per company, intro bounties paid in
 * ELO (reputation, never money), and the standing both feed. Only members read or write any of it.
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type Err = { error: { code: string; message: string } };
type Standing = { elo: number; level: string; reach: number; helped: number };
type Post = {
  id: string;
  body: string;
  helpful: number;
  mine: boolean;
  voted: boolean;
  author: { name: string };
};
type Thread = { id: string; track: string; company: string; posts: number };
type Bounty = {
  id: string;
  status: string;
  reward: number;
  mine: boolean;
  offerCount: number;
  offered: boolean;
  offers: { member: { userId: string }; note: string }[];
  helper?: { userId: string };
};

let n = 0;
async function student(firstName: string, domain = 'stanford.edu') {
  const u = await signedInUser(t, { firstName });
  await t.db
    .sql`update orbit.users set email = ${`${firstName.toLowerCase()}${++n}@${domain}`} where id = ${u.userId}::uuid`;
  return u;
}

async function joined(
  call: ReturnType<typeof api>,
  firstName: string,
  slug = 'stanford',
  domain = 'stanford.edu',
) {
  const u = await student(firstName, domain);
  const r = await call('/friends/groups/join', u.token, { slug });
  expect(r.status).toBe(200);
  return u;
}

const elo = async (userId: string) => {
  const [r] = await t.db.sql<{ n: number }>`
    select 1000 + coalesce(sum(delta), 0)::int as n from orbit.reputation_events where user_id = ${userId}::uuid`;
  return r!.n;
};

describe('group forums', () => {
  it('lists the seven tracks, one thread per company, and everyone adds to it', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Maya');
    const ana = await joined(call, 'Ana');
    const empty = await call<{ tracks: { track: string; threads: number }[]; threads: Thread[] }>(
      '/friends/groups/forum',
      maya.token,
      { slug: 'stanford' },
    );
    expect(empty.body.tracks.map((x) => x.track)).toEqual([
      'banking',
      'consulting',
      'pm',
      'software',
      'vc',
      'startups',
      'research',
    ]);
    expect(empty.body.threads).toEqual([]);
    const a = await call<{ thread: Thread; post: Post }>('/friends/groups/forum/thread', maya.token, {
      slug: 'stanford',
      track: 'banking',
      company: 'Goldman Sachs',
      body: 'Superday was two rounds of three back to back.',
    });
    expect(a.status).toBe(200);
    expect(a.body.thread).toMatchObject({ track: 'banking', company: 'Goldman Sachs', posts: 1 });
    // the same company, spelled another way, is the same thread
    const b = await call<{ thread: Thread }>('/friends/groups/forum/thread', ana.token, {
      slug: 'stanford',
      track: 'banking',
      company: 'goldman sachs',
      body: 'They asked about the deal I would pitch.',
    });
    expect(b.body.thread.id).toBe(a.body.thread.id);
    expect(b.body.thread.posts).toBe(2);
    // a different track is its own thread
    const c = await call<{ thread: Thread }>('/friends/groups/forum/thread', ana.token, {
      slug: 'stanford',
      track: 'software',
      company: 'Goldman Sachs',
      body: 'Engineering there is a different loop.',
    });
    expect(c.body.thread.id).not.toBe(a.body.thread.id);
    const list = await call<{
      tracks: { track: string; threads: number; posts: number }[];
      threads: Thread[];
    }>('/friends/groups/forum', maya.token, { slug: 'stanford', track: 'banking' });
    expect(list.body.tracks.find((x) => x.track === 'banking')).toMatchObject({ threads: 1, posts: 2 });
    expect(list.body.threads.map((x) => x.company)).toEqual(['Goldman Sachs']);
    const read = await call<{ posts: Post[] }>('/friends/groups/forum/posts', maya.token, {
      slug: 'stanford',
      threadId: a.body.thread.id,
    });
    expect(read.body.posts.map((p) => p.body)).toEqual([
      'Superday was two rounds of three back to back.',
      'They asked about the deal I would pitch.',
    ]);
    expect(read.body.posts[0]).toMatchObject({ mine: true });
    const rep = await call<{ post: Post }>('/friends/groups/forum/post', ana.token, {
      slug: 'stanford',
      threadId: a.body.thread.id,
      body: 'Thanks, that helps.',
    });
    expect(rep.status).toBe(200);
  });

  it('is for members of that group only', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Mia');
    const otto = await joined(call, 'Otto', 'berkeley', 'berkeley.edu');
    const outsider = await signedInUser(t, { firstName: 'Nora' });
    const made = await call<{ thread: Thread }>('/friends/groups/forum/thread', maya.token, {
      slug: 'stanford',
      track: 'pm',
      company: 'Stripe',
      body: 'PM interviews are product sense plus execution.',
    });
    for (const who of [otto, outsider]) {
      const l = await call<Err>('/friends/groups/forum', who.token, { slug: 'stanford' });
      expect(l.status).toBe(403);
      expect(l.body.error.code).toBe('not_a_member');
      const r = await call<Err>('/friends/groups/forum/posts', who.token, {
        slug: 'stanford',
        threadId: made.body.thread.id,
      });
      expect(r.status).toBe(403);
      const w = await call<Err>('/friends/groups/forum/post', who.token, {
        slug: 'stanford',
        threadId: made.body.thread.id,
        body: 'hi',
      });
      expect(w.status).toBe(403);
    }
    // a thread of one group is not found through another
    const cross = await call<Err>('/friends/groups/forum/posts', otto.token, {
      slug: 'berkeley',
      threadId: made.body.thread.id,
    });
    expect(cross.status).toBe(404);
    const bad = await call<Err>('/friends/groups/forum', maya.token, { slug: 'stanford', track: 'law' });
    expect(bad.status).toBe(400);
  });

  it('a member writes at most 20 posts a day', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const u = await joined(call, 'Pia');
    const made = await call<{ thread: Thread }>('/friends/groups/forum/thread', u.token, {
      slug: 'stanford',
      track: 'vc',
      company: 'Sequoia',
      body: 'first',
    });
    for (let i = 1; i < 20; i++) {
      const r = await call('/friends/groups/forum/post', u.token, {
        slug: 'stanford',
        threadId: made.body.thread.id,
        body: `post ${i}`,
      });
      expect(r.status).toBe(200);
    }
    const over = await call<Err>('/friends/groups/forum/post', u.token, {
      slug: 'stanford',
      threadId: made.body.thread.id,
      body: 'one too many',
    });
    expect(over.status).toBe(429);
    // a day on: the posts are older than a day (the session itself must stay good, so the rows move, not the clock)
    await t.db
      .sql`update orbit.group_posts set created_at = now() - interval '25 hours' where user_id = ${u.userId}::uuid`;
    const later = await call('/friends/groups/forum/post', u.token, {
      slug: 'stanford',
      threadId: made.body.thread.id,
      body: 'a new day',
    });
    expect(later.status).toBe(200);
  });

  it('a helpful mark gives the author 2 ELO, once per member, taken back when removed, never on one’s own post', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Vera');
    const ana = await joined(call, 'Wes');
    const dan = await joined(call, 'Xan');
    const made = await call<{ thread: Thread; post: Post }>('/friends/groups/forum/thread', maya.token, {
      slug: 'stanford',
      track: 'consulting',
      company: 'McKinsey',
      body: 'Case prep: do 30 live cases with a partner.',
    });
    const postId = made.body.post.id;
    const own = await call<Err>('/friends/groups/forum/vote', maya.token, { slug: 'stanford', postId });
    expect(own.status).toBe(409);
    const v1 = await call<{ post: Post }>('/friends/groups/forum/vote', ana.token, {
      slug: 'stanford',
      postId,
    });
    expect(v1.body.post).toMatchObject({ helpful: 1, voted: true });
    await call('/friends/groups/forum/vote', dan.token, { slug: 'stanford', postId });
    expect(await elo(maya.userId)).toBe(1004);
    // the second press by the same member takes theirs back
    const v2 = await call<{ post: Post }>('/friends/groups/forum/vote', ana.token, {
      slug: 'stanford',
      postId,
    });
    expect(v2.body.post).toMatchObject({ helpful: 1, voted: false });
    expect(await elo(maya.userId)).toBe(1002);
    // and giving it again pays again, once
    await call('/friends/groups/forum/vote', ana.token, { slug: 'stanford', postId });
    expect(await elo(maya.userId)).toBe(1004);
    const list = await call<{ standing: Standing }>('/friends/groups', maya.token, {});
    expect(list.body.standing).toMatchObject({ elo: 1004, level: 'Member' });
  });
});

describe('intro bounties', () => {
  async function trio() {
    const call = api(t, fakeNet(), { env: {} });
    const asker = await joined(call, 'Ari');
    const helper = await joined(call, 'Hal');
    const other = await joined(call, 'Ona');
    return { call, asker, helper, other };
  }

  it('staking takes ELO at once, a bounty needs 10 to 100, and the stake cannot dig below 900', async () => {
    const { call, asker } = await trio();
    const low = await call<Err>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'x',
      reward: 5,
    });
    expect(low.status).toBe(400);
    const high = await call<Err>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'x',
      reward: 101,
    });
    expect(high.status).toBe(400);
    const ok = await call<{ bounty: Bounty; standing: Standing }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'An intro to someone on the Stripe payments team',
      company: 'Stripe',
      reward: 60,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.bounty).toMatchObject({ status: 'open', reward: 60, mine: true });
    expect(ok.body.standing.elo).toBe(940);
    // 40 above the floor is left to stake
    const tooMuch = await call<Err>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'Another intro',
      reward: 50,
    });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error.code).toBe('not_enough_elo');
    const fine = await call('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'Another intro',
      reward: 40,
    });
    expect(fine.status).toBe(200);
    expect(await elo(asker.userId)).toBe(900);
  });

  it('three open at a time', async () => {
    const { call, asker } = await trio();
    for (let i = 0; i < 3; i++) {
      const r = await call('/friends/groups/bounty', asker.token, {
        slug: 'stanford',
        ask: `ask ${i}`,
        reward: 10,
      });
      expect(r.status).toBe(200);
    }
    const r = await call<Err>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'ask 4',
      reward: 10,
    });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('too_many');
  });

  it('offer, pick and confirm pay the helper the stake, once, and the total of ELO never changes', async () => {
    const { call, asker, helper, other } = await trio();
    const made = await call<{ bounty: Bounty }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'An intro to a PM at Figma',
      reward: 30,
    });
    const id = made.body.bounty.id;
    const own = await call<Err>('/friends/groups/bounty/offer', asker.token, { slug: 'stanford', id });
    expect(own.status).toBe(409);
    const o1 = await call<{ bounty: Bounty }>('/friends/groups/bounty/offer', helper.token, {
      slug: 'stanford',
      id,
      note: 'My roommate leads a team there',
    });
    expect(o1.body.bounty).toMatchObject({ offered: true, offerCount: 1, offers: [] });
    await call('/friends/groups/bounty/offer', other.token, { slug: 'stanford', id });
    // who offered is for the asker alone
    const asked = await call<{ bounties: Bounty[] }>('/friends/groups/bounties', asker.token, {
      slug: 'stanford',
    });
    const mine = asked.body.bounties.find((x) => x.id === id)!;
    expect(mine.offerCount).toBe(2);
    expect(mine.offers.map((x) => x.member.userId).sort()).toEqual([helper.userId, other.userId].sort());
    expect(mine.offers.find((x) => x.member.userId === helper.userId)!.note).toBe(
      'My roommate leads a team there',
    );
    // only the asker picks, and only someone who offered
    const sneaky = await call<Err>('/friends/groups/bounty/pick', helper.token, {
      slug: 'stanford',
      id,
      helperUserId: helper.userId,
    });
    expect(sneaky.status).toBe(403);
    const stranger = await joined(call, 'Quin');
    const noOffer = await call<Err>('/friends/groups/bounty/pick', asker.token, {
      slug: 'stanford',
      id,
      helperUserId: stranger.userId,
    });
    expect(noOffer.status).toBe(409);
    const early = await call<Err>('/friends/groups/bounty/done', asker.token, { slug: 'stanford', id });
    expect(early.status).toBe(409);
    const picked = await call<{ bounty: Bounty }>('/friends/groups/bounty/pick', asker.token, {
      slug: 'stanford',
      id,
      helperUserId: helper.userId,
    });
    expect(picked.body.bounty).toMatchObject({ status: 'claimed', helper: { userId: helper.userId } });
    const total = async () =>
      (await elo(asker.userId)) + (await elo(helper.userId)) + (await elo(other.userId));
    // the stake is held while the bounty is open: 970 + 1000 + 1000 now, 3000 once the helper is paid
    expect(await total()).toBe(2970);
    const done = await call<{ bounty: Bounty; standing: Standing }>(
      '/friends/groups/bounty/done',
      asker.token,
      {
        slug: 'stanford',
        id,
      },
    );
    expect(done.body.bounty.status).toBe('done');
    expect(await elo(helper.userId)).toBe(1030);
    expect(await elo(asker.userId)).toBe(970);
    // pressing it again pays nobody twice
    const again = await call<Err>('/friends/groups/bounty/done', asker.token, { slug: 'stanford', id });
    expect(again.status).toBe(409);
    expect(await elo(helper.userId)).toBe(1030);
    expect(await total()).toBe(3000);
    const st = await call<{ standing: Standing }>('/friends/groups', helper.token, {});
    expect(st.body.standing).toMatchObject({ elo: 1030, helped: 1 });
  });

  it('cancelling gives the stake back, and an old bounty expires with the stake back', async () => {
    const { call, asker } = await trio();
    const a = await call<{ bounty: Bounty }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'first',
      reward: 20,
    });
    expect(await elo(asker.userId)).toBe(980);
    const c = await call<{ bounty: Bounty }>('/friends/groups/bounty/cancel', asker.token, {
      slug: 'stanford',
      id: a.body.bounty.id,
    });
    expect(c.body.bounty.status).toBe('cancelled');
    expect(await elo(asker.userId)).toBe(1000);
    const twice = await call<Err>('/friends/groups/bounty/cancel', asker.token, {
      slug: 'stanford',
      id: a.body.bounty.id,
    });
    expect(twice.status).toBe(409);
    expect(await elo(asker.userId)).toBe(1000);
    const b = await call<{ bounty: Bounty }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'second',
      reward: 25,
    });
    expect(await elo(asker.userId)).toBe(975);
    await t.db
      .sql`update orbit.group_bounties set expires_at = now() - interval '1 day' where id = ${b.body.bounty.id}::uuid`;
    const list = await call<{ bounties: Bounty[] }>('/friends/groups/bounties', asker.token, {
      slug: 'stanford',
    });
    expect(list.body.bounties.find((x) => x.id === b.body.bounty.id)).toBeUndefined();
    expect(await elo(asker.userId)).toBe(1000);
    // reading again refunds nothing more
    await call('/friends/groups/bounties', asker.token, { slug: 'stanford' });
    expect(await elo(asker.userId)).toBe(1000);
  });

  it('leaving the group cancels what the student asked and opens what they were helping with', async () => {
    const { call, asker, helper } = await trio();
    const made = await call<{ bounty: Bounty }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'An intro',
      reward: 20,
    });
    const id = made.body.bounty.id;
    await call('/friends/groups/bounty/offer', helper.token, { slug: 'stanford', id });
    await call('/friends/groups/bounty/pick', asker.token, {
      slug: 'stanford',
      id,
      helperUserId: helper.userId,
    });
    // the helper leaves: it is open again for the others
    const left = await call('/friends/groups/leave', helper.token, { slug: 'stanford' });
    expect(left.status).toBe(200);
    const [open] = await t.db.sql<{ status: string; helper_user_id: string | null }>`
      select status, helper_user_id from orbit.group_bounties where id = ${id}::uuid`;
    expect(open).toEqual({ status: 'open', helper_user_id: null });
    // the asker leaves: the bounty is cancelled and the stake is back
    await call('/friends/groups/leave', asker.token, { slug: 'stanford' });
    const [gone] = await t.db.sql<{
      status: string;
    }>`select status from orbit.group_bounties where id = ${id}::uuid`;
    expect(gone!.status).toBe('cancelled');
    expect(await elo(asker.userId)).toBe(1000);
  });

  it('the friend forwarding the intro settles a bounty they were picked for', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Mara');
    const ana = await joined(call, 'Anouk');
    const dan = await addPerson(t, ana.userId, {
      name: 'Dan Lee',
      title: 'Staff Engineer',
      org: 'Stripe',
      linkedinUrl: `https://www.linkedin.com/in/dan-lee-bounty-${++n}`,
      email: `dan${n}@stripe.com`,
      score: 85,
    });
    await t.db
      .sql`insert into orbit.tie_labels (user_id, person_id, closeness) values (${ana.userId}::uuid, ${dan}::uuid, 5)`;
    await refreshFriendShares(t.db, ana.userId, new Date());
    const made = await call<{ bounty: Bounty }>('/friends/groups/bounty', maya.token, {
      slug: 'stanford',
      ask: 'Someone at Stripe on payments',
      company: 'Stripe',
      reward: 40,
    });
    const id = made.body.bounty.id;
    await call('/friends/groups/bounty/offer', ana.token, { slug: 'stanford', id, note: 'I know Dan' });
    await call('/friends/groups/bounty/pick', maya.token, { slug: 'stanford', id, helperUserId: ana.userId });
    const asked = await call<{ ask: { id: string } }>('/friends/asks', maya.token, {
      friendUserId: ana.userId,
      targetPersonId: dan,
      note: 'Fifteen minutes on payments infra, please.',
    });
    expect(asked.status).toBe(200);
    // nothing is paid before the friend forwards
    expect(await elo(ana.userId)).toBe(1000);
    const fwd = await call(`/friends/asks/${asked.body.ask.id}/respond`, ana.token, { action: 'forward' });
    expect(fwd.status).toBe(200);
    const [b] = await t.db.sql<{
      status: string;
    }>`select status from orbit.group_bounties where id = ${id}::uuid`;
    expect(b!.status).toBe('done');
    expect(await elo(ana.userId)).toBe(1040);
    expect(await elo(maya.userId)).toBe(960);
  });
});

describe('group reach', () => {
  it('counts the people the other members share, each once', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Rae');
    const ana = await joined(call, 'Sid');
    for (const name of ['Pat One', 'Pat Two', 'Pat Three'])
      await addPerson(t, ana.userId, {
        name,
        org: 'Figma',
        score: 60,
        linkedinUrl: `https://www.linkedin.com/in/${name.toLowerCase().replace(' ', '-')}-reach-${++n}`,
      });
    await refreshFriendShares(t.db, ana.userId, new Date());
    const mine = await call<{ standing: Standing }>('/friends/groups', maya.token, {});
    expect(mine.body.standing.reach).toBeGreaterThanOrEqual(3);
    const hers = await call<{ standing: Standing }>('/friends/groups', ana.token, {});
    // her own people are never her reach
    expect(hers.body.standing.reach).toBeLessThan(mine.body.standing.reach);
    const alone = await signedInUser(t, { firstName: 'Zed' });
    const none = await call<{ standing: Standing }>('/friends/groups', alone.token, {});
    expect(none.body.standing.reach).toBe(0);
  });
});
