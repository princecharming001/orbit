/**
 * Bounties and their private chats in the fake orbit-api (plan 52), with the server's rules: several members help at
 * once, each in their own chat; withdraw, pass and undo, resolve, reopen, extend, the edit lock, reports, blocks,
 * unread counts and the fields an older browser reads. The student is the user 'me'; `actAs` runs the same routes for
 * someone else, so a test can play the other side of a chat.
 */
import {
  BOUNTIES_OPEN_MAX,
  BOUNTY_BIO_MAX,
  BOUNTY_CLAIMS_MAX,
  BOUNTY_DAYS,
  BOUNTY_EXTENDS_MAX,
  BOUNTY_MAX,
  BOUNTY_MESSAGE_MAX,
  BOUNTY_MESSAGES_PER_DAY,
  BOUNTY_MIN,
  BOUNTY_NOTE_MAX,
  BOUNTY_URGENCY_DEFAULT,
  BOUNTY_URGENCY_MAX,
  type Bounty,
  type BountyChat,
  type BountyChatWhy,
  type BountyClaimStatus,
  type BountyClosedReason,
  type BountyMessage,
  type BountyMessageKind,
  type BountyStatus,
  bountyOrder,
  CLAIMS_PER_DAY,
  type CommunityMember,
  type GroupStanding,
  REOPEN_DONE_DAYS,
  REOPEN_EXPIRED_DAYS,
  REPORTS_TO_HIDE,
  type SchoolGroupSlug,
} from '@orbit/core';

const DAY = 86_400_000;
type Side = 'asker' | 'helper';

export interface FakeMessage {
  id: string;
  kind: BountyMessageKind;
  body: string;
  userId: string | null;
  createdAt: string;
  clientId?: string;
  askId?: string;
}
export interface FakeClaim {
  id: string;
  helper: CommunityMember;
  status: BountyClaimStatus;
  reason?: BountyClosedReason;
  /** one side reported the chat: closed for both, though help already given keeps its credit */
  reported?: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
  messages: FakeMessage[];
  unread: Record<Side, number>;
  /** what each side's line says, and who said it */
  line: Record<Side, { text: string; at: string; mine: boolean }>;
}
export interface FakeBounty {
  slug: SchoolGroupSlug;
  id: string;
  ask: string;
  company?: string;
  bio?: string;
  reward: number;
  urgency: number;
  status: Exclude<BountyStatus, 'claimed'>;
  author: CommunityMember;
  createdAt: string;
  expiresAt: string;
  endedAt?: string;
  extended: number;
  hidden: boolean;
  reporters: Set<string>;
  claims: FakeClaim[];
}

export interface BountyWorld {
  bounties: FakeBounty[];
  /** pairs with a block between them, "a|b" sorted */
  blocks: Set<string>;
  /** who made each of them: only they can lift it */
  blockedBy?: Map<string, string>;
  /** members who left the group a bounty was asked in */
  former: Set<string>;
  /** the next bounty or chat route answers with this instead, once */
  refuseOnce?: { route: string; status: number; code: string; message: string };
  /** hears of each change to the student's own line for a chat, as the pull would */
  onLine?: (row: BountyChat) => void;
}

export interface BountyCtx {
  joined: (slug: SchoolGroupSlug) => boolean;
  now: Date;
  standing: () => GroupStanding;
  /** the student's own row id, which the pulled lines carry */
  ownerId: string;
  friend: (userId: string) => { isFriend: boolean; requested: boolean; shares: number };
}

type Out = { status: number; body: unknown };
const ok = (body: unknown): Out => ({ status: 200, body });
const err = (status: number, code: string, message: string): Out => ({
  status,
  body: { error: { code, message } },
});

let seq = 0;
/** ids are uuids, as the server's are: a link to a chat holds one */
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const first = (n: string) => n.split(' ')[0] ?? n;
const pair = (a: string, b: string) => [a, b].sort().join('|');
const live = (b: FakeBounty) => b.claims.filter((c) => c.status === 'active');

