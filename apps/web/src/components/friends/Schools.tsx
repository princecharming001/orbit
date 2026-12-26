/**
 * School groups on the Friends tab: everyone at one school who joined pools who they know, the way two friends do.
 * Each school is a card in its own colours with its seal: who is in it, how many
 * people joining opens up, and one button. Join opens a short sheet that says what members see before anything is
 * shared; the card reads Joined the moment it is confirmed and goes back, with the reason, if the school could not
 * be checked. A joined card opens the members: ask one for an intro, invite classmates, or leave.
 */
import type { FriendShare, SchoolGroup, SchoolGroupMember, SchoolGroupSlug, User } from '@orbit/core';
import { BadgeCheck, Check, Eye, Link2, Search, UserPlus } from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from 'react';
import berkeleySeal from '../../assets/groups/berkeley.webp';
import berkeleyMark from '../../assets/groups/berkeley-mark.webp';
import hustlersMark from '../../assets/groups/hustlers.png';
import stanfordSeal from '../../assets/groups/stanford.webp';
import stanfordMark from '../../assets/groups/stanford-mark.webp';
import { usePersonRow } from '../../db/rows';
import { groupMembers } from '../../engine/friends';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { useSession } from '../../state/session';
import {
  Avatar,
  Button,
  ButtonLink,
  cx,
  Drawer,
  GmailLogo,
  Input,
  LinkedInGlyph,
  Modal,
  Skeleton,
  Tabs,
} from '../../ui';
import { AskIntroBox } from './AskIntroBox';
import { NameLink } from './Discover';
import { BountiesTab } from './GroupCommunity';
import { ForumTab } from './GroupForum';

const TAP = 'pointer-coarse:min-h-11';
/** A members list longer than this gets a box to find a name in. */
export const MEMBERS_FILTER_FROM = 8;

/**
 * A group's own look: the colour of its card, its seal (a round picture, or for a group of Orbit's own a black mark
 * drawn in white on the field), and the same seal in white alone, for the large faint one behind the card.
 */
export const SCHOOL_LOOK: Record<
  SchoolGroupSlug,
  { field: string; domain: string; seal?: string; mark: string }
> = {
  berkeley: { field: '#003262', domain: 'berkeley.edu', seal: berkeleySeal, mark: berkeleyMark },
  stanford: { field: '#8C1515', domain: 'stanford.edu', seal: stanfordSeal, mark: stanfordMark },
  hustlers: { field: '#141414', domain: '', mark: hustlersMark },
};

/** "8.4K", "312", "1.2M": a count that fits on a card. */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  const [v, unit] = n < 1_000_000 ? [n / 1000, 'K'] : [n / 1_000_000, 'M'];
  return `${v >= 100 ? Math.round(v) : (Math.floor(v * 10) / 10).toFixed(1).replace(/\.0$/, '')}${unit}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${compactCount(n)} ${n === 1 ? one : many}`;

/**
 * The one line under a school's name: who is in it and what joining opens up, in the student's terms. A school that
 * is not theirs says how many are in it and nothing more.
 */
export function groupLine(
  g: Pick<SchoolGroup, 'joined' | 'members' | 'people' | 'yours' | 'short' | 'open'>,
): string {
  const others = g.joined ? Math.max(0, g.members - 1) : g.members;
  const mate = g.open ? 'member' : 'classmate';
  if (g.joined) {
    if (!others) return 'You are the first one in';
    return `You and ${plural(others, mate)}${g.people ? ` · ${plural(g.people, 'person', 'people')} to reach` : ''}`;
  }
  if (!others) return g.yours ? 'Be the first one in' : 'Nobody in yet';
  if (!g.yours) return plural(others, 'member');
  return `${plural(others, mate)}${g.people ? ` · ${plural(g.people, 'person', 'people')} to reach` : ''}`;
}

