/**
 * School groups on the Friends tab: everyone at one school who joined pools who they know, the way two friends do.
 * Each school is a card in its own colours (a letter on the school's colour, never its logo): who is in it, how many
 * people joining opens up, and one button. Join opens a short sheet that says what members see before anything is
 * shared; the card reads Joined the moment it is confirmed and goes back, with the reason, if the school could not
 * be checked. A joined card opens the members: ask one for an intro, invite classmates, or leave.
 */
import type {
  FriendShare,
  GroupStanding,
  SchoolGroup,
  SchoolGroupMember,
  SchoolGroupSlug,
  User,
} from '@orbit/core';
import { BadgeCheck, Check, Eye, Link2, Search, UserPlus } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import hustlersMark from '../../assets/groups/hustlers.png';
import { savedStanding } from '../../engine/community';
import { groupMembers } from '../../engine/friends';
import { Avatar, Button, ButtonLink, cx, Drawer, Input, Modal, Skeleton, Tabs } from '../../ui';
import { AskIntroBox } from './AskIntroBox';
import { NameLink } from './Discover';
import { BountiesTab, ForumTab, StandingStrip } from './GroupCommunity';

const TAP = 'pointer-coarse:min-h-11';
/** A members list longer than this gets a box to find a name in. */
export const MEMBERS_FILTER_FROM = 8;

/**
 * A group's own colours: the field, the letter on it, and the letter. A school gets colours and a letter, never its
 * logo; a group of Orbit's own may carry its own mark (`logo`, drawn in white on the field).
 */
export const SCHOOL_LOOK: Record<
  SchoolGroupSlug,
  { field: string; ink: string; letter: string; domain: string; logo?: string }
> = {
  berkeley: { field: '#003262', ink: '#FDB515', letter: 'B', domain: 'berkeley.edu' },
  stanford: { field: '#8C1515', ink: '#FFFFFF', letter: 'S', domain: 'stanford.edu' },
  hustlers: { field: '#141414', ink: '#FFFFFF', letter: 'H', domain: '', logo: hustlersMark },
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

/** The school's letter on its colour: the same square as a friend's photo in the side column. */
export function Crest({ slug, size = 48 }: { slug: SchoolGroupSlug; size?: number }) {
  const look = SCHOOL_LOOK[slug];
  return (
    <span
      className="relative shrink-0 inline-flex items-center justify-center select-none"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.25),
        background: `linear-gradient(160deg, color-mix(in srgb, ${look.field} 86%, white), ${look.field} 58%)`,
        color: look.ink,
        fontFamily: "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif",
        fontSize: Math.round(size * 0.56),
        fontWeight: 700,
        lineHeight: 1,
        boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.14), 0 1px 2px rgba(0,0,0,0.12)',
      }}
      aria-hidden
      data-testid="group-crest"
    >
      {look.logo ? (
        // the mark is black on clear: inverted, it reads white on the field
        <img
          src={look.logo}
          alt=""
          width={Math.round(size * 0.78)}
          height={Math.round(size * 0.78)}
          className="invert"
          draggable={false}
        />
      ) : (
        look.letter
      )}
    </span>
  );
}

function FaceStack({ faces }: { faces: SchoolGroup['faces'] }) {
  if (!faces.length) return null;
  return (
    <span className="flex shrink-0 -space-x-1" aria-hidden>
      {faces.slice(0, 3).map((f) => (
        <span key={f.userId} className="rounded-full ring-2 ring-canvas">
          <Avatar name={f.name} src={f.avatarUrl ?? undefined} size={20} lazy />
        </span>
      ))}
    </span>
  );
}

