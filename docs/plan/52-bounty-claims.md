# Intro bounties: build plan (read from /Users/home/orbit-wt/bounties, nothing edited)

## 0. What the code says today (facts the plan rests on)

- Bounties are server-read only (`routes/community.ts`); `group_bounties` and `group_bounty_offers` are not pulled tables. Expiry is lazy (`expireBounties` on list read).
- There is no notification UI. `orbit.notifications` rows are written by the server but the web's `PULL_TARGETS` (`engine/serverSync.ts`) does not pull them and no component reads them. Real channels today: (a) the live "look now" on `user_marks` (Realtime broadcast, at most 1 a second per student, `engine/liveChannel.ts`) followed by `/sync/pull` of only the tables whose mark moved; (b) email through `services().mailer` (Resend), gated by `mailIfAway` (`_shared/replies/cards.ts`: app closed 4 hours, never the other person's words). No push, no SMS for this. Nav badges exist only for Drafts and Chats (`AppShell.tsx` ~452).
- No route ever writes `friendships.status = 'blocked'`; only the read predicates honour it (`friend_visible`, `NOT_BLOCKED` in `groups.ts`). Block must be added as a write.
- Forum pattern for safety: `POSTS_PER_DAY`, `POST_MAX`, `group_post_reports` with `REPORTS_TO_HIDE = 3`.
- Account deletion: `orbit.delete_user` deletes every table with a `user_id` column plus FK cascades. Export: every `user_id` table plus `FRIEND_TABLES` in `orbit-api/account.ts`. Leaving a group: `releaseBounties` in `groups.ts` `leave`.
- `standing.helped` (count of done bounties where I was helper) feeds profile XP (+10 each) and the Connector medal (`profile/achievements.ts` 423, 564). Reward dollars are never read by stats.
- Pulled-table template: `20270109_orbit_profile_marks.sql` + `tables.ts` entry + `PULL_TARGETS` + Dexie version (latest is 27).

## 1. The model

1. Bounty: `open` -> `done` (asker resolves) | `cancelled` (asker, or asker leaves group) | `expired` (21 days, lazy). `done`/`expired` -> `open` by the asker ("Reopen": 7 days after done, 14 after expired). Stored `claimed` is legacy and means open.
2. Claim (one per helper per bounty, any number of helpers, cap 8 live): `active` -> `withdrawn` (helper) | `passed` (asker declines) | `helped` (asker thanks at resolve, or their forward went) | `closed` (bounty ended; reason resolved, cancelled, expired, left, blocked, reported).
3. "I can help" + a note creates the claim and opens a private chat at once. There is no pick step. The note is the first message.
4. Helper may withdraw and claim again (`withdrawn` -> `active`, same chat). After `passed` the helper cannot re-claim; the asker can undo (`passed` -> `active`).
5. Asker cannot claim their own (409 `own_bounty`, as now).
6. Chat is writable while claim is `active` or `helped` and both are still members and not blocked; otherwise read-only with one line saying why.
7. Resolve: asker presses "Found it", ticks who helped (none, one, several), optional thanks. Ticked -> `helped`, other active -> `closed/resolved`.
8. Edit while open: bio, needed-by date, worth always; ask and company only before the first claim (409 `has_claims`).
9. Urgency is a level the asker sets, 1 to 5 (see the note below; it was a needed-by date). It sorts and colors only; it never closes a bounty or adds notifications.
10. Visibility: everyone in the group sees the bounty, the count helping, and whether they claimed. Only the asker sees who claimed and their notes. A chat is seen only by its two people. After resolve, the names of those thanked are public on the bounty ("Maya helped").

## 2. Migration `supabase/migrations/20270129_orbit_bounty_claims.sql`