/**
 * The same, short enough to sit beside the button on a narrow card without being cut: the one fact that matters
 * most. What joining opens up when there is something to reach, else who is in.
 */
export function cardLine(g: Pick<SchoolGroup, 'joined' | 'members' | 'people' | 'yours' | 'open'>): string {
  const others = g.joined ? Math.max(0, g.members - 1) : g.members;
  if ((g.joined || g.yours) && others && g.people) return `Reach ${plural(g.people, 'person', 'people')}`;
  if (g.joined) return others ? `You and ${plural(others, 'other')}` : 'Just you so far';
  if (!others) return g.yours ? 'Be the first one in' : 'Nobody in yet';
  return plural(others, g.yours && !g.open ? 'classmate' : 'member');
}

/** "Ana, Dev and 10 others": the faces on the card, named. */
export function facesLine(g: Pick<SchoolGroup, 'faces' | 'members' | 'joined'>): string {
  const names = g.faces.slice(0, 2).map((f) => f.name.split(/\s+/)[0] ?? f.name);
  if (!names.length) return '';
  const rest = Math.max(0, (g.joined ? g.members - 1 : g.members) - names.length);
  if (!rest) return names.join(' and ');
  return `${names.join(', ')} and ${plural(rest, 'other')}`;
}

/** The group's seal, round. `onField`: on a card in the group's own colour, so it takes a ring to stand off it. */
export function Crest({
  slug,
  size = 48,
  onField,
}: {
  slug: SchoolGroupSlug;
  size?: number;
  onField?: boolean;
}) {
  const { seal, mark, field } = SCHOOL_LOOK[slug];
  return (
    <span
      className={cx(
        'relative inline-flex shrink-0 select-none items-center justify-center rounded-full',
        onField && (seal ? 'ring-2 ring-white' : 'ring-[1.5px] ring-white/55'),
      )}
      style={{ width: size, height: size, background: seal ? '#FFFFFF' : field }}
      aria-hidden
      data-testid="group-crest"
    >
      {seal ? (
        <img src={seal} alt="" width={size} height={size} className="rounded-full" draggable={false} />
      ) : (
        <>
          {!onField && (
            <span
              className="absolute rounded-full border border-white/40"
              style={{ inset: Math.max(2, Math.round(size * 0.045)) }}
            />
          )}
          {/* the mark is black on clear: inverted, it reads white on the field */}
          <img
            src={mark}
            alt=""
            width={Math.round(size * 0.68)}
            height={Math.round(size * 0.68)}
            className="invert"
            draggable={false}
          />
        </>
      )}
    </span>
  );
}

function FaceStack({ faces }: { faces: SchoolGroup['faces'] }) {
  if (!faces.length) return null;
  return (
    <span className="flex shrink-0 -space-x-1" aria-hidden>
      {faces.slice(0, 3).map((f) => (
        <span key={f.userId} className="flex rounded-full ring-[1.5px] ring-(--field)">
          <Avatar name={f.name} src={f.avatarUrl ?? undefined} size={20} lazy />
        </span>
      ))}
    </span>
  );
}

/** Why a join did not go through, as the card keeps it: the server's words, and where to fix it. */
export interface GroupProblem {
  message: string;
  /** needs_proof: fixed in Settings; unchecked: try again */
  code?: string;
}

/** Something new to read in a bounty chat here. */
const UnreadDot = ({ n, testId, className }: { n: number; testId: string; className: string }) => {
  const words = `${n} bounty chat${n === 1 ? '' : 's'} to read`;
  return (
    <span className={cx('inline-block rounded-full bg-ember', className)} title={words} data-testid={testId}>
      <span className="sr-only">{words}</span>
    </span>
  );
};

/**
 * One group: a card in its own colour, the seal on it and again, large and faint, behind. Wide: the seal at the top,
 * the name and who is in at the foot with one button beside them. Narrow: all of it in one row.
 */
