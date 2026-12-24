# Plan 47: slash commands, and mass outreach by email and LinkedIn

Status: plan, final (2026-12-23), after two rounds of independent audit against the code (a sender walkthrough and a
code and rules review, each run twice). Branch `slash-outreach`. Build in the order of section 10.
Paths: `W/` = `apps/web/src/`, `S/` = `supabase/functions/`, `C/` = `packages/core/src/`.

## 0. Amendments from the owner (2026-12-23). These win over anything below.

1. **Who gets what is its own step.** "Write 22 emails" as the only choice gave no direction. New order: People, Groups,
   Samples, Send. Groups move from release 2 to release 1 and replace `versions` / `versionOf` (6.1, 6.4).
2. **No postal address and no opt-out line, ever, for `/email` and `/linkedin`.** An outreach batch never uses the
   `sales` register and is never blocked for a missing postal address. If the student's own goal is sales, an outreach
   draft is written with `advice` and the brief instead.
3. **No paced sending and no picked days.** Drop `days`, `PICKED_DAYS_ENABLED` and the "A few each weekday" form.
4. Ceilings in section 8 are approved as written.
5. The UI waits for the owner's approval of the visuals. The engine and the server are built first, with no UI change.

### 0.1 Groups

```ts
export type GroupMode = 'each' | 'same' | 'mine';   // Orbit writes each / one message for all / I write them
export interface BatchGroup {
  id: string; name: string; mode: GroupMode;
  say: string;                                      // what to tell or ask this group, the student's words, <= 550
  template?: { subject: string; body: string };     // mode 'same'
  sample?: { personId: string; draftId: string; approvedAt?: number };   // mode 'each'
}
// on BatchRow: groups?: BatchGroup[]; groupOf?: Record<personId, groupId>; notes?: Record<personId, string>;
```

- `suggestGroups(people, by)` with `by: 'role' | 'closeness' | 'company' | 'school' | 'none'`. No model call. Never more
  than 5 groups; a leftover group "Everyone else"; a single group when a split would leave one side under 2 people. The
  default `by` is the first that gives 2 to 4 useful groups, in the order role, closeness.
- The student can rename, add, merge and remove groups, move one or many people, and set `mode` and `say` per group.
- **Samples before the rest.** For a group in mode `each`, only one draft is written first (its sample). The student edits
  or approves it; then the rest are written following it. Nothing else is written, and no budget is spent, before that.
- `notes[personId]` is one line about that person only ("we met at the Haas mixer"); it reaches that draft alone.
- A row edited by hand, sent, or whose request has gone is never rewritten by a group change.

### 0.2 Server contract (in `C/server/api.ts`)

`DraftComposeRequest` gains `register?`, `brief?` (<= 550), `asMessage?`, `note?` (<= 200), `example?: { subject?: string;
body: string }` (<= 2,000 characters: the approved sample; follow its structure, length, tone and ask, never copy facts
about its recipient), `outreach?: boolean` (rule 2 above). `DraftApproveRequest.pastSafe?`,
`SourceConnectRequest.pastSafe?`.

### 0.3 The screens (approved by the owner 2026-12-23 and built; replaces 5 and 6 where they differ)

One card in the chat, with a step line in its header: People, Who gets what, Samples, Send.

1. **People.** The existing results table. Everyone starts ticked except people with no email. Button "Choose who gets what".
   **Look (owner, 2026-12-23: "dont like curved rectangle look").** No outlined boxes inside the card. Fields, choices and row
   actions are plain text; one row is 68px (photos, name, count, then the text, then the choice); hairlines between rows;
   only the row being edited is tinted, with its suggestions under it. Group tabs are underlined words. Filled pills only
   for changes. The main button stays.
2. **Who gets what.** "Split by" Role, Connection, School, Company or One group: `/email` starts on Role, `/linkedin` on
   Connection ("Connected", sent now; "Not connected", sent once they accept). Each group: name, count, faces, one text
   field, and Personal / Same for all / I write it. `say` starts **empty**; suggestion chips show only under the focused
   field. "Write 3 samples" is off until every group has something. Opening a group shows its people, a note for each, and
   "Move 2 to".
   The student decides the groups: the split menu ends in a free text line ("What they invest in"); "Add a group" takes who
   belongs in it and Orbit moves the people who fit; a group can be renamed; and groups named in the `/email` or
   `/linkedin` message, with what each gets, are used as they are ("Split by Your message"). Route: `POST
   /outreach/split` (`message`, `split`, `group`). Anyone it cannot place goes to "Everyone else".
   **Overlap (owner, 2026-12-23).** A person is in one group. When a message names two they fit, the first one named has
   them. A group added later takes its people out of the ones they were in, and the line under it says how many came from
   where ("2 from Partners, 4 from Angels") with **Undo**, which puts everyone back. A split and a move can be undone too.
   Their photos glide from the old row to the new one (`cards/outreach/FaceStage.tsx`); with reduced motion they are
   simply there.
3. **Samples.** One real person per group: edit, "Try someone else", "Tell Orbit what to change", "Use for all 5".
   Each change entered becomes a filled pill with a remove cross, up to 6; all of them apply to the sample and to everyone
   after it, and removing one undoes it (`changes` on the group and in compose).