```sql
alter table orbit.group_bounties add column if not exists needed_by date;
alter table orbit.group_bounties add column if not exists hidden_at timestamptz;
alter table orbit.group_bounties add column if not exists closed_at timestamptz;
alter table orbit.group_bounties add column if not exists extended smallint not null default 0;

create table if not exists orbit.group_bounty_claims (
  id uuid primary key default gen_random_uuid(),
  bounty_id uuid not null references orbit.group_bounties(id) on delete cascade,
  group_slug text not null,
  asker_user_id uuid not null references orbit.users(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,          -- the helper
  status text not null default 'active' check (status in ('active','withdrawn','passed','helped','closed')),
  closed_reason text check (closed_reason in ('resolved','cancelled','expired','left','blocked','reported')),
  note text not null default '' check (char_length(note) <= 200),
  picked_at timestamptz,            -- an old client's "Choose"
  helped_at timestamptz,
  ended_at timestamptz,
  messages int not null default 0,
  last_message_at timestamptz,
  asker_read_at timestamptz, helper_read_at timestamptz,
  asker_mailed_at timestamptz, helper_mailed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bounty_id, user_id),
  check (user_id <> asker_user_id)
);
create index if not exists group_bounty_claims_helper_idx on orbit.group_bounty_claims (user_id, status);
create index if not exists group_bounty_claims_asker_idx on orbit.group_bounty_claims (asker_user_id, status);

create table if not exists orbit.group_bounty_messages (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references orbit.group_bounty_claims(id) on delete cascade,
  user_id uuid references orbit.users(id) on delete cascade,                   -- null for a system line
  kind text not null default 'text' check (kind in ('note','text','thanks','system')),
  body text not null check (char_length(body) between 1 and 1000),
  client_id uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists group_bounty_messages_once
  on orbit.group_bounty_messages (claim_id, client_id) where client_id is not null;
create index if not exists group_bounty_messages_claim_idx on orbit.group_bounty_messages (claim_id, created_at, id);
create index if not exists group_bounty_messages_user_idx on orbit.group_bounty_messages (user_id, created_at);

create table if not exists orbit.group_bounty_reports (
  id uuid primary key default gen_random_uuid(),
  bounty_id uuid not null references orbit.group_bounties(id) on delete cascade,
  claim_id uuid references orbit.group_bounty_claims(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,
  reason text check (char_length(reason) <= 200),
  created_at timestamptz not null default now()
);
create unique index if not exists group_bounty_reports_once on orbit.group_bounty_reports
  (bounty_id, coalesce(claim_id, '00000000-0000-0000-0000-000000000000'::uuid), user_id);

-- the pulled one: each person's own line for each chat they are in (list, unread, badge, deep link)
create table if not exists orbit.bounty_chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  claim_id uuid not null,                       -- no FK: the row outlives the claim as a deletion the browser pulls
  bounty_id uuid not null,
  group_slug text not null,
  role text not null check (role in ('asker','helper')),
  other_user_id uuid,
  other_name text not null default '',
  other_avatar_url text,
  ask text not null default '',
  company text,
  last_text text check (char_length(last_text) <= 140),
  last_at timestamptz,
  last_mine boolean not null default false,
  unread int not null default 0,
  state text not null default 'active',         -- the claim's status
  bounty_state text not null default 'open',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, claim_id)
);
create index if not exists bounty_chats_sync_idx on orbit.bounty_chats (user_id, updated_at);

-- a claim that goes (either account deleted, the bounty deleted) takes the other person's line with it, as a deletion
create or replace function orbit.bounty_claim_gone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update orbit.bounty_chats set deleted_at = now(), other_user_id = null, other_name = '', other_avatar_url = null,
         last_text = null where claim_id = old.id and deleted_at is null;
  return old;
end $$;
revoke all on function orbit.bounty_claim_gone() from public, anon, authenticated;
drop trigger if exists bounty_claim_gone on orbit.group_bounty_claims;
create trigger bounty_claim_gone before delete on orbit.group_bounty_claims
  for each row execute function orbit.bounty_claim_gone();

do $$ declare t text; begin
  foreach t in array array['group_bounty_claims','group_bounty_messages','group_bounty_reports','bounty_chats'] loop
    execute format('alter table orbit.%I enable row level security', t);
    execute format('revoke all on table orbit.%I from public, anon, authenticated', t);
    execute format('grant all on table orbit.%I to service_role', t);
  end loop;
  foreach t in array array['group_bounty_claims','bounty_chats'] loop
    execute format('drop trigger if exists touch_updated_at on orbit.%I', t);
    execute format('create trigger touch_updated_at before update on orbit.%I for each row execute function orbit.touch_updated_at()', t);
  end loop;
end $$;

drop trigger if exists user_marks_ins_del on orbit.bounty_chats;
create constraint trigger user_marks_ins_del after insert or delete on orbit.bounty_chats
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.bounty_chats;
create constraint trigger user_marks_upd after update on orbit.bounty_chats
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

-- existing rows: every offer becomes a claim; the chosen helper keeps their place
insert into orbit.group_bounty_claims
  (bounty_id, group_slug, asker_user_id, user_id, status, closed_reason, note, picked_at, helped_at, ended_at, created_at)
select b.id, b.group_slug, b.user_id, o.user_id,
  case when b.status in ('open','claimed') then 'active'
       when b.status = 'done' and b.helper_user_id = o.user_id then 'helped' else 'closed' end,
  case when b.status in ('open','claimed') or (b.status = 'done' and b.helper_user_id = o.user_id) then null
       when b.status = 'done' then 'resolved' when b.status = 'cancelled' then 'cancelled' else 'expired' end,
  o.note,
  case when b.helper_user_id = o.user_id then coalesce(b.claimed_at, o.created_at) end,
  case when b.status = 'done' and b.helper_user_id = o.user_id then b.done_at end,
  case when b.status in ('done','cancelled','expired') then coalesce(b.done_at, b.updated_at) end,
  o.created_at
from orbit.group_bounty_offers o join orbit.group_bounties b on b.id = o.bounty_id
where o.user_id <> b.user_id
on conflict (bounty_id, user_id) do nothing;

insert into orbit.group_bounty_claims (bounty_id, group_slug, asker_user_id, user_id, status, picked_at, helped_at, ended_at)
select b.id, b.group_slug, b.user_id, b.helper_user_id,
  case when b.status = 'claimed' then 'active' when b.status = 'done' then 'helped' else 'closed' end,
  b.claimed_at, case when b.status = 'done' then b.done_at end,
  case when b.status <> 'claimed' then coalesce(b.done_at, b.updated_at) end
from orbit.group_bounties b
where b.helper_user_id is not null and b.helper_user_id <> b.user_id
on conflict (bounty_id, user_id) do nothing;
update orbit.group_bounty_claims set closed_reason = 'expired' where status = 'closed' and closed_reason is null;

insert into orbit.group_bounty_messages (claim_id, user_id, kind, body, created_at)
select c.id, c.user_id, 'note', c.note, c.created_at from orbit.group_bounty_claims c
where c.note <> '' and not exists (select 1 from orbit.group_bounty_messages m where m.claim_id = c.id);
update orbit.group_bounty_claims c set messages = 1, last_message_at = c.created_at where c.note <> '' and c.messages = 0;

-- a line for each side of each live chat, nothing unread, so nobody gets a badge from the deploy
insert into orbit.bounty_chats (user_id, claim_id, bounty_id, group_slug, role, other_user_id, other_name,
                                other_avatar_url, ask, company, last_text, last_at, last_mine)
select x.me, c.id, b.id, b.group_slug, x.role, u.id,
       coalesce(nullif(trim(u.full_name), ''), nullif(trim(u.first_name), ''), split_part(u.email, '@', 1)),
       u.avatar_url, b.ask, b.company, nullif(left(c.note, 140), ''), c.created_at, x.role = 'helper'
from orbit.group_bounty_claims c
join orbit.group_bounties b on b.id = c.bounty_id and b.status in ('open','claimed')
cross join lateral (values (c.asker_user_id, 'asker', c.user_id), (c.user_id, 'helper', c.asker_user_id)) as x(me, role, other)
join orbit.users u on u.id = x.other
where c.status = 'active'
on conflict (user_id, claim_id) do nothing;

select orbit.rebuild_change_triggers();
```