function SchoolCard({
  group,
  problem,
  unread = 0,
  onJoin,
  onOpen,
}: {
  group: SchoolGroup;
  problem?: GroupProblem;
  /** bounty chats in it with something new to read */
  unread?: number;
  onJoin: (g: SchoolGroup) => void;
  onOpen: (g: SchoolGroup) => void;
}) {
  const { field, seal, mark } = SCHOOL_LOOK[group.slug];
  const faces = facesLine(group);
  const more = (group.joined ? group.members - 1 : group.members) - Math.min(3, group.faces.length);
  return (
    <li
      className="relative isolate flex min-w-0 flex-col justify-between gap-3 overflow-hidden rounded-[16px] bg-(--field) p-4 text-white transition-shadow duration-200 hover:shadow-[0_10px_24px_-10px_var(--field)] @xl:min-h-[196px]"
      style={{ '--field': field } as CSSProperties}
      data-testid="group-card"
      data-group={group.slug}
      data-joined={group.joined ? 'true' : 'false'}
    >
      <img
        src={mark}
        alt=""
        aria-hidden
        draggable={false}
        className={cx(
          'pointer-events-none absolute -z-10 max-w-none select-none',
          seal
            ? '-right-12 -top-11 h-[190px] w-[190px] opacity-[0.17]'
            : 'right-9 -top-6 h-[140px] w-[140px] opacity-15 invert @xl:-right-6 @xl:-top-5 @xl:opacity-20',
        )}
      />
      <div className="flex flex-1 items-center gap-3.5 @xl:flex-col @xl:items-stretch @xl:justify-between @xl:gap-5">
        <Crest slug={group.slug} size={60} onField />
        <div className="flex min-w-0 flex-1 items-center gap-2 @xl:flex-none @xl:items-end">
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold leading-snug tracking-[-0.01em] [overflow-wrap:break-word]">
              {/* the check follows the last word, on whichever line that lands, and never wraps off on its own */}
              {group.name.split(' ').slice(0, -1).join(' ')}{' '}
              <span className="whitespace-nowrap">
                {group.name.split(' ').at(-1)}
                {group.joined && (
                  <span
                    className="check-pop ml-1.5 inline-flex h-[15px] w-[15px] items-center justify-center rounded-full bg-white align-[0.5px] text-(--field)"
                    title="You are in this group"
                    data-testid="group-joined-mark"
                  >
                    <Check size={10} strokeWidth={3.5} aria-hidden />
                    <span className="sr-only">Joined</span>
                  </span>
                )}
              </span>
            </h3>
            <p
              className="mt-0.5 text-[13px] leading-snug text-white/75"
              title={groupLine(group)}
              data-testid="group-line"
            >
              {cardLine(group)}
            </p>
            {faces && (
              <span
                className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[12.5px] leading-snug text-white/75"
                data-testid="group-faces"
              >
                {/* the faces and how many more: names would be cut beside the button, so they are the title */}
                <span className="inline-flex items-center gap-1.5" title={faces}>
                  <FaceStack faces={group.faces} />
                  {more > 0 && <span aria-hidden>+{compactCount(more)}</span>}
                  <span className="sr-only">{faces}</span>
                </span>
              </span>
            )}
          </div>
          <Button
            variant="secondary"
            className={cx('relative shrink-0 rounded-[9px]! border-transparent! shadow-none!', TAP)}
            onClick={() => (group.joined ? onOpen(group) : onJoin(group))}
            data-testid={group.joined ? 'group-open' : 'group-join'}
          >
            {group.joined ? 'Open' : 'Join'}
            {group.joined && unread > 0 && (
              // on the corner, so the button and the words beside it keep their places
              <UnreadDot n={unread} testId="group-unread" className="absolute -right-1 -top-1 h-2.5 w-2.5" />
            )}
          </Button>
        </div>
      </div>
      {problem && !group.joined && (
        <div
          className="rounded-[10px] bg-warn-soft px-3 py-2.5 text-[12.5px] leading-snug text-ink"
          role="alert"
          data-testid="group-problem"
        >
          {problem.message}
          <span className="mt-2 flex items-center gap-2">
            {problem.code === 'unchecked' ? (
              <Button size="sm" variant="secondary" className={TAP} onClick={() => onJoin(group)}>
                Try again
              </Button>
            ) : (
              <ButtonLink
                to="/settings/integrations"
                size="sm"
                className={TAP}
                data-testid="group-problem-settings"
              >
                Open Settings
              </ButtonLink>
            )}
          </span>
        </div>
      )}
    </li>
  );
}

