# Plan 57: Counting how Orbit is used, with PostHog

PostHog shows which steps lose people (landing, sign-in, setup, first message) and which pages get used. It is off
until the project key is entered. Without the key the site holds no PostHog code, asks PostHog for nothing, and its
security policy is unchanged.

## Turning it on

1. In PostHog, copy the **project** key. It starts with `phc_` and is made to be public, so it can sit in this
   repository. Never use a personal key (`phx_`): it can read the whole PostHog account. The script and the build both
   refuse it.
2. Run this and paste the key when asked. It also asks for the region, US or EU:

   ```bash
   bash <(gh api repos/princecharming001/orbit/contents/scripts/posthog-key.sh -H 'Accept: application/vnd.github.raw')
   ```

It saves the key in `apps/web/posthog.json` on `main`. That commit runs every test, then builds and publishes the
site by itself. With `--dry-run` at the end it only shows what it would send.

In the PostHog project settings, turn on "Discard client IP data": PostHog receives the address of each request, and
only its own setting keeps it from being stored.

To turn it off again, put `""` back as the `projectKey` in that file on `main`.

The build reads the file only for the site itself, which has Orbit accounts (`VITE_ORBIT_API`). The end-to-end tests'
build, the unit tests and the dev server never read it. A `VITE_POSTHOG_KEY` given to a build wins over the file.

## Who is counted

| Who | Counted |
| --- | --- |
| Visitor who is not signed in | yes, under a random id that goes when the tab closes |
| Signed-in Orbit account | yes, under the account's id |
| Profile kept in this browser, the demo | no |
| Do Not Track or Global Privacy Control on, a browser driven by a program (the tests) | no |
| Switched off in Settings, Account, in that browser | no |

The privacy policy promises word in the app before a change applies. So an account from before this sees one notice,
with a Turn off button, and is counted from the opening after it. A new account is counted from sign-up.

## What is sent

The list in `apps/web/src/lib/analytics.ts` (`EVENTS`) is all of it, with every value each part can have.

| Event | When | Parts |
| --- | --- | --- |
| `$pageview` | a page opens | `page`: the pattern, such as `/people/:id` |
| `app_opened` | Orbit opens for a signed-in account | |
| `landing_viewed` | the landing page opens | |
| `sign_in_started` | a press leaves for Google | |
| `signed_in` | the sign-in finished | `new_account` |
| `onboarding_step_viewed` | a setup step is on screen | `step` |
| `onboarding_finished` | setup is finished for the first time | |
| `membership_viewed` | the plans are on screen in setup | |
| `checkout_started` | a press leaves for Stripe | |
| `membership_started` | back from Stripe as a member, or a code was taken | `how`: `paid`, `code` |
| `google_account_added` | another Google account was added in Settings | |
| `linkedin_connected` | LinkedIn says the connection is active | |
| `import_finished` | the import was seen running and is now done | |
| `person_opened` | a person's page has loaded | |
| `draft_made` | a new draft the student asked for | `kind`, `channel` |
| `message_approved` | the student approved a message that Orbit sends | `channel` |
| `intro_asked` | an introduction request was made | `through`: `contact`, `friend` |
| `chat_asked` | a question went to the chat (no words of it) | |

How to read them:

- Gmail has no "connected" event of its own: it comes with signing in with Google, so `signed_in` is that moment.
- `message_approved` counts the press. An email taken back in its undo window, or refused later, is still counted, and
  one approved again is counted twice. The database has the true number sent.
- `membership_started` with `paid` is the return from Stripe. Someone who pays and never comes back to that tab is
  missing. Stripe has the true number.
- Browsers that block PostHog are missing, so read these as shares and trends, not totals.

PostHog's own code adds the time, a visit and tab id, the browser, the system and the kind of device. Everything else
it would add (addresses, titles, where the visitor came from) is removed on the way out, by `cleanEvent`.

## How it is held to that

- Autocapture, session replay, heatmaps, surveys, error capture, feature flags and remote settings are all off. The
  counts are the only requests.
- The code is one file of its own, downloaded after the first page, only for someone who is counted. Scripts still
  come from Orbit's own address only; `connect-src` gains the one PostHog address.
- No cookie. The id is in the tab's own storage and is thrown away on sign-out, on account deletion, and when the tab
  closes.

## Adding an event

Add it to `EVENTS` with the full list of values each part can have, call `track` where the success is already known,
and add a row here. Free text, names, addresses and ids of people do not belong in it. If it is a new kind of thing,
change the privacy page first.
