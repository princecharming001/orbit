/**
 * Friends (plan 29 Part A, §A1; laid out again in the plan 37 follow-up): two Orbit users share who they know as signal,
 * never content. The main column finds friends: a search for someone on Orbit, people on Orbit the student may know
 * (Add), and people in their People worth inviting (Invite). The side column holds the invite link for a group chat
 * (Copy, and Reset link behind a question), requests waiting on the student, the ones they sent, and their friends
 * with where each one's network stands. Below the grids: each friend's row (ask for an intro, what you share, end),
 * the asks, and what you share. An account feature: in local mode the page is one paragraph and the Google sign-in.
 */
import type {
  Friend,
  FriendIntroAsk,
  FriendInvite,
  FriendShare,
  FriendShareMode,
  FriendSuggestion,
  InviteSuggestion,
  SchoolGroup,
  SchoolGroupMember,
  SchoolGroupSlug,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { SearchX, Users } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { AskIntroBox } from '../components/friends/AskIntroBox';
import { AsksCard } from '../components/friends/AsksCard';
import {
  FriendSearch,
  GhostTiles,
  GRID,
  InviteTile,
  SuggestionTile,
  TileSection,
  type TileState,
} from '../components/friends/Discover';
import { FriendNetwork, networkTitle } from '../components/friends/FriendNetwork';
import { FriendRow } from '../components/friends/FriendRow';
import { InviteBox } from '../components/friends/InviteBox';
import { inviteCodeProblem } from '../components/friends/inviteCode';
import { type Picked, pickFriend } from '../components/friends/NetworkPicker';
import {
  FriendsListSection,
  InviteLinkSection,
  RequestedSection,
  RequestsSection,
} from '../components/friends/Rail';
import {
  GroupMembersPanel,
  type GroupProblem,
  type GroupTab,
  type JoinBusy,
  SchoolsSection,
} from '../components/friends/Schools';
import { FriendSharePreview } from '../components/friends/SharePreview';
import { db } from '../db/schema';
import { groupOfChat } from '../engine/bounties';
import { catchUpBountyLines, unreadByGroup } from '../engine/bountyChats';
import {
  acceptFriend,
  askFriendForIntro,
  askNotSentWhy,
  askSaid,
  declineFriend,
  endFriendship,
  FRIENDS_EMPTY,
  finishSchoolJoin,
  friendsAvailable,
  inviteFriend,
  inviteLink,
  invitePerson,
  joinGroup,
  leaveGroup,
  listAsks,
  listFriends,
  listGroups,
  previewShares,
  requestFriend,
  respondToAsk,
  searchOrbit,
  sendAskOnLinkedIn,
  setShareMode,
  suggestFriends,
} from '../engine/friends';
import { CONNECT_PARAMS, schoolBeingChecked, startSchoolCheck } from '../engine/googleConnect';
import { instant, liveValue, saveLatest } from '../engine/instant';
import { isAccountMode, startGoogleSignIn } from '../integrations/orbitApi';
import { keepAnswer, lastAnswer, readLastAnswer } from '../lib/lastAnswer';
import { useSession } from '../state/session';
import { useLive } from '../state/useLive';
import { useViewState } from '../state/viewState';
import { Button, Card, Drawer, PageHeader, StateCard, useToast, useWorking } from '../ui';

const TAP = 'pointer-coarse:min-h-11';

function Section({
  title,
  children,
  testId,
  id,
}: {
  title: string;
  children: React.ReactNode;
  testId: string;
  id?: string;
}) {
  return (
    <section data-testid={testId} id={id} className="scroll-mt-6">
      <h2 className="text-[16px] font-semibold mb-3">{title}</h2>
      {children}
    </section>
  );
}

/**
 * Local mode, or an account-capable build before sign-in: one calm line and one button that matches it. With an
 * account to make, the sign-in (Friends is not in the nav without one, so this is reached by a link); with none (this
 * copy keeps everything on the device), the line says what Friends is and that it needs an account, and the button
 * goes where the student can still look for an intro: the Map (NU-15, F-23).
 */
function NeedsAccount() {
  return (
    <>
      <PageHeader title="Friends" />
      {isAccountMode() ? (
        <StateCard
          tone="locked"
          size="page"
          icon={Users}
          title="Friends needs an Orbit account"
          body={FRIENDS_EMPTY}
          action={{
            label: 'Continue with Google',
            onClick: () => startGoogleSignIn(),
            testId: 'ob-google-signin',
          }}
          bodyTestId="friends-needs-account"
        />
      ) : (
        <StateCard
          tone="locked"
          size="page"
          icon={Users}
          title="Friends needs an Orbit account"
          body="Friends is how you share your network with people you trust and find intros through theirs. It needs an Orbit account, and this copy keeps everything on your device. You can still look for an intro on the Map."
          action={{ label: 'Find an intro on the Map', to: '/map', testId: 'friends-open-map' }}
          bodyTestId="friends-needs-account"
          testId="friends-no-server"
        />
      )}
    </>
  );
}

/** Requests answered on this device whose answer is still on its way: out of the list on every page until it is back. */
const answered = liveValue<ReadonlySet<string>>(new Set());
const answerRequest = (id: string) => {
  answered.set((was) => new Set([...was, id]));
  return () => answered.set((was) => new Set([...was].filter((x) => x !== id)));
};

type Suggested = {
  onOrbit: FriendSuggestion[];
  toInvite: InviteSuggestion[];
  moreOnOrbit?: boolean;
  moreToInvite?: boolean;
};
/** What the tab last showed: it opens with this, and the server's answers replace it as they come. */
type LastFriends = {
  pending: FriendInvite[];
  preview?: { mode: FriendShareMode; domains: string[]; total: number };
  suggested?: Suggested;
  groups?: SchoolGroup[];
  link?: string;
};

export function FriendsPage() {
  const { user, settings } = useSession();
  const toast = useToast();
  const working = useWorking();
  const [params, setParams] = useSearchParams();
  const { code } = useParams();
  const codeProblem = inviteCodeProblem(code);
  const [codeError, setCodeError] = useState<string>();
  const lastKey = `friends:${user?.id ?? ''}`;
  const [last] = useState(() => lastAnswer<LastFriends>(lastKey));
  const [loaded, setLoaded] = useState(!!last);
  const [invites, setPending] = useState<FriendInvite[]>(last?.pending ?? []);
  const gone = useLive(answered);
  const pending = useMemo(() => invites.filter((i) => !gone.has(i.id)), [invites, gone]);
  // what the student shares by default: the mode and the count, never the rows (a friend's own view is read when
  // "What you share with Ana" opens)
  const [preview, setPreview] = useState(last?.preview);
  const [asking, setAsking] = useState<{ friend: Friend; target?: string }>();
  const [seeing, setSeeing] = useState<Friend>();
  // the people whose networks are being searched, one friend at first
  const [networkOf, setNetworkOf] = useState<Picked[]>([]);
  const searchNetwork = (f: Friend) => setNetworkOf([pickFriend(f)]);
  const userId = user?.id ?? '';
  const available = friendsAvailable(user);

  const friends = useLiveQuery(
    () => (userId ? db.friends.where('ownerId').equals(userId).sortBy('name') : []),
    [userId],
    [] as Friend[],
  );
  const asks = useLiveQuery(
    () => (userId ? db.friendAsks.where('ownerId').equals(userId).toArray() : []),
    [userId],
    [],
  );
  const received = useMemo(
    () =>
      asks
        .filter((a) => a.friendUserId === userId)
        .sort(
          (a, b) =>
            Number(a.status !== 'asked') - Number(b.status !== 'asked') ||
            b.createdAt.localeCompare(a.createdAt),
        ),
    [asks, userId],
  );
  const mine = useMemo(
    () => asks.filter((a) => a.askerUserId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [asks, userId],
  );
  // finding friends (plan 37 follow-up)
  const [suggested, setSuggested] = useState(last?.suggested);
  const [tiles, setTiles] = useState<Record<string, TileState>>({});
  // the search and what it found are kept while the student is away (state/viewState)
  const [query, setQuery] = useViewState(`friends:q:${user?.id ?? ''}`, '');
  const [results, setResults] = useViewState<FriendSuggestion[] | undefined>(
    `friends:found:${user?.id ?? ''}`,
    undefined,
  );
  const [link, setLink] = useState(last?.link);
  // school groups: the cards, the joins on their way, the one opened (its members), and why a join failed
  const [groups, setGroups] = useState(last?.groups);
  const [joinBusy, setJoinBusy] = useState<Partial<Record<SchoolGroupSlug, JoinBusy>>>(() => {
    const slug = params.get('connect') ? schoolBeingChecked() : undefined;
    return slug ? { [slug]: 'checking' } : {};
  });
  const [openGroup, setOpenGroup] = useState<SchoolGroupSlug>();
  /** where the drawer opens: a tab, and a bounty or a bounty's chat in it */
  type OpenOn = { tab: GroupTab; bounty?: string; chat?: string };
  const [openOn, setOpenOn] = useState<OpenOn>();
  const openAt = (slug: SchoolGroupSlug, on?: OpenOn) => {
    toast.dismiss(joinToast.current ?? -1);
    setOpenOn(on);
    setOpenGroup(slug);
  };
  const [groupProblems, setGroupProblems] = useState<Partial<Record<SchoolGroupSlug, GroupProblem>>>({});
  // the "You are in" toast, taken down when the members open (it would sit on their Invite and Leave) or the join fails
  const joinToast = useRef<number | undefined>(undefined);
  // a join still being checked on the server: the members are read once it has settled, never before
  const joinsPending = useRef<Partial<Record<SchoolGroupSlug, Promise<unknown>>>>({});
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);
  const searchSeq = useRef(0);
  const tile = (id: string, state: TileState) => setTiles((t) => ({ ...t, [id]: state }));
  // what a new friend sees: what the student chose, and the whole network until they have
  const mode: FriendShareMode = preview?.mode ?? settings?.friendShareMode ?? 'all';
  const domains = preview?.domains ?? settings?.friendShareDomains ?? [];

  // the first opening of this visit: what the tab showed last time, wherever the server has not answered yet
  const heard = useRef(false);
  useEffect(() => {
    if (last || !userId || !available) return;
    let live = true;
    void readLastAnswer<LastFriends>(lastKey).then((l) => {
      if (!live || !l) return;
      if (!heard.current) {
        setPending(l.pending);
        setLoaded(true);
      }
      setPreview((now) => now ?? l.preview);
      setSuggested((now) => now ?? l.suggested);
      setGroups((now) => now ?? l.groups);
      setLink((now) => now ?? l.link);
    });
    return () => {
      live = false;
    };
  }, [lastKey, available]);
  useEffect(() => {
    if (heard.current && userId)
      keepAnswer<LastFriends>(lastKey, { pending, preview, suggested, groups, link });
  }, [lastKey, pending, preview, suggested, groups, link]);

  const refresh = async () => {
    if (!user || !available) return;
    const [f, p] = await Promise.all([listFriends(user), previewShares(user, undefined, { limit: 0 })]);
    if (f.ok) {
      heard.current = true;
      setPending(f.value.pending);
    } else if (f.reason !== 'network') toast.push({ text: f.message, tone: 'bad' });
    if (p.ok) setPreview({ mode: p.value.mode, domains: p.value.companyDomains, total: p.value.total });
    await listAsks(user);
    setLoaded(true);
  };
  useEffect(() => {
    void refresh();
  }, [userId, available]);
  // who to add and who to invite, and the standing link, once per visit
  useEffect(() => {
    if (!user || !available) return;
    let live = true;
    void suggestFriends(user).then((r) => {
      if (!live) return;
      // a list that could not be read leaves the one from last time standing
      setSuggested((now) => (r.ok ? r.value : (now ?? { onOrbit: [], toInvite: [] })));
    });
    void inviteLink(user).then((r) => live && r.ok && setLink(r.value.link));
    // the school groups; a list that cannot be read leaves the section out, the rest of the tab works without it
    void listGroups(user).then((r) => live && setGroups((now) => (r.ok ? r.value : (now ?? []))));
    return () => {
      live = false;
    };
  }, [userId, available]);

  // "Ask Ana" from the Map or a company page: the ask box opens for that friend with the person filled in
  useEffect(() => {
    const askFor = params.get('ask');
    if (!askFor || !friends.length) return;
    const f = friends.find((x) => x.userId === askFor);
    if (f) setAsking({ friend: f, target: params.get('target') ?? undefined });
    // the link is used up in place, so Back from here leaves Friends and does not ask again
    setParams(
      (p) => {
        p.delete('ask');
        p.delete('target');
        return p;
      },
      { replace: true },
    );
    // the box sits in the friend's row, further down the page: bring it into view
    if (f)
      window.setTimeout(() => {
        document
          .querySelector<HTMLElement>('[data-testid="friend-ask-box"]')
          ?.scrollIntoView({ block: 'center' });
      }, 60);
  }, [params, friends]);

  // back from Google with a school address (?connect=…): the server says whether it is one, and the card follows
  const checked = params.get('connect');
  useEffect(() => {
    if (!checked || !user || !available) return;
    // used up in place, so a reload does not ask again
    setParams(
      (p) => {
        for (const k of CONNECT_PARAMS) p.delete(k);
        return p;
      },
      { replace: true },
    );
    void finishSchoolJoin(user, checked).then(({ group: slug, problem, groups: now }) => {
      setJoinBusy({});
      if (now) setGroups(now);
      const name = now?.find((g) => g.slug === slug)?.name ?? 'the group';
      if (!problem)
        return void (joinToast.current = toast.push({
          text: `You are in ${name}.`,
          tone: 'good',
          ttl: 7000,
        }));
      if (slug && onPage.current) setGroupProblems((p) => ({ ...p, [slug]: { message: problem } }));
      else toast.push({ text: problem, tone: 'bad', ttl: 12_000 });
    });
  }, [checked, userId, available]);
  // Back from Google's screen without an answer: the browser may show this page as it was left, still opening
  useEffect(() => {
    const back = (e: PageTransitionEvent) => e.persisted && setJoinBusy({});
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
  const prove = (g: SchoolGroup) => {
    setGroupProblems((p) => ({ ...p, [g.slug]: undefined }));
    setJoinBusy({ [g.slug]: 'opening' });
    void startSchoolCheck(g.slug)
      .catch(() => 'Google could not be opened. Try again in a minute.')
      .then((problem) => {
        if (!problem) return;
        setJoinBusy({});
        setGroupProblems((p) => ({ ...p, [g.slug]: { message: problem } }));
      });
  };

  // a bounty from a link (?group=stanford&bounty=…): the group's drawer on that bounty, once the groups are known
  useEffect(() => {
    const slug = params.get('group') as SchoolGroupSlug | null;
    if (!slug || !groups) return;
    if (groups.some((g) => g.slug === slug && g.joined))
      openAt(slug, { tab: 'bounties', bounty: params.get('bounty') ?? undefined });
    setParams(
      (p) => {
        p.delete('group');
        p.delete('bounty');
        return p;
      },
      { replace: true },
    );
  }, [params, groups]);
  // a bounty chat from an email (?chat=…): its group's drawer, with that chat open
  useEffect(() => {
    const chat = params.get('chat');
    if (!chat || !groups || !user) return;
    setParams(
      (p) => {
        p.delete('chat');
        return p;
      },
      { replace: true },
    );
    void groupOfChat(user, chat).then((slug) => {
      if (slug && groups.some((g) => g.slug === slug && g.joined)) openAt(slug, { tab: 'bounties', chat });
      else toast.push({ text: 'That chat is not here anymore.', tone: 'neutral' });
    });
  }, [params, groups]);
  useEffect(() => {
    if (user) void catchUpBountyLines(user);
  }, [user?.id]);
  const unread: Awaited<ReturnType<typeof unreadByGroup>> =
    useLiveQuery(async () => (user ? unreadByGroup(user.id) : {}), [user?.id]) ?? {};

  if (!user) return null;
  if (!available) return <NeedsAccount />;

  const invite = async (email?: string) => {
    const r = await inviteFriend(user, email);
    if (!r.ok) {
      toast.push({ text: r.message, tone: 'bad' });
      return undefined;
    }
    await refresh();
    const { link, status, already, via, notSent } = r.value;
    return { link, status, already, via, notSent };
  };
  const search = async (q: string) => {
    setQuery(q);
    const seq = ++searchSeq.current;
    if (q.length < 2) return setResults(undefined);
    const r = await searchOrbit(user, q);
    if (seq !== searchSeq.current) return;
    setResults(r.ok ? r.value : []);
  };
  // the request reads as sent the moment it is pressed; a refusal puts the tile back and says why
  const add = async (s: FriendSuggestion) => {
    tile(s.userId, 'requested');
    toast.push({
      text: `Request sent to ${s.name.split(' ')[0]}. Nothing is shared until they accept.`,
      tone: 'good',
    });
    const r = await requestFriend(user, s.userId).catch((e: unknown) => ({
      ok: false as const,
      message: e instanceof Error ? e.message : 'Try again.',
    }));
    if (!r.ok) {
      tile(s.userId, 'none');
      return void toast.push({
        text: `Your request to ${s.name.split(' ')[0]} did not go. ${r.message}`,
        tone: 'bad',
      });
    }
    // they show under Requested from here on
    await refresh();
  };
  /** "You and Ana are friends on Orbit now.", and what the student shares with them, so it is never a surprise */
  const friendsNow = (name: string) =>
    `You and ${name} are friends on Orbit now.${mode === 'none' ? ` You share no one with ${name.split(' ')[0]} yet.` : ''}`;
  const acceptSuggested = async (s: FriendSuggestion) => {
    if (!s.friendshipId) return;
    tile(s.userId, 'friends');
    const said = toast.push({ text: friendsNow(s.name), tone: 'good' });
    const r = await acceptFriend(user, { friendshipId: s.friendshipId }, mode, domains).catch(
      (e: unknown) => ({
        ok: false as const,
        message: e instanceof Error ? e.message : 'Try again.',
      }),
    );
    if (!r.ok) {
      tile(s.userId, 'none');
      toast.dismiss(said);
      return void toast.push({ text: `You and ${s.name} are not friends yet. ${r.message}`, tone: 'bad' });
    }
    await refresh();
  };
  const invitePeople = async (s: InviteSuggestion) => {
    const first = s.name.split(' ')[0];
    // invited on the press; how it went out (an email, LinkedIn, a link to pass on) is said when the server knows
    tile(s.personId, 'invited');
    const r = await invitePerson(user, s.personId).catch((e: unknown) => ({
      ok: false as const,
      message: e instanceof Error ? e.message : 'Try again.',
    }));
    if (!r.ok) {
      tile(s.personId, 'none');
      return void toast.push({ text: `Your invite to ${first} did not go. ${r.message}`, tone: 'bad' });
    }
    if (r.value.status === 'sent') toast.push({ text: `Invite emailed to ${first}.`, tone: 'good' });
    else if (r.value.status === 'linkedin')
      toast.push({ text: `Invite sent to ${first} on LinkedIn.`, tone: 'good' });
    else if (r.value.status === 'requested')
      toast.push({ text: `${first} is on Orbit already: the request is waiting on them.`, tone: 'good' });
    else {
      // no mail goes out from this copy: the student sends the link themselves
      try {
        await navigator.clipboard.writeText(r.value.link);
        toast.push({
          text: `Link for ${first} copied. Send it to them yourself.`,
          tone: 'neutral',
          ttl: 7000,
        });
      } catch {
        toast.push({ text: r.value.link, tone: 'neutral', ttl: 10_000 });
      }
    }
    await refresh();
  };
  /** The side column has already asked ("Reset? The old link stops working."): this ends the old link. */
  const resetLink = async () => {
    const r = await inviteLink(user, true);
    if (!r.ok) return void toast.push({ text: r.message, tone: 'bad' });
    setLink(r.value.link);
    toast.push({ text: 'New link made. The old one no longer works.', tone: 'good' });
  };
  const openFriend = (f: Friend) => {
    document
      .querySelector(`[data-testid="friend-row"][data-friend-id="${f.userId}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  // answered here and now: the request leaves the list on the press, and comes back only when the answer did not go
  const accept = (inv: FriendInvite) => {
    const name = inv.name ?? inv.email ?? 'They';
    let said: number | undefined;
    void instant({
      key: `friend:answer:${inv.id}`,
      apply: () => {
        said = toast.push({ text: friendsNow(name), tone: 'good' });
        return answerRequest(inv.id);
      },
      run: () => acceptFriend(user, { friendshipId: inv.id }, mode, domains),
      refused: (r) => (r.ok ? undefined : r.message),
      settle: refresh,
      failed: '',
      onFail: (why) => {
        toast.dismiss(said ?? -1);
        toast.push({ text: `You and ${name} are not friends yet. ${why}`, tone: 'bad' });
      },
    });
  };
  const acceptCode = () =>
    working.run('accept:code', 'Accepting…', async () => {
      setCodeError(undefined);
      const r = await acceptFriend(user, { code }, mode, domains);
      if (!r.ok) {
        // said on the card too: a toast goes away, and the invite is still not accepted
        setCodeError(r.message);
        return void toast.push({ text: r.message, tone: 'bad' });
      }
      toast.push({ text: friendsNow(r.value.name), tone: 'good' });
      setParams({});
      await refresh();
    });
  const decline = (inv: FriendInvite) =>
    void instant({
      key: `friend:answer:${inv.id}`,
      apply: () => answerRequest(inv.id),
      run: () => declineFriend(user, { friendshipId: inv.id }),
      refused: (r) => (r.ok ? undefined : r.message),
      settle: refresh,
      failed: 'The request is still there: declining it did not go through.',
    });
  const end = (f: Friend) => {
    const first = f.name.split(' ')[0];
    let said: number | undefined;
    void instant({
      key: `friend:end:${f.friendshipId}`,
      apply: async () => {
        said = toast.push({
          text: `Ended. ${first} no longer sees your people, and you no longer see theirs.`,
          tone: 'neutral',
        });
        const row = await db.friends.get(f.friendshipId);
        await db.friends.delete(f.friendshipId);
        return async () => {
          if (row) await db.friends.put(row);
        };
      },
      run: () => endFriendship(user, f.friendshipId, f.userId),
      refused: (r) => (r.ok ? undefined : r.message),
      settle: refresh,
      failed: '',
      onFail: (why) => {
        toast.dismiss(said ?? -1);
        toast.push({
          text: `You and ${first} are still friends: ending it did not go through. ${why}`,
          tone: 'bad',
          ttl: 12_000,
          sticky: true,
        });
      },
    });
  };
  const share = (f: Friend, m: FriendShareMode, d: string[]) =>
    void saveLatest({
      key: `friend:share:${f.friendshipId}`,
      value: { m, d },
      was: { m: f.myMode, d: f.myCompanyDomains },
      show: (v) => db.friends.update(f.friendshipId, { myMode: v.m, myCompanyDomains: v.d }),
      save: async (v) => {
        const r = await setShareMode(user, v.m, { friendshipId: f.friendshipId, companyDomains: v.d });
        return r.ok ? undefined : r.message;
      },
      failed: `What you share with ${f.name.split(' ')[0]} did not change.`,
    }).then((ok) => {
      if (ok) void refresh();
    });
  const putGroup = (g: SchoolGroup) => setGroups((cur) => cur?.map((x) => (x.slug === g.slug ? g : x)));
  // joined the moment it is confirmed; the school is checked behind, and a refusal puts the card back with the reason
  const join = (g: SchoolGroup) => {
    setGroupProblems((p) => ({ ...p, [g.slug]: undefined }));
    putGroup({ ...g, joined: true, members: g.members + 1 });
    joinToast.current = toast.push({
      text:
        g.members > 0
          ? `You are in ${g.name}. Classmates now show up as ways in across Orbit.`
          : `You are in ${g.name}, the first one. Invite ${g.open ? 'people' : 'classmates'} to grow it.`,
      tone: 'good',
      ttl: 7000,
    });
    const settled = joinGroup(user, g.slug)
      .catch((e: unknown) => ({
        ok: false as const,
        message: e instanceof Error ? e.message : 'Try again.',
        code: 'unchecked',
      }))
      .then((r) => {
        if (r.ok) return putGroup(r.value);
        // the address that showed the school is gone: the button asks for it again
        putGroup(r.code === 'needs_proof' ? { ...g, proof: 'none' } : g);
        setOpenGroup((o) => (o === g.slug ? undefined : o));
        setGroupProblems((p) => ({ ...p, [g.slug]: { message: r.message } }));
        toast.dismiss(joinToast.current ?? -1);
        // on this page the card says why and where to fix it; anywhere else the toast is all there is
        if (onPage.current) toast.push({ text: `You are not in ${g.name} yet.`, tone: 'bad', ttl: 7000 });
        else
          toast.push({
            text: `You are not in ${g.name} yet. ${r.message}`,
            tone: 'bad',
            ttl: 12_000,
            sticky: true,
          });
      })
      .finally(() => {
        if (joinsPending.current[g.slug] === settled) delete joinsPending.current[g.slug];
      });
    joinsPending.current[g.slug] = settled;
  };
  const leave = (g: SchoolGroup) => {
    setOpenGroup(undefined);
    putGroup({ ...g, joined: false, verifiedBy: undefined, members: Math.max(0, g.members - 1) });
    toast.push({
      text: `You left ${g.name}. Members no longer see your people, and you no longer see theirs.`,
      tone: 'neutral',
      ttl: 7000,
    });
    void leaveGroup(user, g)
      .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : 'Try again.' }))
      .then((r) => {
        if (r.ok) return putGroup(r.value);
        putGroup(g);
        toast.push({
          text: `You are still in ${g.name}: leaving did not go through. ${r.message}`,
          tone: 'bad',
          ttl: 12_000,
          sticky: true,
        });
      });
  };
  const addClassmate = async (m: Pick<SchoolGroupMember, 'userId' | 'name'>) => {
    const first = m.name.split(' ')[0];
    toast.push({ text: `Request sent to ${first}. Nothing more is shared until they accept.`, tone: 'good' });
    const r = await requestFriend(user, m.userId).catch((e: unknown) => ({
      ok: false as const,
      message: e instanceof Error ? e.message : 'Try again.',
    }));
    if (!r.ok) {
      toast.push({ text: `Your request to ${first} did not go. ${r.message}`, tone: 'bad' });
      return false;
    }
    void refresh();
    return true;
  };
  // the card closes the moment Ask is pressed; the call goes on behind, and what became of it is said when it comes:
  // where the ask went (the friend's LinkedIn, or Orbit alone and why), or that it did not go
  const sendAsk = async (
    friend: Pick<Friend, 'userId' | 'name'>,
    target: FriendShare,
    note: string,
    failed?: () => void,
    linkedin = false,
  ) => {
    const f = friend.name.split(' ')[0];
    void askFriendForIntro(user, friend.userId, target.personId, note, { linkedin })
      .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : 'Try again.' }))
      .then((r) => {
        if (r.ok) {
          toast.push({
            text: askSaid(r.value, r.notSent),
            tone: r.notSent ? 'neutral' : 'good',
            ttl: 9000,
          });
          return;
        }
        failed?.();
        toast.push({
          text: `Your ask to ${f} did not go. ${r.message}`,
          tone: 'bad',
          ttl: 12_000,
          sticky: true,
        });
      });
    return true;
  };
  /** "Open the ask" in a bounty's chat: the asks further down this page, out from under the drawer */
  const openAsks = () => {
    setOpenGroup(undefined);
    void listAsks(user).then(() =>
      window.setTimeout(() => {
        document
          .querySelector<HTMLElement>('[data-testid="friends-section-asks"]')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60),
    );
  };
  // an ask that waits in Orbit alone, sent to the friend on LinkedIn on this press
  const sendOnLinkedIn = async (a: FriendIntroAsk) => {
    const f = a.friendName.split(' ')[0] ?? a.friendName;
    // the row says sent on the press; when it did not go, the row takes it back and the toast says why
    const said = toast.push({ text: `Sent to ${f} on LinkedIn. It waits on ${f}.`, tone: 'good' });
    await instant({
      key: `friend:ask:${a.id}`,
      apply: async () => {
        await db.friendAsks.update(a.id, { sent: { channel: 'linkedin', at: new Date().toISOString() } });
        return async () => {
          await db.friendAsks.update(a.id, { sent: a.sent });
        };
      },
      run: () => sendAskOnLinkedIn(user, a.id),
      refused: (r) =>
        !r.ok ? r.message : r.value.sent ? undefined : `${askNotSentWhy(r.notSent ?? 'linkedin_failed', f)}.`,
      failed: '',
      onFail: (why) => {
        toast.dismiss(said);
        toast.push({
          text: `Not marked as sent on LinkedIn: ${why} It still waits for ${f} in Orbit.`,
          tone: 'bad',
          ttl: 9000,
        });
      },
    });
  };
  const respond = async (askRow: { id: string }, action: 'forward' | 'decline') => {
    if (action === 'decline') {
      // declined on the press; a refusal puts the ask back and says why
      const said = toast.push({ text: 'Declined. No reason owed.', tone: 'neutral' });
      void instant({
        key: `friend:ask:${askRow.id}`,
        apply: async () => {
          const was = await db.friendAsks.get(askRow.id);
          await db.friendAsks.update(askRow.id, { status: 'declined' });
          return async () => {
            if (was) await db.friendAsks.update(askRow.id, { status: was.status });
          };
        },
        run: () => respondToAsk(user, askRow.id, 'decline'),
        refused: (r) => (r.ok ? undefined : r.message),
        failed: '',
        onFail: (why) => {
          toast.dismiss(said);
          toast.push({ text: `The ask is still open: declining it did not go through. ${why}`, tone: 'bad' });
        },
      });
      return undefined;
    }
    const r = await respondToAsk(user, askRow.id, action);
    if (!r.ok) {
      toast.push({ text: r.message, tone: 'bad' });
      return undefined;
    }
    return r.value;
  };

  const onOrbit = suggested?.onOrbit ?? [];
  const toInvite = suggested?.toInvite ?? [];
  /**
   * "Show more": the batch after the ones on screen. Someone invited in this visit has left the server's list, so
   * they are not counted as shown; anyone who comes back twice is dropped.
   */
  const loadMore = async (which: 'onOrbit' | 'toInvite') => {
    if (!user || !suggested) return;
    const stillListed =
      which === 'toInvite'
        ? suggested.toInvite.filter((x) => (tiles[x.personId] ?? 'none') === 'none').length
        : suggested.onOrbit.length;
    const r = await suggestFriends(user, { [which]: stillListed });
    if (!r.ok) return;
    setSuggested((cur) => {
      if (!cur) return cur;
      if (which === 'toInvite') {
        const have = new Set(cur.toInvite.map((x) => x.personId));
        return {
          ...cur,
          toInvite: [...cur.toInvite, ...r.value.toInvite.filter((x) => !have.has(x.personId))],
          moreToInvite: r.value.moreToInvite,
        };
      }
      const have = new Set(cur.onOrbit.map((x) => x.userId));
      return {
        ...cur,
        onOrbit: [...cur.onOrbit, ...r.value.onOrbit.filter((x) => !have.has(x.userId))],
        moreOnOrbit: r.value.moreOnOrbit,
      };
    });
  };
  const searching = query.length >= 2;
  return (
    <>
      <PageHeader title="Friends" />
      {code && codeProblem && (
        <Card className="mb-6" data-testid="friends-join-bad">
          <p className="text-[14px]" role="alert">
            {codeProblem}
          </p>
        </Card>
      )}
      {code && !codeProblem && (
        <Card className="mb-6" data-testid="friends-join">
          <p className="text-[14px]">
            You were invited to be friends on Orbit.{' '}
            {mode === 'none'
              ? 'Accepting shares no one of yours. You choose who on their row after.'
              : mode === 'all'
                ? 'Accepting shares everyone you know. Change it on their row after.'
                : 'Accepting shares only people at your chosen companies. Change it on their row after.'}
          </p>
          <Button
            variant="primary"
            className={`mt-3 ${TAP}`}
            onClick={() => void acceptCode()}
            loading={working.isBusy('accept:code')}
            data-testid="friends-join-accept"
          >
            Accept
          </Button>
          {codeError && (
            <p className="mt-3 text-[13px] text-bad" role="alert" data-testid="friends-join-error">
              {codeError}
            </p>
          )}
        </Card>
      )}
      <div className="grid grid-cols-1 gap-x-12 gap-y-10 @4xl:grid-cols-[minmax(0,1fr)_300px] items-start">
        <div className="min-w-0 space-y-10">
          <FriendSearch onSearch={(q) => void search(q)} />
          {searching && (
            <section data-testid="friends-search-results">
              <h2 className="text-[16px] font-semibold mb-3">On Orbit</h2>
              {!results ? (
                <p className="text-[13px] text-ink-3">Looking…</p>
              ) : results.length ? (
                <ul className={GRID}>
                  {results.map((r) => (
                    <SuggestionTile
                      key={r.userId}
                      s={r}
                      state={tiles[r.userId] ?? 'none'}
                      onAdd={(x) => void add(x)}
                      onAccept={(x) => void acceptSuggested(x)}
                    />
                  ))}
                </ul>
              ) : (
                <StateCard
                  tone="empty"
                  size="inline"
                  icon={SearchX}
                  title={
                    query.includes('@') ? 'Nobody on Orbit uses that address' : 'Nobody by that name yet'
                  }
                  body={
                    query.includes('@')
                      ? 'Invite them by email on the right, and they join with your request waiting.'
                      : 'Orbit shows people you share a contact, a friend, a school or a company with. Try their email.'
                  }
                  className="max-w-[62ch]"
                  testId="friends-search-none"
                />
              )}
            </section>
          )}
          <SchoolsSection
            groups={groups}
            problems={groupProblems}
            unread={unread}
            busy={joinBusy}
            onJoin={join}
            onProve={prove}
            onOpen={(g) => openAt(g.slug)}
          />
          <TileSection
            title="People on Orbit you may know"
            count={onOrbit.length}
            loading={!suggested}
            testId="friends-on-orbit"
            hasMore={suggested?.moreOnOrbit}
            onMore={() => loadMore('onOrbit')}
            empty={<GhostTiles label="Friends who join show up here" testId="friends-on-orbit-empty" />}
          >
            {(limit) =>
              onOrbit
                .slice(0, limit)
                .map((x) => (
                  <SuggestionTile
                    key={x.userId}
                    s={x}
                    state={tiles[x.userId] ?? 'none'}
                    onAdd={(y) => void add(y)}
                    onAccept={(y) => void acceptSuggested(y)}
                  />
                ))
            }
          </TileSection>
          <TileSection
            title="People you may want to invite"
            count={toInvite.length}
            loading={!suggested}
            testId="friends-to-invite"
            hasMore={suggested?.moreToInvite}
            onMore={() => loadMore('toInvite')}
            empty={<GhostTiles label="Everyone you know well is invited" />}
          >
            {(limit) =>
              toInvite
                .slice(0, limit)
                .map((x) => (
                  <InviteTile
                    key={x.personId}
                    s={x}
                    state={tiles[x.personId] ?? 'none'}
                    onInvite={(y) => void invitePeople(y)}
                  />
                ))
            }
          </TileSection>
          {friends.length > 0 && (
            <Section title="Your friends" testId="friends-section-friends" id="friends-manage">
              <ul className="divide-y divide-line-2 border-y border-line-2 [&>li:has(+li[data-ask])]:border-b-0">
                {friends.map((f) => (
                  <Fragment key={f.friendshipId}>
                    <FriendRow
                      friend={f}
                      onSearch={searchNetwork}
                      onAsk={(friend) => setAsking({ friend })}
                      onShareMode={(friend, m) => share(friend, m, friend.myCompanyDomains)}
                      onPreview={setSeeing}
                      onEnd={end}
                    />
                    {/* the ask opens under the friend it goes to, however long the list */}
                    {asking?.friend.userId === f.userId && (
                      <li className="pb-4" data-ask>
                        <AskIntroBox
                          key={asking.target}
                          user={user}
                          friend={f}
                          initialTarget={asking.target}
                          onSend={(t, n, li) => sendAsk(f, t, n, undefined, li)}
                          onClose={() => setAsking(undefined)}
                          busy={!!working.busy}
                        />
                      </li>
                    )}
                  </Fragment>
                ))}
              </ul>
            </Section>
          )}
          {(received.length > 0 || mine.length > 0) && (
            <Section title="Asks" testId="friends-section-asks">
              <AsksCard
                received={received}
                mine={mine}
                friends={friends}
                user={user}
                onRespond={respond}
                onSend={sendOnLinkedIn}
                busy={!!working.busy}
              />
            </Section>
          )}
        </div>
        {/* on a phone the link, the requests and the friends come first, above the grids */}
        <aside
          className="min-w-0 space-y-10 order-first @4xl:order-none @4xl:sticky @4xl:top-6 @4xl:max-h-[calc(100dvh-3rem)] @4xl:overflow-y-auto @4xl:[scrollbar-width:none] @4xl:-m-1 @4xl:p-1"
          data-testid="friends-column"
        >
          <InviteLinkSection link={link} onReset={resetLink}>
            <div data-testid="friends-section-invite">
              <InviteBox onInvite={invite} busy={!!working.busy} />
            </div>
          </InviteLinkSection>
          <RequestsSection pending={pending} onAccept={accept} onDecline={decline} />
          <RequestedSection pending={pending} />
          <FriendsListSection
            friends={friends}
            loading={!loaded}
            onOpen={openFriend}
            onSearch={searchNetwork}
          />
        </aside>
      </div>
      <GroupMembersPanel
        user={user}
        group={groups?.find((g) => g.slug === openGroup && g.joined)}
        inviteLink={link}
        ready={openGroup ? joinsPending.current[openGroup] : undefined}
        onClose={() => setOpenGroup(undefined)}
        onAsk={(m, t, n, li) => sendAsk(m, t, n, undefined, li)}
        onAdd={addClassmate}
        onLeave={leave}
        onOpenAsks={openAsks}
        openOn={openOn?.tab}
        openBounty={openOn?.bounty}
        openChat={openOn?.chat}
        unread={openGroup ? unread[openGroup] : undefined}
        onCopied={(ok, l) =>
          ok
            ? toast.push({ text: 'Invite link copied. Send it to a group chat.', tone: 'good' })
            : toast.push({ text: l, tone: 'neutral', ttl: 10_000 })
        }
      />
      {networkOf.length > 0 && (
        <Drawer
          open
          onClose={() => setNetworkOf([])}
          title={networkTitle(networkOf)}
          testId="friend-network-panel"
        >
          <FriendNetwork
            user={user}
            picked={networkOf}
            friends={friends}
            onPick={setNetworkOf}
            onAsk={sendAsk}
          />
        </Drawer>
      )}
      {seeing && (
        <Drawer
          open
          onClose={() => setSeeing(undefined)}
          title={`What you share with ${seeing.name.split(' ')[0]}`}
          testId="friend-preview-panel"
        >
          <FriendSharePreview user={user} friend={seeing} />
        </Drawer>
      )}
    </>
  );
}
