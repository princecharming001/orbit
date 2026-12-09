/**
 * Plan 46: the Comments routes of the fake orbit-api. Cards live in `cards`; a look moves `arriving` into them, so a
 * test decides what the next look finds. The rules the real server keeps (caps, gaps, one a week for an author) are the
 * server's own tests; here a post goes out unless `refuse` says why not.
 */
import type {
  CommentCard,
  CommentSettings,
  CommentStatus,
  CommentsActRequest,
  CommentsListResponse,
} from '@orbit/core';

export interface FakeComments {
  cards: CommentCard[];
  settings: CommentSettings;
  /** what the next look finds */
  arriving: CommentCard[];
  lastLook?: CommentsListResponse['lastLook'];
  account?: 'not_connected' | 'sign_in';
  /** a post is refused with these words (nothing is posted) */
  refuse?: string;
  /** every /comments/* call, in order */
  calls: { route: string; body: Record<string, unknown> }[];
  /** the look answers "not now" with these words */
  lookProblem?: string;
}

let seq = 0;
/** A card as the server sends it, a ready one with a draft unless said otherwise. */
export function commentCard(over: Partial<CommentCard> = {}): CommentCard {
  seq++;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    status: 'ready',
    url: `https://www.linkedin.com/posts/person-${seq}_hiring-activity-${7000 + seq}-abcd`,
    author: { name: `Maya Chen ${seq}`, role: 'Engineering Manager', company: 'Netflix' },
    ask: 'dm',
    summary: 'Hiring machine learning interns for Summer 2027, and asking people to send a DM.',
    body: "We're hiring machine learning interns for Summer 2027 on my team at Netflix.\n\nDM me with your resume and a few lines on what you have built.",
    postedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    reactions: 42,
    comments: 5,
    score: 70,
    draft:
      'Which part of the recommendation pipeline will an intern own first, the data side or the serving side?',
    ...over,
  };
}

export function createFakeComments(): FakeComments {
  return {
    cards: [],
    settings: { mode: 'review', dailyCap: 5, paused: false, focus: '' },
    arriving: [],
    calls: [],
  };
}

const GROUP: Record<'ready' | 'posted' | 'skipped', CommentStatus[]> = {
  ready: ['ready', 'posting', 'failed'],
  posted: ['posted'],
  skipped: ['skipped', 'expired'],
};

export function handleComments(
  s: FakeComments,
  route: string,
  body: Record<string, unknown>,
  now: Date,
): { status: number; body: unknown } {
  s.calls.push({ route, body });
  const ok = (b: unknown) => ({ status: 200, body: b });
  const find = (id: unknown) => s.cards.find((c) => c.id === id);
  if (route === '/comments/list') {
    const view = body.view === 'posted' || body.view === 'skipped' ? body.view : 'ready';
    const n = (g: keyof typeof GROUP) => s.cards.filter((c) => GROUP[g].includes(c.status)).length;
    const today = s.cards.filter(
      (c) =>
        c.status === 'posted' && c.postedAtOrbit && now.getTime() - Date.parse(c.postedAtOrbit) < 86_400_000,
    ).length;
    return ok({
      cards: s.cards.filter((c) => GROUP[view].includes(c.status)),
      settings: s.settings,
      counts: {
        ready: n('ready'),
        skipped: n('skipped'),
        posted: n('posted'),
        postedToday: today,
        leftToday: Math.max(0, Math.min(s.settings.dailyCap, 3) - today),
      },
      ...(s.lastLook ? { lastLook: s.lastLook } : {}),
      ...(s.account ? { account: s.account } : {}),
    } satisfies CommentsListResponse);
  }
  if (route === '/comments/act') {
    const b = body as unknown as CommentsActRequest;
    const c = find(b.id);
    if (!c)
      return {
        status: 404,
        body: { error: { code: 'not_found', message: 'That post is not on your list.' } },
      };
    if (b.act === 'post') {
      if (s.refuse) return ok({ card: c, problem: s.refuse });
      c.status = 'posted';
      c.final = b.text;
      c.postedAtOrbit = now.toISOString();
    } else if (b.act === 'skip') {
      c.status = 'skipped';
      c.skipReason = 'by_student';
    } else if (b.act === 'restore') {
      c.status = 'ready';
      delete c.skipReason;
    } else if (b.act === 'copied') {
      c.status = 'posted';
      c.final = b.text;
      c.skipReason = 'by_hand';
      c.postedAtOrbit = now.toISOString();
    }
    return ok({ card: c });
  }
  if (route === '/comments/settings') {
    if (body.mode === 'review' || body.mode === 'auto') s.settings.mode = body.mode;
    if (typeof body.paused === 'boolean') s.settings.paused = body.paused;
    if (typeof body.focus === 'string') s.settings.focus = body.focus.trim().slice(0, 200);
    return ok({ settings: s.settings });
  }
  if (route === '/comments/look') {
    if (s.lookProblem) return ok({ started: false, problem: s.lookProblem });
    const found = s.arriving.length;
    s.cards.push(...s.arriving);
    s.arriving = [];
    s.lastLook = { at: now.toISOString(), found, kept: found };
    return ok({ started: true });
  }
  return { status: 404, body: { error: { code: 'not_found', message: 'no such route' } } };
}
