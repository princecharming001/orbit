/**
 * The chats behind intro bounties (plan 52): what the student asked for and is helping with, across their groups, and
 * the private chat each claim opened (orbit.group_bounty_claims).
 *   POST /friends/bounties/mine {}                    → what they asked for, and what they are helping with
 *   POST /friends/bounties/chat {claimId, before?, after?}  → up to 50 messages, oldest first, and who the other is
 *   POST /friends/bounties/chat/send {claimId, body, clientId}  → one message; the same clientId is stored once
 *   POST /friends/bounties/chat/read {claimId}        → nothing in it is unread any more
 *
 * A chat is its two people's alone: anyone else is told it does not exist. Every write goes through bountyInbox.ts,
 * which keeps both people's lines and sends the one email someone away gets.
 */
import type { BountyChatResponse, BountyChatSendResponse, BountyMessage } from '@orbit/core/server/api';
import { BOUNTY_MESSAGE_MAX } from '@orbit/core/text/groupCommunity';
import type { BountyChat } from '@orbit/core/types';
import type { Db } from '../../_shared/db.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { PULL_BY_NAME, shapeRow } from '../tables.ts';
import { body, optUuid, optWords, text, uuid } from './body.ts';
import {
  addMessage,
  type BountySide,
  chatWhy,
  MESSAGE_COLUMNS,
  type MessageRow,
  mailBehind,
  markRead,
  oneAtATime,
  touchInbox,
} from './bountyInbox.ts';
import {
  BOUNTY_COLUMNS,
  type BountyRow,
  bountyViews,
  cards,
  myBounties,
  tidyBounties,
  underMessageLimit,
  unknownMember,
} from './community.ts';

/** The messages one read returns. */
const CHAT_PAGE = 50;

/** Why a message is refused, in words. */
const CLOSED_WORDS: Record<NonNullable<BountyChatResponse['why']>, string> = {
  withdrawn: 'They stepped back, so this chat is closed.',
  passed: 'This one went another way, so the chat is closed.',
  resolved: 'This bounty is done, so the chat is closed.',
  cancelled: 'This bounty was cancelled, so the chat is closed.',
  expired: 'This bounty ran out, so the chat is closed.',
  left: 'They left the group, so this chat is closed.',
  blocked: 'This chat is closed.',
  reported: 'This chat is closed.',
  former_member: 'One of you is no longer in the group, so this chat is closed.',
};

type Party = { id: string; bounty_id: string; group_slug: string; side: BountySide; other: string };

/** The claim, for one of its two people; for anyone else there is no such chat. */
async function partyOf(db: Db, claimId: string, me: string, hold = false): Promise<Party> {
  const [c] = await db.query<{
    id: string;
    bounty_id: string;
    group_slug: string;
    user_id: string;
    asker_user_id: string;
  }>(
    `select id, bounty_id, group_slug, user_id, asker_user_id from orbit.group_bounty_claims
      where id = $1::uuid and (user_id = $2::uuid or asker_user_id = $2::uuid)${hold ? ' for update' : ''}`,
    [claimId, me],
  );
  if (!c) throw new HttpError(404, 'not_found', 'no such chat');
  const asker = c.asker_user_id === me;
  return {
    id: c.id,
    bounty_id: c.bounty_id,
    group_slug: c.group_slug,
    side: asker ? 'asker' : 'helper',
    other: asker ? c.user_id : c.asker_user_id,
  };
}

function messageView(r: MessageRow, me: string): BountyMessage {
  const mine = r.user_id === me;
  return {
    id: r.id,
    kind: r.kind,
    body: r.body,
    userId: r.user_id,
    mine,
    createdAt: new Date(r.created_at).toISOString(),
    ...(mine && r.client_id ? { clientId: r.client_id } : {}),
    ...(r.ask_id ? { askId: r.ask_id } : {}),
  };
}

/** The newest messages, or the ones next to one the browser holds, oldest first; and whether there are more that way. */
async function page(
  db: Db,
  claimId: string,
  at: { before?: string; after?: string },
): Promise<{ rows: MessageRow[]; more: boolean }> {
  const from = at.after ?? at.before;
  if (from) {
    const [held] = await db.sql`
      select 1 from orbit.group_bounty_messages where id = ${from}::uuid and claim_id = ${claimId}::uuid`;
    if (!held) throw badRequest('that message is not in this chat');
  }
  const down = !at.after;
  // the place is compared in the database: a time read into the browser's clock loses its last digits
  const next = from
    ? `and (created_at, id) ${down ? '<' : '>'} (select created_at, id from orbit.group_bounty_messages where id = $2::uuid)`
    : '';
  const rows = await db.query<MessageRow>(
    `select ${MESSAGE_COLUMNS} from orbit.group_bounty_messages where claim_id = $1::uuid ${next}
      order by created_at ${down ? 'desc, id desc' : ', id'} limit ${CHAT_PAGE + 1}`,
    from ? [claimId, from] : [claimId],
  );
  const kept = rows.slice(0, CHAT_PAGE);
  return { rows: down ? kept.reverse() : kept, more: rows.length > CHAT_PAGE };
}

