/**
 * POST /friends/find: everyone the student can reach through any friend or fellow group member, searched at once by
 * plain words for a title, a company and a school. The chat asks it when the student's own people are too few.
 *
 * Who may be read is decided in one place (`sharingFriends`: blocks, groups, each friend's mode), the rows are the
 * same projection every other friends read uses, and each friend's own mode is applied before a row goes anywhere
 * (`underModes`). Only the public fields leave: the join keys (member id, address hash) are used here to put one human
 * on one line and to leave out the student, their friends and classmates on Orbit, and the people they already have,
 * and are never returned.
 *
 * The number of statements does not grow with the number of friends and classmates.
 */
import type { FriendCloseness, FriendsFindPerson, FriendsFindResponse } from '@orbit/core/server/api';
import type { Db } from '../db.ts';
import {
  accountKeys,
  type FriendShareRow,
  matchShares,
  SHARE_SELECT,
  type ShareRow,
  type SharingFriend,
  samePeople,
  sharesByKeys,
  sharingFriends,
  sharingLabel,
  underModes,
} from './shares.ts';

export const FIND_LIMIT = 200;
export const FIND_LIMIT_MAX = 400;
/**
 * The most matching rows one read brings back, the closest first. A word half of a big group carries ("engineer")
 * matches far more than anyone reads; past this, `total` counts only the people in the rows that were read.
 */
export const FIND_ROWS = 4000;
/** The most ways to reach one person that are sent: in a big group a well-known one is known by hundreds. */
export const FIND_VIA_MAX = 10;

export interface FindQuery {
  /** lowercased words, each list ORed inside and ANDed with the others; an empty list asks nothing */
  titles: readonly string[];
  companies: readonly string[];
  schools: readonly string[];
  limit: number;
  /** the student's sources that are out of use: people known only from them are not "already theirs" */
  hidden?: readonly string[];
}

/**
 * The words of one list as one Postgres pattern: any of them where a word starts, so "hr" is in "HR Manager" and
 * "HRBP" and never in "three". A word starts at the start of the text or after anything but a letter or a digit (not
 * `\m`, which takes "_" for a letter). Every ASCII mark in a term is escaped, so nothing in it is read as a pattern.
 */
