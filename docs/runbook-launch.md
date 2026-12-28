# Orbit launch runbook

What to do when something goes wrong, and what to check before launch. Written 2026-11-30.
The Supabase project is shared with other products. Only ever touch things whose name starts with `orbit`.

## 1. Stop buttons (no deploy needed)

Sign in as the owner, open Settings, Admin, Controls (or go to /settings/admin?tab=controls). Under "Stop for everyone" there
are three switches: Sending, LinkedIn warm-ups and New sign-ups. All are on by default. Turning one off asks you to
confirm. It holds everywhere within 30 seconds.

| Switch | What turning it off does | What happens to work in flight |
|---|---|---|
| Sending | Nothing is sent for any student, by tap or on Orbit's own. Connect in a people search sends no request. | Approved emails stay approved and go out when you turn it back on. A LinkedIn, Instagram or X message goes back to the student's drafts with a note to send it again. |
| Automatic sends (not shown on the page: Orbit never sends on its own; the server still has the switch) | Orbit sends nothing on its own (autopilot first messages, automatic replies, follow-ups it approved). Students can still send by tap. | What Orbit had approved waits and goes out when you turn it back on. New replies wait as drafts for the student. |
| LinkedIn warm-ups | No automated profile view, like or comment runs. | Each warm-up keeps its place and carries on when you turn it back on. |
| New sign-ups | Nobody new can create an account. They see "Orbit is not taking new sign-ups right now." | Students who already have an account sign in as usual. |

The row shows how many messages are waiting behind a send switch. Turning it back on sends them at once.

Not stopped by the Sending switch yet: an email a student without an Orbit account sends from their own browser
(it goes straight to Gmail), a friend invitation, and Orbit's own notices ("Orbit is ready").

If the app itself is down, flip a switch in the Supabase SQL editor instead. Use `false` to turn off, `true` to turn on:

```sql
select public.orbit_provider_switch_set('sends', false, 'incident');
-- names: sends, auto_sends, warmups, signups
select provider, enabled, updated_at from orbit_private.provider_switches order by 1;
```

A switch flipped in SQL holds within 30 seconds. Turning `sends` back on in SQL does not push the waiting emails at
once: each one is looked at again within 5 minutes. Turning it on from the Launch screen sends them straight away.

Other switches that already existed, in the same table (they take up to 5 minutes): `anthropic`, `hunter`, `apollo`,
`exa`, `unipile_reads`, `village`, `web_search`, `enrow`, `icypeas`, `reoon`. The Launch screen also has the switches
for Instagram, X, Texts and the Roles tab.

## 2. Pause the worker

The worker runs every minute from a scheduled job. Pausing it stops all background work: syncing, scoring,
scheduled sends and warm-ups. A send made directly by a student's tap still goes, so use the Sending switch for that.

```sql
-- pause
select cron.alter_job(jobid, active := false) from cron.job where jobname = 'orbit-worker-tick';
-- resume
select cron.alter_job(jobid, active := true) from cron.job where jobname = 'orbit-worker-tick';
-- check
select jobname, schedule, active from cron.job where jobname like 'orbit-%' order by 1;
```

Jobs wait in their queues while the worker is paused and run when it resumes. Nothing is lost.

### Worker lanes

