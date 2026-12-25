# Plan 48: Speed

Orbit should answer before the student has time to wonder whether they pressed. This page holds the targets, the rules
that keep them, and where to read the numbers.

## Targets

| What | Target |
| --- | --- |
| A press changes the screen | under 100 ms |
| Another page is on screen | under 200 ms |
| The screen freezes | never for more than 50 ms |
| Opening Orbit again | under 1 s |
| Opening Orbit the first time | under 2.5 s |

## The rules

**A press changes the screen now.** The button, the row or the card shows what the press did at once, and the real call
goes out behind it. If the call truly fails, the screen goes back to how it was and one plain line says so. A failure is
never silent. This never loosens a safety rule: the undo window, the send limits, the check that nothing goes out twice
and the spend caps all hold, and the server has the last word.

**Read a list of people from the shared store.** A page does not read the whole people table for itself, and a card in a
list never does. A live query over a big table runs again on every write to it.

**Show the last answer, then refresh.** A page that asks a server opens with what it showed last (`src/lib/lastAnswer.ts`
across visits, `src/state/viewState.ts` within one) and swaps in the new answer when it comes. A part of a page does
this with `useLastAnswer` (`src/lib/useLastAnswer.ts`): the key names the signed-in user and the friend, group or sort,
so one answer never shows for another, and an answer to typed words is not kept. What belongs to someone else (a
friend's people, a group's members, its forum and bounties) is kept with `visitOnly`, in memory and never in the
browser's database. What is
kept is shown and nothing more: the next page of a list is asked for from the server's own answer. Not kept at all,
because a stale one could mislead: the owner's stop buttons, the included-AI meter, and the merges that can be undone.

**Nothing starts beside the first page.** Watchers, repairs, preloads and upkeep go through `afterOpen`
(`src/lib/afterOpen.ts`): one job at a time, each in an idle moment, none while a page is loading or an answer is being
worked out. A new job at opening goes in that queue.

**Big things load when they are needed.** A list of thousands of rows, the demo's sample data, a dialog, a tour or a PDF
reader is behind `await import()` or `lazy()`. A flag or a label that many files read lives in a small file of its own,
so that reading it does not pull in the big one. Do not `await import()` inside a live query: what is read after the
wait is not watched.

**Ask the server once.** `callApi` shares a plain read that is already on its way, and keeps a few of them for some
seconds (`READ_KEEP_MS` in `src/integrations/orbitApi.ts`). A change to the same part of the server drops what is kept.
A read that takes input (`OTHER_READS`) is shared while it is on its way with any other that asks the same thing, and
is never kept. A route in neither list is taken for a change: it is never shared and never sent again. Add a route to
`OTHER_READS` only after reading its handler: it must write nothing. `e2e/ask-once.spec.ts` opens the main pages and
fails when one sends the same request twice at the same moment.

**A clock on screen ticks only while the tab is visible.** "2 min ago", a countdown or a turning word uses `useNow` or
`useEveryWhileVisible` (`src/lib/visibleClock.ts`): the timer stops in a background tab and ticks once the moment the
tab is shown again. A timer that must run unseen (the watch on a sign-in window) stays a plain `setInterval`.

## Opening Orbit

1. `index.html` asks for the main script, the style sheet and the text font, and opens the connection to Orbit's server.
2. `src/main.tsx` reads who is signed in and their own rows from this browser, and downloads the app's shell beside it.
   The first thing drawn is the app. No server is waited for.
3. The page shows. Everything else follows through `afterOpen`: the chat's tools, the day's upkeep, the search, the
   watchers, the repairs, then the code of the other pages. Pointing at a link downloads its page at once.

**The service worker** (`public/sw.js`, `src/keepFiles.ts`) keeps the app's fingerprinted files on the device, because the
host lets a browser keep them for ten minutes only. `index.html` always comes from the network first; the kept copy opens
when the network takes longer than 0.7 seconds or there is none. It never touches a call to a server. To switch it off for
everyone, set `OFF` to true in `public/sw.js` and deploy: do not delete the file.

**A new version** is loaded at the next page change after the student comes back to a tab that sat hidden for five
minutes, and never while something is typed or an answer is being worked out (`src/staleTab.ts`).

## Where to read the numbers