`group_bounties.status` and `group_bounty_offers` are left untouched (the old server is still running when this applies). The new server heals on read: `syncLegacy(db, slug)` beside `expireBounties` inserts a claim for any offer or `helper_user_id` with no claim row (`not exists`, so a withdrawn claim is never brought back) and sets stored `claimed` to `open` with `picked_at` on that claim. Remove `syncLegacy` one release later.

## 3. Server

All POST, signed in. Group routes go through `memberOnly`. Every answer for a bounty move is still `BountyResponse {bounty, standing}`.

Shared limits (add to `packages/core/src/text/groupCommunity.ts`): `BOUNTY_NOTE_MAX = 200`, `BOUNTY_MESSAGE_MAX = 1000`, `BOUNTY_CLAIMS_MAX = 8`, `CLAIMS_PER_DAY = 10`, `BOUNTY_MESSAGES_PER_DAY = 60`, `BOUNTY_EXTENDS_MAX = 2`, `REOPEN_DONE_DAYS = 7`, `REOPEN_EXPIRED_DAYS = 14`, `NEEDED_SOON_DAYS = 3`, `BOUNTY_EMAILS_PER_DAY = 3`, plus `bountyOrder(a, b, now)` and `neededWords(neededBy, now)` used by server, web and fake.

| Route | Body | Rules and errors |
|---|---|---|
| `/friends/groups/bounties` | `{slug}` | unchanged shape; runs expire + syncLegacy; hides `hidden_at` bounties except from their asker and bounties where either side blocked the other; order `bountyOrder` (open first; needed-by soonest and not passed; then newest; done last, 30 days) |
| `/friends/groups/bounty` | `+ neededBy?: 'YYYY-MM-DD'` | date today to +60 days else 400 |
| `/friends/groups/bounty/edit` | `{slug,id,bio?,neededBy?:string or null,reward?,ask?,company?}` | asker, open; ask/company with any claim row: 409 `has_claims` "People already offered on this wording." `/bounty/bio` stays as an alias |
| `/friends/groups/bounty/offer` (kept) and `/claim` | `{slug,id,note?}` | 409 `own_bounty`, `not_open`, `passed` "They went another way on this one.", `full` "Eight people are already helping.", 403 blocked reads as `not_open`; 429 over `CLAIMS_PER_DAY`. Upsert: new -> active; withdrawn -> active; active -> note updated. Adds the note as a `note` message once; writes both inbox lines; notifies the asker |
| `/friends/groups/bounty/withdraw` | `{slug,id}` | my active claim -> withdrawn; idempotent |
| `/friends/groups/bounty/pass` | `{slug,id,helperUserId,undo?}` | asker; active -> passed, or passed -> active with `undo` |
| `/friends/groups/bounty/resolve` | `{slug,id,helped:string[],thanks?}` | asker, open; each id must hold an active or helped claim else 409 `no_offer`; `thanks` up to 200, posted as a `thanks` message in each helped chat; idempotent when already done |
| `/friends/groups/bounty/done` (kept) | `{slug,id}` | resolve with the picked claims; none picked: 409 `not_claimed` as now |
| `/friends/groups/bounty/pick` (kept) | as now | sets `picked_at`; 409 `no_offer` as now |
| `/friends/groups/bounty/reopen` | `{slug,id}` | asker; inside the window else 409 `too_late`; over `BOUNTIES_OPEN_MAX` 409 `too_many`; claims closed by resolve/expiry and helped -> active; `expires_at = now + 21d` |
| `/friends/groups/bounty/extend` | `{slug,id}` | asker, open; `extended < 2` else 409 `no_more`; `expires_at = now + 21d` |
| `/friends/groups/bounty/cancel` (kept) | as now | active claims -> closed/cancelled |
| `/friends/groups/bounty/report` | `{slug,id,claimId?,reason?}` | never own (409 `own_bounty`). No claimId: 3 distinct reporters set `hidden_at`. With claimId (a participant): claim -> closed/reported, both read-only, `audit_log` row `bounty.report` for the owner |
| `/friends/bounties/mine` | `{}` | `{asked: Bounty[], helping: Bounty[], standing}` across the groups the student is a member of; open ones plus 30 days of closed; expires lazily for those groups |
| `/friends/bounties/chat` | `{claimId, before?, after?}` | participant only else 404; `{chat, bounty, messages[<=50], more, canWrite, why?, other:{isFriend, requested, shares}}` |
| `/friends/bounties/chat/send` | `{claimId, body, clientId}` | 409 `closed` with `why`; 429 over 60 a day; same `clientId` returns the stored message; `created_at = greatest(now, last + 1ms)` (the `addPost` pattern) |
| `/friends/bounties/chat/read` | `{claimId}` | sets my `*_read_at`, my inbox `unread = 0` |
| `/friends/block`, `/friends/unblock` | `{userId}` | block ends an active friendship the way `/friends/end` does, then stores `blocked` with `ended_by = me`; closes every live claim between the two (`closed/blocked`); unblock only by the one who blocked |
| `/settings/profile` | `+ bountyEmails: boolean` | `users.settings.bounty_emails` (false only, like `hide_empty_profiles`) |

