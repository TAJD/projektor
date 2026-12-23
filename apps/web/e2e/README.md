# Playwright E2E

End-to-end tests for the web app (board, issues, wiki, sprints, epics, groups, sharing,
settings and mobile layouts; one `*.spec.ts` per area). They target a **dev
instance**, either the [local stack](#running-against-a-local-stack) or a deployment. CI
runs them against the local stack on every pull request ([In CI](#in-ci)).

---

## Prerequisites

| Requirement | Detail |
|---|---|
| Node ≥ 22.19 | Repo engine requirement (`package.json`) |
| Playwright browsers | `pnpm --filter @projektor/web exec playwright install --with-deps chromium webkit` |
| Dev deployment | `ENVIRONMENT=development`, `DEV_USER_EMAIL` set on the Worker |
| Docker (Windows only) | For `mobile-webkit`, which runs in the official Playwright Linux image (see [Projects](#projects)) |

### Running against a local stack

`e2e/serve.sh` builds the release (the production web build and the bundled Worker) and
serves it with `wrangler dev` on one origin, with the release's `wrangler.example.toml` and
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
bash apps/web/e2e/webkit-linux.sh --grep-invert @long

# Same as the first command but without @long tests (package.json script):
pnpm --filter @projektor/web test:e2e

# Show the HTML report:
pnpm --filter @projektor/web exec playwright show-report
```

---

## In CI

The **Browser tests** job in `.github/workflows/ci.yml` runs on every pull request, and
again before a release (`release.yml` calls `ci.yml`). There is one job per project
(`desktop`, `mobile`, `mobile-webkit`), side by side, each with its own `serve.sh` server
and database. It runs everything except `@long`, with no retries and no secrets.

When a job fails, it keeps the HTML report, the traces and the server log for 5 days, as the
artifact `browser-tests-<project>-<attempt>`. To read a trace, download the artifact and run:

```bash
pnpm --filter @projektor/web exec playwright show-report <artifact>/playwright-report
```

---

## Long-running tests (`@long`)

`editor-freeze.spec.ts` (PROJ-310) drives sustained, bursty typing into the
wiki page editor and the issue description editor to catch "editor freeze"
regressions (PROJ-305/306) that only reproduce in a real browser under
realistic timing — not in unit tests. Each test runs for several minutes by
design, so it's excluded from the default `test:e2e` script and run
separately:

```bash
export E2E_BASE_URL=https://your-dev-instance.workers.dev
pnpm --filter @projektor/web test:e2e:long
```

Tests tagged `@long` in their title are excluded from `test:e2e`
(`--grep-invert @long`) and included in `test:e2e:long` (`--grep @long`).
Follow this convention for any future long-running test: put `@long`
literally in the test title.

Not run in CI; run them by hand.

---

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `E2E_BASE_URL` | **Yes** | Root URL of the dev deployment. `globalSetup` throws without it, and the specs' `test.skip` guards read it. The API must be at `<url>/api/*`. |
| `E2E_MEMBER_EMAIL` | No | Email invited as a `member` into the e2e workspace during `globalSetup`. Defaults to `e2e-member-<slug>@example.com`. Must also be set (with `E2E_MEMBER_TOKEN`) or `confinement.spec.ts` is skipped. |
| `E2E_MEMBER_TOKEN` | No | A real, workspace-scoped API token owned by `E2E_MEMBER_EMAIL`. Required to run `confinement.spec.ts`. |
| `PUBLIC_WORKSPACE_SLUG` | No | Sent as `X-Workspace-Slug` on every `page`/`request` fixture request. Defaults to `projektor`. Not used by `globalSetup`, which targets the new `e2e-<timestamp>` workspace. |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | No | A Cloudflare Access service token, sent as `CF-Access-Client-Id` / `CF-Access-Client-Secret`. Needed when the deployment is behind Access. Also required (with `PROJEKTOR_API_TOKEN`) to run `smoke.spec.ts`. |
| `PROJEKTOR_API_TOKEN` | No | Sent as `Authorization: Bearer <token>`. |

`apps/web/.env.example` lists `E2E_BASE_URL`, the Access pair, `PROJEKTOR_API_TOKEN` and
`PUBLIC_WORKSPACE_SLUG`; it does not list `E2E_MEMBER_EMAIL` or `E2E_MEMBER_TOKEN`.

---

## Two-user group-access model (PROJ-313)

Every spec except `confinement.spec.ts` runs as the dev-bypass admin — every
unauthenticated request against the target deployment is auto-authenticated as the
workspace owner. `globalSetup` uses this identity to also provision a **group-access
fixture**: a second ("ungranted") project, a member invited into the workspace, a group
that grants the member `member`-role access to the first project only, and that member
added to the group.

Testing *member*-eyes confinement (does the member actually see only the
granted project?) requires authenticating as that member, and dev-bypass
can't do that — it always resolves to the owner. Workspace-scoped API tokens
also can't be auto-minted for the member: minting a token requires already
being authenticated as its owner, and that owner identity isn't available to
`globalSetup`. So `confinement.spec.ts` is **skipped unless `E2E_BASE_URL`,
`E2E_MEMBER_EMAIL`, and `E2E_MEMBER_TOKEN` are all set** — the member token
must be minted out-of-band (e.g. by logging in as `E2E_MEMBER_EMAIL` once and
creating a workspace API token) and passed in via env.

---

## What the tests do

`e2e/global-setup.ts` runs once before any test and creates a fresh workspace
`e2e-<timestamp>` through the API as the dev-bypass admin. Workspace creation seeds the
default task statuses; setup reads back `todo` and `in_progress` rather than creating
them. It then creates:

- project **E2E Project** (key `E2E`) with two Todo issues, "E2E drag test issue" and
  "E2E background issue";
- project **E2E Ungranted** (key `E2EU`);
- a `member` invited as `E2E_MEMBER_EMAIL` (or the generated default);
- group **E2E Access Group**, granting that member `member` role on the E2E project only,
  with the member added to it.

IDs and names are written to `e2e/.e2e-ctx.json` (gitignored), which specs read.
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
screenshot on failure; list and HTML reporters. The only in-spec project filter is `editor-freeze`
(desktop only).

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
Wait for hydration, not visibility, before interacting with an island:
`waitForHydration(page, "WikiPage")` waits until that island's `<astro-island>` loses its
`ssr` attribute.

### Specs

| Spec | Runs in | What it proves | Notes |
|---|---|---|---|
| `smoke` | any | The home page loads and the title matches `/Projektor/`. | Skipped unless `E2E_BASE_URL`, both CF Access vars and `PROJEKTOR_API_TOKEN` are set. PROJ-106. |
| `auth` | any | `GET /auth/me` returns the user and lists the e2e workspace; `GET /auth/login?redirect_url=/my-issues` answers 302 to `/my-issues`. | API only. |
| `board` | drag test: desktop. Layout test: mobile only | Desktop: dragging a card from Todo to In Progress sends a `PATCH` with the In Progress status id and moves the card. Mobile: columns stack. | Each test creates its own Todo issues. PROJ-61. Touch drag is in `touch-drag`. |
| `create-issue` | any | The "New issue" modal creates an issue that shows in the list and on its detail page with a status control. Typing "hello" in the description does not insert `**` markers. | Second test guards PROJ-566 / CD-294. |
| `editor-freeze` | desktop only | The wiki page editor and the issue description editor stay responsive through sustained typing. | `@long`, 10 minute timeout each. PROJ-310. See below. |
| `epics` | main test: any. Two mobile tests: mobile only | Create an epic, see it in the table, filter it out with priority "urgent", clear the filter. Mobile: list shows cards not the table; epic detail has no horizontal scroll. | PROJ-422 for the mobile tests. |
| `groups-flow` | any | Admin sees the seeded group with its grant and member; can create a group, grant a project as `viewer` and read it back; `/settings/groups` renders. | Two API tests, one page test. PROJ-313. |
| `confinement` | any | A member sees the granted project but not the ungranted one in `GET /api/projects`, and gets 404 for the ungranted one by id. | Skipped unless `E2E_MEMBER_EMAIL` and `E2E_MEMBER_TOKEN` are set. API only. PROJ-313. |
| `issue-attachments` | any; layout test mobile only | On an issue: upload a file, see it after reload, delete it; a `.exe` is rejected with an alert; files do not appear on other issues; a wiki page can be linked, followed and unlinked (the page survives); URLs can be added with or without a label and malformed ones are rejected. Mobile: attach controls are full width with 44px touch targets. | PROJ-405 to 408. Creates issues and wiki pages through the API. |
| `link-cards` | any | A bare issue URL renders as a card with ref and title; a wiki URL with `#fragment` names the section; pasting an issue URL into the comment editor offers Card / Link, and Link inserts `[title](url)` and posts an inline link. | PROJ-1036/1037. Internal links only. Sets `X-Workspace-Slug` on the page. |
| `mermaid` | any | On the public share page a valid mermaid block renders as SVG and re-renders when `data-theme` becomes dark; a broken block keeps its source and shows "Diagram failed to render". | PROJ-883. Real mermaid, not mocked. Uses an unauthenticated browser context. |
| `my-issues` | any | An issue assigned to the current user shows on `/my-issues`, disappears once done, and reappears with "Include done". | Marks it done through the API. |
| `mobile-issue-list` | mobile only | At 375px: the count label does not overlap "New issue"; filters sit behind "More options" and span the row; the hamburger opens and closes the nav drawer; the New issue modal fits, shows its buttons, renders above the topbar, and its dropdowns stay open and on screen. | PROJ-397; modal tests guard CD-294. |
| `settings-tokens` | any | On `/settings/tokens`: create a token, see the one-time reveal and table row, revoke it. | |
| `share` | any | A shared issue shows title, priority and project in a fresh unauthenticated context; an unknown token shows "Link not found or expired". | Share link created through the API. |
| `sprint` | lifecycle: any. Layout test: mobile only | Create a sprint, follow "View issues", see the sprint banner, activate it via the banner's Edit form, complete it on `/sprints` and see the summary. Mobile: header and cards fit without horizontal scroll. | PROJ-164, PROJ-421. |
| `touch-drag` | touch tests: mobile, Chromium only. Mouse tests: desktop | At 390×844 with real touch input: dragging a list or backlog row by its handle reorders it and the order survives a reload; long-pressing a row or card lifts it, selects no text and opens no menu; dragging a long-pressed row or board card reorders it, and a card can move to In Progress; a swipe that starts on a row or card scrolls and writes nothing; tapping a card opens it. At 1280px with a mouse: list, backlog and board drags, including across board columns; row text can still be selected. | PROJ-1192, PROJ-1194. Each test makes its own project. See below. |
| `wiki-flow` | create/edit: any. First mobile test: mobile only. PROJ-664 tests: any | Create a wiki page, see it in the tree and rendered, edit and save. Mobile: editor fits and has the Edit/Preview toggle. PROJ-664: at 375px and 390px the reader has no horizontal scroll and the h1 is visible, the action row is Edit plus a "More page actions" menu, and the "Pages" drawer opens and closes. | PROJ-423, PROJ-664. The PROJ-664 tests call `setViewportSize` themselves. |

### Notes on specific specs

**Drag (`board`, `touch-drag`).** Drag uses pointer events (`usePointerDrag`, PROJ-1192), so
a mouse drag is a press, a move past a few pixels, and a release; `board` does it with
`dragTo` and waits for the `PATCH /api/issues/<id>`. `touch-drag` sends touch input through
CDP `Input.dispatchTouchEvent` rather than mouse events, which is why its touch tests skip
outside Chromium. A board card lifts only after a long press, so the test holds the touch
until the lifted copy (`[data-drag-ghost]`) appears instead of waiting a fixed time.

**`editor-freeze` (`@long`).** 150 bursts of `b<N>-word ` typed at 10 ms per key. After each
burst the editor must show the chunk within 2 s, then `Home`/`End` are pressed and the test
idles 1 s (longer than the wiki draft-autosave debounce, PROJ-227). At the end the full text
must match exactly, Ctrl+A plus the Bold button must wrap the content in `**`, and Save must
render the text. Guards PROJ-305/306 (a reentrant `onChange` echo and layout thrash that only
reproduce in a real browser). The wiki test creates its own page; the issue test edits the
seeded drag issue.

---

## What was executed vs. what needs a live run

Counts on 2026-12-23, from CI (Linux, `serve.sh`), not from a deployment:

| Project | Passed | Failed | Skipped |
|---|---|---|---|
| desktop | 34 | 0 | 3 |
| mobile | 51 | 0 | 3 |
| mobile-webkit | 38 | 0 | 16 |

`@long` (`editor-freeze`, 2 tests) passed in a separate 6 minute run on Windows.

- **Skipped, by design without the env vars:** `smoke` (needs the Access vars and
  `PROJEKTOR_API_TOKEN`) and `confinement` ×2 (needs `E2E_MEMBER_EMAIL` and
  `E2E_MEMBER_TOKEN`). `mobile-webkit` also skips the 13 touch tests in `touch-drag`,
  which send touch input through Chromium's debugging protocol.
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