- **Settings, Stop buttons, Speed** (the owner's account): presses, openings, page changes, freezes by the file that
  caused them, and server calls, over the last 7 days in that browser (`src/lib/speed.ts`). Times and counts only, kept
  in the browser and sent nowhere. Other people's numbers would need a small server route; there is none yet.
- **The walk**: `playwright test --project=perf --no-deps e2e/speed.spec.ts` from `apps/web`. It walks a day's use at demo
  size and with 5,000 people, on a processor slowed four times, prints a table and writes `test-results/speed-*.json`. CI
  runs it in the `perf` job, reports it, and keeps the numbers for 30 days. The limits are one table at the top of the
  spec. `SPEED_REPORT=1` prints without holding to them.
- **The size check**: `node apps/web/scripts/bundle-size.mjs` after a build. CI fails when the first opening or any single
  file grows past its limit. Raise a limit only on purpose, and say why in the commit.

## What was measured

Before and after the first round of this work, on one shared machine that was busy with other work, so read them as a
size and not to the millisecond. No real phones and no real network yet.

The first opening of a signed-in student, in downloads:

| | Before | After |
| --- | --- | --- |
| Files | 127 | 50 |
| Size | 4,858 kB | 1,495 kB |
| Size as sent (gzip) | 1,656 kB | 512 kB |

From the address to the app on screen, the demo account, a 10 Mbit line with 60 ms of delay. Each figure is the lowest
and highest middle value over several sets of three runs, the two builds taking turns; the higher ones are from when the
machine was busiest:

| | Before | After |
| --- | --- | --- |
| First time | 3.1 to 3.7 s | 1.7 to 1.8 s |
| Again within 10 minutes | 1.0 to 1.5 s | 0.7 to 1.0 s |
| Again after 10 minutes | 0.9 to 1.7 s | 0.8 to 1.1 s |
| First time, processor slowed 4x | 4.4 to 4.8 s | 2.2 to 4.1 s |
| Again within 10 minutes, slowed 4x | 2.5 to 3.0 s | 1.3 to 2.1 s |
| Again after 10 minutes, slowed 4x | 2.1 to 2.9 s | 1.3 to 2.6 s |

The first opening is clearly faster. On a machine at rest the gain on opening again is small on this line: it was already
near a second.

"Try the demo", from the press to the app on screen, unslowed, eight runs of each build pressed 9 seconds after the page
opened and eight pressed at once:

| | Before | After |
| --- | --- | --- |
| Pressed after 9 s on the page | 8.4 to 10.5 s | 1.6 to 2.0 s |
| Pressed at once | 7.7 to 9.0 s | 1.8 to 2.1 s |

The season is still replayed email by email, so its dates and weekdays are always right for today, but over tables in
memory (`db/memoryStage.ts`): closeness and the duplicate search are worked out once after the last email, and the disk
is written once, behind the opened page. `memoryStage.test.ts` compares the result with the old way, row for row. A
reload within about the first second, before that write is done, shows the landing page again.

The walk with 5,000 people, processor slowed 4x, on CI: the longest single freeze in milliseconds, over the last eleven
builds before people were kept in memory and the first two after. CI reports these and does not fail on them.

| | Before | After |
| --- | --- | --- |
| People | 323 to 648 | 197 to 303 |
| Drafts | 61 to 3,987 | 86 to 217 |
| Discover | 151 to 4,999 | 62 to 88 |
| Discover, second visit | 3,127 to 6,863 | 52 to 62 |
| Map | 189 to 279 | 94 to 96 |
| Settings | 103 to 180 | 75 to 112 |
| Open a person | 482 to 846 | under 50 |

The multi-second freeze came from ranking the whole network, and landed on whichever page was open when it ran. It now
runs in short steps. Not better: opening Orbit takes as long as before, Drafts goes still later with 5,000 people (the
same work is spread out), and People still freezes, for 0.2 to 0.5 seconds.

The map's opening with 300 people, one machine at rest, three builds side by side: before this work, the first release of
it, and after the fix that followed. An opening is late to a frame when the slowest twentieth of its frames took over
24 ms.

| | Before | First release | Now |
| --- | --- | --- | --- |
| Its people are ready after | 690 ms | 886 ms | 606 ms |
| Openings late to a frame | 4 of 30 | 14 of 30 | 2 of 24 |

Two things held it back. Long work done in stretches went on with `scheduler.yield`, which comes before the answers of
the database the map was waiting for; it now goes on behind them (`engine/breathe.ts`). And React holds back whatever
follows a Suspense placeholder until 300 ms after the placeholder was drawn, so the first page of every opening sat
ready and unseen: the app's pages now come through `lib/soon.tsx` and show the moment their code is here. Use `soon`,
not `lazy`, for a page or a part of the shell.