/** A bounty as a test seeds it: only what matters is given. */
export function seedBounty(
  w: BountyWorld,
  s: Partial<Omit<FakeBounty, 'claims'>> & Pick<FakeBounty, 'ask' | 'author'>,
  claims: {
    helper: CommunityMember;
    note?: string;
    status?: BountyClaimStatus;
    reason?: BountyClosedReason;
    at?: string;
    /** `from`: who wrote it; the note is added on its own */
    messages?: { from: Side; text: string; at: string; kind?: BountyMessageKind; askId?: string }[];
    unread?: number;
    id?: string;
    /** the line, when a move wrote it and not a message */
    line?: string;
  }[] = [],
  now = new Date(),
): FakeBounty {
  const createdAt = s.createdAt ?? new Date(now.getTime() - 2 * DAY).toISOString();
  const b: FakeBounty = {
    slug: 'berkeley',
    id: uid(),
    reward: 20,
    urgency: BOUNTY_URGENCY_DEFAULT,
    status: 'open',
    createdAt,
    expiresAt: new Date(Date.parse(createdAt) + BOUNTY_DAYS * DAY).toISOString(),
    extended: 0,
    hidden: false,
    reporters: new Set(),
    ...s,
    claims: [],
  };
  const me: Side = b.author.userId === 'me' ? 'asker' : 'helper';
  for (const c of claims) {
    const at = c.at ?? createdAt;
    const messages: FakeMessage[] = [
      ...(c.note
        ? [{ id: uid(), kind: 'note' as const, body: c.note, userId: c.helper.userId, createdAt: at }]
        : []),
      ...(c.messages ?? []).map((m) => ({
        id: uid(),
        kind: m.kind ?? ('text' as const),
        body: m.text,
        userId: m.kind === 'system' ? null : m.from === 'asker' ? b.author.userId : c.helper.userId,
        createdAt: m.at,
        ...(m.askId ? { askId: m.askId } : {}),
      })),
    ];
    const last = messages.at(-1);
    const lineOf = (side: Side) => ({
      text: c.line ?? last?.body ?? '',
      at: last?.createdAt ?? at,
      mine: !c.line && !!last?.userId && (last.userId === c.helper.userId) === (side === 'helper'),
    });
    b.claims.push({
      id: c.id ?? uid(),
      helper: c.helper,
      status: c.status ?? 'active',
      ...(c.reason ? { reason: c.reason } : {}),
      note: c.note ?? '',
      createdAt: at,
      updatedAt: last?.createdAt ?? at,
      messages,
      unread: { asker: 0, helper: 0, [me]: c.unread ?? 0 },
      line: { asker: lineOf('asker'), helper: lineOf('helper') },
    });
  }
  w.bounties.push(b);
  return b;
}