`Bounty` gains (all optional so either side can be older): `neededBy?`, `claimCount`, `myClaim?: {id, status}`, `claims?: BountyClaim[]` (asker only: `{id, helper, status, note, createdAt, lastText?, lastAt?, unread, isFriend}`), `helpers?: CommunityMember[]` (thanked, public once done), `canReopen?`, `extendsLeft?`, `hidden?`, `groupSlug?`.

What an old client still receives: `status` is `claimed` when the bounty is open and a claim is picked, else the stored one; `offers` = active claims for the asker; `offerCount` = active claims; `offered` = my claim is active; `helper` = the picked or first thanked helper (to the asker and that helper while open, to all once done). Old offer, pick, done, cancel and bio all still work end to end.

Other server edits: `standingOf.helped` = claims with status `helped`, counted at most once per asker per calendar month (stops two friends farming XP); no `reputation_events` are ever written by bounties. `releaseBounties`: asker's bounties cancelled and their claims closed/left; the leaver's own claims withdrawn; inbox lines updated; call it wherever `group_members.status` leaves `member` (leave, and the recheck that writes `refused`). `settleBountyForAsk`: the forwarder's active claim on the asker's open bounty in that group becomes `helped` with a system line "Maya forwarded your note"; the bounty closes only when that claim was picked (old behaviour and its test hold), otherwise it stays open with "Found it" as the next step. In `friends.ts` ask creation: when the pair has a live claim in that group, add a system line "Dana asked for an intro to Sam". `account.ts`: `FRIEND_TABLES.group_bounty_claims = ['user_id','asker_user_id']`, `SKIP_COLUMNS.bounty_chats = ['last_text','other_name','other_avatar_url']`. `tables.ts`: `{table:'bounty_chats', key:'id', cursor:'updated_at', deletedWhen:'t.deleted_at is not null', omit:['deleted_at']}`. Add the new paths to the path list in `packages/core/src/server/api.ts` (~1750).

