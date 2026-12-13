# Playwright E2E

End-to-end tests for the web app (board, issues, wiki, sprints, epics, groups, sharing,
settings and mobile layouts; one `*.spec.ts` per area). They target a **deployed
dev instance**, not a local dev server, and don't run in CI.

> **Known stale (checked 2026-12-12, not run):** the suite is outside CI and has fallen
> behind the app. Two things are visible from the code alone:
>
> - `board.spec.ts` asserts on a `.board-columns` element that no longer exists in `src/`
>   (the board is `src/islands/issue-list/BoardView.tsx`, which stacks columns with
>   `max-sm:flex-col`).
> - Most specs select the per-run workspace by setting `localStorage["workspace-slug"]`,
>   which nothing in `src/` reads any more. Meanwhile `playwright.config.ts` sends
>   `X-Workspace-Slug: $PUBLIC_WORKSPACE_SLUG` (default `projektor`) on every browser
>   request, so pages probably load the default workspace, not the seeded one. Only
>   `link-cards.spec.ts` overrides that header per page. I could not confirm the
>   resulting behaviour without a live run.

---

## Prerequisites

| Requirement | Detail |
|---|---|
| Node ≥ 22.12 | Repo engine requirement (`package.json`) |
| Playwright browsers | `pnpm --filter @projektor/web exec playwright install --with-deps chromium webkit` |
| Dev deployment | `ENVIRONMENT=development`, `DEV_USER_EMAIL` set on the Worker |

### Why a deployed dev instance?

The suite is written against a real deployment: one origin serving the built frontend
and the Worker, with the production routing (static assets first, trailing-slash page
URLs) that the local dev server does not reproduce. Locally the Astro dev server on
`:4321` proxies `/api`, `/mcp` and `/auth` to the API on `:8787`, so the app itself
works there, but the specs have not been run that way. Use a separate dev deployment
of your own; the repo's `apps/api/wrangler.toml` defines no `dev` environment.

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
pnpm --filter @projektor/web exec playwright test --project=mobile-webkit

# Same as the first command but without @long tests (package.json script):
pnpm --filter @projektor/web test:e2e

# Show the HTML report:
pnpm --filter @projektor/web exec playwright show-report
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

Not run in CI (same reason as the rest of the suite — no live
`E2E_BASE_URL` deployment is available there); run manually or on a
schedule against a dev deployment.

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

`playwright.config.ts` defines three projects and has no `testMatch`, `testIgnore` or
`grep` per project, so **every spec runs in all three**:

- `desktop`: Desktop Chrome.
- `mobile`: Desktop Chrome at 375x812, `isMobile`, touch.
- `mobile-webkit`: Playwright WebKit with `devices["iPhone 13"]`. Catches iOS Safari
  engine quirks (visual viewport, `position: fixed` under scroll) that Chromium emulation
  cannot; it is not real Mobile Safari (browser chrome, PWA install are not covered).

Other config: one worker, serial; no retries locally, 1 in CI; trace on first retry;
screenshot on failure; HTML reporter. The only in-spec project filter is `editor-freeze`
(desktop only).

Specs marked **mobile only** below assert `window.innerWidth < 640` without setting a
viewport. They are not skipped on `desktop`; they fail there. Run them with
`--project=mobile` or `--project=mobile-webkit`.

### Specs

