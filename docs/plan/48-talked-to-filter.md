# Plan 48: Who you have talked to, as a filter everywhere

"Investors at good firms I haven't talked to" should return investors the student has not talked to. Today it does
not. This plan gives Orbit one fact per person, the contact state, computed in one place, and makes every search,
list and chat tool read it, without adding a model call, a paid search or a slower screen.

Draft 4 (2026-12-23), final. Read against `origin/main` at `06f945d6`. Draft 2 was the cost and speed pass (§5).
Draft 3 applied an independent stress test of the definition, freshness, identity and wording. Draft 4 applies an
independent check of every claim against the code and adds the surfaces it found (§8, Appendix).

## 1. What is wrong today

Four separate faults. Each one alone breaks the ask in the title.

1. **The phrase is not read.** `compileSearch` (`apps/web/src/chat/agent/searchCompile.ts:386`) sets
   `everTalked: false` only for "never talked" and "haven't ever talked". "I haven't talked to", "havent talked to",
   "haven't reached out to", "I've talked to" set nothing. The Find people model reading (`interpretSchema`,
   `apps/web/src/engine/peopleSearch.ts`) has no field for it, and its instructions say a criterion must be
   something a profile could show, so the phrase is dropped.
2. **For an Orbit account the engine cannot see who was talked to.** `checkRelationship`
   (`packages/core/src/search/predicates.ts:914`) reads `RelInfo.lastConversationAt`, which the browser fills from
   `person.strengthBreakdown.lastConversationAt` (`apps/web/src/engine/networkSearch/docs.ts:182`). Only a browser
   account computes `strengthBreakdown` (`apps/web/src/db/repo.ts:211`). For an Orbit account the server scores,
   the sync sends a score and a band (`supabase/functions/orbit-api/tables.ts:222` omits the rest), and the browser
   holds 180 days of networking mail only. So "talked in the last 30 days" is true of no one, and "never talked"
   is true of everyone (or, with no LinkedIn connect dates, unknown for everyone, and every row lands in
   "unchecked").
3. **People found outside the network are not filtered.** `runPeopleSearch` passes the relationship filter to the
   network search only. The outside search returns people the student already has (`knownPersonId`), and
   `outsideRows` lists them unless the network search listed them first. The sentence, with "i havent talked to"
   in it, also goes to the paid providers as the search words (`query: form.ask`, `peopleSearch.ts:1038`).
4. **"At good firms" is read as a company called "good"** when the rules read the sentence without the model
   (`lowerAt`, `searchCompile.ts:296`), a must filter that leaves almost nobody.

Also: "talked" has four meanings in the code (`lastConversationAt`, the server's `last_interaction_at`,
`isReciprocal`, a chat stage), and none is right for this. `isReciprocal` is true for an introduction alone;
`last_interaction_at` counts a meeting of any size and is never lowered.

## 2. The contact state

One value per person, the same on the server and in the browser.

| State | Meaning |
| --- | --- |
| `talked` | a direct exchange: a thread of at most 3 people where both wrote; the student wrote and they wrote back later (any thread); a meeting of at most 4 people that happened and neither declined; a chat at Replied or later; the student's mark |
| `group` | only shared a room: a thread of 4 to 8 people both wrote in, or a meeting of 5 to 8 |
| `reached_out` | the student wrote to them directly and nothing came back since; a chat at First message sent or No response; a connection request sent through Orbit |
| `they_wrote` | they wrote directly and the student has not written since |
| `none` | nothing direct: a LinkedIn connection only, a comment or reaction, a CC line, an introduction nobody answered, saved from a search |

With it: `lastContactAt` (the last direct message either way or counted meeting) and `via` (email, linkedin,
meeting, chat, mark).

Rules:

- Messages count when not automated, as the tie score already decides. Order matters: an old pitch from them, then
  the student's unanswered mail this year, is `reached_out`, not `talked`.
- Not inputs: texts (Orbit no longer reads them, `NOT_READ` in `ingest/score.ts`), logged touchpoints (they stay in
  one browser), notes (a note can merely mention someone). A call that happened shows as a meeting or a chat stage.
- Chat stages: Identified, Warming, Archived are nothing. First message sent, No response are `reached_out`. Replied,
  Scheduling, Scheduled, Completed, Followed up, Nurturing, Declined are `talked`. The furthest current stage
  across the person's chats counts (a person can have several). `contactedStage` is not used: it counts Archived.