One writer, `touchInbox(tx, claimId, {text?, fromUserId?, bump?})`, upserts both `bounty_chats` rows from the claim, bounty and users; every move above calls it.

## 4. Notifications

| Event | To | In app (inbox line, unread +1) | Email when away |
|---|---|---|---|
| Claim | asker | "Maya: {note}" | Subject "Maya can help with your bounty". Body "Maya offered to help with your bounty. Read it in Orbit." Button "Open the chat" |
| Message | the other | newest words | Subject "Maya wrote to you on Orbit". Same body pattern |
| Thanked at resolve | helper | "Dana found it and thanked you" | Subject "Dana thanked you for the intro" |
| Resolved, not thanked | helper | "Dana found what they needed" | none |
| Pass | helper | "Dana went another way" | none |
| Withdraw | asker | "Maya stepped back" | none |
| Cancelled, expired, left, blocked, reported | other side | state line, no unread | none |

Email rules: only if `mailer.configured`, the app has been closed 4 hours (`lastSeenAt`, `CLOSED_AFTER_MS`), `users.settings.bounty_emails` is not false, `quiet_until` is not in the future, this chat has not mailed them since they last read it (`*_mailed_at` vs `*_read_at`), and under 3 bounty emails that day (count `audit_log` action `bounty.mailed`, written as `needs_you.mailed` is). Never the other person's words, as with the reply nudge. Template `bountyEmail()` in `_shared/email/messages.ts`. Link everywhere: `{app}/friends?chat={claimId}`. Grouping: one line per chat; the badge counts chats with unread, not messages. Off switch: Settings, beside the existing email switch in `PhoneSetting.tsx`: "Email me about bounty chats". Urgency does not change any of this.

## 5. How the client hears, and the cost

`touchInbox` changes the recipient's `bounty_chats` row -> existing trigger moves their mark -> existing live nudge -> existing status + pull, which asks only `bounty_chats`. Dexie `bountyChats` (version 28: `'id, userId, claimId'`) feeds everything with `useLiveQuery`: the Friends nav badge, unread dots, and an open thread, which refetches `/friends/bounties/chat {after}` when its row's `updatedAt` moves. With the socket blocked, the existing 5 minute status poll finds it. New timers: none. Per message: one transaction of four small writes, at most one broadcast a second, one pull of one table. Opening a list or chat is one read. Email at most 3 a day per person on the existing Resend key. Verify while building that an older browser ignores a pulled table it does not know (`DEXIE_OF` lookup in `serverSync.ts`); the server already offers tables the browser does not take.

## 6. Screens

Same components in the 480px drawer and on the phone (390): rows are full width, the foot wraps actions under the note, every action is 44px on touch. One outline per card, hairlines between rows, a thread opens under its row with the `SentChats` fold and `bubbleClass`.

