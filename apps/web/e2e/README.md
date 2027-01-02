# Playwright E2E

End-to-end tests for the web app (board, issues, wiki, sprints, epics, groups, sharing,
settings and mobile layouts; one `*.spec.ts` per area). They target a **dev
instance**, either the [local stack](#running-against-a-local-stack) or a deployment. CI
runs them against the local stack on every pull request ([In CI](#in-ci)).

---

## Prerequisites

| Requirement | Detail |
|---|---|
| Node ≥ 22.23.4 | Repo engine requirement (`package.json`) |
| Playwright browsers | `pnpm --filter @projektor/web exec playwright install --with-deps chromium webkit` |
| Dev deployment | `ENVIRONMENT=development`, `DEV_USER_EMAIL` set on the Worker |
| Docker (Windows only) | For `mobile-webkit`, which runs in the official Playwright Linux image (see [Projects](#projects)) |

### Running against a local stack

`e2e/serve.sh` builds the release (the production web build and the bundled Worker) and
serves it with Miniflare on one origin, with the release's `wrangler.example.toml` and
a throwaway local database. It needs `pnpm install` and, on Windows, Git Bash. From the
monorepo root:

```bash
# Terminal 1: build, migrate and serve. Ctrl+C stops it.
bash apps/web/e2e/serve.sh <state-dir> 8791

# Terminal 2, once `GET http://127.0.0.1:8791/auth/me` answers:
E2E_BASE_URL=http://127.0.0.1:8791 pnpm --filter @projektor/web test:e2e
```

The script sets what a run needs:

- **`PUBLIC_WORKSPACE_SLUG` at build time.** The settings pages take the workspace slug
  from the hostname when the build has none, and `127.0.0.1` has none, so they would show
  "No workspace configured". The fixtures replace the slug in each request with the run's own.
- **`RATE_LIMIT_AUTH_MAX`.** Dev-bypass requests carry no bearer token, so the API limits
  them per IP (default 300 a minute). A serial run from one machine goes past that, and
  requests start returning 429. Any deployment that runs the suite needs a higher value.
- **`ENVIRONMENT=development` and `DEV_USER_EMAIL`**, for the dev bypass below.
- **The dev user as a deployment administrator** (`ADMIN_EMAILS`), for the deployment page.
- **A workspace the dev user already belongs to**, because only a member can create the
  run's workspace. `serve.sh` sets `BOOTSTRAP_SECRET` and `globalSetup` seeds one with
  `GET /bootstrap`. On a deployed instance, add the dev user to a workspace first.

It deletes `apps/web/dist` once it has copied it, because a leftover build makes the
pre-commit type-check run out of memory.

`astro dev` (with `PROJEKTOR_DEV_API` pointing at a `wrangler dev` API) is quicker to
iterate on, but it isn't what ships: it serves page URLs without the trailing slash and
routes pretty URLs differently. Check a result against `serve.sh` before trusting it.

### Server-side dev bypass

Auth is handled transparently: when `ENVIRONMENT=development` and `DEV_USER_EMAIL`
are set on the deployment, the API auto-authenticates every request as that user.
If the deployment sits behind Cloudflare Access, or you want requests to carry an API
token, set the optional variables in the table below; `playwright.config.ts` adds them
as headers on every request made by the `page` and `request` fixtures. `globalSetup`
uses plain `fetch` and does not send them.

---

## Running the suite

```bash
# Point at your dev deployment:
export E2E_BASE_URL=https://your-dev-instance.workers.dev

# (From monorepo root)
pnpm --filter @projektor/web exec playwright test

# Run a single project:
pnpm --filter @projektor/web exec playwright test --project=desktop
pnpm --filter @projektor/web exec playwright test --project=mobile
pnpm --filter @projektor/web exec playwright test --project=mobile-webkit   # Linux, macOS

# mobile-webkit from Windows, in Docker (localhost URLs become host.docker.internal):
bash apps/web/e2e/webkit-linux.sh

# Same as the first command (package.json script):
pnpm --filter @projektor/web test:e2e

# Show the HTML report:
pnpm --filter @projektor/web exec playwright show-report
```

---

## Measuring page loads

`page-load.mjs` measures how long the project list, issue list, board, an issue and a long wiki
page take to load, at desktop and phone size. It isn't part of the suite or CI. Build a release,
then run it:

```bash
PUBLIC_WORKSPACE_SLUG=projektor bash scripts/build-release.sh v0.0.0-perf
pnpm --filter @projektor/web page-load
```

To compare versions, build each in its own worktree and name them. They get the same data and
take turns, so both see the same machine:

```bash
pnpm --filter @projektor/web page-load old=/path/to/old/dist/release-stage new=/path/to/new/dist/release-stage
```

`--runs 9 --pages issue,wiki` takes more runs of fewer pages. It needs `openssl` on the path.

- **Content shown** is when the page's own data appears, such as the newest issue. Compare this
  first. **Largest paint** can come earlier, when a heading is the largest thing on the page.
- **Blocking** adds up the part of each long task beyond 50 ms, until the page goes quiet.
- **KB** is what was downloaded, compressed as Cloudflare would.
- The phone has a processor four times slower, 1.6 Mbit/s and a 150 ms delay per request.
  Desktop has 10 Mbit/s and 40 ms.
- Every load is a first visit, with an empty cache and no service worker. The API is local, so
  times leave out the real server's own delay. Use them to compare versions, not to say what
  people see.
- Five runs of both versions take about eight minutes, and one version about half that.
- Results are medians. A change smaller than the spread between runs isn't a finding.

## In CI

The **Browser tests** job in `.github/workflows/ci.yml` runs on every pull request, and
again before a release (`release.yml` calls `ci.yml`). There is one job per project
(`desktop`, `mobile`, `mobile-webkit`), side by side, each with its own `serve.sh` server
and database. It runs every test, with no retries and no secrets.

When a job fails, it keeps the HTML report, the traces and the server log for 5 days, as the
artifact `browser-tests-<project>-<attempt>`. To read a trace, download the artifact and run:

```bash
pnpm --filter @projektor/web exec playwright show-report <artifact>/playwright-report
```

If the page moved when it should not have, look in the trace's **Console** tab for
`[page moved]` lines. `watch-scroll.ts` writes one each time the page scrolls or changes
height, with the DOM changes, scroll calls and focus changes of the half second before.

---

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `E2E_BASE_URL` | **Yes** | Root URL of the dev deployment. `globalSetup` throws without it, and the specs' `test.skip` guards read it. The API must be at `<url>/api/*`. |
| `PUBLIC_WORKSPACE_SLUG` | No | Sent as `X-Workspace-Slug` on every `page`/`request` fixture request. Defaults to `projektor`. Not used by `globalSetup`, which targets the new `e2e-<timestamp>` workspace. |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | No | A Cloudflare Access service token, sent as `CF-Access-Client-Id` / `CF-Access-Client-Secret`. Needed when the deployment is behind Access. |
| `PROJEKTOR_API_TOKEN` | No | Sent as `Authorization: Bearer <token>`. |

`apps/web/.env.example` lists `E2E_BASE_URL`, the Access pair, `PROJEKTOR_API_TOKEN` and
`PUBLIC_WORKSPACE_SLUG`.

---

## What the tests do

`e2e/global-setup.ts` runs once before any test and creates a fresh workspace
`e2e-<timestamp>` through the API as the dev-bypass user. Workspace creation seeds the
default task statuses; setup reads back `todo` rather than creating it. It then creates:

- project **E2E Project** (key `E2E`) with two Todo issues, "E2E editor test issue" and
  "E2E background issue".

IDs are written to `e2e/.e2e-ctx.json` (gitignored), which specs read.
`e2e/global-teardown.ts` only deletes that file. The workspace stays on the deployment;
`DELETE /api/workspaces/<slug>` exists but needs its projects removed first.

### Projects

`playwright.config.ts` defines three projects. Tests tagged `@mobile` are excluded from
`desktop`, and tests tagged `@desktop` from the two mobile projects (`grepInvert` per
project). Everything else runs in all three:

- `desktop`: Desktop Chrome.
- `mobile`: Desktop Chrome at 375x812, `isMobile`, touch.
- `mobile-webkit`: Playwright WebKit with `devices["iPhone 13"]`. Catches iOS Safari
  engine quirks (visual viewport, `position: fixed` under scroll) that Chromium emulation
  cannot; it is not real Mobile Safari (browser chrome, PWA install are not covered).

**`mobile-webkit` is left out on Windows** (`process.platform === "win32"`). Playwright's
Windows WebKit build crashes whenever Astro's `<ClientRouter />` swaps into an issue page
using the native View Transitions API. On the same server and build, Windows WebKit
crashed 4/4 runs and Linux WebKit 0/6. With the API removed, Windows crashed 0/6. Safari
doesn't run on Windows, so that build stands in for no real browser. The investigation
is on PROJ-1138.

`e2e/webkit-linux.sh` runs the project in `mcr.microsoft.com/playwright:v<version>-noble`.
It uses the same Playwright version as `apps/web`, passes the env vars through, and writes
failure artifacts to `apps/web/test-results`. It works on Linux and macOS too, but there
you can run `--project=mobile-webkit` directly.

Other config: one worker, serial; no retries; a trace is kept for each failed test;
screenshot on failure; list and HTML reporters.

**Mobile only** and **desktop** in the table below mean the `@mobile` and `@desktop` tags.

All three projects share the one seeded workspace, so a test must not depend on what
other tests or projects created: each creates its own issues, epics, sprints and pages
under a unique name and looks them up by that name.

`e2e/fixtures.ts` provides `test`, `expect` and `readCtx`. Its `test` points every page
and request at the seeded workspace: it overrides `X-Workspace-Slug` and rewrites
`/api/workspaces/<slug>` paths. It blocks service workers, because a request that goes
through the app's own skips that rewrite. It also hides the Astro dev toolbar, which otherwise
intercepts taps under `astro dev`.

Islands are server-rendered, so a button can be visible before its click handler exists.
`page.goto`, `reload`, `goBack` and `goForward` therefore return only once every island is
hydrated, unless the call passes `waitUntil: "domcontentloaded"` or `"commit"`. A test needs
no wait of its own, except:

- after following a link inside the app: `await untilLive(page)`;
- on a page held half loaded: `await untilLive(page, "AccountMenu")` waits for one island;
- on a page from another browser context: wrap it with `await live(await context.newPage())`.

At the end of a passing test the fixture waits for running `page.route` handlers, so a test
must release any request it holds back.

The test's timeout is the only limit. An island that fails to hydrate fails the wait by name.

### Specs

| Spec | Runs in | What it proves | Notes |
|---|---|---|---|
| `audit-log` | any | An owner opens the audit log from the sidebar, sees an invitation, filters by kind, and a long address does not overflow. | PROJ-1260. |
| `block-editor` | any; touch tests mobile only | On the editor's test page (`/block-editor-test/`, built only by `serve.sh`): opens Markdown unchanged; written in, rearranged and left by keyboard; links and pasted rich text cannot carry scripts; by touch, controls are 44px and menus stay on screen. No security policy violations. | PROJ-1301. The page needs `BLOCK_EDITOR_TEST_PAGE=1` at build time, so these tests fail against a deployment. |
| `board` | mobile only | The columns stack. Drag on the board is in `touch-drag`. | PROJ-61. |
| `create-issue` | any | The "New issue" modal creates an issue that shows in the list and on its detail page with a status control. Typing "hello" in the description does not insert `**` markers. | Second test guards PROJ-566 / CD-294. |
| `editor-freeze` | desktop only | Fast typing in the wiki page editor and the issue description editor loses no keystrokes, the Bold button wraps the text, and Save renders it. | PROJ-305/310. See below. |
| `epics` | main test: any. Two mobile tests: mobile only | Create an epic, see it in the table, filter it out with priority "urgent", clear the filter. Mobile: list shows cards not the table; epic detail has no horizontal scroll. | PROJ-422 for the mobile tests. |
| `groups-flow` | any | `/settings/groups` renders. | PROJ-313. The groups API and access rules are covered in `apps/api/src/test`. |
| `i18n` | any | Switching to Turkish in place keeps unsaved search text, survives a reload, keeps the Astro shell and Preact islands in the same language, creates an issue and a comment in Turkish, and switches back to English without changing user content. A second browser context keeps its English preference in the same workspace. | Uses the language row in the Account menu. |
| `live-page` | any | Opening a page, going Back and following a link return only once the islands work, with their scripts delayed; a failed island is reported by name. | Tests the fixture. PROJ-1314. |
| `issue-attachments` | any; layout test mobile only | On an issue: upload a file, see it after reload, delete it; a file added while the first list is still loading appears; a `.exe` is rejected with an alert; files do not appear on other issues; a wiki page can be linked, followed and unlinked (the page survives); URLs can be added with or without a label and malformed ones are rejected. Mobile: attach controls are full width with 44px touch targets. | PROJ-405 to 408. Creates issues and wiki pages through the API. |
| `link-cards` | any | A bare issue URL renders as a card with ref and title; a wiki URL with `#fragment` names the section; pasting an issue URL into the comment editor offers Card / Link, and Link inserts `[title](url)` and posts an inline link. | PROJ-1036/1037. Internal links only. Sets `X-Workspace-Slug` on the page. |
| `mermaid` | any | On the public share page a valid mermaid block renders as SVG and re-renders when `data-theme` becomes dark; a broken block keeps its source and shows "Diagram failed to render". | PROJ-883. Real mermaid, not mocked. Uses an unauthenticated browser context. |
| `my-issues` | any | An issue assigned to the current user shows on `/my-issues`, disappears once done, and reappears with "Include done". | Marks it done through the API. |
| `mobile-issue-list` | mobile only | At 375px: the count label does not overlap "New issue"; filters sit behind "More options" and span the row; the hamburger opens and closes the nav drawer; the New issue modal fits, shows its buttons, renders above the topbar, and its dropdowns stay open and on screen; a page scrolled to the bottom stays put when the fonts finish loading. | PROJ-397, PROJ-1310, PROJ-1318; modal tests guard CD-294. |
| `quick-capture` | phone test mobile only; desktop tests desktop only | Phone: on a scrolled page the Quick capture box and its confirmation are fully on screen, the scroll position is unchanged after saving, and "Add details" opens the issue. Desktop: the shortcut works after a client-side navigation, Escape keeps the title, saving leaves the URL alone, and letters typed straight after the first shortcut are kept. | PROJ-1246. |
| `request-connection` | desktop only | The `request` fixture opens a new connection for each request. | Tests the fixture. PROJ-1307. |
| `route-handlers` | any | A test can end while one of its route handlers is still running. | Tests the fixture. PROJ-1319. |
| `settings-tokens` | any | On `/settings/tokens`: create a token, see the one-time reveal and table row, revoke it. | |
| `share` | any | A shared issue shows title, priority and project in a fresh unauthenticated context. | Share link created through the API. |
| `sprint` | lifecycle: any. Layout test: mobile only | Create a sprint, follow "View issues", see the sprint banner, start it there, complete it on `/sprints` and see the summary. Open another from its name, edit its name and dates, and delete it. Mobile: header and cards fit without horizontal scroll. | PROJ-164, PROJ-421. |
| `sprint-fields` | any | Define a choice field in settings, set it on a new sprint and start it beside an active one, then delete both; switch active sprints by it on the board, with reload and Back; narrow the sprints page by it, with reload and Back. | PROJ-1281. Starting data is created and removed through the API (PROJ-1322). |
| `touch-drag` | touch tests: mobile, Chromium only. Mouse tests: desktop | At 390×844 with real touch input: dragging a list or backlog row by its handle reorders it and the order survives a reload; long-pressing a row or card lifts it, selects no text and opens no menu; dragging a long-pressed row or board card reorders it, and a card can move to In Progress; a swipe that starts on a row or card scrolls and writes nothing; tapping a card opens it. At 1280px with a mouse: list, backlog and board drags, including across board columns; row text can still be selected. | PROJ-1192, PROJ-1194. Each test makes its own project. See below. |
| `watch-scroll` | any | When the page moves, the console says by how much and what changed just before. | Tests the recorder. PROJ-1323. |
| `wiki-flow` | create/edit: any. mobile tests: mobile only | Create a wiki page, see it in the tree and rendered, edit and save. Mobile: editor fits and has the Edit/Preview toggle. PROJ-664 (mobile only): at 375px and 390px the reader has no horizontal scroll and the h1 is visible, the action row is Edit plus a "More page actions" menu, and the "Pages" drawer opens and closes. | PROJ-423, PROJ-664. The PROJ-664 tests call `setViewportSize` themselves. |

### Notes on specific specs

**Drag (`touch-drag`).** Drag uses pointer events (`usePointerDrag`, PROJ-1192), so
a mouse drag is a press, a move past a few pixels, and a release. `touch-drag` sends touch input through
CDP `Input.dispatchTouchEvent` rather than mouse events, which is why its touch tests skip
outside Chromium. A board card lifts only after a long press, so the test holds the touch
until the lifted copy (`[data-drag-ghost]`) appears instead of waiting a fixed time.

**`editor-freeze`.** The editor hands each change to its parent and gets it back as a prop
a frame or more later. PROJ-305 was that late echo being written over newer keystrokes.
The test types with no delay, so keys arrive before the echo does, then expects the exact
text. jsdom can't reproduce this. The wiki test creates its own page; the issue test edits
the seeded editor issue.

---

## What was executed vs. what needs a live run

Counts on 2026-12-24, from `serve.sh` on Windows (`mobile-webkit` in Docker), not from a
deployment:

| Project | Passed | Failed | Skipped |
|---|---|---|---|
| desktop | 29 | 0 | 0 |
| mobile | 47 | 0 | 0 |
| mobile-webkit | 34 | 0 | 13 |

- **Skipped, by design:** `mobile-webkit` skips the 13 touch tests in `touch-drag`, which
  send touch input through Chromium's debugging protocol.
- **Not run:** any run against a deployed instance.
- **Not linted or type-checked:** `e2e/` is excluded by `biome.json` and by
  `apps/web/tsconfig.json`.

---

## Architecture notes

- **Isolation**: each run creates its own `e2e-<timestamp>` workspace, and `fixtures.ts`
  points pages and requests at it. Runs accumulate workspaces on the deployment, and the
  dev user belongs to all of them.
- **No hardcoded ports**: `E2E_BASE_URL` is the base URL for every page navigation and for
  the API calls `globalSetup` makes with `fetch`.
- **Touch drag**: there is no width guard any more. `touch-drag` drives touch at phone width,
  and its swipe tests check that a swipe starting on a row or card scrolls and writes nothing.
