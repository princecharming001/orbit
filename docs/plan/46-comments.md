# Plan 46: Comments

A tab that finds fresh LinkedIn posts where people announce internships and early-career roles, writes one specific
comment for each in the student's voice, and posts it from the student's own LinkedIn when they tap Post. Owner only
until the owner launches it (Settings, Launch). Roles is unchanged.

Research: the full notes and sources are in the session's research file; this plan keeps what the build needs.

## 1. What the posts are

Who posts: hiring managers and team members (best targets: 0 to 3 comments, replies likely), campus recruiters,
founders of small startups, employees offering referrals. Not targets: candidates asking for roles, career-advice
posts, "comment X and I'll send the link" lead-gen, copy-pasted "Started Hiring Yesterday 22 LPA" spam (93 to 475
comments, six accounts, one text).

Hooks and what each wants:

| Hook in the post | The ask | What Orbit does |
| --- | --- | --- |
| "DM me with your resume" | dm | short public comment, and a "Also DM" reminder on the card |
| "Apply at the link below" / "link in comments" | apply | comment about the role, not the link |
| "Comment below" (corporate recruiters) | comment | a specific comment |
| "I can refer you" | refer | specific comment, DM reminder |

Seasonality (today is December 2026): Summer 2027 posts continue, a second wave of startups, mid-size firms and
nonprofits runs January to March, then Summer 2028 and class of 2028 from August. "Fall 2026" is dead: posts that name
only a past season are dropped. The built-in searches name spring 2027, winter 2027 co-op, summer 2027, fall 2027.

## 2. Principles (the owner's earlier notes, applied)

- One screen, one decision per post: who, what they are asking for, the comment in full, Post or Skip. A setting with a
  sensible default is not shown as a setting.
- The whole comment is always visible. The box grows to its text; nothing scrolls inside three lines.
- Real context, not a raw dump: a card says who posted, their role, and what the post asks for in one line. The post's
  words are behind "Read the post", never pasted as a wall.
- Plain words, no em dashes, no exclamation marks, in the product and in the comments it writes.
- The tab title stays "Orbit".

## 3. Data flow

```
 searches (built in + the student's focus words), rotated, a few per look
        │  Unipile LinkedIn post search, student's own account, newest first, past week
        ▼
 normalize ──> dedupe (activity id from the URL, then post id, then text hash across authors)
        │
        ▼
 rules (core/comments/rules.ts): hiring signal, early career, year, voice, author, comments, age
        │   drop: candidate side, bait, spam, advice, stale season, old, crowded, repost, own post
        ▼
 keep the best few a day ──> Claude writes one comment each (student facts + voice, rules, SKIP allowed)
        │                          └─ checks: length, banned words, no claims the student did not make
        ▼
 Comments tab:  Ready | Posted | Skipped
        │ Post (one tap)                  │ Auto (owner's switch, off until turned on)
        ▼                                 ▼
 post step: owner switch, account, daily cap, gap + jitter, working hours, per-author week limit,
            "already there?" check after an unsure try ──> Unipile comment
```

## 4. Safety (a real LinkedIn account is on the line)

- LinkedIn's User Agreement bans automated commenting and LinkedIn publishes no safe numbers. Orbit already makes
  warm-up likes and comments through Unipile with its own caps; Comments follows the same discipline and says the risk
  plainly in Settings of the tab.
- Default is review: nothing posts without a tap. Auto is a switch that starts off.
- Caps: 5 comments a day (3 a day for the first two weeks), at least 8 minutes apart plus up to 12 random minutes,
  inside the student's 9:00 to 17:00. One comment per author a week, one per post ever, never on the student's own post.
- Post only fresh and uncrowded posts: at most 5 days old, under 100 comments.
- Sourcing is read-only and small: at most 3 searches per look, 3 looks a day.
- An unsure post (timeout) is looked for on the post before it is tried again.
- Account trouble (sign-in needed, restricted) stops posting and the tab says so.
- The owner's stop buttons (switches.ts) are honored.
- Never: cookie tools, scraping the student's feed, commenting on "comment for link" posts.

## 5. Data (migration 20261230_orbit_comments.sql, service role only like Roles)

`comment_settings` (mode review|auto, daily_cap, paused, focus words), `comment_posts` (post, author, score, signals,
summary, status new|ready|posting|posted|skipped|failed|expired, draft, final, comment_id, skip_reason, due_at),
`comment_runs` (what each look searched and kept). Feature switch `comments`, owner sees it, nobody else until
launched. Cron `orbit-comments` every 15 minutes queues `comments.tick`.

## 6. Server

- `core/comments`: types, rules (pure, tested), comment checks (pure, tested), caps and schedule helpers.
- `_shared/comments`: `source.ts` (searches, normalize, dedupe), `write.ts` (Claude writer), `run.ts` (one look),
  `post.ts` (one post under every check), `store.ts` (rows, list, actions).
- `orbit-api/routes/comments.ts`: POST `/comments/list`, `/comments/act` (post, skip, edit, restore), `/comments/settings`,
  `/comments/look` (look now, rate limited). All gated: offered feature or owner.
- `orbit-worker`: `comments.tick` (queues a look for each due student, and a `comments.post` for each due auto post),
  `comments.look`, `comments.post`.

## 7. The tab (match Roles: quiet, one column of cards, one drawer)

Header: "Comments", a one-line status ("3 ready, 2 posted today"), Look now, and a small Auto switch. Tabs: Ready,
Posted, Skipped. A card: avatar, name, "Role at Company", the ask as a quiet chip ("Wants a DM", "Apply link", "Can
refer"), age, one sentence of what the post says, the comment in an auto-growing box (editable), buttons Post and Skip,
and "Open post" as a link. Posted shows the final words and a link to the comment. Empty and first-run states say what
happens next in one line. Phone: single column, buttons full width.

## 8. Tests

core rules (many fixtures from real phrasings), checks, caps, schedule; functions tests with the PGlite harness (look,
dedupe, drafts, post with caps, unsure retry, switches, gating, delete user); web component tests (card, edit, post,
skip, empty states, nav only for the owner); e2e (owner sees the tab, a normal account does not).

## 9. Iteration log

v1: sketch (Unipile search, Claude drafts, auto posting).
v2 (after research): auto posting turned into an opt-in switch, default off, because LinkedIn bans automation and
publishes no safe limits; caps tightened to 5 a day and 3 for two weeks; fresh posts only (5 days), crowded posts out;
spam clusters caught by a text hash across authors; the "ask" (dm, apply, comment, refer) drives the card and an
"Also DM" reminder; stale seasons dropped; a model that can answer SKIP when no student fact fits.
v3 (critique): (a) one source is a single point of failure: `source.ts` takes a list of sources so a second
provider (HarvestAPI) can be added with a token, and the look reports "no source answered" plainly; (b) a draft that
invents a fact is worse than none: the writer sees only verified student lines and every draft is checked against
them for years, schools, companies and numbers it was not given; (c) the student should not have to tune anything:
no keyword box in the tab beyond one optional "Focus" line in a menu; (d) copy-and-open is offered beside Post
so the student can always do the last step by hand.