> Changed Dec 26 2026, on the owner's word: the asker sets the urgency directly, 1 to 5 (`BOUNTY_URGENCY`: No rush, Low, Medium, High, Urgent; Medium until set), instead of picking a day, and it no longer follows the price. `group_bounties.urgency` (`20270131_orbit_bounty_urgency.sql`); `needed_by` stays in the table, unread, and everything about `neededBy` below is history. The list is most urgent first, then newest. The form's row is the card's own five steps made large enough to press or slide across (`Urgency.tsx`).

> Changed Dec 26 2026, on the owner's word: bounties live in their group only. The Friends page has no Bounties block (`YourBounties` is gone; `useMyBounties` feeds the drawer's Yours tab). `?chat=` opens the group's drawer on that chat, and a dot on the group's card and on its Bounties tab says where the unread one is. The asker's Cancel is now Delete, and always asks again first. A bio is never shown in a list: pressing a bounty opens it on its own in the drawer, and it is read there. Five steps under the price show how urgent it is, all in the color of the level reached, green at 1 to red at 5.

**A. Friends page, first block of the main column: `YourBounties`** (shown when the student is in a group). `Tabs flush`: "Helping 2", "You asked 1". Friends nav item carries the unread count badge (rail and phone More sheet).

```
Bounties
Helping 2     You asked 1
┌──────────────────────────────────────────────┐
│ [logo] PM intro at Stripe            $20     │
│        Dana · Stanford · by Fri              │
│ ──────────────────────────────────────────── │
│ ● Dana: Could you ask your roommate?    2h ⌄ │
└──────────────────────────────────────────────┘
```
Empty: Helping "Nothing yet. Open a group to see who needs an intro." You asked "Ask for an intro from a group." with green `Act` "Open Stanford".

**B. Group drawer, Bounties tab.** Head as now ("Ask for an intro"). `Tabs`: "Open 6", "Yours 3" (Yours = asked or claimed in this group).

Someone else's, not claimed:
```
│ [logo] Intro to a Sequoia associate    $35   │
│        Leo · 3d · by Jan 9                   │
│ Sophomore in CS, raising a pre-seed.         │
│ ──────────────────────────────────────────── │
│ 3 helping                      [I can help]  │
```
Pressed: the note field opens under a hairline (`Grow`, "How you can help, like: my roommate leads a team there"), foot "Only Leo sees this" · quiet `Cancel` · primary `Offer`. On press the card shows the claimed state at once; a refusal puts the field back with the reason on the foot in warn.

Claimed by me:
```
│ ──────────────────────────────────────────── │
│ ● Leo: Thanks, who do you know there?   1h ⌄ │
│ ──────────────────────────────────────────── │
│ You offered                        Withdraw  │
```
Mine, with helpers (rows newest activity first):
```
│ [logo] PM intro at Stripe              $20   │
│        You · 2d · by Fri                     │
│ ──────────────────────────────────────────── │
│ ● (M) Maya   My roommate leads Payments  2h ⌄│
│   (L) Leo    Happy to forward           1d ⌄ │
│ ──────────────────────────────────────────── │
│ 2 helping        Edit   Cancel   [Found it]  │
```
No helpers: foot "No one yet" · `Edit` · `Cancel`. Edit turns the card into the NewBounty rows (ask locked with "Locked once someone offers" when claims exist).

Needed-by row in NewBounty and Edit, after Worth, same row style: label "By", green text choices "This week", "Two weeks", "No rush" (default), and "Pick a day" opening the native date input. Labels: "by Fri", "by Jan 9", warn colour "today" or "2 days left" inside 3 days; once passed, grey "was by Jan 3" and the asker's foot note reads "The day passed" with `Act` "Move the day". Three days before expiry the asker's note reads "Ends in 3 days" with `Act` "Keep it open".

**C. Thread (under its row; `BountyThread`).**
```
│   Maya · Regular                      ⋯      │
│                  My roommate leads Payments  │   <- the note, first bubble
│  Could you ask her this week?                │
│                  Sure. Send me two lines.    │
│  ───────────────────────────────────────     │
│  Write to Maya                        Send   │
│  Ask for the intro · Add as a friend    Pass │
```
"Earlier messages" quiet `Act` on top when `more`. Send is optimistic: the bubble shows at once; a refusal marks it "Not sent" with `Act` "Try again" and the reason. Enter sends on desktop, Cmd/Ctrl+Enter also; the draft is kept in `db.kv` per claim. "Ask for the intro" (asker) opens `AskIntroBox` with `friend={userId, name}` exactly as the Members tab does; "Add as a friend" shows only when not friends and reads "Requested" on press (`requestFriend`). Helper side shows "Withdraw" instead of "Pass", and system line "Dana asked for an intro to Sam" with `Act` "Open the ask" (scrolls to Asks). `⋯` menu: "Report", "Block". Read-only states replace the composer with one line: "Maya stepped back" · "You went another way" with `Act` "Bring back" · "Dana found what they needed. Thanks for offering" · "Cancelled" · "Expired" · "Maya left the group" · "Former member" · "Blocked" with `Act` "Unblock" (blocker only) · "Reported".