async function chat(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const claimId = uuid(b, 'claimId');
  const at = { before: optUuid(b, 'before'), after: optUuid(b, 'after') };
  if (at.before && at.after) throw badRequest('before or after, not both');
  const c = await partyOf(db, claimId, me);
  const lineOf = () =>
    db.sql<Record<string, unknown>>`
      select * from orbit.bounty_chats where user_id = ${me}::uuid and claim_id = ${claimId}::uuid`;
  let [line] = await lineOf();
  if (!line) {
    // a chat that ended before claims came has no line until someone opens it: made once, the only thing this read
    // ever writes
    await db.begin((tx) => touchInbox(tx, claimId, { now }));
    [line] = await lineOf();
  }
  const [messages, why, people, [tie], rows] = await Promise.all([
    page(db, claimId, at),
    chatWhy(db, claimId, now),
    cards(db, [c.other]),
    db.sql<{ friend: boolean; requested: boolean; shares: number }>`
      select exists (select 1 from orbit.friendships f where f.status = 'active'
                        and ((f.a = ${me}::uuid and f.b = ${c.other}::uuid)
                          or (f.b = ${me}::uuid and f.a = ${c.other}::uuid))) as friend,
             exists (select 1 from orbit.friendships f where f.status = 'pending' and f.requested_by = ${me}::uuid
                        and ((f.a = ${me}::uuid and f.b = ${c.other}::uuid)
                          or (f.b = ${me}::uuid and f.a = ${c.other}::uuid))) as requested,
             (select count(*) from orbit.friend_shares s where s.owner_user_id = ${c.other}::uuid)::int as shares`,
    db.query<BountyRow>(`select ${BOUNTY_COLUMNS} from orbit.group_bounties b where b.id = $1`, [
      c.bounty_id,
    ]),
  ]);
  const [bounty] = await bountyViews(db, me, rows, now);
  if (!line || !bounty) throw new HttpError(404, 'not_found', 'no such chat');
  const shaped = shapeRow(PULL_BY_NAME.get('bounty_chats')!, line);
  // the line of a bounty that ran out says so before its rows are closed
  if (bounty.status === 'expired') {
    shaped.bountyState = 'expired';
    if (shaped.state === 'active') shaped.state = 'closed';
  }
  const out: BountyChatResponse = {
    chat: Object.fromEntries(Object.entries(shaped).filter(([, v]) => v !== null)) as unknown as BountyChat,
    bounty,
    messages: messages.rows.map((r) => messageView(r, me)),
    more: messages.more,
    canWrite: !why,
    ...(why ? { why } : {}),
    other: {
      member: people.get(c.other) ?? unknownMember(c.other),
      isFriend: !!tie?.friend,
      requested: !!tie?.requested,
      shares: tie?.shares ?? 0,
    },
  };
  return json(200, out);
}

async function send(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const db = ctx.db;
  const me = ctx.userId!;
  const now = ctx.now();
  const claimId = uuid(b, 'claimId');
  const clientId = uuid(b, 'clientId');
  text(b, 'body', BOUNTY_MESSAGE_MAX);
  const words = optWords(b.body, 'body', BOUNTY_MESSAGE_MAX, true);
  if (!words) throw badRequest('body is required');
  const first = await partyOf(db, claimId, me);
  await tidyBounties(db, [first.group_slug], now, first.bounty_id);
  const { row, fresh, to } = await db.begin(async (tx) => {
    await oneAtATime(tx, me);
    // held until this one is stored, so messages sent at once are stored one after the other
    const c = await partyOf(tx, claimId, me, true);
    const to: BountySide = c.side === 'asker' ? 'helper' : 'asker';
    // sent before, and its answer was lost: the stored one, even if the chat closed since
    const [stored] = await tx.query<MessageRow>(
      `select ${MESSAGE_COLUMNS} from orbit.group_bounty_messages where claim_id = $1::uuid and client_id = $2::uuid`,
      [claimId, clientId],
    );
    if (stored) {
      if (stored.user_id !== me) throw badRequest('clientId is taken');
      return { row: stored, fresh: false, to };
    }
    const why = await chatWhy(tx, claimId, now);
    if (why) throw new HttpError(409, 'closed', CLOSED_WORDS[why]);
    await underMessageLimit(tx, me, now);
    const row = await addMessage(tx, claimId, { userId: me, kind: 'text', body: words, now, clientId });
    await touchInbox(tx, claimId, {
      now: new Date(row.created_at),
      from: c.side,
      bump: to,
      line: () => ({ asker: words, helper: words }),
    });
    return { row, fresh: true, to };
  });
  if (fresh) await mailBehind(ctx, [{ claimId, to, what: 'message' }]);
  const out: BountyChatSendResponse = { message: messageView(row, me) };
  return json(200, out);
}

async function read(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const me = ctx.userId!;
  const claimId = uuid(b, 'claimId');
  await ctx.db.begin(async (tx) => {
    const c = await partyOf(tx, claimId, me, true);
    await markRead(tx, claimId, c.side, ctx.now());
    // only a line that had something unread moves, so opening a read chat wakes no other browser
    await tx.sql`
      update orbit.bounty_chats set unread = 0
       where user_id = ${me}::uuid and claim_id = ${claimId}::uuid and unread > 0`;
  });
  return json(200, { ok: true });
}

export const bountyChatRoutes: Record<string, Route> = {
  '/friends/bounties/mine': { method: 'POST', auth: true, run: myBounties },
  '/friends/bounties/chat': { method: 'POST', auth: true, run: chat },
  '/friends/bounties/chat/send': { method: 'POST', auth: true, run: send },
  '/friends/bounties/chat/read': { method: 'POST', auth: true, run: read },
};