/** The cards. Hidden while there is nothing to show (the list could not be read): the tab works without it. */
export function SchoolsSection({
  groups,
  problems,
  unread,
  onJoin,
  onOpen,
}: {
  /** undefined while they load */
  groups: SchoolGroup[] | undefined;
  problems: Partial<Record<SchoolGroupSlug, GroupProblem>>;
  /** bounty chats to read, by group */
  unread?: Partial<Record<SchoolGroupSlug, number>>;
  onJoin: (g: SchoolGroup) => void;
  onOpen: (g: SchoolGroup) => void;
}) {
  if (groups && !groups.length) return null;
  return (
    <section data-testid="friends-groups" id="friends-groups" className="@container scroll-mt-6">
      <div className="mb-3">
        <h2 className="text-[16px] font-semibold">Groups</h2>
        <p className="text-[13px] text-ink-3">Members pool who they know, so everyone finds more intros.</p>
      </div>
      {groups ? (
        <ul className="grid grid-cols-1 gap-3 @xl:grid-cols-3">
          {groups.map((g) => (
            <SchoolCard
              key={g.slug}
              group={g}
              problem={problems[g.slug]}
              unread={unread?.[g.slug]}
              onJoin={onJoin}
              onOpen={onOpen}
            />
          ))}
        </ul>
      ) : (
        <div className="grid grid-cols-1 gap-3 @xl:grid-cols-3" data-testid="friends-groups-loading">
          <Skeleton className="h-[92px] rounded-[16px] @xl:h-[196px]" />
          <Skeleton className="h-[92px] rounded-[16px] @xl:h-[196px]" />
          <Skeleton className="h-[92px] rounded-[16px] @xl:h-[196px]" />
        </div>
      )}
    </section>
  );
}

function Point({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-canvas-2 text-ink-2">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[14px] font-medium leading-snug">{title}</span>
        <span className="block text-[13px] leading-snug text-ink-2">{children}</span>
      </span>
    </li>
  );
}

/**
 * Before joining: what members see, what the student gets, and how Orbit knows they are at the school. Nothing is
 * shared until Join here. With nothing to check against yet, the one button goes to Settings instead.
 */