/** Where each group's dots sit on the rings of its picture: ring, angle in degrees, size. */
const ORBITS: Record<SchoolGroupSlug, [ring: number, angle: number, size: number][]> = {
  berkeley: [
    [0, 205, 3.5],
    [1, 338, 5],
    [1, 158, 3],
    [2, 24, 3.5],
    [2, 196, 5],
  ],
  stanford: [
    [0, 335, 3.5],
    [1, 200, 5],
    [1, 20, 3],
    [2, 162, 3.5],
    [2, 346, 5],
  ],
  hustlers: [
    [0, 25, 3.5],
    [1, 166, 5],
    [1, 322, 3],
    [2, 206, 3.5],
    [2, 14, 5],
  ],
};
const RINGS = [46, 74, 104, 138];

/** The picture on a wide card: the group's mark with people circling it, all in the group's own colour. */
function Rings({ slug }: { slug: SchoolGroupSlug }) {
  return (
    <svg
      viewBox="-120 -52 240 104"
      preserveAspectRatio="xMidYMid slice"
      className="absolute inset-0 hidden h-full w-full @xl:block"
      aria-hidden
    >
      {RINGS.map((r, i) => (
        <circle key={r} r={r} fill="none" stroke="currentColor" strokeOpacity={0.2 - i * 0.04} />
      ))}
      {ORBITS[slug].map(([ring, angle, size]) => {
        const a = (angle * Math.PI) / 180;
        const r = RINGS[ring]!;
        return (
          <circle
            key={`${ring}:${angle}`}
            cx={r * Math.cos(a)}
            cy={r * Math.sin(a)}
            r={size}
            fill="currentColor"
            fillOpacity={0.55 - ring * 0.12}
          />
        );
      })}
    </svg>
  );
}

/** Why a join did not go through, as the card keeps it: the server's words, and where to fix it. */
export interface GroupProblem {
  message: string;
  /** needs_proof: fixed in Settings; unchecked: try again */
  code?: string;
}

/**
 * One group. Wide: a white card with a picture set into its top (the mark, and people circling it), the name and who
 * is in under it, and one button across the foot. Narrow: one row, the mark on the left and the button on the right.
 */