/** The student's own line for a chat, as `/sync/pull` sends it. */
export function chatRow(b: FakeBounty, c: FakeClaim, ownerId: string): BountyChat | undefined {
  const role: Side | undefined =
    b.author.userId === 'me' ? 'asker' : c.helper.userId === 'me' ? 'helper' : undefined;
  if (!role) return undefined;
  const other = role === 'asker' ? c.helper : b.author;
  return {
    id: `line_${c.id}`,
    userId: ownerId,
    claimId: c.id,
    bountyId: b.id,
    groupSlug: b.slug,
    role,
    otherUserId: other.userId,
    otherName: other.name,
    ...(other.avatarUrl ? { otherAvatarUrl: other.avatarUrl } : {}),
    ask: b.ask,
    ...(b.company ? { company: b.company } : {}),
    ...(c.line[role].text ? { lastText: c.line[role].text.slice(0, 140) } : {}),
    lastAt: c.line[role].at,
    lastMine: c.line[role].mine,
    unread: c.unread[role],
    state: c.status,
    bountyState: b.status,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/** Every line of the student's, for a test's first pull. */
export const chatRows = (w: BountyWorld, ownerId: string): BountyChat[] =>
  w.bounties.flatMap((b) => b.claims.flatMap((c) => chatRow(b, c, ownerId) ?? []));

export function whyClosed(w: BountyWorld, b: FakeBounty, c: FakeClaim): BountyChatWhy | undefined {
  if (w.blocks.has(pair(b.author.userId, c.helper.userId))) return 'blocked';
  if (c.reported) return 'reported';
  if (c.status === 'withdrawn' || c.status === 'passed') return c.status;
  if (c.status === 'closed') return c.reason ?? 'expired';
  return w.former.has(c.helper.userId) || w.former.has(b.author.userId) ? 'former_member' : undefined;
}

/** A bounty as one member sees it. */
export function viewBounty(b: FakeBounty, viewer: string, ctx: BountyCtx): Bounty {
  const mine = b.author.userId === viewer;
  const active = live(b);
  const own = b.claims.find((c) => c.helper.userId === viewer);
  const helped = b.claims.filter((c) => c.status === 'helped').map((c) => c.helper);
  const open = b.status === 'open';
  const since = b.endedAt ? ctx.now.getTime() - Date.parse(b.endedAt) : 0;
  return {
    id: b.id,
    ask: b.ask,
    ...(b.company ? { company: b.company } : {}),
    ...(b.bio ? { bio: b.bio } : {}),
    reward: b.reward,
    urgency: b.urgency,
    status: b.status,
    author: b.author,
    mine,
    createdAt: b.createdAt,
    expiresAt: b.expiresAt,
    offers: mine ? active.map((c) => ({ member: c.helper, note: c.note, mine: false })) : [],
    offerCount: active.length,
    offered: own?.status === 'active',
    ...(b.status === 'done' && helped[0] ? { helper: helped[0] } : {}),
    claimCount: active.length,
    ...(own ? { myClaim: { id: own.id, status: own.status } } : {}),
    ...(mine
      ? {
          claims: b.claims.map((c) => ({
            id: c.id,
            helper: c.helper,
            status: c.status,
            note: c.note,
            createdAt: c.createdAt,
            ...(c.line.asker.text ? { lastText: c.line.asker.text.slice(0, 140) } : {}),
            lastAt: c.line.asker.at,
            unread: c.unread.asker,
            isFriend: ctx.friend(c.helper.userId).isFriend,
          })),
          canReopen:
            (b.status === 'done' && since <= REOPEN_DONE_DAYS * DAY) ||
            (b.status === 'expired' && since <= REOPEN_EXPIRED_DAYS * DAY),
          ...(open ? { extendsLeft: BOUNTY_EXTENDS_MAX - b.extended } : {}),
          ...(b.hidden ? { hidden: true } : {}),
        }
      : {}),
    ...(b.status === 'done' ? { helpers: helped } : {}),
    groupSlug: b.slug,
  };
}

const viewMessage = (m: FakeMessage, viewer: string): BountyMessage => ({
  id: m.id,
  kind: m.kind,
  body: m.body,
  userId: m.userId,
  mine: m.userId === viewer,
  createdAt: m.createdAt,
  ...(m.userId === viewer && m.clientId ? { clientId: m.clientId } : {}),
  ...(m.askId ? { askId: m.askId } : {}),
});

export const isBountyRoute = (route: string) =>
  route.startsWith('/friends/groups/bount') ||
  route.startsWith('/friends/bounties/') ||
  route === '/friends/block' ||
  route === '/friends/unblock';

export function handleBounties(
  w: BountyWorld,
  route: string,
  body: Record<string, unknown>,
  ctx: BountyCtx,
  viewer: CommunityMember,
): Out | undefined {
  if (!isBountyRoute(route)) return undefined;
  const no = w.refuseOnce;
  if (viewer.userId === 'me' && no && route.endsWith(no.route)) {
    w.refuseOnce = undefined;
    return err(no.status, no.code, no.message);
  }
  const me = viewer.userId;
  const at = ctx.now.toISOString();
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  // ---- the one writer of both sides' lines
  const touch = (
    b: FakeBounty,
    c: FakeClaim,
    m: { line?: Partial<Record<Side, string>>; from?: Side; bump?: Side; said?: boolean } = {},
  ) => {
    for (const side of ['asker', 'helper'] as const) {
      const words = m.line?.[side];
      if (words) c.line[side] = { text: words, at, mine: !!m.said && side === m.from };
      // only writing in the chat, or reading it, clears what the student had not read
      if (side === m.from && m.said) c.unread[side] = 0;
      if (side === m.bump) c.unread[side]++;
    }
    c.updatedAt = new Date(Math.max(ctx.now.getTime(), Date.parse(c.updatedAt) + 1)).toISOString();
    const row = chatRow(b, c, ctx.ownerId);
    if (row) w.onLine?.(row);
  };
  const say = (c: FakeClaim, m: Omit<FakeMessage, 'id' | 'createdAt'>): FakeMessage => {
    const last = c.messages.at(-1);
    const when = Math.max(ctx.now.getTime(), last ? Date.parse(last.createdAt) + 1 : 0);
    const made = { ...m, id: uid(), createdAt: new Date(when).toISOString() };
    c.messages.push(made);
    return made;
  };
  const close = (b: FakeBounty, reason: BountyClosedReason, line: (c: FakeClaim) => string, bump = false) => {
    for (const c of live(b)) {
      c.status = 'closed';
      c.reason = reason;
      touch(b, c, { line: { helper: line(c) }, from: 'asker', ...(bump ? { bump: 'helper' as const } : {}) });
    }
  };
  for (const b of w.bounties)
    if (b.status === 'open' && Date.parse(b.expiresAt) <= ctx.now.getTime()) {
      b.status = 'expired';
      b.endedAt = b.expiresAt;
      close(b, 'expired', () => 'Expired');
    }

  // ---- blocks
  if (route === '/friends/block') {
    const other = String(body.userId);
    if (!w.blocks.has(pair(me, other))) (w.blockedBy ??= new Map()).set(pair(me, other), me);
    w.blocks.add(pair(me, other));
    for (const b of w.bounties)
      for (const c of live(b))
        if (pair(b.author.userId, c.helper.userId) === pair(me, other)) {
          c.status = 'closed';
          c.reason = 'blocked';
          touch(b, c);
        }
    return ok({ ok: true });
  }
  if (route === '/friends/unblock') {
    if (
      !w.blocks.has(pair(me, String(body.userId))) ||
      w.blockedBy?.get(pair(me, String(body.userId))) !== me
    )
      return err(404, 'not_found', 'You have not blocked them.');
    w.blocks.delete(pair(me, String(body.userId)));
    return ok({ ok: true });
  }

  // ---- chats
  if (route.startsWith('/friends/bounties/chat')) {
    const b = w.bounties.find((x) => x.claims.some((c) => c.id === body.claimId));
    const c = b?.claims.find((x) => x.id === body.claimId);
    const side: Side | undefined =
      b?.author.userId === me ? 'asker' : c?.helper.userId === me ? 'helper' : undefined;
    if (!b || !c || !side) return err(404, 'not_found', 'That chat is not here.');
    const other = side === 'asker' ? c.helper : b.author;
    if (route.endsWith('/read')) {
      c.unread[side] = 0;
      touch(b, c, { from: side, said: true });
      return ok({ ok: true });
    }
    const why = whyClosed(w, b, c);
    if (route.endsWith('/send')) {
      const sent = c.messages.find((m) => m.userId === me && m.clientId === body.clientId);
      if (sent) return ok({ message: viewMessage(sent, me) });
      const words = text(body.body);
      if (!words || words.length > BOUNTY_MESSAGE_MAX) return err(400, 'bad_request', 'Write a message.');
      if (why) return err(409, 'closed', 'This chat is closed.');
      const today = w.bounties
        .flatMap((x) => x.claims.flatMap((y) => y.messages))
        .filter(
          (m) => m.userId === me && m.kind === 'text' && ctx.now.getTime() - Date.parse(m.createdAt) < DAY,
        );
      if (today.length >= BOUNTY_MESSAGES_PER_DAY)
        return err(
          429,
          'rate_limited',
          `At most ${BOUNTY_MESSAGES_PER_DAY} messages a day. Come back tomorrow.`,
        );
      const m = say(c, { kind: 'text', body: words, userId: me, clientId: String(body.clientId) });
      touch(b, c, {
        line: { asker: words, helper: words },
        said: true,
        from: side,
        bump: side === 'asker' ? 'helper' : 'asker',
      });
      return ok({ message: viewMessage(m, me) });
    }
    const all = c.messages;
    const before = all.findIndex((m) => m.id === body.before);
    const after = all.findIndex((m) => m.id === body.after);
    if ((body.before !== undefined && before < 0) || (body.after !== undefined && after < 0))
      return err(400, 'bad_request', 'That message is not in this chat.');
    const page =
      after >= 0
        ? all.slice(after + 1, after + 51)
        : all.slice(0, before >= 0 ? before : undefined).slice(-50);
    const more = after >= 0 ? after + 51 < all.length : page.length > 0 && page[0] !== all[0];
    return ok({
      chat: chatRow(b, c, ctx.ownerId),
      bounty: viewBounty(b, me, ctx),
      messages: page.map((m) => viewMessage(m, me)),
      more,
      canWrite: !why,
      ...(why ? { why } : {}),
      other: { member: other, ...ctx.friend(other.userId) },
    });
  }

  // ---- lists
  const shown = (b: FakeBounty) =>
    (!b.hidden || b.author.userId === me) && !w.blocks.has(pair(b.author.userId, me));
  const recent = (b: FakeBounty) =>
    b.status === 'open' || ctx.now.getTime() - Date.parse(b.endedAt ?? b.createdAt) < 30 * DAY;
  const sorted = (l: FakeBounty[]) => [...l].sort(bountyOrder).map((b) => viewBounty(b, me, ctx));
  if (route === '/friends/bounties/mine') {
    const all = w.bounties.filter((b) => ctx.joined(b.slug) && recent(b));
    return ok({
      asked: sorted(all.filter((b) => b.author.userId === me)),
      helping: sorted(
        all.filter((b) => b.claims.some((c) => c.helper.userId === me && c.status !== 'withdrawn')),
      ),
      standing: ctx.standing(),
    });
  }
  const slug = body.slug as SchoolGroupSlug;
  if (!ctx.joined(slug)) return err(403, 'not_a_member', 'Join the group to take part.');
  if (route === '/friends/groups/bounties')
    return ok({
      slug,
      bounties: sorted(
        w.bounties.filter(
          (b) => b.slug === slug && (b.status === 'open' || b.status === 'done') && recent(b) && shown(b),
        ),
      ),
      standing: ctx.standing(),
    });
  const badReward = (n: unknown) => !Number.isInteger(n) || Number(n) < BOUNTY_MIN || Number(n) > BOUNTY_MAX;
  const badUrgency = (n: unknown) => !Number.isInteger(n) || Number(n) < 1 || Number(n) > BOUNTY_URGENCY_MAX;
  const openMine = () => w.bounties.filter((x) => x.author.userId === me && x.status === 'open').length;
  if (route === '/friends/groups/bounty') {
    if (!text(body.ask)) return err(400, 'bad_request', 'Say who you want to meet.');
    if (badReward(body.reward)) return err(400, 'bad_request', 'reward is 1 to 50');
    if (body.urgency !== undefined && badUrgency(body.urgency))
      return err(400, 'bad_request', 'urgency is 1 to 5');
    if (openMine() >= BOUNTIES_OPEN_MAX)
      return err(409, 'too_many', 'You have three open already. Close one first.');
    const b = seedBounty(
      w,
      {
        slug,
        ask: text(body.ask),
        ...(text(body.company) ? { company: text(body.company) } : {}),
        ...(text(body.bio) ? { bio: text(body.bio) } : {}),
        reward: Number(body.reward),
        author: viewer,
        createdAt: at,
        ...(body.urgency === undefined ? {} : { urgency: Number(body.urgency) }),
      },
      [],
      ctx.now,
    );
    return ok({ bounty: viewBounty(b, me, ctx), standing: ctx.standing() });
  }
  const b = w.bounties.find((x) => x.id === body.id && x.slug === slug);
  if (!b) return err(404, 'not_found', 'That bounty is not here.');
  const move = route.slice('/friends/groups/bounty/'.length);
  const mine = b.author.userId === me;
  const open = b.status === 'open';
  const done = () => ok({ bounty: viewBounty(b, me, ctx), standing: ctx.standing() });
  const own = b.claims.find((c) => c.helper.userId === me);
  if (move === 'claim' || move === 'offer') {
    if (mine) return err(409, 'own_bounty', 'You asked for this one.');
    if (!open || !shown(b)) return err(409, 'not_open', 'This one is no longer open.');
    if (own?.reported || own?.reason === 'reported')
      return err(409, 'not_open', 'This one is no longer open.');
    if (own?.status === 'passed') return err(409, 'passed', 'They went another way on this one.');
    if (own?.status !== 'active' && live(b).length >= BOUNTY_CLAIMS_MAX)
      return err(409, 'full', 'Eight people are already helping.');
    const today = w.bounties
      .flatMap((x) => x.claims)
      .filter((c) => c.helper.userId === me && ctx.now.getTime() - Date.parse(c.createdAt) < DAY);
    if (!own && today.length >= CLAIMS_PER_DAY)
      return err(429, 'rate_limited', `At most ${CLAIMS_PER_DAY} offers a day. Come back tomorrow.`);
    const note = text(body.note).slice(0, BOUNTY_NOTE_MAX);
    const c: FakeClaim = own ?? {
      id: uid(),
      helper: viewer,
      status: 'active',
      note,
      createdAt: at,
      updatedAt: at,
      messages: [],
      unread: { asker: 0, helper: 0 },
      line: { asker: { text: '', at, mine: false }, helper: { text: '', at, mine: false } },
    };
    if (!own) b.claims.push(c);
    c.status = 'active';
    c.reason = undefined;
    if (note && c.messages.at(-1)?.body !== note) say(c, { kind: 'note', body: note, userId: me });
    if (note) c.note = note;
    touch(b, c, {
      line: note
        ? { asker: note, helper: note }
        : { asker: `${first(viewer.name)} can help`, helper: 'You offered to help' },
      said: !!note,
      from: 'helper',
      bump: 'asker',
    });
    return done();
  }
  if (move === 'withdraw') {
    if (!own) return err(409, 'no_offer', 'You have not offered on this one.');
    if (own.status === 'active') {
      own.status = 'withdrawn';
      touch(b, own, {
        line: { asker: `${first(viewer.name)} stepped back`, helper: 'You stepped back' },
        from: 'helper',
        bump: 'asker',
      });
    }
    return done();
  }
  if (move === 'report') {
    if (mine && !body.claimId) return err(409, 'own_bounty', 'You cannot report your own bounty.');
    const c = b.claims.find((x) => x.id === body.claimId);
    if (c) {
      if (c.helper.userId !== me && !mine) return err(404, 'not_found', 'That chat is not here.');
      c.reported = true;
      if (c.status !== 'helped') {
        c.status = 'closed';
        c.reason = 'reported';
      }
      touch(b, c);
    } else {
      b.reporters.add(me);
      if (b.reporters.size >= REPORTS_TO_HIDE) b.hidden = true;
    }
    return done();
  }
  if (!mine) return err(403, 'not_yours', 'Only the one who asked can do that.');
  if (move === 'edit' || move === 'bio') {
    if (!open) return err(409, 'not_open', 'This one is no longer open.');
    const ask = body.ask === undefined ? b.ask : text(body.ask);
    const company = body.company === undefined ? (b.company ?? '') : text(body.company);
    if (b.claims.length && (ask !== b.ask || company !== (b.company ?? '')))
      return err(409, 'has_claims', 'People already offered on this wording.');
    if (!ask) return err(400, 'bad_request', 'Say who you want to meet.');
    if (body.reward !== undefined && badReward(body.reward))
      return err(400, 'bad_request', 'reward is 1 to 50');
    if (body.urgency !== undefined && badUrgency(body.urgency))
      return err(400, 'bad_request', 'urgency is 1 to 5');
    b.ask = ask;
    b.company = company || undefined;
    if (body.reward !== undefined) b.reward = Number(body.reward);
    if (body.bio !== undefined) b.bio = text(body.bio).slice(0, BOUNTY_BIO_MAX) || undefined;
    if (body.urgency !== undefined) b.urgency = Number(body.urgency);
    return done();
  }
  if (move === 'pass') {
    const c = b.claims.find((x) => x.helper.userId === body.helperUserId);
    if (!c) return err(409, 'no_offer', 'They have not offered to help.');
    if (!open) return err(409, 'not_open', 'This one is no longer open.');
    if (body.undo === true && c.status === 'passed') {
      if (live(b).length >= BOUNTY_CLAIMS_MAX) return err(409, 'full', 'Eight people are already helping.');
      c.status = 'active';
      touch(b, c, {
        line: { asker: 'You brought them back', helper: `${first(viewer.name)} brought you back` },
        from: 'asker',
        bump: 'helper',
      });
    } else if (body.undo !== true && c.status === 'active') {
      c.status = 'passed';
      touch(b, c, {
        line: { asker: 'You went another way', helper: `${first(viewer.name)} went another way` },
        from: 'asker',
        bump: 'helper',
      });
    }
    return done();
  }
  if (move === 'resolve') {
    if (b.status === 'done') return done();
    if (!open) return err(409, 'not_open', 'This one is no longer open.');
    const helped = Array.isArray(body.helped) ? body.helped.map(String) : [];
    const picked = helped.map((id) =>
      b.claims.find((c) => c.helper.userId === id && (c.status === 'active' || c.status === 'helped')),
    );
    if (picked.some((c) => !c)) return err(409, 'no_offer', 'They have not offered to help.');
    const thanks = text(body.thanks).slice(0, BOUNTY_NOTE_MAX);
    b.status = 'done';
    b.endedAt = at;
    for (const c of picked) {
      c!.status = 'helped';
      if (thanks) say(c!, { kind: 'thanks', body: thanks, userId: me });
      touch(b, c!, {
        line: {
          helper: `${first(viewer.name)} found it and thanked you`,
          asker: 'You found it',
        },
        from: 'asker',
        bump: 'helper',
      });
    }
    close(b, 'resolved', () => `${first(viewer.name)} found what they needed`, true);
    return done();
  }
  if (move === 'cancel') {
    if (!open) return err(409, 'closed', 'This bounty is already closed.');
    b.status = 'cancelled';
    b.endedAt = at;
    close(b, 'cancelled', () => 'Cancelled');
    return done();
  }
  if (move === 'reopen') {
    if (open) return done();
    if (!viewBounty(b, me, ctx).canReopen)
      return err(409, 'too_late', 'It ended too long ago to open again.');
    if (openMine() >= BOUNTIES_OPEN_MAX)
      return err(409, 'too_many', 'You have three open already. Close one first.');
    b.status = 'open';
    b.endedAt = undefined;
    b.expiresAt = new Date(ctx.now.getTime() + BOUNTY_DAYS * DAY).toISOString();
    for (const c of b.claims)
      if (
        c.status === 'helped' ||
        (c.status === 'closed' && (c.reason === 'resolved' || c.reason === 'expired'))
      ) {
        c.status = 'active';
        c.reason = undefined;
        touch(b, c, { line: { helper: `${first(viewer.name)} is asking again` }, from: 'asker' });
      }
    return done();
  }
  if (move === 'extend') {
    if (!open) return err(409, 'not_open', 'This one is no longer open.');
    if (b.extended >= BOUNTY_EXTENDS_MAX) return err(409, 'no_more', 'It can not be kept open any longer.');
    b.extended++;
    b.expiresAt = new Date(ctx.now.getTime() + BOUNTY_DAYS * DAY).toISOString();
    return done();
  }
  return undefined;
}