| Spec | Runs in | What it proves | Notes |
|---|---|---|---|
| `smoke` | any | The home page loads and the title matches `/Projektor/`. | Skipped unless `E2E_BASE_URL`, both CF Access vars and `PROJEKTOR_API_TOKEN` are set. PROJ-106. |
| `auth` | any | `GET /auth/me` returns the user and lists the e2e workspace; `GET /auth/login?redirect_url=/my-issues` answers 302 to `/my-issues`. | API only. |
| `board` | drag test: desktop. Two layout/drag tests: mobile only | Desktop: dragging a card from Todo to In Progress sends a `PATCH` with the In Progress status id and moves the card. Mobile: columns stack and dragging sends no `PATCH`. | Stale, see top. The desktop test would fail on mobile (drag is suppressed). PROJ-61. |
| `create-issue` | any | The "New issue" modal creates an issue that shows in the list and on its detail page with a status control. Typing "hello" in the description does not insert `**` markers. | Second test guards PROJ-566 / CD-294. |
| `editor-freeze` | desktop only | The wiki page editor and the issue description editor stay responsive through sustained typing. | `@long`, 10 minute timeout each. PROJ-310. See below. |
| `epics` | main test: any. Two mobile tests: mobile only | Create an epic, see it in the table, filter it out with priority "urgent", clear the filter. Mobile: list shows cards not the table; epic detail has no horizontal scroll. | PROJ-422 for the mobile tests. |
| `groups-flow` | any | Admin sees the seeded group with its grant and member; can create a group, grant a project as `viewer` and read it back; `/settings/groups` renders. | Two API tests, one page test. The page test uses the default workspace. PROJ-313. |
| `confinement` | any | A member sees the granted project but not the ungranted one in `GET /api/projects`, and gets 404 for the ungranted one by id. | Skipped unless `E2E_MEMBER_EMAIL` and `E2E_MEMBER_TOKEN` are set. API only. PROJ-313. |
| `issue-attachments` | any; layout test mobile only | On an issue: upload a file, see it after reload, delete it; a `.exe` is rejected with an alert; files do not appear on other issues; a wiki page can be linked, followed and unlinked (the page survives); URLs can be added with or without a label and malformed ones are rejected. Mobile: attach controls are full width with 44px touch targets. | PROJ-405 to 408. Creates issues and wiki pages through the API. |
| `link-cards` | any | A bare issue URL renders as a card with ref and title; a wiki URL with `#fragment` names the section; pasting an issue URL into the comment editor offers Card / Link, and Link inserts `[title](url)` and posts an inline link. | PROJ-1036/1037. Internal links only. Sets `X-Workspace-Slug` on the page. |
| `mermaid` | any | On the public share page a valid mermaid block renders as SVG and re-renders when `data-theme` becomes dark; a broken block keeps its source and shows "Diagram failed to render". | PROJ-883. Real mermaid, not mocked. Uses an unauthenticated browser context. |
| `my-issues` | any | An issue assigned to the current user shows on `/my-issues`, disappears once done, and reappears with "Include done". | Marks it done through the API. |
| `mobile-issue-list` | mobile only | At 375px: the count label does not overlap "+ New issue"; filters sit behind "More options" and span the row; the hamburger opens and closes the nav drawer; the New issue modal fits, shows its buttons, renders above the topbar, and its dropdowns stay open and on screen. | PROJ-397; modal tests guard CD-294. |
| `settings-tokens` | any | On `/settings/tokens`: create a token, see the one-time reveal and table row, revoke it. | |
| `share` | any | A shared issue shows title, priority and project in a fresh unauthenticated context; an unknown token shows "Link not found or expired". | Share link created through the API. |
| `sprint` | lifecycle: any. Layout test: mobile only | Create a sprint, follow "View issues", see the sprint banner, activate it via the banner's Edit form, complete it on `/sprints` and see the summary. Mobile: header and cards fit without horizontal scroll. | PROJ-164, PROJ-421. |
| `wiki-flow` | create/edit: any. First mobile test: mobile only. PROJ-664 tests: any | Create a wiki page, see it in the tree and rendered, edit and save. Mobile: editor fits and has the Edit/Preview toggle. PROJ-664: at 375px and 390px the reader has no horizontal scroll and the h1 is visible, the action row is Edit plus a "More page actions" menu, and the "Pages" drawer opens and closes. | PROJ-423, PROJ-664. The PROJ-664 tests call `setViewportSize` themselves. |

### Notes on specific specs

**Drag (`board`).** The desktop test uses Playwright `dragTo` (HTML5 drag events) and waits
for the `PATCH /api/issues/<id>`. The mobile test relies on `BoardView.tsx`: `onDragStart`
calls `preventDefault()` when `window.innerWidth < 640`, and the drop handler checks
`>= 640`. It records `PATCH /api/issues/**` through `page.route` and expects none and an
unchanged Todo column.

**`editor-freeze` (`@long`).** 150 bursts of `b<N>-word ` typed at 10 ms per key. After each
burst the editor must show the chunk within 2 s, then `Home`/`End` are pressed and the test
idles 1 s (longer than the wiki draft-autosave debounce, PROJ-227). At the end the full text
must match exactly, Ctrl+A plus the Bold button must wrap the content in `**`, and Save must
render the text. Guards PROJ-305/306 (a reentrant `onChange` echo and layout thrash that only
reproduce in a real browser). The wiki test creates its own page; the issue test edits the
seeded drag issue.

---

## What was executed vs. what needs a live run

| Check | Status |
|---|---|
| `playwright test --list` (config parse) | Last recorded as run after `pnpm install`; not re-run for this README update |
| Lint and `astro check` | Not applicable to this README; `e2e/` is outside `src/` so `astro check` does not process it. Not re-verified |
| Browser tests (all specs) | Not run. Requires `E2E_BASE_URL` pointing at a live dev deployment |

---

## Architecture notes

- **Isolation (intended)**: each run creates its own `e2e-<timestamp>` workspace. The specs
  select it by setting `localStorage["workspace-slug"]`, which the app no longer reads (see
  the note at the top), so do not rely on this isolation: point `E2E_BASE_URL` only at a
  deployment whose data you can afford to change.
- **No hardcoded ports**: `E2E_BASE_URL` is the base URL for every page navigation and for
  API calls (`globalSetup` and `sprint.spec.ts` read it directly for `fetch`).
- **Mobile drag guard**: the `board` mobile test checks `window.innerWidth < 640` and that no
  `PATCH` fires, matching the guard in `BoardView.tsx`.