**D. Resolve (in the card, replaces the helper rows; one primary).**
```
│ Who helped?                                  │
│ ──────────────────────────────────────────── │
│ [x] (M) Maya                                 │
│ [ ] (L) Leo                                  │
│ ──────────────────────────────────────────── │
│ A word of thanks, optional                   │
│ ──────────────────────────────────────────── │
│ Nobody ticked is fine        Back   [Done]   │
```
Resolved card: check mark + "Maya helped" (or "Maya and Leo helped", or "Found"), worth in grey, asker's foot `Act` "Reopen" for 7 days. Expired, asker: "Expired" · `Act` "Reopen". Hidden by reports (asker only): "Hidden after reports".

## 7. Build order

Step 0, shared, one person, first: `packages/core/src/text/groupCommunity.ts` (limits, `bountyOrder`, `neededWords` + unit tests), `packages/core/src/server/api.ts` (types, paths), `packages/core/src/types.ts` (`BountyChat` row).

Server track:
1. `supabase/migrations/20270129_orbit_bounty_claims.sql`; `supabase/tests/sql/migration.test.ts` and `user-marks.test.ts` table lists.
2. `supabase/functions/orbit-api/routes/community.ts`: claims model, legacy mapping, syncLegacy, edit, withdraw, pass, resolve, reopen, extend, report, `standingOf`, `releaseBounties`, `settleBountyForAsk`.
3. New `supabase/functions/orbit-api/routes/bountyChats.ts`: `touchInbox`, mine, chat, send, read, mail rule; register in `api.ts`.
4. `routes/friends.ts` (block, unblock, ask system line), `routes/groups.ts` (release on refused), `routes/settings.ts`, `orbit-api/tables.ts`, `orbit-api/account.ts`, `_shared/email/messages.ts`.
5. `supabase/tests/functions/community-api.test.ts` and new `bounty-chats-api.test.ts`; `account-cleanup.test.ts`.

Web track (against the fake from day one):
1. `apps/web/src/test/fakeCommunity.ts`, `fakeOrbitApi.ts`.
2. `apps/web/src/db/schema.ts` (v28), `engine/serverSync.ts` (`PULL_TARGETS`), `integrations/orbitApi.ts`.
3. `engine/community.ts` (new moves), new `engine/bountyChats.ts` (unread count, chat read/send/read-mark, drafts).
4. New `components/friends/BountyCard.tsx` (split out of `GroupCommunity.tsx`), `BountyThread.tsx`, `YourBounties.tsx`; `GroupCommunity.tsx` (tabs, form row "By").
5. `pages/Friends.tsx` (`?chat=`, `?group=&bounty=` params used up in place like `?ask=`), `components/friends/Schools.tsx` (open on a tab), `components/AppShell.tsx` (Friends badge), `components/settings/PhoneSetting.tsx`.
6. `e2e/group-community.spec.ts`, component tests.

## 8. Tests

Server: several helpers claim one bounty and each has its own chat; a third member reads neither names, notes nor messages (404 on chat); own bounty refused; ninth claim `full`; withdraw then claim again reuses the chat; pass blocks re-claim, undo restores; resolve with none, one, several; thanks lands only in helped chats; others read "found"; `helped` counts once per asker per month and no `reputation_events` row is ever written, whatever the reward; reopen inside and outside the window and over the open cap; extend twice then `no_more`; needed-by validation and order; edit ask refused after a claim, bio and date allowed; send: length, 60 a day, same `clientId` twice gives one row, strict order under a burst, closed chat refused with the reason; read clears unread; inbox rows for both sides after each move; mark moves for the recipient only; email sent only when away, once per unread stretch, capped at 3, off by setting and by pause, body has no message words; leave as asker and as helper; block mid chat closes it and hides each from the other, unblock by the blocker only; report a bounty three times hides it, report in a chat closes it and writes the audit row; delete either account: claim and messages gone, the other's inbox line arrives as a deletion; export has both sides' claims and no other person's words; forward settles: picked closes, unpicked credits and stays open; legacy: old offer, pick, done payloads and answers unchanged in shape, stored `claimed` heals, backfill maps each old status (SQL test on seeded rows).