4. **Send.** People by group, each with a tick. The safe number starts ticked; the others stay in Drafts. Ticking more shows
   "7 over the safe 15. Some may land in spam." beside "Send 22": one press, no second confirm. LinkedIn: "Send 6 messages,
   8 requests", then "7 of 14" with Stop.
5. **Replies.** Replied, Waiting, Not sent (`/linkedin`: Not accepted). A person is in one of them only.

   **Changed after writing.** Every message keeps what it was written from (`wroteFrom`). When the group is told
   something else, or the sample's words, a change or a line about the person differ, Orbit's own messages count as not
   written: they cannot be picked or sent, and are written again once the new sample is approved. A message the student
   edited is theirs and stays. A sample that already went gives way to someone nothing went to yet. Undo of a move, a
   split or a removed group brings back the messages, the sample and the words, approved only if nothing changed since.

## 1. What this is

Most chat messages stay as they are: plain words, general orchestration. A **slash command** is an occasional shortcut
to a specialised routine that runs without a model turn (cheaper, faster, always the same shape). The general chat can
reach the same routine through one tool, so nothing is locked behind the slash.

Release 1: `/email`, `/linkedin` (find people and write to many of them, safely) and `/outreach` (where every blast
stands). Release 2: a few each weekday at a picked time, versions for groups, "again", and `/followup`.

## 2. Rules this plan keeps

- `AUTO_SENDS_ALLOWED = false` and `PACING_ENABLED = false` stay. Nothing goes without the student's press or a time
  the student picked. Never use the paced path.
- LinkedIn is never scheduled. The follow-up after an accepted request is the one exception that already exists, and
  its exact words are approved on the press that sends the request.
- Going past the safe amount (section 8) lifts only the daily and weekly numbers, only for a send-now press. It never
  lifts do-not-contact, a reply since, the 72-hour cooldown, three unanswered, the fresh tap, or the approval hash.
  (Verified: on the server those run before `capReached`, `S/_shared/sending/send.ts:794-905` then `:933`.)
- No change to the chat's system prompt or playbook, and none to any core tool's description (one cached prefix).
- `/send` stays a full page, not a side-panel tab. Chat code never imports `W/pages/SendMany*`
  (`e2e/failsafes.spec.ts:198` expects that chunk absent on home).
- A blast never changes channel on its own. An email blast sends no LinkedIn request, ever.
- A message whose request has gone is frozen: no template, rewrite or version may change its words (its after-accept
  approval is bound to their hash, `C/linkedin/afterAccept.ts:116`).
- Two things here touch what `docs/pacing.md` parks, and each must be written into that file by the slice that builds
  it: the **gap inside one press** (7.2, release 1) and **picked days** (7.1, release 2, switch
  `PICKED_DAYS_ENABLED`, which needs the owner's yes before it is built).

## 3. The whole job, from the sender's side

| Step | What they need | Where |
|---|---|---|
| 1. Start | Type `/`, see the commands, pick one, say who | Commands menu over the composer |
| 2. Who | New people, people they know, a saved set, or a pasted list | The `outreach` routine |
| 3. Check | Who is in, who is left out and why, what can go today | Outreach card, in the chat |
| 4. Why | What they want from these people, in their own words | Purpose and brief: on the card, editable in Send to many |
| 5. Words | Written for each person; or one message with fields; or versions for groups; any row by hand | Send to many (`/send`) |
| 6. Send | Today's safe amount now; or a few each weekday at a time they pick; more only by a deliberate choice | Send to many |
| 7. After | What went, what waits, who replied, cancel the rest, tomorrow's LinkedIn press | The card, `/outreach`, a chip on the chat home |
| 8. Again | Yesterday's blast to new people with the same words; chase the silent ones | Recent rows, `/followup` |

Things the screens say plainly (never hidden, never a silent failure):

- One search keeps at most 40 people (`W/chat/tools/network.ts:845`), at most 30 of them new
  (`W/engine/peopleSearch.ts:1042`), and LinkedIn searches are limited to 10 a day. The card says "Found 34".
- Addresses for new people are looked up about 10 a day per provider (`S/_shared/budget.ts:61-89`).
- The server writes roughly 40 to 50 messages a day for each person (a dollar budget, `S/_shared/budget.ts:40`). A
  draft that fell back to a template is marked. One message for everyone has no limit.
- Orbit has no bounce detection. Email outreach sends from Gmail.
- A blast lives in this browser (`db.batches` is not synced). Without an account, scheduled emails go only while
  Orbit is open (`docs/pacing.md:80`).

## 4. Slash commands

### 4.1 Registry: `W/chat/commands.ts` (new)

```ts
export interface SlashCommand {
  name: string;          // 'email'
  title: string;         // 'Email outreach'
  description: string;   // about four words: 'Find people, email many'
  argHint: string;       // 'who, e.g. 20 seed investors in fintech'
  needsArgs: boolean;    // false: picking it runs it
  run(ctx: SlashContext, args: string): Promise<void>;   // no model turn
}
export function parseSlash(text: string): { command: SlashCommand; args: string } | undefined;
export function matchSlash(prefix: string): SlashCommand[];
```

`parseSlash` matches only `^/name(\s|$)` for a registered name, case-insensitive. Any other text starting with `/`
(a path, a typo, a stray key) is an ordinary message. Do not use the names `CommandPalette` or `PaletteAction`.

| Command | Does | Release |
|---|---|---|
| `/email <who>` | The outreach card for email | 1 |
| `/linkedin <who>` | The outreach card for LinkedIn | 1 |
| `/outreach` | Blasts of the last 30 days, newest first, each with its counts and Open. Runs on pick. | 1 |
| `/followup` | Everyone written to whose wait is over and who has not answered, as a list to untick | 2 |

### 4.2 The menu: `W/chat/ui/CommandMenu.tsx` (new), wired in `W/chat/ui/Composer.tsx`

- Opens when the composer's text starts with `/` and has no space yet. Above the composer, on the same surface as the
  "+" menu (`glass glass-strong`, `rounded-[6px]`, `fade-up`, `fitAbove`). Header "Commands".
- Each row: `/name` on the left in the command style, the description on the right, muted. First match highlighted;
  filters as the student types. No match: one muted row "No command called x", and Enter sends the text as usual.
- Keys: Up, Down, Enter or Tab to pick, Escape to close (text stays). The menu takes Enter before the composer's own
  handler (`Composer.tsx:197`). Click picks. `role="listbox"` with `aria-activedescendant`.
- Picking makes the command a token (4.3) and keeps focus in the box. With a command and no arguments the menu shows
  the hint ("who, e.g. 20 seed investors in fintech") and, in release 2, up to three Recent rows; picking one fills
  the box and does not send.
- A command that needs arguments and has none is not sent.
- The "+" menu gets a "Commands" row that types `/` and opens the menu.
- Test ids: `command-menu`, `command-row-<name>`, `command-recent`, `command-token`.

### 4.3 The command's look

Decision: accent colour and semibold, in the composer and in the sent bubble.

- **While typing the name** (`/em`, no space yet): the whole value is the name, so the textarea's own text takes the
  command style through a class. Nothing is layered.
- **Once it is a command** (`/email ` with its space, typed or picked): the composer shows a fixed token, the text
  `/email` in the command style, at the start of the first line. The textarea holds only the arguments and gets
  `text-indent` equal to the token's measured width, so the first line starts after the token and later lines wrap
  under it like ordinary text. The token is plain text in the textarea's font size and line height (no pill, no
  padding), inside a wrapper with `overflow: hidden`, moved by `-scrollTop` so it scrolls away with the first line
  (the box grows to 200px, then scrolls inside: `Composer.tsx:165`, `:338`).
