import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { addPerson, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';
import { recording } from '../helpers/statements.ts';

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
type V2Post = Post & {
  parentId: string | null;
  editedAt: string | null;
  up: number;
  down: number;
  score: number;
  myVote: number;
  deleted: boolean;
  hidden: boolean;
  reported: boolean;
};
type V2Thread = Thread & { score: number; snippet: string; faces: { name: string }[] };
type Bounty = {
  id: string;
  ask: string;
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

  it('a vote goes up or down: only up pays, down only ranks, and moving off up takes the ELO back', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Yara');
    const ana = await joined(call, 'Zed');
    const made = await call<{ post: V2Post }>('/friends/groups/forum/thread', maya.token, {
      slug: 'stanford',
      track: 'pm',
      company: 'Figma',
      body: 'The PM loop has a product sense round and an execution round.',
    });
    const postId = made.body.post.id;
    const vote = (value: number) =>
      call<{ post: V2Post }>('/friends/groups/forum/vote', ana.token, { slug: 'stanford', postId, value });
    const up = await vote(1);
    expect(up.body.post).toMatchObject({ up: 1, down: 0, score: 1, myVote: 1, voted: true });
    expect(await elo(maya.userId)).toBe(1002);
    const down = await vote(-1);
    expect(down.body.post).toMatchObject({ up: 0, down: 1, score: -1, myVote: -1, voted: false });
    expect(await elo(maya.userId)).toBe(1000);
    const none = await vote(0);
    expect(none.body.post).toMatchObject({ up: 0, down: 0, myVote: 0 });
    expect((await vote(2)).status).toBe(400);
    const own = await call<Err>('/friends/groups/forum/vote', maya.token, {
      slug: 'stanford',
      postId,
      value: -1,
    });
    expect(own.status).toBe(409);
  });

  it('an answer hangs under the post it answers, one level deep; the first post is answered at the top level', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Abe');
    const ana = await joined(call, 'Bea');
    const made = await call<{ thread: Thread; post: V2Post }>('/friends/groups/forum/thread', maya.token, {
      slug: 'stanford',
      track: 'vc',
      company: 'Kleiner Perkins',
      body: 'Scout program opens in March.',
    });
    const threadId = made.body.thread.id;
    const reply = (token: string, body: string, parentId?: string) =>
      call<{ post: V2Post }>('/friends/groups/forum/post', token, {
        slug: 'stanford',
        threadId,
        body,
        ...(parentId ? { parentId } : {}),
      });
    const toFirst = await reply(ana.token, 'Is it open to juniors?', made.body.post.id);
    expect(toFirst.body.post.parentId).toBeNull();
    const answer = await reply(maya.token, 'Yes, juniors and seniors.', toFirst.body.post.id);
    expect(answer.body.post.parentId).toBe(toFirst.body.post.id);
    // an answer to an answer joins the same conversation, not a third level
    const deeper = await reply(ana.token, 'Thanks.', answer.body.post.id);
    expect(deeper.body.post.parentId).toBe(toFirst.body.post.id);
    // a parent from another thread is refused
    const other = await call<{ post: V2Post }>('/friends/groups/forum/thread', ana.token, {
      slug: 'stanford',
      track: 'vc',
      company: 'a16z',
      body: 'Speedrun deadline is soon.',
    });
    expect((await reply(ana.token, 'x', other.body.post.id)).status).toBe(400);
  });

  it('the author edits and deletes; an answered post keeps its place, empty, and a thread with no posts closes', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Cy');
    const ana = await joined(call, 'Di');
    const made = await call<{ thread: Thread; post: V2Post }>('/friends/groups/forum/thread', maya.token, {
      slug: 'stanford',
      track: 'startups',
      company: 'Ramp',
      body: 'They hire interns in the fall.',
    });
    const threadId = made.body.thread.id;
    const firstId = made.body.post.id;
    const notMine = await call<Err>('/friends/groups/forum/edit', ana.token, {
      slug: 'stanford',
      postId: firstId,
      body: 'x',
    });
    expect(notMine.status).toBe(403);
    const edited = await call<{ post: V2Post }>('/friends/groups/forum/edit', maya.token, {
      slug: 'stanford',
      postId: firstId,
      body: 'They hire interns in the fall and the spring.',
    });
    expect(edited.body.post.body).toBe('They hire interns in the fall and the spring.');
    expect(edited.body.post.editedAt).not.toBeNull();
    const q = await call<{ post: V2Post }>('/friends/groups/forum/post', maya.token, {
      slug: 'stanford',
      threadId,
      body: 'Anyone heard back yet?',
    });
    await call('/friends/groups/forum/post', ana.token, {
      slug: 'stanford',
      threadId,
      body: 'I did, last week.',
      parentId: q.body.post.id,
    });
    await call('/friends/groups/forum/vote', ana.token, {
      slug: 'stanford',
      postId: q.body.post.id,
      value: 1,
    });
    expect(await elo(maya.userId)).toBe(1002);
    const del = await call<{ post: V2Post; threadGone: boolean }>(
      '/friends/groups/forum/delete',
      maya.token,
      {
        slug: 'stanford',
        postId: q.body.post.id,
      },
    );
    expect(del.body).toMatchObject({ threadGone: false, post: { deleted: true, body: '' } });
    // the ELO that post earned goes with it
    expect(await elo(maya.userId)).toBe(1000);
    const read = await call<{ posts: V2Post[]; thread: Thread }>('/friends/groups/forum/posts', ana.token, {
      slug: 'stanford',
      threadId,
    });
    expect(read.body.posts.map((p) => [p.deleted, p.body])).toEqual([
      [false, 'They hire interns in the fall and the spring.'],
      [true, ''],
      [false, 'I did, last week.'],
    ]);
    expect(read.body.posts[1]!.author.name).toBe('Deleted');
    expect(read.body.thread.posts).toBe(2);
    // a deleted post takes no votes, edits or answers
    const gone = await call<Err>('/friends/groups/forum/vote', ana.token, {
      slug: 'stanford',
      postId: q.body.post.id,
      value: 1,
    });
    expect(gone.status).toBe(404);
    // a thread whose every post is deleted closes
    const solo = await call<{ thread: Thread; post: V2Post }>('/friends/groups/forum/thread', ana.token, {
      slug: 'stanford',
      track: 'startups',
      company: 'Brex',
      body: 'Wrong thread, sorry.',
    });
    const closed = await call<{ threadGone: boolean }>('/friends/groups/forum/delete', ana.token, {
      slug: 'stanford',
      postId: solo.body.post.id,
    });
    expect(closed.body.threadGone).toBe(true);
    expect(
      (
        await call('/friends/groups/forum/posts', ana.token, {
          slug: 'stanford',
          threadId: solo.body.thread.id,
        })
      ).status,
    ).toBe(404);
  });

  it('three reports hide a post from everyone but its author; a member reports once, never their own', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Ed');
    const others = [await joined(call, 'Flo'), await joined(call, 'Gus'), await joined(call, 'Hana')];
    const made = await call<{ thread: Thread; post: V2Post }>('/friends/groups/forum/thread', maya.token, {
      slug: 'stanford',
      track: 'research',
      company: 'OpenAI',
      body: 'Buy my course for the inside track.',
    });
    const postId = made.body.post.id;
    expect(
      (await call<Err>('/friends/groups/forum/report', maya.token, { slug: 'stanford', postId })).status,
    ).toBe(409);
    for (const [i, o] of others.slice(0, 2).entries()) {
      const r = await call<{ post: V2Post }>('/friends/groups/forum/report', o.token, {
        slug: 'stanford',
        postId,
        reason: i ? undefined : 'spam',
      });
      expect(r.body.post).toMatchObject({ reported: true, hidden: false });
    }
    // the same member twice still counts once
    await call('/friends/groups/forum/report', others[1]!.token, { slug: 'stanford', postId });
    const [{ hidden }] = (await t.db.sql<{ hidden: boolean }>`
      select hidden_at is not null as hidden from orbit.group_posts where id = ${postId}::uuid`) as [
      { hidden: boolean },
    ];
    expect(hidden).toBe(false);
    const third = await call<{ post: V2Post }>('/friends/groups/forum/report', others[2]!.token, {
      slug: 'stanford',
      postId,
    });
    expect(third.body.post).toMatchObject({ hidden: true, body: '' });
    const mine = await call<{ posts: V2Post[] }>('/friends/groups/forum/posts', maya.token, {
      slug: 'stanford',
      threadId: made.body.thread.id,
    });
    expect(mine.body.posts[0]).toMatchObject({ hidden: true, body: 'Buy my course for the inside track.' });
  });

  it('threads sort Hot, New or Top, carry a score, a snippet and faces, and the front page has the hottest', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Ivy', 'berkeley', 'berkeley.edu');
    const ana = await joined(call, 'Jo', 'berkeley', 'berkeley.edu');
    const start = (token: string, company: string, body: string) =>
      call<{ thread: Thread; post: V2Post }>('/friends/groups/forum/thread', token, {
        slug: 'berkeley',
        track: 'software',
        company,
        body,
      });
    const old = await start(maya.token, 'Stripe', 'Stripe loop: a bug bash and a system design round.');
    await t.db.sql`
      update orbit.group_threads set created_at = now() - interval '5 days', last_post_at = now() - interval '5 days'
       where id = ${old.body.thread.id}::uuid`;
    await call('/friends/groups/forum/vote', ana.token, {
      slug: 'berkeley',
      postId: old.body.post.id,
      value: 1,
    });
    const fresh = await start(ana.token, 'Notion', 'Notion takes referrals seriously.');
    const sorted = async (sort: string) =>
      (
        await call<{ threads: V2Thread[] }>('/friends/groups/forum', maya.token, {
          slug: 'berkeley',
          track: 'software',
          sort,
        })
      ).body.threads;
    expect((await sorted('hot')).map((x) => x.company)).toEqual(['Notion', 'Stripe']);
    expect((await sorted('new')).map((x) => x.company)).toEqual(['Notion', 'Stripe']);
    expect((await sorted('top')).map((x) => x.company)).toEqual(['Stripe', 'Notion']);
    const [stripe] = (await sorted('top')) as [V2Thread];
    expect(stripe).toMatchObject({ score: 1, snippet: 'Stripe loop: a bug bash and a system design round.' });
    expect(stripe.faces.map((f) => f.name.split(' ')[0])).toEqual(['Ivy']);
    const front = await call<{ hot: V2Thread[]; threads: V2Thread[] }>('/friends/groups/forum', maya.token, {
      slug: 'berkeley',
    });
    expect(front.body.threads).toEqual([]);
    expect(front.body.hot.map((x) => x.id)).toEqual([fresh.body.thread.id, old.body.thread.id]);
  });

  it('one channel: a post needs no track or company, the same company can be posted twice, and all lists them', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const maya = await joined(call, 'Lia', 'stanford', 'stanford.edu');
    const jo = await joined(call, 'Kai', 'stanford', 'stanford.edu');
    const post = (token: string, body: string, company?: string) =>
      call<{ thread: V2Thread & { author?: { name: string } }; post: V2Post }>(
        '/friends/groups/forum/thread',
        token,
        {
          slug: 'stanford',
          body,
          ...(company ? { company } : {}),
        },
      );
    const plain = await post(maya.token, 'Anyone going to the career fair on Friday?');
    expect(plain.status).toBe(200);
    expect(plain.body.thread).toMatchObject({ track: 'general', company: '', posts: 1 });
    expect(plain.body.thread.author?.name.split(' ')[0]).toBe('Lia');
    const a = await post(jo.token, 'Ramp final round is a case and a culture chat.', 'Ramp');
    const b = await post(maya.token, 'Ramp also asks for a work sample.', 'Ramp');
    expect(a.body.thread.id).not.toBe(b.body.thread.id);
    expect(a.body.thread).toMatchObject({ company: 'Ramp', track: 'general' });
    // a reply in the channel works as in any thread
    const r = await call('/friends/groups/forum/post', jo.token, {
      slug: 'stanford',
      threadId: plain.body.thread.id,
      body: 'Yes, see you there.',
    });
    expect(r.status).toBe(200);
    const all = await call<{ threads: V2Thread[] }>('/friends/groups/forum', jo.token, {
      slug: 'stanford',
      all: true,
      sort: 'new',
    });
    expect(all.body.threads.map((x) => x.id)).toEqual(
      expect.arrayContaining([plain.body.thread.id, a.body.thread.id, b.body.thread.id]),
    );
    expect(all.body.threads[0]!.id).toBe(b.body.thread.id);
    // a post with nothing in it is still refused
    expect((await post(maya.token, '   ')).status).toBe(400);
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

  it('a bounty is worth a whole $1 to $50 of play money, and asking takes no ELO', async () => {
    const { call, asker } = await trio();
    const ask = (reward: unknown, text = 'An intro to someone on the Stripe payments team') =>
      call<Err & { bounty: Bounty; standing: Standing }>('/friends/groups/bounty', asker.token, {
        slug: 'stanford',
        ask: text,
        reward,
      });
    for (const bad of [0, 51, 2.5, -1, 'x', undefined]) expect((await ask(bad)).status).toBe(400);
    const least = await ask(1);
    expect(least.status).toBe(200);
    expect(least.body.bounty).toMatchObject({ status: 'open', reward: 1, mine: true });
    expect((await ask(50, 'Another intro')).body.bounty.reward).toBe(50);
    expect(await elo(asker.userId)).toBe(1000);
  });

  it('a bio goes with the bounty, and only the asker adds, changes or clears it while it is open', async () => {
    const { call, asker, helper } = await trio();
    type Out = Err & { bounty: Bounty & { bio?: string } };
    const post = (bio?: unknown) =>
      call<Out>('/friends/groups/bounty', asker.token, {
        slug: 'stanford',
        ask: 'Research Team',
        reward: 5,
        bio,
      });
    expect((await post('x'.repeat(301))).status).toBe(400);
    expect((await post(7)).status).toBe(400);
    expect((await post('  Junior in CS, looking at labs.  ')).body.bounty.bio).toBe(
      'Junior in CS, looking at labs.',
    );
    const plain = await post();
    expect(plain.body.bounty.bio).toBeUndefined();
    const id = plain.body.bounty.id;
    const write = (token: string, bio: unknown) =>
      call<Out>('/friends/groups/bounty/bio', token, { slug: 'stanford', id, bio });
    expect((await write(helper.token, 'not mine')).status).toBe(403);
    expect((await write(asker.token, 'x'.repeat(301))).status).toBe(400);
    expect((await write(asker.token, 'Added later')).body.bounty.bio).toBe('Added later');
    // the rest of the group reads it
    const list = await call<{ bounties: Out['bounty'][] }>('/friends/groups/bounties', helper.token, {
      slug: 'stanford',
    });
    expect(list.body.bounties.find((x) => x.id === id)!.bio).toBe('Added later');
    expect((await write(asker.token, '   ')).body.bounty.bio).toBeUndefined();
    await call('/friends/groups/bounty/cancel', asker.token, { slug: 'stanford', id });
    expect((await write(asker.token, 'Too late')).status).toBe(409);
  });

  it('the update gives back ELO staked before on a bounty that still stands, once, and caps it at $50', async () => {
    const { call, asker } = await trio();
    const made = await call<{ bounty: Bounty }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'An old one',
      reward: 20,
    });
    const id = made.body.bounty.id;
    await t.db.sql`update orbit.group_bounties set reward = 100 where id = ${id}::uuid`;
    await t.db.sql`insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref)
      values (${asker.userId}::uuid, 'stanford', -100, 'bounty_stake', ${id}::uuid)`;
    expect(await elo(asker.userId)).toBe(900);
    const file = new URL('../../migrations/20270126_orbit_bounty_dollars.sql', import.meta.url);
    const statements = readFileSync(file, 'utf8')
      .replace(/^--.*$/gm, '')
      .split(';')
      .filter((x) => x.trim());
    for (let i = 0; i < 2; i++) for (const s of statements) await t.db.query(s, []);
    expect(await elo(asker.userId)).toBe(1000);
    const [b] = await t.db.sql<{
      reward: number;
    }>`select reward from orbit.group_bounties where id = ${id}::uuid`;
    expect(b!.reward).toBe(50);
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

  it('offer, pick and confirm: done once, counted as help, and nobody’s ELO moves', async () => {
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
    expect(await total()).toBe(3000);
    const done = await call<{ bounty: Bounty; standing: Standing }>(
      '/friends/groups/bounty/done',
      asker.token,
      {
        slug: 'stanford',
        id,
      },
    );
    expect(done.body.bounty.status).toBe('done');
    const again = await call<Err>('/friends/groups/bounty/done', asker.token, { slug: 'stanford', id });
    expect(again.status).toBe(409);
    expect(await elo(helper.userId)).toBe(1000);
    expect(await total()).toBe(3000);
    const st = await call<{ standing: Standing }>('/friends/groups', helper.token, {});
    expect(st.body.standing).toMatchObject({ elo: 1000, helped: 1 });
  });

  it('cancelling closes it once, an old bounty expires, and neither touches ELO', async () => {
    const { call, asker } = await trio();
    const a = await call<{ bounty: Bounty }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'first',
      reward: 20,
    });
    expect(await elo(asker.userId)).toBe(1000);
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
    await t.db
      .sql`update orbit.group_bounties set expires_at = now() - interval '1 day' where id = ${b.body.bounty.id}::uuid`;
    const list = await call<{ bounties: Bounty[] }>('/friends/groups/bounties', asker.token, {
      slug: 'stanford',
    });
    expect(list.body.bounties.find((x) => x.id === b.body.bounty.id)).toBeUndefined();
    expect(await elo(asker.userId)).toBe(1000);
  });

  it('reading the bounties writes nothing, and one that ran out is closed to everyone before the nightly sweep', async () => {
    const { call, asker, helper } = await trio();
    const made = await call<{ bounty: Bounty }>('/friends/groups/bounty', asker.token, {
      slug: 'stanford',
      ask: 'An intro that ran out',
      reward: 20,
    });
    const id = made.body.bounty.id;
    await call('/friends/groups/bounty', asker.token, { slug: 'stanford', ask: 'Still open', reward: 5 });
    await t.db
      .sql`update orbit.group_bounties set expires_at = now() - interval '1 hour' where id = ${id}::uuid`;
    const seen = recording(t);
    const read = api(seen.t, fakeNet(), { env: {} });
    seen.texts.length = 0;
    const list = await read<{ bounties: Bounty[] }>('/friends/groups/bounties', helper.token, {
      slug: 'stanford',
    });
    expect(list.status).toBe(200);
    expect(list.body.bounties.map((x) => x.ask)).toContain('Still open');
    expect(list.body.bounties.find((x) => x.id === id)).toBeUndefined();
    expect(seen.texts.length).toBeGreaterThan(0);
    expect(seen.written()).toEqual([]);
    const stored = async () =>
      (await t.db.sql<{ status: string }>`select status from orbit.group_bounties where id = ${id}::uuid`)[0]!
        .status;
    expect(await stored()).toBe('open');
    // nobody can offer on it, pick for it or cancel it, and it does not count against the asker's open bounties
    const offer = await call<Err>('/friends/groups/bounty/offer', helper.token, { slug: 'stanford', id });
    expect(offer.status).toBe(409);
    expect(offer.body.error.code).toBe('not_open');
    const cancel = await call<Err>('/friends/groups/bounty/cancel', asker.token, { slug: 'stanford', id });
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe('closed');
    // a move, unlike a read, closes the row it found run out on its way to refusing
    expect(await stored()).toBe('expired');
    // the nightly sweep closes the rows no move reached
    const [other] = await t.db.sql<{ id: string }>`
      update orbit.group_bounties set expires_at = now() - interval '1 hour'
       where user_id = ${asker.userId}::uuid and ask = 'Still open' returning id`;
    const [n] = await t.db.sql<{ n: number }>`select orbit.expire_group_bounties() as n`;
    expect(n!.n).toBeGreaterThanOrEqual(1);
    const [swept] = await t.db.sql<{ status: string }>`
      select status from orbit.group_bounties where id = ${other!.id}::uuid`;
    expect(swept!.status).toBe('expired');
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
    // the asker leaves: the bounty is cancelled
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
    const fwd = await call(`/friends/asks/${asked.body.ask.id}/respond`, ana.token, { action: 'forward' });
    expect(fwd.status).toBe(200);
    const [b] = await t.db.sql<{
      status: string;
    }>`select status from orbit.group_bounties where id = ${id}::uuid`;
    expect(b!.status).toBe('done');
    expect(await elo(ana.userId)).toBe(1000);
    expect(await elo(maya.userId)).toBe(1000);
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