- Instagram and X messages are not read. A chat they moved to Replied still counts, through its stage.
- Family and partners are always `talked`.

## 3. What a sentence means

One new field replaces `everTalked`: `relationship.contact`.

| The student says | `contact` | Who passes |
| --- | --- | --- |
| haven't talked to, never talked to, haven't spoken with, haven't met | `not_talked` | `none` |
| haven't reached out to, haven't contacted, haven't messaged, not contacted yet | `not_contacted` | `none`, `they_wrote` |
| I've talked to, spoken with, met, had a call with | `talked` | `talked` |
| I've reached out to, messaged, contacted | `contacted` | `reached_out`, `talked` |
| never replied to me, didn't answer me, ghosted me | `no_reply` | `reached_out` |

- `group` passes none of the five. Under a "haven't" filter those people are left out and counted in one line with
  one tap to show them ("3 left out: only in a group thread or meeting with you. Show").
- "Haven't talked to" is no message either way (changed 2026-12-24, Anish: "not talked to means I shouldn't have any
  exchanges or messages with them"). Someone the student wrote to, or who wrote to them, is left out whether or not
  anyone answered; the line under the table counts them, with one press to list everyone. [D1]
- Until someone's state has come down, an Orbit account reads their last date from the server as contact, also on
  the day they connected (it is a message or a meeting, never the connection alone). A browser that took the scores
  in before it copied the state onto people copies it once from the scores it kept (`repairContactStates`).
- The subject must be the student. These set nothing: "founders who haven't talked to investors", "people who
  never replied to recruiters", "investors Sam has talked to", "people I should talk to", "talked about climate".
- A time span wins and is read first: "haven't talked to in a year" is `quietForDays`, "talked to this month" is
  `talkedWithinDays`, "recently", "lately" and "in a while" mean 90 days. Both read `lastContactAt`, so someone
  emailed last week is never "quiet for a year".
- A channel named ("people I've emailed") stays the existing `touched` filter.
- Two clauses in one sentence: the first is used and the chip shows which.
- `everTalked` stays accepted (stored sets, old router output): `lintSpec` maps `true` to `talked`, `false` to
  `not_talked`.
- `talked`, `contacted` and `no_reply` can only be true of the student's own people. They set the search to "my
  network", never to friends' people, and no outside search runs. A sentence that is only the phrase ("people I
  haven't talked to") is also "my network".
- In chat, a contact phrase keeps today's routing: the student's own network, free, unless they ask to find new
  people. The Find people box keeps its own "Who to search" control.

## 4. Only what Orbit can back

- For an Orbit account, `channels` comes from which sources have data, with `since` set to how far back the import
  has read (the field exists, `predicates.ts:103`).
- No source with data: the filter is taken off before the run, and the card says so in one line with the connect
  button.
- Import still running: a "haven't" answer is `unknown` for people with no evidence yet, under the existing "still
  reading" note, with the date reached.
- The words on a row are dated and sourced. Never "Never". "Nothing in your mail or LinkedIn since Dec 2024", "You
  emailed Oct 3. No reply seen.", "Talked Sep 14", "In a group thread with you, Oct 3". The CSV says the same.
- A person from outside the network shows no contact line at all.
- A person the server has not filled yet uses the fallback of §9 Phase 0, one person at a time.

## 5. Cost and speed rules

The filter must make a search cheaper, never dearer. These bind every section after this one.

| What could cost | Rule | Result |
| --- | --- | --- |
| Model calls | Rules read the phrase and cut it out before the model reads the sentence | no new call; no "has not been contacted" criterion for the judge to read profiles against |
| Judge and profile reads | The contact check runs in the first, free pass (`runSpec`) and a fail is a hard no | people who fail are never read or judged (`toRead` and `toJudge` skip the "no" band already); the state is never sent to the judge |
| Paid outside search | Contact words never reach the providers or the cache key, in the query, criteria or keywords | "investors at good firms" hits the 7-day cache shared by every student, with or without the phrase |
| Paid outside search | `talked`, `contacted`, `no_reply` run no outside search and no paid rung of the ladder | one paid call saved per such search |
| Paid outside search | Nothing extra is fetched to refill a list the filter shortened | "Show more" pays only when asked |
| Server work | The state comes out of the loop that already computes the tie score | no new job, no second scan of messages, no model, no new query per person |
| Backfill | No job. The nightly run treats a missing state as "rescore everyone", once | filled within a night at the cost of one ordinary weekly run |
| Sync | Three small columns on a row the browser already pulls; a row is sent again only when its state changed | one re-pull of tie scores per account (and one friends refresh that night), then nothing extra |
| Browser | The state is copied onto the person inside the sync's own write. Reading it is one field | no touchpoints loaded, no new table read, index or request, no push queued, nothing per keystroke |
| Chat tokens | `contact` replaces `neverTalked` and `everTalked` in the two search schemas; no system prompt line; lists carry the state only when the filter is on | the cached prefix grows by a few dozen tokens, rebuilt once |

## 6. Where it is computed and kept

**Core** (`packages/core/src/scoring/contact.ts`, new, pure). `computeTieFeatures` already walks every message and
meeting once. The same walk returns what the state needs (direct in, direct out, their order, group, last direct
date). `contactState(facts)` is a few comparisons. `contactPasses(state, filter)` is a table lookup. Nothing reuses
`isReciprocal`.

**Server** (`supabase/functions/_shared/ingest/score.ts`). `scorePeople` writes the state in the upsert it already
makes, from messages and meetings it already loaded. The student's own response is in the `attendees` it already
reads, so a meeting the student declined does not count, at no extra query.

- Migration (additive): `orbit.tie_scores` gets `contact_state text` (null means not computed), `last_contact_at
  timestamptz`, `contact_via text`.
- The upsert (`score.ts:459`) gains the three columns in its insert, set and "is distinct from" lists, so an
  unchanged person is not sent again. `tables.ts` needs no change (new columns sync as they are) and keeps omitting
  `features`, `contributions`, `explanation`.
- No backfill job: `fullRescoreDue` is also true while a live person of the user's (same predicate: not deleted,
  not merged, not self) has a null `contact_state`. The next nightly run fills everyone, pages of 100 as now. A
  soft-deleted person's leftover row must not count, or every night would be a full run. A later rule change
  reuses this by setting the column to null.