Background work runs in five lanes, each with its own runs (plan 50): `fast` (sends, replies being read, steps whose
time has come), `sync` (everyday syncing), `import` (a mailbox's first import), `score` and `enrich`. A lane's runs at
once are a number in a table, changed with an update and no deploy. Each run holds at most two database connections.
A lane marked `cpu` (`score`, `sync`) runs back to back only while no other lane on the same function is at work,
and once a minute otherwise: overlapping runs share one isolate's CPU allowance, and a long job beside back-to-back
scoring was killed. Scoring is called on a function of its own, `orbit-worker-score` (the worker's bundle under a
second name), so it is never held back. **Every deploy of `orbit-worker` is two deploys: `orbit-worker` and
`orbit-worker-score`, from the same commit.** If `orbit-worker-score` does not answer, scoring is called on
`orbit-worker` as well once its work has waited ten minutes.

```sql
-- what the lanes are, and what is running now
select lane, queues, slots from orbit_private.worker_lanes order by pos;
select lane, count(*) from orbit_private.worker_ticks group by 1;
-- how far behind each queue is (also in the hourly health snapshot)
select queue, visible, oldest_age_sec from orbit.v_queue_depth;
-- more first imports side by side (a wave of new students): at most 4
update orbit_private.worker_lanes set slots = 2 where lane = 'import';
-- go back to how it was before lanes: every call reads every queue, three runs at most
update orbit_private.worker_lanes set slots = 0;
-- lanes on again
update orbit_private.worker_lanes set slots = 1;
-- which function each lane is called on
select lane, fn, cpu from orbit_private.worker_lanes order by pos;
-- scoring back on the shared worker (no deploy), and on its own function again
update orbit_private.worker_lanes set fn = 'orbit-worker' where lane = 'score';
update orbit_private.worker_lanes set fn = 'orbit-worker-score' where lane = 'score';
```

### The always-on worker (the box)

An Edge Function worker has 2 seconds of CPU in all, shared by everything it is serving, so each lane above is safe
with one run at a time. That carries a few dozen students, not a thousand (plan 51). The box is the same worker code
as a process that stays up on a host outside Supabase: no CPU allowance, many jobs side by side, scoring on threads
of its own. It is built from `supabase/functions/orbit-worker/dist/box.js` by `render.yaml` at the repository root.

- The box tells the database it is alive every 15 seconds. While it is, a lane with `box_slots > 0` is the box's and
  the Edge worker is not called for it. When no box has been heard for a minute the Edge worker is called again, by
  itself. Stopping the box is the rollback.
- A box must hold every setting the Edge worker holds, with the same value. It is told which it lacks (its log, step
  `box_settings`, and the `missing` column below) and runs nothing until none is missing. Values never leave either
  worker: the comparison is on names and a short digest.
- Work a box has left due for ten minutes also gets a run a minute on the Edge worker.
- The box is rebuilt and restarted by the host when `dist/box.js` changes on `main`. A restart lets the jobs at work
  finish first (up to 100 seconds). **A deploy of `orbit-worker` is still two Edge deploys**; the box needs none.

First start (owner, once): apply the migration `20270125_orbit_worker_box.sql` if `orbit_private.worker_boxes` does
not exist yet. Then Render, New, Blueprint, this repository. Give it `SUPABASE_DB_URL` (Supabase, Connect,
Transaction pooler, port 6543), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and each name the first query below
lists. Then read the second query: `missing` empty and `seen` a few seconds old means it has taken its lanes.

```sql
-- the settings the Edge worker holds, by name: the box needs each of them
select jsonb_object_keys(settings) from orbit_private.worker_boxes where id = 'edge' order by 1;
-- the boxes: when each was last heard, what it is running, what it lacks
select id, build, now() - seen_at as seen, running, missing from orbit_private.worker_boxes where id <> 'edge';
-- is a box in charge right now
select orbit.worker_box_alive();
-- what the box runs side by side, a lane (score: a thread a slot)
select lane, box_slots, box_thread from orbit_private.worker_lanes order by pos;
-- give a lane more, or fewer (the box picks it up within 15 seconds; at most 16)
update orbit_private.worker_lanes set box_slots = 8 where lane = 'sync';
-- hand one lane back to the Edge worker, or all of them (no deploy, nothing lost)
update orbit_private.worker_lanes set box_slots = 0 where lane = 'score';
update orbit_private.worker_lanes set box_slots = 0;
```

Settings of the box alone: `ORBIT_BOX_DB_CONNECTIONS` (18: its database connections, beside two a scoring thread),
`ORBIT_BOX_DRAIN_SECONDS` (100: how long a stopping box waits for its jobs), `PORT` (answers `ok`, for an uptime
check). Alert when `orbit.worker_box_alive()` turns false: the Edge worker has taken over and is slower.

## 2b. The connector (Orbit inside Claude)

`apps/mcp` is a small server of its own on Render (`render.yaml`, service `orbit-connector`) at `mcp.tryorbit.today`.
It uses the same database, checks and limits as the app, and it holds no key of an AI or search provider: a call to
one is refused and logged as `spend_refused`, which should never appear.

Connecting needs a membership, checked when the student presses Connect, when access is given and on every call. When a
membership ends, the connection stays but every tool answers that it needs one; joining again is enough to go on.

Students can connect only while "Orbit in Claude" is on (Settings, Admin, Controls). Turning it off stops new
connections; what is connected keeps working. To stop what is connected, use these (they hold within 15 seconds):

```sql
-- names: all, sending, reading_email, linkedin, or tool:<name>, app:<client id>, user:<user id>
update orbit_private.connect_switches set enabled = false, note = 'incident' where name = 'sending';
insert into orbit_private.connect_switches (name, enabled) values ('tool:search_linkedin', false)
  on conflict (name) do update set enabled = excluded.enabled;
-- how it is doing: calls, failures and speed by tool, the last day
select tool, count(*) as calls, count(*) filter (where not ok) as refused_or_failed,
       percentile_cont(0.5) within group (order by ms)::int as typical_ms,
       percentile_cont(0.95) within group (order by ms)::int as slow_ms
  from orbit_private.connect_calls where at > now() - interval '1 day' group by 1 order by 2 desc;
```

In Render's log, look for the step `alert` (more than 2 in 100 calls failing over 15 minutes), `spend_refused`,
`tool_error` and `http_error`. Set a log alert on `"step":"alert"` and on `spend_refused`. To go back a version: Render,
the service, Events, Rollback.

First start (owner, once): apply the migrations `20270210` to `20270216`, deploy the functions, then Render, New,
Blueprint, this repository, and give each value it asks for. `ORBIT_LOG_SALT` must be the value `orbit-api` has; if
`orbit-api` has none, leave it out of both. Point `mcp.tryorbit.today` at the address Render shows.

Check on the running server, before anyone but the owner can connect:

- [ ] In Claude, ask which Orbit tools it has. `approve_send`, `edit_draft` and `cancel_send` must not be among them, and
      after a Send box opens it must not be able to say the box's code.
- [ ] Visitors are counted apart: make many quick failed sign-ins on one network until it is told to wait, then sign in
      from another. If the second is told to wait too, Render is not passing the visitor's address on.
- [ ] A batch of three to your own addresses: restart the service after the first goes. The rest go within three
      minutes, once each.

The `sends` switch in Settings, Launch stops sending everywhere at once, the app and here. The `sending` switch above
stops it here alone.

## 3. Roll back a function

Supabase has no undo button for a function. Rolling back means deploying the bundle from an earlier commit.

1. Find the commit that last worked: `git log --oneline -- supabase/functions/orbit-api/dist/index.js`
2. Check it out in a separate folder, so your working copy is untouched:
   `git worktree add ../orbit-rollback <sha>`
3. Deploy that one function from there:
   `cd ../orbit-rollback && supabase functions deploy orbit-api --project-ref <ref>`
4. Confirm: `curl -i https://<ref>.supabase.co/functions/v1/orbit-api/auth/me` answers 401 with a JSON error.
   If it answers "Invalid JWT", the JWT check got turned on. Deploy again from a commit that has `supabase/config.toml`,
   or add `--no-verify-jwt`.
5. Remove the folder: `git worktree remove ../orbit-rollback`

The same steps work for `orbit-worker`, `orbit-webhooks`, `orbit-notify`, `orbit-connectors` and `orbit-research`.
Rolling `orbit-worker` back means rolling `orbit-worker-score` back to the same commit too.
`orbit-claude` and `orbit-notes` are deployed from source, not a bundle, so use
`git log --oneline -- supabase/functions/orbit-claude` to find the commit.

A migration is never rolled back by hand. Migrations only add things, so an older function runs fine on a newer
database. If a migration itself is the problem, write a new one that fixes it.

## 4. Where the logs are

- Function logs: Supabase dashboard, Edge Functions, pick the function, Logs. Each request is one JSON line with
  `route`, `status`, `duration_ms`, `request_id` and a scrambled user id. No names, addresses or message text.
- A crash in a student's browser: search the `orbit-api` logs for `client_error`. The line has the error name, the
  message, the top of the stack, the page and the build.
- A request a student reports: ask for the request id, or search by route and time.
- Background jobs: table `orbit.job_runs` (30 days), failures in `orbit.dead_letters` (90 days).
- What Orbit did for a student: table `orbit.audit_log`. Switch flips are there as `switch.on` and `switch.off`.
- Health: `select orbit.health();` shows queue depth, dead letters and accounts that need a new sign-in.
- Cost: Settings, Costs in the app (the owner only), and the daily digest email.

## 5. Before launch: Supabase dashboard (owner)

- [ ] Backups: Database, Backups shows a daily backup from the last 24 hours.
- [ ] Point in time recovery is on (a paid add-on). Without it a bad day can lose up to 24 hours.
- [ ] Do one restore into a scratch project and open the app against it.
- [ ] SSL enforcement is on (Database, Settings).
- [ ] Security Advisor shows zero errors (Advisors, Security).
- [ ] Network restrictions limit direct database access to the addresses that need it.
- [ ] MFA is on for every Supabase, GitHub and Google Cloud account that can reach Orbit.
- [ ] The new migrations are applied, in order, and the functions that changed are deployed.
- [ ] `ORBIT_ALLOW_LOCALHOST` is NOT set on the production project. Set it to `1` only on a project used for development.
- [ ] Function secrets are set and none is in the repo: `supabase secrets list` shows names only.
- [ ] `ORBIT_GLOBAL_DAILY_USD` is raised for launch volume. `ORBIT_ANON_DAILY_USD` (default 3) caps people who are not signed in.
- [ ] Two functions in the project are not in this repo: `orbit-migrate` and `orbit-probe`. Delete them if they are not needed.

## 6. Uptime checks to set up (owner)

Use any uptime service (Better Stack, UptimeRobot, Checkly). Check every minute and alert by text or phone.

| Check | Expect |
|---|---|
| `GET https://tryorbit.today/` | 200, and the page contains "Orbit" |
| `GET https://<ref>.supabase.co/functions/v1/orbit-api/auth/me` | 401 (the API is up and refusing a missing session) |
| `OPTIONS https://<ref>.supabase.co/functions/v1/orbit-claude/v1/messages` with header `Origin: https://tryorbit.today` | 204 |
| `GET https://tryorbit.today/privacy/` | 200 |
| `GET https://mcp.tryorbit.today/healthz` | 200 |

Also alert when the daily cost digest email does not arrive, and when `orbit.health()` shows dead letters growing.
There is no status page yet. Set one up with the same uptime service and link it from the app.

## 7. Mail DNS to verify (owner)

Orbit's own email (ready notices, friend invitations) is sent by Resend from the address in `RESEND_FROM`,
by default `orbit@tryorbit.today`. For the domain that address is on, check:

- [ ] SPF: a TXT record on the sending domain that includes Resend, as shown on Resend's domain page.
- [ ] DKIM: the CNAME or TXT records Resend lists for the domain are present, and Resend shows the domain as verified.
- [ ] DMARC: a TXT record at `_dmarc.<domain>`. Start with `v=DMARC1; p=none; rua=mailto:<your address>`, read the
      reports for two weeks, then move to `p=quarantine`.
- [ ] Send a test to a Gmail and an Outlook address. Open the original message and confirm SPF, DKIM and DMARC all say pass.

Emails a student approves do not use this. They are sent through the student's own Gmail.

## 8. If you are not sure

Turn Sending off first. It costs nothing, loses nothing, and gives you time to look.
