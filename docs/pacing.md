# Pacing (parked)

Pacing is Orbit choosing when a message goes. It is switched off: every send is the student's own press, or a time
the student picked themselves (Schedule send, email only). The code and its tests stay in the repository so it can
come back with one change.

## The switch

`packages/core/src/safety/pacing.ts`

```ts
export const PACING_ENABLED = false;
export const AUTO_WARMUP_ENABLED = true;
```

`PACING_ENABLED` covers every kind of pacing below. `AUTO_WARMUP_ENABLED` is separate and is on: Orbit running a
warm-up the student started (profile view, like, and its connection request) from the student's LinkedIn. See
"Warm-ups" below.

## What pacing did

- **Send to many, emails.** "Send all" spread the emails over days at a pace the student picked under More (Steady up
  to 8 a day, Faster, Gentle), in each recipient's morning send window, one person per company a day, a random gap
  between sends, under the daily cap.
- **Send to many, LinkedIn.** One click approved every LinkedIn message listed; Orbit sent them one at a time, a minute
  or two apart, with a longer pause after a run, in the student's daytime, under LinkedIn's daily limits, the rest the
  next morning (a pop-up said when the first and the last would go).
- **Chat "Send all".** The drafts card planned the emails at Send to many's pace for one Schedule press.
- **Chat `schedule_sends`.** "Spread my emails over the week", "4 a day": Orbit planned a time for each draft.
- **Limits that moved a send.** A daily cap or a cooldown offered "Send Tuesday 9:00 instead"; on the server an email
  over the day's cap moved to the next send window; the browser outbox moved missed planned sends to the next free
  slot; Drafts > Scheduled had "Move to the next day".
- **The student's own daily caps** (Settings > Sending limits, Emails a day and LinkedIn messages a day), which fed the
  plans above and lowered the cap table.

## Where it lives

| Piece | Files |
| --- | --- |
| Email spreading | `apps/web/src/engine/batchTime.ts`, `apps/web/src/engine/sendSpread.ts`, `planForBatch` / `scheduleBatch` / `dailyEmailCap` in `apps/web/src/engine/batch.ts`, `planSchedule` in `apps/web/src/engine/scheduledSends.ts` |
| LinkedIn pace | `packages/core/src/safety/linkedinPace.ts`, `apps/web/src/engine/linkedinPace.ts`, the paced branches of `approveAndSend` / `sendDueQueued` in `apps/web/src/engine/send.ts`, the paced path in `supabase/functions/_shared/sending/send.ts` (`pacedApprovalOf`, `pacedWait`, `pacedLater`, `pacedStop`) |
| Send to many page with pacing | `apps/web/src/pages/SendManyPaced.tsx`, `apps/web/src/components/PacedSendDialog.tsx`, `apps/web/src/components/PacedProgress.tsx` |
| Chat | `apps/web/src/chat/ui/cards/SendAll.tsx`, `schedule_sends` in `apps/web/src/chat/tools/drafts.ts`, the schedule route in `apps/web/src/chat/agent/router.ts` |
| Queue | `moveToNextDay` in `apps/web/src/engine/queue.ts`, the Move button and daily-limit note in `apps/web/src/components/Queue.tsx` |
| Later-time offer | `laterTime` and its toast in `apps/web/src/components/approve.ts` |
| Daily caps | `dailySendCapGmail` / `dailySendCapLinkedin` rows in `apps/web/src/pages/Settings.tsx`, `ownCap` in the server send, the cap in `checkSendAllowed` |

Every place reads `PACING_ENABLED` (search for it). With it off:

- Send to many (`apps/web/src/pages/SendMany.tsx`) sends every message on the press ("Sending 3 of 10"), sends what
  fits under Gmail's and LinkedIn's own daily limits and leaves the rest as drafts; the clock beside Send all
  schedules every email for one time the student picks.
- The browser outbox and the server's send job leave anything Orbit timed itself unsent: the browser keeps it under
  Drafts > Scheduled as "Waiting" with Send now and Cancel; the server puts it back as a draft (`not_sent_later`) at
  its time. A paced LinkedIn message needs a fresh tap. Nothing is deleted.
- `/drafts/approve` refuses `paced` (`pacing_off`) and a later `sendAt` without `pickedTime` (`pick_a_time`).
- A daily limit is said plainly and the message stays a draft.
- The stored caps stay in settings, unshown and unused.

## Turning it back on

1. Set `PACING_ENABLED = true` in `packages/core/src/safety/pacing.ts`.
2. Rebuild the functions (`pnpm build:functions`, commit `supabase/functions/**/dist`), deploy them, and ship the web
   app. Nothing in the database changes; no migration.