- The composer's stored text stays the full string (`/email 20 investors`): drafts, sending and tests see one value.
  The textarea shows what follows the prefix; `onChange(args)` stores `prefix + args`.
- Details that must hold: no conversion while an IME composition is open; pasting or filling `/email x` while already
  a token does not store the prefix twice; the placeholder after the token is the command's `argHint` (not "Message
  Orbit", `Composer.tsx:337`); Backspace at the very start dissolves the token to `/email` as typed text with the
  caret at its end, and the menu reopens; the width is measured again on `document.fonts.ready`.
- No mirrored copy of the text and no transparent text (audited as fragile: scrollbar gutter, trailing newline, iOS
  inset, IME underline). If the token does not line up on a phone, the fallback is the token on its own short row
  above the text.
- **Sent bubble** (`UserBubble`, `W/chat/ui/Thread.tsx:59-82`): the leading `/name` in a `<span>` with the command
  style (semibold and accent, or full-contrast semibold if the bubble itself is accent). `textContent` identical to
  today (`user-bubble.test.tsx:32`, `thread.test.tsx:114`).
- Colour and weight from tokens only. No emoji, no characters used as icons.
- Check in a real browser at phone and desktop width, one line and three lines.

### 4.4 Running a command: `W/chat/agent/index.ts`

In `send`, before `nameFrom` (`:445`) and the draft-ask path: `parseSlash(text)`, then `command.run`.