export function JoinGroupSheet({
  group,
  onConfirm,
  onClose,
}: {
  group: SchoolGroup | undefined;
  onConfirm: (g: SchoolGroup) => void;
  onClose: () => void;
}) {
  if (!group) return null;
  const { domain } = SCHOOL_LOOK[group.slug];
  const others = group.members;
  return (
    <Modal open onClose={onClose} title={`Join ${group.name}`} width={460}>
      <div data-testid="group-join-sheet">
        <div className="flex items-center gap-3.5">
          <Crest slug={group.slug} size={52} />
          <div className="min-w-0">
            <div className="text-[16px] font-semibold leading-snug">{group.name} on Orbit</div>
            <div className="text-[13px] text-ink-2">
              {group.open ? 'Open to anyone on Orbit' : `For ${group.short} students and alumni`}
            </div>
          </div>
        </div>
        <ul className="mt-5 space-y-4">
          <Point icon={<Eye size={15} aria-hidden />} title="Members see who you know">
            Name, title, company and LinkedIn. Never your emails, notes, messages or anyone you hid.
          </Point>
          <Point icon={<Search size={15} aria-hidden />} title="You see who they know">
            {others > 0 && group.people > 0
              ? `Find intros through ${plural(group.people, 'person', 'people')} across ${plural(others, group.open ? 'member' : 'classmate')}. You ask, they decide.`
              : `As ${group.open ? 'members' : 'classmates'} join, the people they know become intros you can ask for. You ask, they decide.`}
          </Point>
          <Point
            icon={<BadgeCheck size={15} aria-hidden />}
            title={
              group.proof === 'open'
                ? 'No school check'
                : group.proof === 'email'
                  ? `Checked with your ${domain} email`
                  : `First, show you are at ${group.short}`
            }
          >
            <span data-testid="group-join-proof">
              {group.proof === 'open'
                ? 'Anyone on Orbit can join, so anyone who joins sees who you know.'
                : group.proof === 'email'
                  ? 'Only people at the school get in.'
                  : `Connect your ${domain} Google account in Settings. Then join here. A school on LinkedIn is not enough.`}
            </span>
          </Point>
        </ul>
        <p className="mt-5 text-[12.5px] text-ink-3">Leave any time. It ends both ways at once.</p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button variant="ghost" className={TAP} onClick={onClose}>
            Not now
          </Button>
          {group.proof === 'none' ? (
            <ButtonLink
              to="/settings/integrations"
              variant="primary"
              className={TAP}
              data-testid="group-join-settings"
            >
              Open Settings
            </ButtonLink>
          ) : (
            <Button
              variant="primary"
              className={TAP}
              onClick={() => onConfirm(group)}
              data-testid="group-join-confirm"
            >
              Join {group.name}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** The grey line under a member's name. */
export function memberLine(
  m: Pick<SchoolGroupMember, 'gradYear' | 'shares' | 'isFriend'> & { network?: number },
): string {
  const parts = [
    m.isFriend ? 'Friend' : undefined,
    m.gradYear ? `Class of '${String(m.gradYear).slice(-2)}` : undefined,
    m.network !== undefined
      ? m.network
        ? plural(m.network, 'connection')
        : 'no network yet'
      : m.shares
        ? `shares ${plural(m.shares, 'person', 'people')}`
        : 'nobody to search yet',
  ].filter(Boolean) as string[];
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/**
 * One person in a group, a row like a team directory's: their photo, their name (opening their record or LinkedIn),
 * the size of their network, then Add as a friend and whatever else the row offers (Ask), and the LinkedIn and Gmail
 * marks at the right edge, on every row: grey, and not pressable, where there is no link or address yet. The student's own row says You and offers nothing to themselves.
 */
function MemberRow({
  m,
  me,
  added,
  onAdd,
  first,
  extra,
}: {
  m: SchoolGroupMember;
  me?: boolean;
  added?: boolean;
  onAdd?: () => void;
  first?: string;
  extra?: ReactNode;
}) {
  const who = first ?? m.name.split(/\s+/)[0] ?? m.name;
  // the student's own link is in their profile, and someone already in their People has an address there
  const { user } = useSession();
  const known = usePersonRow(m.personId);
  const linkedinUrl = m.linkedinUrl ?? (me ? user?.linkedinUrl : known?.linkedinUrl);
  const email = m.email ?? known?.primaryEmail;
  const none =
    'inline-flex h-9 w-9 shrink-0 items-center justify-center pointer-coarse:h-11 pointer-coarse:w-11';
  const mark = `${none} rounded-[8px] transition-colors hover:bg-canvas-2`;
  return (
    <>
      <div className="flex items-center gap-3 py-1.5">
        <Avatar name={m.name} src={m.avatarUrl ?? undefined} size={40} lazy />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <NameLink
              to={m.personId ? `/people/${m.personId}` : undefined}
              href={linkedinUrl}
              className={cx(
                'block truncate text-[14.5px] font-medium leading-snug',
                (m.personId || linkedinUrl) && 'hover:underline underline-offset-2',
              )}
              testId="group-member-name"
            >
              {m.name}
            </NameLink>
            {me && (
              <span className="shrink-0 rounded-full bg-canvas-2 px-1.5 py-px text-[11px] text-ink-3">
                You
              </span>
            )}
          </div>
          <div
            className="truncate text-[12.5px] leading-snug text-ink-3 tabular"
            data-testid="group-member-line"
          >
            {memberLine(m)}
          </div>
        </div>
        {/* what the row offers first, then LinkedIn and Gmail at the right edge, on every row, so they form a column */}
        <div className="-mr-2 flex shrink-0 items-center">
          {me || m.isFriend ? null : added ? (
            <span
              className={cx(mark, 'text-ink-3')}
              title="Friend request sent"
              data-testid="group-member-added"
            >
              <Check size={17} aria-hidden />
              <span className="sr-only">Friend request sent</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={onAdd}
              className={cx(mark, 'text-ink-2 hover:text-ink')}
              aria-label={`Add ${who} as a friend`}
              title={`Add ${who} as a friend`}
              data-testid="group-member-add"
            >
              <UserPlus size={17} aria-hidden />
            </button>
          )}
          {extra && <div className="mx-1.5 flex shrink-0">{extra}</div>}
          {linkedinUrl ? (
            <a
              href={linkedinUrl}
              target="_blank"
              rel="noreferrer"
              className={mark}
              aria-label={me ? 'Your LinkedIn' : `${who} on LinkedIn`}
              title={me ? 'Your LinkedIn' : `${who} on LinkedIn`}
              data-testid="group-member-linkedin"
            >
              <LinkedInGlyph size={17} />
            </a>
          ) : (
            <span
              className={none}
              title={me ? 'No LinkedIn link in your profile yet' : 'No LinkedIn link yet'}
            >
              <LinkedInGlyph size={17} muted />
            </span>
          )}
          {email ? (
            <a
              href={`mailto:${email}`}
              className={mark}
              aria-label={me ? `Your email, ${email}` : `Email ${who} at ${email}`}
              title={email}
              data-testid="group-member-email"
            >
              <GmailLogo size={18} />
            </a>
          ) : (
            <span className={none} title={`${who} has not shared an email`}>
              <GmailLogo size={18} muted />
            </span>
          )}
        </div>
      </div>
    </>
  );
}

type AddState = 'none' | 'requested';
export type GroupTab = 'members' | 'forums' | 'bounties';

/**
 * The members of a group the student is in: whoever shares the most first, each with Ask (the same box a friend's
 * row opens, written in place) and, for someone who is not a friend yet, Add. Under them, the invite link and Leave,
 * which asks once before it runs.
 */
export function GroupMembersPanel({
  user,
  group,
  inviteLink,
  ready,
  onClose,
  onAsk,
  onAdd,
  onLeave,
  onCopied,
  onOpenAsks,
  openOn,
  openBounty,
  openChat,
  unread = 0,
}: {
  user: User;
  group: SchoolGroup | undefined;
  /** the student's standing invite link, for "Invite classmates" */
  inviteLink?: string;
  /** a join still being checked: the members are read once it settles (the card read Joined before the server did) */
  ready?: Promise<unknown>;
  onClose: () => void;
  onAsk: (
    member: Pick<SchoolGroupMember, 'userId' | 'name'>,
    target: FriendShare,
    note: string,
    linkedin: boolean,
  ) => Promise<boolean>;
  /** a friend request; resolves false when it did not go */
  onAdd: (member: Pick<SchoolGroupMember, 'userId' | 'name'>) => Promise<boolean>;
  onLeave: (g: SchoolGroup) => void;
  onCopied: (ok: boolean, link: string) => void;
  /** to the asks waiting on the student, on the page under the drawer */
  onOpenAsks: () => void;
  /** the tab it opens on; Members without one */
  openOn?: GroupTab;
  /** a bounty to show first */
  openBounty?: string;
  /** a bounty's chat to open */
  openChat?: string;
  /** bounty chats here with something new to read */
  unread?: number;
}) {
  const slug = group?.slug;
  // the members as they were when this group was last open in this visit, here at once and read again behind. Kept
  // in memory only: who is in a group is theirs to change
  const [kept, setKept, , forget] = useLastAnswer<{ members: SchoolGroupMember[]; self?: SchoolGroupMember }>(
    slug ? `group:members:${user.id}:${slug}` : undefined,
    { visitOnly: true },
  );
  const members = kept?.members;
  const self = kept?.self;
  const [failed, setFailed] = useState<string>();
  const [filter, setFilter] = useState('');
  const [asking, setAsking] = useState<string>();
  const [added, setAdded] = useState<Record<string, AddState>>({});
  const [leaving, setLeaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<GroupTab>(openOn ?? 'members');
  useEffect(() => {
    setTab(openOn ?? 'members');
    setFailed(undefined);
    setFilter('');
    setAsking(undefined);
    setLeaving(false);
    setCopied(false);
    if (!slug) return;
    let live = true;
    const read = () => (live ? groupMembers(user, slug) : undefined);
    void Promise.resolve(ready)
      .then(read, read)
      .then((r) => {
        if (!live || !r) return;
        if (r.ok) setKept({ members: r.value.members, self: r.value.self });
        else {
          // members that could not be read are not shown from memory, now or the next time: the line says so
          forget();
          setFailed(r.message);
        }
      });
    return () => {
      live = false;
    };
  }, [user.id, slug]);
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? (members ?? []).filter((m) => m.name.toLowerCase().includes(q)) : (members ?? []);
  }, [members, filter]);
  if (!group) return null;
  const add = async (m: SchoolGroupMember) => {
    // reads as sent the moment it is pressed; a refusal puts the button back
    setAdded((a) => ({ ...a, [m.userId]: 'requested' }));
    if (!(await onAdd(m))) setAdded((a) => ({ ...a, [m.userId]: 'none' }));
  };
  const copy = async () => {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      onCopied(true, inviteLink);
    } catch {
      onCopied(false, inviteLink);
    }
  };
  return (
    <Drawer open onClose={onClose} title={group.name} width={480} flush testId="group-members-panel">
      <div className="flex min-h-full flex-col">
        <div className="px-5 pt-5">
          <div className="flex items-center gap-3.5">
            <Crest slug={group.slug} size={52} />
            <div className="min-w-0">
              <div className="text-[16px] font-semibold leading-snug">{group.name}</div>
              <div className="text-[13px] text-ink-2" data-testid="group-members-line">
                {groupLine(group)}
              </div>
            </div>
          </div>
          <div className="mt-3">
            <Tabs<GroupTab>
              variant="line"
              value={tab}
              onChange={setTab}
              items={[
                { value: 'members', label: group.open ? 'Members' : 'Classmates' },
                { value: 'forums', label: 'Forums' },
                {
                  value: 'bounties',
                  label: 'Bounties',
                  mark: unread > 0 && (
                    <UnreadDot
                      n={unread}
                      testId="group-bounties-unread"
                      className="ml-1.5 h-[7px] w-[7px] align-middle"
                    />
                  ),
                },
              ]}
            />
          </div>
          {tab === 'members' && (members?.length ?? 0) >= MEMBERS_FILTER_FROM && (
            <Input
              className="mt-1"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={group.open ? 'Find a member' : 'Find a classmate'}
              aria-label={group.open ? 'Find a member' : 'Find a classmate'}
              data-testid="group-members-filter"
            />
          )}
        </div>
        <div className="flex-1 px-5 py-4">
          {tab === 'forums' ? (
            <ForumTab user={user} group={group} />
          ) : tab === 'bounties' ? (
            <BountiesTab
              user={user}
              group={group}
              people={{ onAsk, onAdd, onOpenAsks }}
              openBounty={openBounty}
              openChat={openChat}
            />
          ) : failed ? (
            <p className="text-[13px] text-ink-2" role="alert" data-testid="group-members-failed">
              The members could not be read just now. {failed}
            </p>
          ) : !members ? (
            <div className="space-y-4" data-testid="group-members-loading">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="h-10 w-10 rounded-full" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-36" />
                    <Skeleton className="h-3 w-48" />
                  </div>
                </div>
              ))}
            </div>
          ) : !members.length ? (
            <div>
              {self && (
                <ul className="mb-3" data-testid="group-members">
                  <li data-testid="group-member" data-member-id={self.userId} data-me="true">
                    <MemberRow m={self} me />
                  </li>
                </ul>
              )}
              <div
                className="rounded-[12px] border border-dashed border-line px-4 py-6 text-center"
                data-testid="group-members-empty"
              >
                <div className="text-[14px] font-medium">You are the first one in</div>
                <p className="mx-auto mt-1 max-w-[34ch] text-[13px] text-ink-2">
                  {group.open ? 'Each member' : 'Each classmate'} who joins adds the people they know. Send
                  your link to a group chat.
                </p>
              </div>
            </div>
          ) : !shown.length ? (
            <p className="text-[13px] text-ink-3" data-testid="group-members-none">
              Nobody in the group by that name.
            </p>
          ) : (
            <ul className="space-y-1" data-testid="group-members">
              {self && !filter.trim() && (
                <li data-testid="group-member" data-member-id={self.userId} data-me="true">
                  <MemberRow m={self} me />
                </li>
              )}
              {shown.map((m) => {
                const first = m.name.split(/\s+/)[0] ?? m.name;
                const state = added[m.userId] ?? 'none';
                return (
                  <li key={m.userId} data-testid="group-member" data-member-id={m.userId}>
                    <MemberRow
                      m={m}
                      added={state === 'requested'}
                      onAdd={() => void add(m)}
                      first={first}
                      extra={
                        m.shares > 0 && (
                          <Button
                            size="sm"
                            variant={asking === m.userId ? 'subtle' : 'secondary'}
                            className={cx('shrink-0', TAP)}
                            onClick={() => setAsking((a) => (a === m.userId ? undefined : m.userId))}
                            aria-expanded={asking === m.userId}
                            data-testid="group-member-ask"
                          >
                            Ask
                          </Button>
                        )
                      }
                    />
                    {asking === m.userId && (
                      <div className="pb-3">
                        <AskIntroBox
                          user={user}
                          friend={{ userId: m.userId, name: m.name }}
                          onSend={(t, n, li) => onAsk(m, t, n, li)}
                          onClose={() => setAsking(undefined)}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="sticky bottom-0 border-t border-line-2 bg-canvas px-5 py-3">
          {leaving ? (
            <div data-testid="group-leave-ask">
              <p className="text-[13px] text-ink">
                Leave {group.name}? Members stop seeing your people, and you stop seeing theirs.
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <Button
                  size="sm"
                  variant="danger"
                  className={TAP}
                  onClick={() => onLeave(group)}
                  data-testid="group-leave-confirm"
                >
                  Leave group
                </Button>
                <Button size="sm" variant="ghost" className={TAP} onClick={() => setLeaving(false)}>
                  Stay
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                className={TAP}
                onClick={() => void copy()}
                disabled={!inviteLink}
                data-testid="group-invite"
              >
                {copied ? <Check size={14} aria-hidden /> : <Link2 size={14} aria-hidden />}
                {copied ? 'Link copied' : group.open ? 'Invite people' : 'Invite classmates'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={cx('ml-auto', TAP)}
                onClick={() => setLeaving(true)}
                data-testid="group-leave"
              >
                Leave
              </Button>
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}