3. Run the pacing tests as they are: they force the switch on with `vi.mock` (`apps/web/src/engine/batch.test.ts`,
   `scheduledSends.test.ts`, `linkedinPace.test.ts`, `apps/web/src/chat/__tests__/send-all.test.tsx`,
   `supabase/tests/functions/linkedin-paced.test.ts`). The tests for the switch off (`scheduleSend.test.ts`,
   `send-all-manual.test.tsx`, `supabase/tests/functions/manual-sends.test.ts`) then need the mock the other way. The
   e2e specs for Send to many with pacing are in git history (`git log -- apps/web/e2e/send-many.spec.ts`, the
   version before this change, and `apps/web/e2e/warmup-auto.spec.ts` likewise for Orbit's own warm-ups).

## Schedule send (kept either way)

The student's own time, for emails: a clock beside every Send (the draft editor in Drafts, the chat's draft card, the
conversation composer, "Send all" in the chat and on Send to many) opens a small picker, Tomorrow morning and Monday
morning (8:00 am) and a date and time, with one Schedule button (`apps/web/src/components/ScheduleSend.tsx`, times in
`apps/web/src/engine/pickTime.ts`). Several drafts go at the one time picked, together. A scheduled draft says
"Scheduled for Tue, Dec 8, 9:00 am" with Change and Cancel, and is listed under Drafts > Scheduled.

- Browser outbox: the row is `queued` with `sendAt` and `pickedTime: true`; `sendDueQueued` sends it at its time,
  checked again (limits, a reply since, do-not-contact). A picked time missed by more than 12 hours waits for Send now.
- Server: `/drafts/approve` with `sendAt` and `pickedTime: true` keeps `ask.send_time = 'student'` on the draft and
  `picked_time` on the approval in the audit log (no migration); the send job sends it at its time.
- LinkedIn is never scheduled: the server needs a fresh tap within minutes of a LinkedIn send, outside the paced path
  and the follow-up after an accept (below).
- In the chat, "schedule my drafts for Tuesday 9am" schedules every email listed for that time once approved; with no
  time named, Orbit asks when.

## The follow-up after a connection request (kept either way)

The owner's rule: the follow-up to a LinkedIn connection request goes about 5 minutes after the person accepts, never
sooner, so it reads as a person and not a bot. This is the one LinkedIn message the server sends without a fresh tap,
and only because the student approved its exact words when they sent the request. Pacing off does not change it.

- **The approval.** The press that sends the request approves the follow-up as it stands: "Send a request without a
  note" (the note becomes the follow-up), "Save for when they accept", or a note sent as a request with step 2 filled
  in on the chat's LinkedIn card. Step 2 says "Sends on its own about 5 minutes after Bach accepts. Edit or cancel any
  time." The approval binds the words' hash and is good for `AFTER_ACCEPT_APPROVAL_DAYS` (30). On the server it is
  `draft.approve` and `draft.confirm` with `after_accept: true` in the audit log and `ask.after_accept` on the draft; in
  the browser, `afterAccept` on the row and `message.approved` with reason `after_accept`. No migration.
- **The accept.** When the relation sync or the webhook sees the new connection (`readyAfterAccept` in
  `supabase/functions/_shared/sending/requests.ts`), the draft is approved for the accept plus 5 to 15 minutes
  (`AFTER_ACCEPT_MIN_DELAY_MS` plus a random part of `AFTER_ACCEPT_JITTER_MS`, `afterAcceptSendAt` in
  `packages/core/src/linkedin/afterAccept.ts`), `ask.send_time = 'after_accept'`, and its send job is queued. The
  student is told "Your follow up sends about 3:45 pm. Cancel it in Drafts, Scheduled." It shows under Drafts >
  Scheduled as "Sends about 3:45 pm, after Bach accepted" with Cancel, and on the timeline once it goes. An accept seen
  later than `AFTER_ACCEPT_NOTICE_MS` (2 hours) is not followed by a send: it is a ready draft.
- **The send.** The normal send job (`sendDraft`) with every check: the owner's stop button for sends, a reply since,
  do-not-contact, three unanswered, the hard rules, a cold pitch or hidden person, the day's LinkedIn limit (over it, a
  draft again with the reason), and the hash. The only exception to the 15-minute fresh tap is `afterAcceptApprovalOf`:
  the student's own `after_accept` confirmation of these exact words, within 30 days, on a draft whose time is
  `after_accept`, to someone who is a connection now. Any other LinkedIn message still needs a tap within 15 minutes.
- **What stops it.** They wrote first, the words changed after the press, the approval is too old: a ready draft
  ("Bach accepted your request") for the student's tap. Do-not-contact, a cold pitch, hidden, three unanswered: on the
  server cancelled, in the browser a ready draft. Cancel in Scheduled: a ready draft. An edited waiting follow-up says
  "You changed this, so it waits for your tap once Bach accepts." with "Send it on its own" to approve the new words.