- Title without the slash and without pasted content: "Email outreach: seed investors in fintech".
- The stored user turn is the text as typed, except a pasted list, stored as `/email 25 pasted people` (the parsed
  rows go in the tool input, never into the title or the model's history).
- The routine calls `runToolDirect(conversation, tool, input, 'router', watch)` or `sayText`. Works with AI off.
- Skip `learnAfterTurn` for a command turn.

Arguments for `/email` and `/linkedin`, read without a model:

1. A leading whole number is the count, clamped 1 to 40, only when the next word starts with a lower-case letter
   (`/email 30 analysts…` yes; `/email 500 Startups alumni` no). When in doubt, no count.
2. `/email` with email addresses in it is a **pasted list**: split lines on tabs, commas or semicolons; drop a header
   row; each line gives an address and, when present, a name and a company. A line with no name gets one made from the
   address, flagged "Check the name". Nothing is saved yet: people are added when the student presses the card's
   button (`addPersonByHand`, which dedupes on email and needs a name, then `await pushOutbox()`).
3. "to contact" or "my list": people in the To contact stage (`db.chats`, `stage === 'identified'`, not archived,
   `oneCardEach`). "my targets": `filterPeople(…, 'targets')`.
4. Otherwise the rest is the search query.

Purpose guess, always editable: investor, fundrais, vc, angel → Investors; beta, tester, try my, feedback on my →
Beta users; else the student's active goal decides (a fundraising goal → Investors); else Coffee chat.

### 4.5 One tool: `outreach` (`W/chat/tools/outreach.ts`, new, deferred)

```ts
input: {
  channel?: 'email' | 'linkedin';
  query?: string; count?: number;
  list?: 'to_contact' | 'targets';
  pasted?: { name?: string; email: string; company?: string; checkName?: boolean }[];
  batchId?: string;              // one blast's status
  followUp?: boolean;            // release 2
}
→ kind 'outreach', ui: { mode: 'pick' | 'status' | 'recent', channel, query, count, purpose, table?, people?, pasted?, batchIds?, blocked? }
```

- Not a core tool, so it adds nothing to the loaded tool list. The model finds it by tool search for "email 30
  investors I don't know" or "how is my outreach going". No change to `find_people` or `draft_to_matching`.
- Declared kind **`write`** like `find_people` (`network.ts:698`): a `read` tool skips the run-once guard and the
  audit (`W/chat/registry.ts:301`), so a retried turn would repeat a paid search.
- It runs the search itself and **always** returns kind `outreach`:
  - account: the same search `find_people` runs. Export what is needed from `network.ts` (`accountReady :151`,
    `sourcingAsk :790`, `withNamed :825`, `peopleTable :849`); do not call the tool. Pass a `GoalKind` for the
    purpose to `runPeopleSearch`.
  - no account, or the sample student: people they know who match (`runPeopleSearch` gives network rows), the demo's
    invented people for LinkedIn (`mockSourcing :1022` returns an envelope: take its rows), and the card offers "To
    contact", paste, and "Sign in to find new people".
- Before spending a search it checks the channel: Gmail (send scope) or LinkedIn not connected → `blocked` with the
  one step that fixes it, nothing searched. The card then shows "Search now", which runs the tool again.
- Registration: `W/chat/registry.ts`; capability: reuse the existing send-to-many id (count stays 227); tool count
  114 → 115 (`capabilities.test.ts:88-89`); `integration.test.ts:589-598`; a `registry.test.ts` example (it runs on
  the demo and must not return an error); `progress`; a description that passes the "call this when" pattern.
- `outreach` in `ResultKind` (`W/chat/types.ts:13`), the `ResultCard.tsx` switch, and `OUTCOME_KINDS`
  (`Thread.tsx:197`).

## 5. The outreach card: `W/chat/ui/cards/OutreachCard.tsx` (new custom card)

Test id `result-outreach`. Few words; one primary button.

### 5.1 Pick (before anything is written)

1. Header: channel mark, "Email outreach" or "LinkedIn outreach", the query, "Found 34".
2. **Asking for:** a purpose select (Coffee chat, Investors, Beta users, Something else) and one field, "What do you
   want from them?", with a placeholder per purpose. Required except for Coffee chat. The last brief per purpose is
   remembered and prefilled.
3. **Who:** for a search with an account, the existing table (`W/components/account/FindPeople.tsx` embedded, as
   `FoundTableCard` does), with two changes to that component: a seed can carry picks (today `seeded` starts with
   none, `:109-114`), and a prop hides its own "Act on N" menu (`:750`), because the card's button is the only
   action. For everything else a compact tick list (name, title and company, a state word). Ticked by default: the
   best people who are not left out, up to the count asked for.
4. **One count line**, the detail one tap away:
   - Email: "12 have an address · 19 to look up · 4 left out". Left out opens the reasons: already in touch, asked
     not to be contacted, wrote recently, no address found, or a **guessed** address (`emailConfidence === 'guess'`
     only; `pattern` addresses go, with today's "not confirmed" note) with "Include".
   - LinkedIn: "8 connections · 22 get a request first". Detail: "Requests go without a note. Your message sends when
     they accept." and an unticked "Add a note to the request".
   - Then, muted: "Today: 15 emails" or "Today: 8 messages, 15 requests" (`batchRoom`, and `invitesRoom` of 7.2).
5. **Button:** "Write 12 emails", and under it "19 join when found" when lookups are pending; "Write 30 messages" on
   LinkedIn. It saves new people (`addSourced`; `addLinkedInFound` in the demo; `addPersonByHand` for a pasted list),
   starts address lookups, creates the batch through `useActOnPicked` → `createBatch(user, ids, { outreach })`, and
   opens `/send?batch=…&via=…`. (The saving stays where it is, in `FindPeople` and `actOnPicked`; only the batch
   option is new.)

Nobody found, nobody ready, not connected, signed out: the card says which and gives the one step. No dead end.

### 5.2 Status (once its batch exists)

The card finds its batch by the action id that made it. One line: "12 sent · 15 go Thu 8:00 am · 13 ready · 2 replied";
on LinkedIn "15 requests sent · 4 accepted · 2 to send"; "17 need an address" when that is so. Then:

- **Open** (always): `/send?batch=…`, where every action lives.
- **Cancel the 28 not sent** (when emails are scheduled): `cancelSend` over the batch's scheduled drafts.
- "2 replied" links to those conversations.
- Batch discarded: the card goes back to Pick.

Only the newest outreach card in a conversation reads live (`batchProgress` costs a query per sent row,
`W/engine/batch.ts:626`); older ones show Open only.

## 6. The words: Send to many (`W/pages/SendMany.tsx`)

Kept: per-row edit, Send on a row, the template editor with `{first} {last} {name} {company} {title} {school}`,
"Needs a line" gaps, every `send-many-*` test id, the chunk name.

### 6.1 A blast now lasts days: what is saved on the batch

`BatchRow` (`W/db/schema.ts`, not indexed, no Dexie bump) gains:

```ts
outreach?: {
  channel: 'email' | 'linkedin'; query: string; purpose: 'coffee' | 'investors' | 'beta' | 'other';
  brief?: string; count?: number; withNote?: boolean; sourceActionId?: string;
  noAddress?: string[];      // looked up, nothing found (only if the person record has no such marker already)
  followUp?: boolean;        // release 2
  days?: { date: string; time: string; draftIds: string[] }[];   // release 2
};
editedIds?: string[];        // drafts edited by hand (today only in memory, SendMany.tsx:91)
versions?: BatchVersion[]; versionOf?: Record<string, string>;   // release 2
```

- **Removing someone** takes them out of `personIds` and `draftIds` and discards their unsent draft (today it is only
  `setRows(filter)`, `SendMany.tsx:746`, so they come back on reload from `b.personIds`, `:214`). No separate list.
- **`editedIds`** is written on every hand edit and read on load; `templateMayWrite` (`batch.ts:388`) refuses those
  drafts, so a template, a rewrite or a version never overwrites a hand edit.
- **Channel lock.** With `outreach.channel` set, `recipientState` and the late-join path (`W/pages/sendManyLate.ts`)
  never move a person to the other channel (`batch.ts:129` does today). No address yet: the row says "Looking for an
  address", is not written and not sent. Looked up and not found: "No address found", left out, never looked up again
  on its own; "Look again" is one press per person.
- `cleanStaleBatches` (`batch.ts:728`) leaves a batch with `outreach` alone for 30 days.

### 6.2 Purpose reaches the writer

- A line at the top: "Asking for: Investors · Raising a seed round for…" with **Edit**. After an edit, **Rewrite 22**
  is its own press (it spends writing budget) and skips rows edited by hand, sent, or whose request has gone.
- `DraftComposeRequest` (`C/server/api.ts`) gains `register?: GoalKind`, `brief?: string` and `asMessage?: boolean`.
  `S/orbit-api/routes/drafts.ts` passes them to `composeDraft`.
- `compose.ts` `resolveGoal` (`:770-791`): with `register`, use the student's active goal of that kind if there is
  one, else an in-memory goal of that kind whose `criteria.playbook` is the brief; do **not** fall back to the chat's
  goal. Loosen `GoalRow` (`:760`) so the in-memory goal needs no `id` or `title` (used at `:436`, `:671`). Nothing is
  saved, no goal is created. Without `register`, `brief` is appended to the resolved goal's playbook for this draft.
  Brief cleaned and cut at 550 characters (the playbook text is cut at 700 with other parts, `C/drafts/niche.ts:402`).
- `asMessage: true` skips the connection-note path (`compose.ts:401-402`, `:619` `fitConnectionNote`), so a stranger's
  LinkedIn draft is a full message, not a 200-character note.
- Purposes: Coffee chat → no register, brief only. Investors → `fundraising`. Beta users → `advice` with the brief
  (`community` is an event-invitation playbook, `niche.ts:278`; `sales` needs a postal address). Something else →
  `advice` with the brief.
- Browser: `draftForBatch(user, personId, now, channel, { register, brief, asMessage })`; with a register it sends no
  `goalId` (`batch.ts:361` sends the chat's today). Without an account the local writer is used as today, and the
  default template's words are chosen per purpose (today's are a student's coffee-chat words, `SendMany.tsx:75`).
- A draft the server wrote from a template (`ServerDraft.generatedBy`, `api.ts:494`) shows "Written from a template"
  with **Write again** (discard the draft, then compose: `draftForBatch` returns an existing draft as it is,
  `batch.ts:349-355`). When the server has run out for the day, once: "Writing limit reached today. Use one message
  for all, or finish tomorrow."

### 6.3 Reading before sending

- "My own message" keeps every row listed and editable (today it hides them, `SendMany.tsx:723`), and the preview
  steps through people with previous and next (today only the first).
- The limit line reads "Safe amount: 15 emails a day" (today "Gmail allows 15 emails a day", `SendMany.tsx:891`).

### 6.4 Versions: different words for different groups (release 2)

```ts
interface BatchVersion { id: string; name: string; mode: 'orbit' | 'own'; template?: { subject: string; body: string }; brief?: string }
```

- A batch without versions behaves exactly as today.
- A strip above the list: "All 40 · Angels 22 · Funds 18 · Add". Picking a version shows its people and its editor
  (written for each with its own brief, or its own message). A version can be renamed and removed (its people return
  to the first).
- Moving people: a filter field over the list (name, title, company, school), "select everyone shown", "Move to".
  One mechanism for every rule.
- A row moved to another version takes that version's words unless it was edited by hand ("Edited by you", with "Use
  the version's words") or is frozen (section 2).
- **One person, one note.** On a row Orbit wrote: "Rewrite with a note…" takes one line ("we met at the Haas mixer")
  and writes that row again with it (appended to the brief). Not on rows from the student's own template.
- A row whose text names a day ("tomorrow", "this Thursday") and is scheduled for a later day is flagged "Mentions a
  day".

## 7. Sending

### 7.1 Email

Today's confirm and the clock beside Send all stay. When more is listed than fits today, the confirm offers, the
first one chosen:

1. "Send 15 now, keep 25 as drafts" (today's behaviour).
2. "Send all 40 now" (section 8).

Without an account: fix `sendDueQueued` (`W/engine/send.ts:1862`) so a scheduled email is cancelled when that person
has written since it was queued (the server does this, `send.ts:806`); the schedule confirm says "These go while Orbit
is open."

**Picked days** (release 2, behind `PICKED_DAYS_ENABLED` in `C/safety/pacing.ts`; needs the owner's yes, because it is
close to the parked "spread over days", `docs/pacing.md:25`). In the clock's picker, beside "Tomorrow morning", a row
"A few each weekday…". Always there for two or more emails, never preselected. It opens a small form the student
fills: how many a day (at most the safe amount), the time (default 8:00 am), the start date (default the next
weekday). The days are then listed by name, each with a remove control: "Thu Dec 24 · 15 / Fri Dec 25 · 15 /
Mon Dec 28 · 10". Button: "Schedule 40 emails".

- Every day and time shown is the student's own pick. Orbit only fills the days in list order. No dealing of people
  by company, no random minutes, no send windows.
- One `scheduleAt(user, drafts, at)` call per day with `pickedTime: true` (`W/engine/scheduledSends.ts:155`); a day
  that already holds scheduled mail takes only its remaining room, shown before the press. Server bounds stay: 2
  minutes to 60 days ahead (`S/_shared/sending/send.ts:311-314`).
- Afterwards the day list stays in Send to many with "Cancel this day"; people who get an address later show as
  "6 ready, no day", and reopening the form places them in remaining room.
- Wording must not read as Orbit pacing: `e2e/send-many.spec.ts:94` forbids `/pace|spread|over \d+ days/i` on the
  default page and stays as it is. `docs/pacing.md` gains "Picked days (kept either way)" describing exactly this.

### 7.2 LinkedIn

- **Lanes, per person.** A connection gets the message now (counts against 10 a day). Anyone else gets a connection
  request **without a note**: `sendRequestWithoutNote(user, draftId, body, now, { alone: true })`
  (`W/engine/blankRequest.ts:106-112`; a refusal leaves the draft alone), the row's message kept to send when they
  accept (the request counts against requests only: 15 a day, 60 a week).
- **One message per row.** The row shows a single message labelled "Sends when they accept" (written with
  `asMessage`). With `outreach.withNote` ticked on the card, the row is today's: a note of at most 200 characters and a
  follow-up box.
- **The approval is explicit.** The confirm says "22 requests, no note. Each message sends when they accept." (with
  notes: "22 requests with your note. Each follow-up sends when they accept."). That press approves each message's
  exact words, as `docs/pacing.md` requires for the after-accept exception.
- **Request sent is a state**, derived from `afterAcceptState` (`C/linkedin/afterAccept.ts:46-54`: status `draft` plus
  the after-accept marker), with no new stored field. Such a row: is excluded from `goable` (`SendMany.tsx:338-340`)
  and counted in `hasGone` (`:349`); gets a `requested` bucket in `batchProgress` (`batch.ts:637` counts it stopped
  today) and a `requested` outcome on the Done page; is skipped by templates, rewrites and versions (`batch.ts:393`
  and `SendMany.tsx:317-327` would rewrite it today and void its approval); and is **not** cancelled by Discard
  (`batch.ts:693` would today). Day two's "Send 15" takes the next 15. (It cannot go twice: `W/engine/send.ts:1197`
  refuses a waiting draft.)
- **Accepted, not yet sent.** A follow-up goes on its own only when the accept is seen within 2 hours and the student
  has an account, and follow-ups share the 10 messages a day. Accepted people whose message has not gone are listed
  first as "Accepted: send now" (or "tomorrow" when today's 10 are used).
- **With a note:** on LinkedIn's note limit, remember it (`rememberNoteLimit`) and send that row and every later one
  without a note (`W/engine/send.ts:838-846` retries only in the background path today).
- **Requests room:** `invitesRoom(userId, now)` in `W/engine/outreach.ts` counts requests sent in the last 24 hours and
  7 days from local rows against `SEND_CAPS`. The server stays the judge for accounts; the same count is the cap on
  the no-account path (`blankRequest.ts:203-212` sends uncounted today). `batchRoom` knows only email and messages
  (`batch.ts:551`).
- **One press, one at a time, a few seconds apart:** 10 to 16 seconds between requests, 4 to 8 between messages,
  shown as "Sending 3 of 15", with **Stop**. The delay is injectable (zero in tests and the demo). Written into
  `docs/pacing.md` as manners inside one press; nothing is scheduled.
- A refusal for the request limit stops the run cleanly; the rest stay ready and the page says when room returns.
- **Tomorrow.** The chat home shows one chip while a LinkedIn blast has people ready or accepted and room today:
  "Send today's 15 on LinkedIn" (`W/chat/ui/homeStatus.ts`), which opens `/send?batch=…` directly.

## 8. Safe amounts, and going past them on purpose

Defaults stay (`SEND_CAPS`): 15 emails, 10 LinkedIn messages, 15 requests a day and 60 a week. Well under what the
platforms tolerate, on purpose. `SEND_CAPS` and its test do not change.

New in `C/safety/rules.ts`:

```ts
/** The most Orbit sends in any 24 hours when the student chooses to go past the safe amount. */
export const OVER_CAPS = { gmailPerDay: 200, linkedinPerDay: 100, linkedinInvitesPerDay: 50, linkedinInvitesPerWeek: 150 };
/** How fresh the press must be for a send past the safe amount. */
export const PAST_SAFE_FRESH_MS = 15 * 60_000;
```

Sources: Gmail stops a free account at 500 a day, and cold-email practice puts one mailbox at 30 to 50. Unipile
advises about 150 requests a week on a free LinkedIn account (200 on paid), and its own limiter allows 50 a day;
messages 100 a day. Each is one number to change.

- **One path.** In the send confirm only: "Send all 40 now", which opens a second step with one sentence of risk
  ("Over the safe amount. Gmail may mark these as spam." / "Over the safe amount. LinkedIn may restrict your account
  for a week or more.") and the button "Send all 40". Past `OVER_CAPS`: refused, with the reason. Never for scheduled
  sends or picked days.
- **Contract.** `DraftApproveRequest.pastSafe?: boolean` and `SourceConnectRequest.pastSafe?: boolean`
  (`api.ts:307`). (Not `overLimit`: that already means the opposite in `SendNowOutcome`, `batch.ts:548`.)
  - `S/orbit-api/routes/drafts.ts:197-211` and `S/orbit-api/routes/source.ts:114-118` copy fields one by one: add it
    in both. `/drafts/approve` refuses `pastSafe` with `sendAt`, `paced` or `afterAccept` (`past_safe_now_only`).
    `/source/connect` accepts it together with `keep` (the request itself may go past the safe amount; its kept
    follow-up still obeys 10 a day when it sends).
  - `approveDraft` records `past_safe: true` on the `draft.approve` audit row. `sendDraft` honours it only on the
    **newest** row with `action = 'draft.approve'`, actor the user, for this hash (the list is `order by created_at
    desc`, `send.ts:819`; tap channels also write `draft.confirm`, `:348`; today approvals are matched with `.some`,
    `:823`), and only when that row is at most `PAST_SAFE_FRESH_MS` old. Older: the ordinary cap applies, the draft
    stays a draft, reason `past_safe_expired`.
  - With it, `capReached` uses `OVER_CAPS` and counts the last **24 hours** (not since local midnight, `send.ts:1243`),
    so two presses around midnight cannot double the ceiling. `inviteCapReached` (`send.ts:1364`) gets a caps
    parameter defaulting to `SEND_CAPS`; its other callers (`S/_shared/warmup/request.ts:95`, `:127`, the paced path)
    pass nothing and are unchanged.
- **Browser.** `approveOnServer` (`W/engine/send.ts:689-706`, positional arguments), `sendLinkedInOnServer`,
  `blankRequest.ts:155`, `approveAndSend`, `checkSendAllowed`, `roomToday`, `sendBatchNow` take `pastSafe`.
  `sendDueQueued` and `scheduleAt` never do.
- **Only a press sets it.** A test asserts no chat tool schema has `pastSafe`, and no chat tool, autopilot or
  background path passes it.
- Untouched: the sales cap, every non-numeric rule.

## 9. After, again, follow-ups

- **`/outreach`** (release 1): blasts of the last 30 days as a short list, each with its line of counts and Open.
- **Recent** (release 2): the argument stage of the menu lists the last three distinct blasts of that channel.
  Running one again searches for people not yet written to (`recipientState` already leaves out anyone written to or
  with a draft) and creates the batch with last time's purpose, brief, versions and templates
  (`createBatch(…, { from })`).
- **`/followup`** (release 2): the card in list mode with everyone whose first message went, whose wait is over
  (`recipientState` ready for a `bump`) and who has not answered; untick anyone. Then a follow-up batch in Send to
  many, where `/outreach` also links ("8 have not answered: follow up"). A follow-up batch may use one shared message:
  `templateMayWrite` allows a `bump` the batch itself created when `outreach.followUp` is set (never a draft that
  existed before).
- Replies, booked calls and the funnel are the existing ones.

## 10. Build order

Four build steps, two releases. Each step ends green: `npx biome check .` (0 errors), `npx tsc --noEmit -p .` in
`apps/web` and `packages/core`, vitest with `TZ=UTC --maxWorkers=3` for the touched areas, the listed e2e. Nobody
commits or pushes inside a step; the reviewer commits after reading the diff.

| Step | Contents | Files it owns |
|---|---|---|
| **A. Server and core** | `OVER_CAPS`, `PAST_SAFE_FRESH_MS`; `pastSafe` on the server; `register`, `brief`, `asMessage` in compose | `C/safety/rules.ts`, `C/server/api.ts`, `S/_shared/sending/send.ts`, `S/_shared/sourcing/connect.ts`, `S/_shared/compose/compose.ts`, `S/orbit-api/routes/drafts.ts`, `S/orbit-api/routes/source.ts`, `supabase/tests/functions/*`, every `dist/` (`pnpm build:functions`) |
| **B. Chat** | sections 4 and 5, `/outreach`, the `BatchRow` fields, `createBatch({ outreach })`, the channel lock, the `cleanStaleBatches` rule | `W/chat/commands.ts`, `W/chat/ui/CommandMenu.tsx`, `W/chat/ui/Composer.tsx`, `W/chat/ui/Thread.tsx`, `W/chat/agent/index.ts`, `W/chat/tools/outreach.ts`, `W/chat/tools/network.ts` (exports only), `W/chat/registry.ts`, `W/chat/types.ts`, `W/chat/ui/cards/OutreachCard.tsx`, `ResultCard.tsx`, `PeopleCards.tsx`, `W/components/account/FindPeople.tsx`, `W/components/search/actOnPicked.tsx`, `W/engine/outreach.ts`, `W/db/schema.ts`, `W/engine/batch.ts` (only `createBatch`, `recipientState`'s channel lock, `cleanStaleBatches`), `W/pages/sendManyLate.ts` (channel lock), chat tests, `apps/web/e2e/outreach.spec.ts`, `apps/web/e2e/fakeApi.ts` |
| **C. Send to many** | 6.1 to 6.3, 7.1 without picked days, 7.2, section 8 in the browser, the home chip, `docs/pacing.md` (the gap) | `W/pages/SendMany.tsx`, `W/engine/batch.ts` (the rest), `W/engine/send.ts`, `W/engine/scheduledSends.ts`, `W/engine/blankRequest.ts`, `W/chat/ui/homeStatus.ts`, their tests, `apps/web/e2e/send-many.spec.ts` |
| **D. Release 2** | picked days (after the owner's yes), versions, one note, "Mentions a day", Recent, `/followup` | `C/safety/pacing.ts`, the files of C, `W/chat/commands.ts`, `W/chat/tools/outreach.ts`, `OutreachCard.tsx`, `W/engine/outreach.ts`, `docs/pacing.md` (picked days) |

- A and B share no file and are built side by side. B compiles and passes without A.
- **B does not ship alone**: with only B live, the card would open a Send to many that ignores the brief, sends
  strangers a note, and counts requests wrongly. Release 1 is A, B and C together. Release 2 is D.
- C starts after A and B. D after release 1 is live.

Existing tests to update (not delete): `W/chat/__tests__/capabilities.test.ts:88-89`, `integration.test.ts:589-598`,
`registry.test.ts:86`, `send-all-manual.test.tsx:145`; `W/chat/ui/thread.test.tsx:114`, `user-bubble.test.tsx:32`;
`apps/web/e2e/send-many.spec.ts:81-94`, `:114`; `W/pages/SendMany.rowSend.test.tsx:352-369`;
`W/engine/send.test.ts:483`, `:894`; `supabase/tests/functions/manual-sends.test.ts:201`,
`source-connect.test.ts:260-281`, `after-accept.test.ts:367`. The CI step "Edge Function bundles are current" needs
the three rebuilt bundles committed.

New tests: `commands.test.ts` (parse, match, the count rule, a pasted list with tabs and a header);
`command-menu.test.tsx` (open, filter, keys, pick, unknown, not sent without arguments); the composer token (stored
value, backspace, fill, no doubled prefix); the bubble span with unchanged `textContent`; `outreach-card.test.tsx`
(pick and status, both channels, no account, not connected, guessed address, the button's count); registry and
capability counts; `engine/outreach.test.ts`; batch tests for the channel lock, removal and `editedIds` surviving a
reload, the request-sent state (not goable, not rewritten, not discarded), requests room; server tests for `pastSafe`
(newest approval only, 15 minutes, refused with `sendAt`, accepted on connect with `keep`, rolling 24 hours, the
ceiling), `register` and `brief` (no fallback to the chat's goal), `asMessage`; "no chat tool passes `pastSafe`"; e2e
`outreach.spec.ts` (`/` opens the menu and filters, the token shows, `/email` with the fake API reaches the card,
Write opens Send to many with the right people, an email blast never produces a LinkedIn request, `/linkedin` sends
strangers a request without a note and day two takes the next people).

Deploy: push; deploy `orbit-api`, `orbit-worker`, `orbit-webhooks` from the pushed sha; check the live site. The old
functions ignore unknown body fields, so the new web app degrades cleanly for the minutes between.

## 11. Not in this release

| Left out | Why | When |
|---|---|---|
| Orbit sourcing and sending new people every morning on its own | "nothing goes without your press" | never automatic; Recent makes it two presses |
| Bounce detection and an automatic pause | needs ingestion of delivery failures | next |
| `{opener}`: one personal first line per person inside a shared message | needs a small batched writer on the server; the cheapest way to personalise many | next |
| Customers (sales register), and an opt-out line and postal address for product pitches to strangers | the sales register requires them (`send.ts:228`); the Beta users purpose does not; an owner decision | when decided |
| Attachments on a blast (resume, deck) | not verified in Send to many | next |
| "12 never accepted: email them instead" | crosses channels; needs addresses | next |
| A file upload for lists | paste covers it | when asked |
| Reply rate per version; a test send to yourself | small | next |

Commands worth adding next, all cheap on this registry: `/find` (search only), `/drafts`, `/today`, `/prep <name>`,
`/debrief <name>`, `/intro <name>`, `/coverage <company>`. Recruiting ones, held: `/timeline`, `/firm`, `/whyfirm`,
`/plan <bank>`.
