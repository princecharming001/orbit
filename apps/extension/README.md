# Orbit for Chrome

A button on LinkedIn profiles and a sidebar beside the page: who can introduce you to the person on your screen, and
a way to ask them. It can also read your own LinkedIn connections into Orbit, when you press Import.

## Parts

| Part | Where | What it does |
| --- | --- | --- |
| LinkedIn's script | `src/content` | Draws the button, reads the profile on screen when asked, and makes the import's two requests from your own tab |
| Background | `src/background` | Holds the token, talks to Orbit, opens the sidebar, signs in and out, runs the import |
| Sidebar | `panel.html`, `src/panel` | Everything you see beside the page. It only draws: it asks the background through `src/shared/bridge.ts` |
| Contract | `packages/core/src/extension/api.ts` | What the extension, the web app and the server say to each other |

## Build

```sh
pnpm --filter @orbit/extension build     # dist/ and orbit-extension-<version>.zip
node scripts/build.mjs --dev             # dist-dev/, for a web app and a server on this machine
```

`ORBIT_APP` and `ORBIT_API` name the web app and the server; without them the build points at Orbit's own. For a local
one: `ORBIT_APP=http://localhost:5173 ORBIT_API=http://localhost:54321/functions/v1/orbit-api node scripts/build.mjs --dev`.
A page on this machine may talk to a `--dev` build only. The store's build stops if it finds a local address in itself.

### Load it in your own Chrome, against the real Orbit

1. In the repo's top folder: `pnpm install`, then `pnpm --filter @orbit/extension build`. Leave `ORBIT_APP` and
   `ORBIT_API` unset, so it points at https://tryorbit.today and Orbit's own server.
2. Open `chrome://extensions` and turn on **Developer mode** (top right). Chrome must be 116 or newer.
3. Press **Load unpacked** and choose the folder `apps/extension/dist`. Not the zip, and not `dist-dev` or `dist-e2e`.
4. Check the id on its card: `pdmhkehonjlgilmpbggnljkhoihmific`. With another id the web app cannot find it and
   signing in fails.
5. Open anybody's profile on LinkedIn and press the Orbit button beside Message. The sidebar opens; press **Sign in**.
   https://tryorbit.today/extension opens: connect there, and go back to the profile.

This needs the server's `/extension/*` routes and the web app's `/extension` page to be live. After a new build, press
the round arrow on the extension's card, then reload the LinkedIn tab.

The `key` in `manifest.json` keeps its id the same on every machine, which is what lets the web app find it. The store
gives the extension a key of its own and refuses one in the package, so the zip is the same files with the `key` taken
out. The version comes from `package.json`. The icons are drawn from the web app's favicon by `node scripts/icons.mjs`.

## Test

```sh
pnpm --filter @orbit/extension test      # the parts, against pages and clocks of their own
pnpm --filter @orbit/extension e2e       # a real Chrome with the extension in it
```

`e2e/real.spec.ts` goes the whole way against Orbit's real server handler, worker jobs and migrations, over a
database in the test's own process; only LinkedIn is a stand-in. Its three
tests take about a minute, because the server never allows less than 2 seconds between two requests. It borrows the packages of `supabase/tests`, so install the whole
workspace.

The end-to-end tests never reach LinkedIn or Orbit. `e2e/standins.ts` answers for both and the browser is started
unable to look up any other name. They load a build of their own (`dist-e2e/`) that waits 20 ms between requests
where every other build waits at least 2 seconds. They need Playwright's Chromium
(`pnpm exec playwright install chromium`). `EXT_SHOTS=<folder>` also saves pictures of the button, and
`EXT_SHOTS=<folder> pnpm exec playwright test pictures` those of the page with the sidebar beside it.

## Permissions, and why each is there

| Permission | Why |
| --- | --- |
| `sidePanel` | The sidebar is Chrome's own side panel |
| `storage` | Remembers that you are signed in and where an import stands. LinkedIn's pages are shut out of it |
| `alarms` | Chrome puts the background to sleep when it is idle; an alarm lets an import that was running carry on |
| `scripting` | Puts the button on LinkedIn tabs that were already open when the extension was installed or updated |
| `https://www.linkedin.com/*` | The button, the profile beside the sidebar, and the import |
| Orbit's server | The background's calls to Orbit |

It does not ask for `tabs`, `cookies`, `history` or any other site. Chrome shows it the address of LinkedIn tabs only.

## What it promises

- **Browsing stays yours.** The script on LinkedIn tells the background "the page changed" and not which page. A
  profile leaves the page only while the sidebar is open beside it, and goes to Orbit only when the sidebar asks who
  can introduce you to that person.
- **LinkedIn's cookies stay in LinkedIn's tab.** The one value LinkedIn wants repeated in a header is read there and
  used there.
- **The token stays in the background.** It is never put in a message, and Chrome keeps content scripts out of the
  storage it is in.
- **Nothing is pressed for you.** Orbit never sends a message, a request or anything else on LinkedIn.

## The import

It runs only after you press Import, once at a time over every tab, one request at a time, with a random wait before
each. The server sets the pace and can switch imports off; it can never make them faster than one request every two
seconds, 40 people a request or 10,000 people a run (`clampSettings`). The first run reads the whole list. Later ones
start at the newest and stop at the first batch Orbit had before the run began. After the import is taken out in Orbit's
settings, or a run was left unfinished and forgotten, the next one reads the whole list again.

It stops at any answer that is not a plain 200, at an answer it does not know, and after two requests in a row that
never arrived. It does not try again on its own. The next press goes on from the same place for two weeks, one batch
back, and first checks that LinkedIn is still signed in as the same person.

If LinkedIn changes the list's address or shape, imports stop with "changed". The address is in
`src/content/voyager.ts` and the reading of it in `src/content/parse.ts`. If the button loses its place, it falls back
to a small pill at the edge of the page; the ways it finds the row are in `src/content/placement.ts`.
