# Plan 47: Speed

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
across visits, `src/state/viewState.ts` within one) and swaps in the new answer when it comes.

**Nothing starts beside the first page.** Watchers, repairs, preloads and upkeep go through `afterOpen`
(`src/lib/afterOpen.ts`): one job at a time, each in an idle moment, none while a page is loading or an answer is being
worked out. A new job at opening goes in that queue.

**Big things load when they are needed.** A list of thousands of rows, the demo's sample data, a dialog, a tour or a PDF
reader is behind `await import()` or `lazy()`. A flag or a label that many files read lives in a small file of its own,
so that reading it does not pull in the big one. Do not `await import()` inside a live query: what is read after the
wait is not watched.

**Ask the server once.** `callApi` shares a plain read that is already on its way, and keeps a few of them for some
seconds (`READ_KEEP_MS` in `src/integrations/orbitApi.ts`). A change to the same part of the server drops what is kept.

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