- Chat stage and the mark are not read on the server. The browser reads them live from rows it already holds, so a
  stage change needs no rescore.
- Connection requests sent through Orbit (`linkedin_connects`, not synced to the browser) are read in one grouped
  query per page of 100 people, and `changedPeople` gains that table, so the request shows on every device after
  the next score run. The browser that sent it shows it at once through the chat or warm-up it made.
- Friends never receive it. The share queries join `tie_scores` (`friends/shares.ts:161`), so a test asserts that
  none of `contact_state`, `last_contact_at`, `contact_via`, `contact_mark` leaves a share payload.

**Browser** (`apps/web/src/engine/contact.ts`, new). One stored field on the person, not indexed, no Dexie version
change:

- `contact`: the server's fact, replaced whole on each `tie_scores` pull, in the same write that copies the score
  onto the person today (`serverSync.ts:551`). That write is inside the sync's own transaction, so it queues no
  push. Nothing else writes it: a write to `people` from anywhere else queues a `/sync/push` per person and blocks
  the next pull of that person.
- A people pull replaces the whole row (`serverSync.ts:549`), so `contact` is carried over there the way `photoUrl`
  is, in the read that block already makes. The tie band and score get the same carry-over, which they lack today.

`contactOf(person, chats)` reads that field, the furthest chat stage and (Phase 3) the mark. Nothing is merged or
stored locally, so a state can go down as well as up: an unmerge, a message re-flagged as automated, a source
switched off or a card dragged back all show on the next pull or at once.

Freshness without a local overlay: a message sent from Orbit moves the chat's stage, which is read live. Mail sent
from Gmail itself is scored right after the server ingests it (`score.person`), and the state arrives with the next
pull.