Unit (core/web): `bountyOrder`, `neededWords` at day edges, unread count from Dexie, optimistic send then refusal, legacy `status` handling in the card, `noSendingWait` still green.

Browser (fake API, desktop and 390px): claim with a note reads as offered at once and a refusal puts the note back; asker sees two helpers, opens one, writes, the other side's reply appears on a pulled row; badge on Friends appears and clears on open; `?chat=` opens the exact thread; withdraw and re-claim; pass and bring back; resolve with two ticked and thanks; resolved card for the others; reopen; needed-by choices and the passed-day prompt; extend; edit locked ask; report and block states; add as a friend and Ask for the intro from the thread; empty states of both tabs in both places; no em dash or exclamation mark in any visible text (extend the existing copy guard if there is one, else assert in the spec).

## 9. Decisions made for the owner

- No pick step: a claim opens a chat at once. Fewer states, and "multiple people can claim" reads literally.
- Urgency is a level the asker sets, on the owner’s word (first built as a needed-by date). It never changes notifications.
- Names of helpers are private until the asker thanks them; then public as credit.
- In-app notice is the unread line plus a Friends badge; no bell is invented (none exists). Email only when away, without the other person's words, as the reply nudge does.
- Unread and the list ride one new pulled table, so there is no polling and it works across devices and offline.
- Ask wording locks after the first claim, so nobody's offer ends up under different words.
- A forward credits the helper but closes the bounty only in the old picked case; the asker says when they are done.
- `helped` is capped at one per asker per month so play resolves cannot farm XP; dollars never touch stats or ELO.
- Block is a new write on the existing `blocked` status, because every read already honours it.
- Either account deleted removes the whole chat for both, as the cascade already implies.
- A private chat report closes that chat and goes to the owner's audit log; the three-report rule applies only to the public bounty.

Would cut first to keep it simple: unblock UI (leave the route), extend (reopen covers it), the "Open/Yours" tabs in the drawer (Friends page card already lists yours), system lines from the ask flow, per-day email cap (the once-per-unread-stretch rule already bounds it).

Not verified by running anything: that old browsers skip an unknown pulled table, where `refused` is written in `groups.ts`, and which base URL the mailer links should use (take the one the invite link in `friends.ts` uses).

### Critical Files for Implementation
- /Users/home/orbit-wt/bounties/supabase/functions/orbit-api/routes/community.ts
- /Users/home/orbit-wt/bounties/packages/core/src/server/api.ts
- /Users/home/orbit-wt/bounties/apps/web/src/components/friends/GroupCommunity.tsx
- /Users/home/orbit-wt/bounties/supabase/migrations/20270109_orbit_profile_marks.sql (template for the pulled table) with /Users/home/orbit-wt/bounties/supabase/functions/orbit-api/tables.ts
- /Users/home/orbit-wt/bounties/apps/web/src/components/SentChats.tsx and /Users/home/orbit-wt/bounties/apps/web/src/chat/ui/cards/outreach/parts.tsx (the row-opens-into-messages and card parts to reuse)


## 10. Changes to this plan before building (these win over anything above)

- Cut: the Unblock button (the route stays). Everything else above is built.
- The thread is drawn the way the opened conversation in Drafts, Sent is (`components/SentChats.tsx`): messages as plain
  lines with who and when, mine set apart by alignment and colour, no rounded boxes around each message, no boxes in a
  box. If `bubbleClass` draws a box, do not use it here.
- The new bounty form already exists in `GroupCommunity.tsx` (photo or logo, the ask, the bio, then plain rows
  "Company" and "Worth"). The "By" row is one more row of that kind. Editing a bounty reuses the same rows.
- A press looks done at once everywhere (claim, withdraw, pass, resolve, send, read); a refusal comes back in place
  with the reason. `apps/web/src/test/noSendingWait.test.ts` must stay green: no "Sending" label anywhere.
- No em dash and no exclamation mark in any text a person sees, and no emoji.
- Nothing is pushed, migrated or deployed while building. The migration file is written and tested locally only.