- **A tap.** Any LinkedIn message that follows an accept waits at least 5 minutes after it, a tap too: a tap 2 minutes
  after says "Sends at 3:42 pm, 5 minutes after Bach accepted" with Cancel. The 10-second undo stays for other taps.
- **Without an account.** The browser does the same while the app is open (`noticeAcceptedRequests` in
  `apps/web/src/engine/blankRequest.ts`, `dueAfterAccept` in `apps/web/src/engine/send.ts`): it queues the follow-up
  only when it was watching for accepts just before (the last look within `AFTER_ACCEPT_LOCAL_GAP_MS`, 25 minutes), and
  one found more than 10 minutes after its time is a draft again. If the app was closed when they accepted, it waits
  as a draft that asks: "Bach accepted. Send it now?"

## Warm-ups

The rule, as the owner set it:

> LinkedIn never sends on its own, except Connect on click, the warm-up the student started (profile view, like, and
> its connection request), the follow-up 5 to 15 minutes after an accept, and student-approved paced sends.

`AUTO_WARMUP_ENABLED` is on. One press of "Warm up" starts the run at once: no dialog, no approval step, nothing for
the student to do afterwards. The press is the student's approval of the run, of the connection note and of the
follow-up, which are drafted when the run starts and stay theirs to change (an edit before the request goes is the
approval of the new words) or to stop.

**The shape: two calendar days at most, in the student's time zone, ending with the connection request.**

- Day 1: Orbit views the profile and likes one recent post (no post to like: that step is left out and the run goes
  on). A public comment is never posted by a run.
- Day 2: Orbit sends the connection request with the note (200 characters at most). The follow-up goes 5 to 15
  minutes after the accept, on the existing after-accept path. The note is the one a press of Connect starts with
  (`connectNoteFor` in `apps/web/src/engine/connectRequest.ts`); when this month's notes on LinkedIn are used up the
  request goes without one.
- Someone already messageable (a connection, or anyone with an open LinkedIn conversation) gets no request: the run
  ends on day 2 by putting the direct message in Drafts for the student's own press. `needsConnectionRequest` in
  `apps/web/src/engine/warmupSend.ts` is the one function a warm-up asks, and it answers from the one LinkedIn rule
  (`canMessageOnLinkedIn` in `packages/core/src/linkedin/reach.ts`).
- There is no warm-up length setting any more. A stored `warmUpDays` is ignored.

**Is a warm-up worth it.** `warmUpWorthIt` in `packages/core/src/warmup/activity.ts`: a person is active with at
least 2 posts of their own in the last 30 days, the newest within 21 days (a bare repost does not count; a repost
with their own words does). Anyone else, or someone whose posts could not be read, gets one profile view and then the
request the same day, 30 to 90 minutes later (a late press: the next morning). The verdict is kept on the person for
14 days and read with `linkedinActivityOf(person)`; the thresholds are `WARMUP_ACTIVITY`, next to the caps.

**Limits, in one place** (`WARMUP_AUTO_CAPS` in `packages/core/src/warmup/auto.ts`): 15 profile views, 10 likes and
10 connection requests a day, 60 requests a week, 2 actions per person a day, between 9:00 and 17:00 in the
student's time zone, at least 90 seconds apart with a random gap on top, the like at least 30 minutes after the view.
A limit that moves the request past day 2 is said on the card with the new day. Every existing send check still
applies: never to someone marked do not contact, hidden, or a cold pitch, never a second request while one is
pending. A LinkedIn restriction or a logged-out account stops the run with one plain line.

**Where Orbit cannot run it** (the local copy, the sample student's by-hand plans, or no LinkedIn connected): "Warm
up" starts the same two-day plan with the steps as the student's to do, and says "Connect LinkedIn and Orbit runs
this for you." By-hand plans that already exist are never turned into runs silently: the Warming up column says
"Orbit can run these for you" with "Run all", and each plan has "Run it".

**Old plans.** A plan from before this shape is put into it when it is read (`replanWarmUp` in
`packages/core/src/warmup/rules.ts`); nothing is migrated. A server run from before keeps its steps and ends as it
would have.

To switch Orbit's runs off again, set `AUTO_WARMUP_ENABLED = false`, rebuild and deploy the functions: the setting
and every "Run it" are hidden, `/warmups/*` answer `off`, a run still going stops at its next due step (`by_hand`) and
its steps are handed back to the student. The tests that pinned "Orbit never sends a connection request" were
changed with the rule above and say so in a comment (`supabase/tests/functions/manual-sends.test.ts`,
`apps/web/src/engine/warmupByHand.test.ts`).