const atWordStart = (terms: readonly string[]): string | null =>
  terms.length
    ? `(^|[^[:alnum:]])(${terms.map((x) => x.toLowerCase().replace(/[!-/:-@[-`{-~]/g, '\\$&')).join('|')})`
    : null;

const closenessOf = (r: FriendShareRow) =>
  Math.max(1, Math.min(3, Number(r.share.closeness))) as FriendCloseness;
const viaFriend = (r: FriendShareRow) => !!r.friend.friendshipId;

/** The closest first, a friend before a classmate, then by the sharer's name; ids last, so every read is the same. */
function byReach(a: FriendShareRow, b: FriendShareRow): number {
  return (
    closenessOf(b) - closenessOf(a) ||
    Number(viaFriend(b)) - Number(viaFriend(a)) ||
    a.friend.name.localeCompare(b.friend.name) ||
    a.friend.userId.localeCompare(b.friend.userId) ||
    a.share.person_id.localeCompare(b.share.person_id)
  );
}

/** One human, with every row that is them, the best way to reach them first. */
type Human = FriendShareRow[];

function byHuman(a: Human, b: Human): number {
  const [x, y] = [a[0]!, b[0]!];
  return (
    closenessOf(y) - closenessOf(x) ||
    Number(b.some(viaFriend)) - Number(a.some(viaFriend)) ||
    x.share.display_name.localeCompare(y.share.display_name) ||
    x.share.person_id.localeCompare(y.share.person_id)
  );
}

/** Whoever the student already knows on Orbit, by exact identity: themselves, their friends, their classmates. */
interface Known {
  members: ReadonlySet<string>;
  slugs: ReadonlySet<string>;
  emailHashes: ReadonlySet<string>;
}

const isKnown = (s: ShareRow, known: Known): boolean =>
  (!!s.linkedin_member_id && known.members.has(s.linkedin_member_id)) ||
  (!!s.linkedin_slug && known.slugs.has(s.linkedin_slug.toLowerCase())) ||
  (!!s.email_hash && known.emailHashes.has(s.email_hash));

/**
 * The keys of the student, of everyone whose people are searched, and of a friend who shares nothing back: Ben's row
 * for Ana is no introduction to offer someone who is Ana's friend already.
 */
async function knownOnOrbit(db: Db, viewerId: string, owners: readonly SharingFriend[]): Promise<Known> {
  const friends = await db.sql<{ id: string }>`
    select case when a = ${viewerId}::uuid then b else a end as id from orbit.friendships
     where status = 'active' and (a = ${viewerId}::uuid or b = ${viewerId}::uuid)`;
  const ids = new Set([viewerId, ...owners.map((f) => f.userId), ...friends.map((f) => f.id)]);
  const keys = await accountKeys(db, [...ids]);
  return {
    members: new Set(keys.members),
    slugs: new Set(keys.slugs),
    emailHashes: new Set(keys.emailHashes),
  };
}

/**
 * The rows put together by human, without the student, whoever they know on Orbit, and anyone they already have. A human is left out whole
 * when any of their rows says so: one friend's row may carry only the address the student knows them by.
 */
async function humansIn(
  db: Db,
  viewerId: string,
  rows: FriendShareRow[],
  known: Known,
  hidden?: readonly string[],
): Promise<Human[]> {
  const shares = rows.map((r) => r.share);
  const own = await matchShares(db, viewerId, shares, hidden);
  const same = samePeople(shares);
  const humans = new Map<string, Human>();
  const out = new Set<string>();
  for (const r of rows) {
    const k = same.get(r.share.person_id)!;
    const human = humans.get(k);
    if (human) human.push(r);
    else humans.set(k, [r]);
    if (own.has(r.share.person_id) || isKnown(r.share, known)) out.add(k);
  }
  const kept = [...humans].filter(([k]) => !out.has(k)).map(([, human]) => human.sort(byReach));
  return kept.sort(byHuman);
}

/** The same words as LIKE patterns for "anywhere in the text", a term's own wildcards read as plain characters. */
const anywhere = (terms: readonly string[]): string[] =>
  terms.map((x) => `%${x.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`);

/**
 * Whether a field holds one of the words where a word starts. The pattern costs several times a LIKE on every row, so
 * it is asked only of the rows that hold a word at all; `case` is what keeps Postgres from asking it first.
 */
const startsWord = (field: string, likes: string, pattern: string) =>
  `case when lower(${field}) like any(${likes}::text[]) then lower(${field}) ~ ${pattern}::text else false end`;

/** The rows that match, among these owners' projections: one statement, the closest (and friends' own) first. */
function matching(db: Db, owners: readonly SharingFriend[], o: FindQuery): Promise<ShareRow[]> {
  if (!owners.length) return Promise.resolve([]);
  return db.query<ShareRow>(
    `select ${SHARE_SELECT} from orbit.friend_shares s
      where s.owner_user_id = any($1::uuid[])
        and ($2::text is null or ${startsWord('s.title', '$7', '$2')})
        and ($3::text is null or ${startsWord('s.company', '$8', '$3')} or lower(s.company_domain) = any($4::text[]))
        and ($5::text is null or ${startsWord('s.school', '$9', '$5')})
      order by s.closeness desc, (s.owner_user_id = any($6::uuid[])) desc, s.display_name, s.person_id
      limit ${FIND_ROWS}`,
    [
      owners.map((f) => f.userId),
      atWordStart(o.titles),
      atWordStart(o.companies),
      o.companies.map((c) => c.toLowerCase()),
      atWordStart(o.schools),
      owners.filter((f) => f.friendshipId).map((f) => f.userId),
      anywhere(o.titles),
      anywhere(o.companies),
      anywhere(o.schools),
    ],
  );
}

function view(human: Human, matched: ReadonlySet<string>): FriendsFindPerson {
  // what is shown is a row that matched the words; another friend's row may hold an older job
  const face = (human.find((r) => matched.has(r.share.person_id)) ?? human[0]!).share;
  const any = <K extends 'linkedin_slug' | 'school' | 'photo_url'>(k: K) =>
    face[k] ?? human.find((r) => r.share[k])?.share[k] ?? null;
  const seen = new Set<string>();
  // an owner who has the same human twice is one way to reach them: the closer row, which comes first
  const ways = human
    .filter((r) => !seen.has(r.friend.userId) && seen.add(r.friend.userId))
    .slice(0, FIND_VIA_MAX);
  return {
    personId: ways[0]!.share.person_id,
    displayName: face.display_name,
    title: face.title,
    company: face.company,
    companyDomain: face.company_domain,
    linkedinSlug: any('linkedin_slug'),
    school: any('school'),
    isAlumni: face.is_alumni,
    photoUrl: any('photo_url'),
    via: ways.map((r) => ({
      friendUserId: r.friend.userId,
      name: r.friend.name,
      label: sharingLabel(r.friend),
      targetId: r.share.person_id,
      closeness: closenessOf(r),
    })),
  };
}

export async function findThroughFriends(
  db: Db,
  viewerId: string,
  o: FindQuery,
): Promise<FriendsFindResponse> {
  const friends = (await sharingFriends(db, viewerId)).filter((f) => f.mode !== 'none');
  if (!friends.length) return { people: [], total: 0, owners: 0 };
  // "only at these companies" is core's rule (it needs core's company names), applied after the read. Those friends
  // are read apart, so rows their mode hides never take the place of rows from a friend who shares everyone. Among
  // themselves they can: with several big such networks and a common word, a row one of them allows may be past the cap
  const [known, whole, some] = await Promise.all([
    knownOnOrbit(db, viewerId, friends),
    matching(
      db,
      friends.filter((f) => f.mode === 'all'),
      o,
    ),
    matching(
      db,
      friends.filter((f) => f.mode === 'companies'),
      o,
    ),
  ]);
  const rows = underModes(friends, [...whole, ...some]);
  if (!rows.length) return { people: [], total: 0, owners: friends.length };
  const matched = new Set(rows.map((r) => r.share.person_id));
  const humans = await humansIn(db, viewerId, rows, known, o.hidden);
  let page = humans.slice(0, o.limit);
  let total = humans.length;
  // someone else who shares the same people may have an older or emptier title for them: still a way to reach them
  const shown = page.flat().map((r) => r.share);
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  const everyRow = await sharesByKeys(db, friends, {
    members: uniq(shown.map((s) => s.linkedin_member_id)),
    slugs: uniq(shown.map((s) => s.linkedin_slug?.toLowerCase())),
    emailHashes: uniq(shown.map((s) => s.email_hash)),
    names: [],
  });
  const have = new Set(shown.map((s) => s.person_id));
  const more = everyRow.filter((r) => !have.has(r.share.person_id));
  if (more.length) {
    // the new rows can also say that two of these are one human, or that the student has them after all
    const whole = await humansIn(db, viewerId, [...page.flat(), ...more], known, o.hidden);
    total -= page.length - whole.length;
    page = whole;
  }
  return { people: page.map((h) => view(h, matched)), total, owners: friends.length };
}