function SchoolCard({
  group,
  problem,
  onJoin,
  onOpen,
}: {
  group: SchoolGroup;
  problem?: GroupProblem;
  onJoin: (g: SchoolGroup) => void;
  onOpen: (g: SchoolGroup) => void;
}) {
  const look = SCHOOL_LOOK[group.slug];
  const faces = facesLine(group);
  return (
    <li
      className="flex min-w-0 flex-wrap items-center gap-x-3 rounded-[16px] border border-line-2 bg-canvas p-3 transition-[border-color,box-shadow] duration-200 hover:border-line hover:shadow-[0_6px_20px_-8px_rgba(0,0,0,0.12)] @xl:flex-col @xl:flex-nowrap @xl:items-stretch @xl:p-1.5"
      data-testid="group-card"
      data-group={group.slug}
      data-joined={group.joined ? 'true' : 'false'}
    >
      <div
        className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-[11px] @xl:h-[104px] @xl:bg-[color-mix(in_srgb,currentColor_7%,white)]"
        style={{ color: look.field }}
      >
        <Rings slug={group.slug} />
        <span className="relative inline-flex rounded-[14px] @xl:ring-[3px] @xl:ring-white @xl:shadow-[0_6px_16px_-4px_rgba(0,0,0,0.18)]">
          <Crest slug={group.slug} size={48} />
        </span>
      </div>
      <div className="min-w-0 flex-1 @xl:px-2.5 @xl:pt-3">
        <h3 className="flex items-center gap-1.5 text-[15px] font-semibold leading-snug tracking-[-0.01em]">
          <span className="min-w-0 [overflow-wrap:anywhere]">{group.name}</span>
          {group.joined && (
            <span
              className="check-pop inline-flex shrink-0 items-center justify-center rounded-full bg-good text-white"
              style={{ width: 15, height: 15 }}
              title="You are in this group"
              data-testid="group-joined-mark"
            >
              <Check size={10} strokeWidth={3} aria-hidden />
              <span className="sr-only">Joined</span>
            </span>
          )}
        </h3>
        <p
          className="mt-0.5 text-[13px] leading-snug text-ink-2"
          title={groupLine(group)}
          data-testid="group-line"
        >
          {cardLine(group)}
        </p>
        {/* one quiet line on every card, so cards side by side keep the same shape: who is in, or who it is for */}
        {faces ? (
          <span
            className="mt-1.5 flex min-h-5 min-w-0 items-center gap-2 text-[12.5px] leading-snug text-ink-3"
            data-testid="group-faces"
          >
            <FaceStack faces={group.faces} />
            <span className="min-w-0 truncate" title={faces}>
              {faces}
            </span>
          </span>
        ) : (
          <span
            className="mt-1.5 flex min-h-5 items-center text-[12px] leading-snug text-ink-3 @xl:text-[12.5px]"
            data-testid="group-for"
          >
            {group.open ? 'Open to anyone on Orbit' : `For ${group.short} students and alumni`}
          </span>
        )}
      </div>
      <div className="shrink-0 @xl:mt-auto @xl:px-2.5 @xl:pb-2.5 @xl:pt-3.5">
        {group.joined ? (
          <Button
            variant="subtle"
            className={cx('rounded-[9px]! @xl:w-full', TAP)}
            onClick={() => onOpen(group)}
            data-testid="group-open"
          >
            Open
          </Button>
        ) : (
          <Button
            variant={group.yours ? 'primary' : 'secondary'}
            className={cx('rounded-[9px]! @xl:w-full', TAP)}
            onClick={() => onJoin(group)}
            data-testid="group-join"
          >
            Join
          </Button>
        )}
      </div>
      {problem && !group.joined && (
        <div
          className="mt-3 basis-full rounded-[10px] bg-warn-soft px-3 py-2.5 text-[12.5px] leading-snug text-ink @xl:mt-0 @xl:basis-auto"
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
  onJoin,
  onOpen,
}: {
  /** undefined while they load */
  groups: SchoolGroup[] | undefined;
  problems: Partial<Record<SchoolGroupSlug, GroupProblem>>;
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
            <SchoolCard key={g.slug} group={g} problem={problems[g.slug]} onJoin={onJoin} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <div className="grid grid-cols-1 gap-3 @xl:grid-cols-3" data-testid="friends-groups-loading">
          <Skeleton className="h-[86px] rounded-[16px] @xl:h-[254px]" />
          <Skeleton className="h-[86px] rounded-[16px] @xl:h-[254px]" />
          <Skeleton className="h-[86px] rounded-[16px] @xl:h-[254px]" />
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
export function memberLine(m: Pick<SchoolGroupMember, 'gradYear' | 'shares' | 'isFriend'>): string {
  const parts = [
    m.isFriend ? 'Friend' : undefined,
    m.gradYear ? `Class of '${String(m.gradYear).slice(-2)}` : undefined,
    m.shares ? `shares ${plural(m.shares, 'person', 'people')}` : 'nobody to search yet',
  ].filter(Boolean) as string[];
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

type AddState = 'none' | 'requested';
type GroupTab = 'members' | 'forums' | 'bounties';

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
}: {
  user: User;
  group: SchoolGroup | undefined;
  /** the student's standing invite link, for "Invite classmates" */
  inviteLink?: string;
  /** a join still being checked: the members are read once it settles (the card read Joined before the server did) */
  ready?: Promise<unknown>;
  onClose: () => void;
  onAsk: (member: SchoolGroupMember, target: FriendShare, note: string) => Promise<boolean>;
  /** a friend request; resolves false when it did not go */
  onAdd: (member: SchoolGroupMember) => Promise<boolean>;
  onLeave: (g: SchoolGroup) => void;
  onCopied: (ok: boolean, link: string) => void;
}) {
  const slug = group?.slug;
  const [members, setMembers] = useState<SchoolGroupMember[]>();
  const [failed, setFailed] = useState<string>();
  const [filter, setFilter] = useState('');
  const [asking, setAsking] = useState<string>();
  const [added, setAdded] = useState<Record<string, AddState>>({});
  const [leaving, setLeaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<GroupTab>('members');
  const [standing, setStanding] = useState<GroupStanding>();
  useEffect(() => {
    // the panel is mounted before it opens: read what the group list kept when a group is opened
    if (slug) void savedStanding(user.id).then((s) => setStanding((cur) => cur ?? s));
  }, [user.id, slug]);
  useEffect(() => {
    setTab('members');
    setMembers(undefined);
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
        if (r.ok) setMembers(r.value.members);
        else {
          setMembers([]);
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
          <div className="mt-4">
            <StandingStrip standing={standing} />
          </div>
          <div className="mt-3">
            <Tabs<GroupTab>
              variant="line"
              value={tab}
              onChange={setTab}
              items={[
                { value: 'members', label: group.open ? 'Members' : 'Classmates' },
                { value: 'forums', label: 'Forums' },
                { value: 'bounties', label: 'Bounties' },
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
            <ForumTab user={user} group={group} onStanding={setStanding} />
          ) : tab === 'bounties' ? (
            <BountiesTab user={user} group={group} standing={standing} onStanding={setStanding} />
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
          ) : failed ? (
            <p className="text-[13px] text-ink-2" role="alert" data-testid="group-members-failed">
              The members could not be read just now. {failed}
            </p>
          ) : !members.length ? (
            <div
              className="rounded-[12px] border border-dashed border-line px-4 py-6 text-center"
              data-testid="group-members-empty"
            >
              <div className="text-[14px] font-medium">You are the first one in</div>
              <p className="mx-auto mt-1 max-w-[34ch] text-[13px] text-ink-2">
                {group.open ? 'Each member' : 'Each classmate'} who joins adds the people they know. Send your
                link to a group chat.
              </p>
            </div>
          ) : !shown.length ? (
            <p className="text-[13px] text-ink-3" data-testid="group-members-none">
              Nobody in the group by that name.
            </p>
          ) : (
            <ul className="space-y-1" data-testid="group-members">
              {shown.map((m) => {
                const first = m.name.split(/\s+/)[0] ?? m.name;
                const state = added[m.userId] ?? 'none';
                return (
                  <li key={m.userId} data-testid="group-member" data-member-id={m.userId}>
                    <div className="flex items-center gap-3 py-1.5">
                      <Avatar name={m.name} src={m.avatarUrl ?? undefined} size={40} lazy />
                      <div className="min-w-0 flex-1">
                        <NameLink
                          to={m.personId ? `/people/${m.personId}` : undefined}
                          href={m.linkedinUrl}
                          className={cx(
                            'block truncate text-[14.5px] font-medium leading-snug',
                            (m.personId || m.linkedinUrl) && 'hover:underline underline-offset-2',
                          )}
                          testId="group-member-name"
                        >
                          {m.name}
                        </NameLink>
                        <div
                          className="text-[12.5px] leading-snug text-ink-3"
                          data-testid="group-member-line"
                        >
                          {memberLine(m)}
                        </div>
                      </div>
                      {!m.isFriend &&
                        (state === 'requested' ? (
                          <span
                            className="shrink-0 inline-flex items-center gap-1 text-[12.5px] text-ink-3"
                            data-testid="group-member-added"
                          >
                            <Check size={13} aria-hidden /> Requested
                          </span>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className={cx('shrink-0 px-2', TAP)}
                            onClick={() => void add(m)}
                            aria-label={`Add ${first} as a friend`}
                            title={`Add ${first} as a friend`}
                            data-testid="group-member-add"
                          >
                            <UserPlus size={15} aria-hidden />
                          </Button>
                        ))}
                      {m.shares > 0 && (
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
                      )}
                    </div>
                    {asking === m.userId && (
                      <div className="pb-3">
                        <AskIntroBox
                          user={user}
                          friend={{ userId: m.userId, name: m.name }}
                          onSend={(t, n) => onAsk(m, t, n)}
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