**Same person, two records.** A LinkedIn record often holds the title and a Gmail record the messages. People
joined by an open "same person?" suggestion (`merge_suggestions`, already synced) share the higher state under a
"haven't" filter. Someone who only shares a full name with a person the student wrote to is kept and labelled ("May
be the Dana Lee you emailed Oct 3"). Both come from one name map built once per search.

**Browser account and the demo**: `tieStrength` returns the same state from the facts it already computes.

**One reader**: `contactOf` is the only way the web app asks "have they talked". `lastTouch` (`engine/search.ts`)
returns `lastContactAt`: the last direct contact either way, which is what its callers need. It decides first
message versus follow-up (`nextMessageKind`, `engine/drafts.ts:182`, into `composeKindFor`), so it must not become
"last two-way": someone written to with no reply would get a second first message. Labels use the state for their
words ("Talked Sep 14" versus "You emailed Oct 3").

## 7. Search

**Engine (`packages/core/src/search`)**

- `spec.ts`: `RelationshipSpec.contact`. `predicates.ts`: `RelInfo.contact`; `checkRelationship` answers with
  `contactPasses`; `talkedWithinDays`, `quietForDays` and the "recent" sort read `lastContactAt`.
- `run.ts`: the row carries the state for the table and a sort key, so `reached_out` people sit under their
  sub-heading (`compareRows` in `peopleSearch.ts` would otherwise lift them above outside people).
- `relax.ts` keeps the relationship already. The ladder (`engine/networkSearch/ladder.ts`) does not, four edits:
  `former()` deletes it (`:238`), `related()` scans everyone without it (`:178`), `partsOf` keeps only
  `quietForDays` so `explainMiss` counts without it (`:475`), and the introducer rungs (`intros()`,
  `connectors()`) rightly ignore it, which the card says. With a value only the student's own people can meet, the
  ladder stops before its paid rungs.
- Empty because of the filter: the card says "All 7 who fit are people you've talked to. Show them", one tap.
- `networkSearch/docs.ts`: `rel()` fills `contact` from `contactOf`; `channels` per §4.

**Reading the sentence**

- `searchCompile.ts`: one `contactIn(text)` reader for §3, after the time-span rule. It takes missing apostrophes
  and common slips ("havent", "have'nt", "didnt", "ive") and requires a first-person subject. `NETWORK` (`:97`)
  uses it. `lowerAt` stops reading a quality word (good, top, great, best, reputable) before firms, companies or
  funds as a company name; it becomes a criterion.
- `peopleSearch.ts`:
  - `contactIn` runs first and cuts the phrase out. The model reads "investors at good firms".
  - `interpretSchema` gains `contact` only as a fallback for a phrasing the rules miss. It is accepted only when a
    guard finds first-person contact words in the sentence (the `LEVEL_SAID` pattern), because it is a hard filter
    that can turn the outside search off. `restatesContact` removes a criterion or keyword that says it again.
  - `FilterForm.contact` becomes a real field, out of `extra.relationship`: `specOf`, `formOf`, `countFilters`,
    `extraWords`, `tidyForm`.
- Chat tools: `contact` replaces `neverTalked` on `search_network` and `everTalked` on `search_network_spec`, whose
  relationship object is strict and would reject the new key (`search.ts:212`). `lintSpec` still accepts the old
  keys.
  `find_people` takes `contact`; given both the argument and the words, the argument wins. `appliedLine` says each
  value. Results that state a contact fact carry its source words ("no reply seen in Gmail").

**Outside rows**

- The server's known-person lookup (`sourcing/run.ts` `knownBatch`, `sourcing/known.ts`) adds `contact_state` to
  the row it already selects and follows `merged_into`. No new parameter, no extra fetch.
- `outsideRows` drops a known candidate who fails the filter, judged by `contactOf` on the browser's own copy of
  that person (it knows the chat stage), else by the state the server sent. A `knownPersonId` with neither is
  dropped under a "haven't" filter.
- A candidate nobody matched is also checked against addresses and LinkedIn profiles the student wrote to from
  Orbit (drafts, already in the browser).
- `warmth.ts`: "You've talked with Sam before" only when the server's state is `talked`; else "You know Sam". The
  server's state has no chat stage in it, so this line errs toward the weaker words.

## 8. Screens

- **Find people** (`components/account/FindPeople.tsx`, `components/search/FiltersDialog.tsx`): a removable chip
  ("No conversation yet"). In the dialog, one menu "Contact with you": Any, No conversation yet (includes no
  reply), Never messaged, Messaged, Talked to, Waiting on a reply. The last three set "Who to search" to my network
  and say why.
- **Results** (`ResultsTable.tsx`, `CompactResults.tsx`, the chat's `PeopleTable`): with a contact filter on, each
  of the student's own people shows the dated line of §4. The CSV gains "Last contact".
- **People page** (`engine/search.ts` `PeopleFilter`, `pages/People.tsx`): two more choices, "Talked to" and "No
  conversation yet", counted like the others from the stored field. `search_people` gets the same two.
- **Person page**: "Not in touch yet" and "Last touch" come from `contactOf` (`lastTouchLabel`, `Person.tsx:146`,
  reads touchpoints today, which an Orbit account holds for 180 days only).
- **Other words that say it** (the full list is in the Appendix): "Last talked" and "Not yet" on chat cards, "You
  know them" in Find people rows, "haven't talked yet" in Prep, the map card's quiet word, "You talked recently"
  in friends discover. All read `contactOf` or the server's state in Phase 2.
- **Chat**: `get_person` says the state in the field that says the last touch today (replaced, not added).
- **Bulk actions** (`engine/batch.ts`, `chat/tools/draftMatching.ts`, `components/search/actOnPicked.tsx`): the
  "already talking" stage rule is unchanged, so a 2023 meeting does not bar a reconnect note. Only new: a list
  built with a "haven't" filter does not write a first message to someone `reached_out` unless picked by hand.
- **Discover** (`engine/discoverFeed.ts`, `components/discover/cards.tsx`): "Write first message" for `none` and
  `they_wrote`, "Follow up" for `reached_out`, "Write a message" for `talked`, `group` and family.
- **Map** (`pages/MapPage.tsx`): lenses unchanged. A search with the phrase lights who passes.
- **Server text** that says "last contact" from `last_interaction_at`: the draft context
  (`compose/context.ts:401`), cadence (`cadence/cadence.ts:176`), paths (`paths/find.ts:250`), friends discover
  (`friendsDiscover.ts:208`). The draft context and the friends discover line move to the state and
  `last_contact_at` in Phase 2; cadence and paths are Phase 3.

## 9. Phases

**Phase 0, same day, browser only, no function deploy.** Nothing here is thrown away later.

1. `contactIn` for the two "haven't" readings, kept through the Find people reading, and the `lowerAt` guard for
   "good firms". The three positive readings are recognised and answered "Orbit can't filter on that yet", not
   ignored.
2. The fallback, kept for good for anyone the server has not filled: someone with a last touch (`lastTouch(p)`, one
   field) or a chat at First message sent, No response, Replied or later, or Declined counts as contacted. Both
   "haven't" readings behave as one filter. The note says "12 left out: Orbit has mail or a meeting with them".
3. `outsideRows` applies the filter to known people. The providers get the sentence without the phrase.

**Phase 1, the fact.** Core `contact.ts`, the migration, `score.ts`, `known.ts`, the sync and carry-over,
`contactOf`, the engine, §4's wording, the Find people chip and menu, the chat tools. One worker deploy and one
`orbit-api` deploy.

**Phase 2, every screen.** Result lines and CSV, the sub-heading and bulk-action rule, twins, People page, person
page, `get_person`, Discover, `warmth.ts`, the draft context.

**Phase 3, if wanted.** The "I've talked to them" mark for calls Orbit cannot see: `people.contact_mark`, shaped
like `coldPitch` (`{verdict, by, at}`), holding until newer evidence. It needs both push whitelists (`buildChange`
in `serverSync.ts:1050`, `PUSH.people.fields` in `orbit-api/sync.ts:536`), and a merge and an unmerge must carry
it. [D2] Map. The Appendix's Phase 3 rows.

## 10. Tests

- `contact.test.ts`: a table of histories to states, one row per line of §2, including the declined meeting, the
  6-person thread, the old pitch then unanswered mail, and the introduction nobody answered.
- `contactIn`: forty sentences to their value, with slips and no apostrophes, and twenty that must set nothing
  (§3's list). "investors at good firms i havent talked to", rules only, gives role investor, criterion "good
  firms", `not_talked`, and no company filter. No model.
- Engine, Orbit account fixture (`apps/web/src/test/discoverAccounts.ts`): a person with no `strengthBreakdown`
  and state `talked` is absent from `not_talked` and present in `talked`. This fails today.
- Sync: pull `tie_scores`, then pull the same person with a new title; the state is unchanged. A newer server fact
  can lower a state. Neither write queues a push.
- Find people end to end: "investors i havent talked to" shows the chip, leaves out the investor talked to and
  their LinkedIn twin, puts the one emailed without a reply under the sub-heading, and lists no known person
  through the outside rows.
- Server: `scorePeople` writes the columns; a second run with no change does not bump `updated_at`.
- Cost guards, as tests: the provider request for "investors i havent talked to" equals the one for "investors";
  a `talked` search makes no `/source/search` call; a search with the filter makes no more judge calls than the
  same search without it; `loadWorld` loads no touchpoints for a contact filter.
- Friends: none of the new columns in any share payload; a contact filter is never answered from a friend's tie.
- Chat bench (plan 28): three scenarios, run once at the end of Phase 1: "have I talked to X", "who haven't I
  reached out to at Y", "draft to the investors I haven't contacted". Everything else runs without a model.
- Run suites with `TZ=UTC`, one at a time.

## 11. Rollout

- Additive migration through MCP after `list_migrations`. Deploy the worker and `orbit-api` from the latest
  `origin/main`, with every recent commit that touches them, and rebuild the dist bundles.
- Hot files touched: `chat/tools` schemas (capability count unchanged), `packages/core/src/types.ts`
  (`Person.contact`), `engine/serverSync.ts`.
- Cost: §5. No new model call, job, table, index or request.

## 12. Not in this plan

- What "good firms" means. It stays a criterion the reader checks.
- Found on the way, not fixed here: `searchPeople` (`engine/sourcing.ts:57`) rebuilds the outside filters from six
  keys and drops current and past companies, which the route accepts.
- Reading calls, WhatsApp, texts or in-person meetings. The mark in Phase 3 is the answer.
- "Wrote me and I haven't answered" as a filter: over all time it is mostly pitches and recruiter mail.
- An assistant replying for someone, and the student's own unlinked address showing as a person.
- Changing the tie score.

## 13. Decisions for Anish

- **D1.** Decided 2026-12-24: "haven't talked to" leaves out everyone with a message either way. It first kept
  people you messaged who never replied, under their own sub-heading; that is gone.
- **D2.** Whether the "I've talked to them" mark is built (Phase 3).

## Appendix: every other place that reads "talked"

Checked on `06f945d6`. "Words" means the place only says it; "logic" means it decides something.

| Place | Kind | When |
| --- | --- | --- |
| `chat/ui/cards/ResultCard.tsx:345`, `PeopleCards.tsx:361`, `chat/agent/chatContext.ts:222`, `networkSearch/index.ts:162`, `core/search/run.ts:198` | words, and the "recent" sort | Phase 1 (they show search results) |
| `engine/peopleSearch.ts:819` ("You know them"), `core/graph/explain.ts:51` (`describeUserTie`, always "You know X" for an Orbit account), `engine/prep.ts:100`, `components/map/MapPersonCard.tsx:31`, `components/people/PeopleList.tsx:30` | words | Phase 2 |
| `compose/context.ts:401` and `compose/compose.ts:344` (`historyWith`), server | words in the draft prompt | Phase 2; the state must agree with `historyWith` |
| `orbit-api/routes/friendsDiscover.ts:206` ("You talked recently" on a one-way message) | words | Phase 2 |
| `engine/drafts.ts:182`, `core/pipeline/transitions.ts:356`, `chat/tools/drafts.ts:169`, `core/drafts/templates.ts:530` | logic: first message or follow-up | unchanged; `lastTouch` keeps its meaning (§6) |
| `engine/brief.ts:829` (`repliedEver`, from 180 days of local threads) | logic | Phase 3: read the state, which sees further back |
| `engine/personPoints.ts:432`, `core/recommend/why.ts:600`, `engine/discoverLines.ts:152` | its own replied, wrote, met dates | Phase 3: read the state |
| `engine/batch.ts:43`, `engine/today.ts:252`, `engine/coach.ts:143`, `engine/targetPlan.ts:37`, `engine/warmupAuto.ts:213`, `engine/recommend.ts:83` | logic by chat stage | unchanged: they are about the pipeline, not about contact |
| `core/suggestions/rules.ts:497`, `core/recommend/score.ts:73`, `core/pipeline/cadence.ts:333`, server `cadence/cadence.ts:141`, `paths/find.ts:119` | logic from `last_interaction_at` | Phase 3, one at a time, each with its own test |

