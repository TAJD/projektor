---
title: "Testing and git hooks"
description: "What each test suite and CI check covers, where it runs, how to run one test, the Playwright end-to-end suite, and the pre-commit hook."
sidebar:
  order: 2
---
> Reference detail moved out of [`AGENTS.md`](https://github.com/TAJD/projektor/blob/main/AGENTS.md), which keeps only the rules every change must follow.

## What runs where

CI (`.github/workflows/ci.yml`) runs on every pull request to `main`, and `release.yml`
calls it again before publishing a release. It has two jobs that run side by side:
**Test & type-check**, described here, and **Browser tests**, the Playwright suite (see
[E2E testing](#e2e-testing-appswebe2e-playwright)). The steps of **Test & type-check** run
in this order, and a PR can't merge until all of them pass:

| CI step | Command | What it catches |
|---|---|---|
| Generated docs are fresh | `pnpm gen:docs`, then `git diff` | A tool, spec or config change without the regenerated tool catalog, workflow spec, playbook pages, OpenAPI file, search index, conventions page, feedback widget guide or README stats. |
| Lint | `pnpm lint` | Biome lint and formatting across the repo. |
| Untranslated interface text | `pnpm --filter @projektor/web check:i18n` | A literal user-facing string in a page, layout or island that bypasses the message catalog. Reports the file, line and a suggested key. |
| Type-check | `pnpm turbo type-check` | `tsc` for the API, packages and plugins; `astro check` for the web app and docs. |
| DB package tests | `pnpm --filter @projektor/db test` | Migrations apply cleanly in order and schema constraints hold, run against Node's built-in SQLite. |
| API tests | `pnpm --filter @projektor/api test:coverage` | Two runtimes, described below. Fails if coverage drops under the thresholds in `apps/api/vitest.config.mts`. |
| Web unit tests | `pnpm --filter @projektor/web test:coverage` | Islands, utilities, layouts and design tokens in jsdom. Fails if coverage drops under the thresholds in `apps/web/vitest.config.ts`. |
| Builds | `pnpm --filter @projektor/web build`, `pnpm --filter @projektor/api build` | The production bundles compile. |
| Bundle size budget | `pnpm bundle-budget` | A chunk's gzip size grew by more than 2% or 1 KiB (whichever is larger) over `apps/web/bundle-budget.json`, or a new eagerly loaded chunk has no baseline. Accept a deliberate increase with `--update` and commit the file. The per-chunk table goes to the job summary. |
| Docs build | `pnpm --filter @projektor/docs build` | Broken docs pages, links or frontmatter. |

Not in CI:

- **The pre-commit hook** is a fast local subset (type-check and lint). See
  [Git hooks](#git-hooks-lefthook).

## The unit and integration suites

### API (`apps/api`)

Two vitest projects, because the tests need different runtimes (`apps/api/vitest.config.mts`):

- **`workers`: `src/**/*.test.ts`.** These are behavioural tests. Each one drives the real
  Worker in workerd through miniflare, against a D1 database migrated from
  `packages/db/migrations`. They exercise REST routes and MCP tools end to end: auth and
  tokens, workspace and project access, issues, wiki, sprints, feedback, rate limiting,
  OAuth and the agent coordination tools. Shared seeding helpers live in
  `src/test/helpers.ts`. Rate-limit counters start fresh for every test
  (`src/test/rate-limit-reset.ts`).
- **`node`: `src/**/*.node.test.ts`.** These are source checks. They read the repo's own
  files off disk, which workerd can't do:
  - `architecture/access-guard`: every project-scoped service operation reaches the access
    guard in `services/access.ts`.
  - `architecture/ctx-retargeting`: no handler or service rebuilds a `ServiceCtx` for a
    different workspace.
  - `architecture/fk-cleanup`: every `ON DELETE CASCADE` or `SET NULL` foreign key has
    explicit cleanup in the app, because D1 doesn't guarantee FK actions.
  - `architecture/in-array-chunking`: `inArray` calls stay under D1's 100-bound-parameter
    cap.
  - `mcp-parity`: the four tool surfaces agree: service functions, REST routes, the runtime
    MCP registry and the documented tool catalog.
  - `release-config`: the release Wrangler config's `run_worker_first` covers every prefix
    the Worker must own. Without that, a route can pass every test and still 404 in
    production because a static asset was served first.
  - `bounded-map`: the bounded in-memory cache helper.

The `workers` tests back D1 with SQLite, which allows far more bound parameters than D1's
100. That's why the `in-array-chunking` check exists: an un-chunked query passes every
behavioural test and fails only in production.

### Web (`apps/web`)

One vitest project in jsdom (`apps/web/vitest.config.ts`), with `src/test/setup.ts` run
before each file:

- **`src/islands/`:** the Preact islands, rendered with `@testing-library/preact`, with
  `fetch` stubbed per test. This covers the issue list and board, issue detail, wiki,
  sprints, feedback, settings and the shared `ui/` components. Heavy lazy-loaded modules
  (the CodeMirror markdown editor, mermaid) are stubbed in these tests. Only
  `MarkdownEditor.test.tsx` and `LazyMarkdownEditor.test.tsx` load the real editor.
- **`src/utils/` and `src/lib/`:** the API client, pagination, drafts, link cards and
  pasting, markdown, URL and issue-reference helpers, and the pretty-URL fallback mapping.
- **`src/layouts/`:** the inline scripts in `Base.astro`, such as the skip link, the mobile
  viewport handling and PWA registration.
- **`src/i18n/`:** catalog key/placeholder parity, message formatting, locale fallback and
  switching, locale-aware dates/numbers/casing, and the `check:i18n` source scanner itself.
- **`src/styles/`:** design tokens: colour contrast, spacing, tap-target sizes, and no
  hard-coded brand literals.
- **`src/test/`:** build tooling: the bundle-budget ratchet, the eager-chunk graph check,
  the font subset, and the `astro dev` proxy config.

### DB (`packages/db`)

Runs in plain Node with `--experimental-sqlite`. It applies every migration in order and
checks schema constraints, including backfills that must survive real data.

## Running less than CI

```bash
# One API test file
pnpm --filter @projektor/api exec vitest run src/test/comments.test.ts

# One test by name
pnpm --filter @projektor/api exec vitest run src/test/comments.test.ts -t "rejects"

# Only the API source checks (fast; no Worker runtime)
pnpm --filter @projektor/api exec vitest run --project node

# One web test file
pnpm --filter @projektor/web exec vitest run src/islands/ProjectNav.test.tsx
```

## E2E testing (`apps/web/e2e`, Playwright)

Targets `E2E_BASE_URL`: a dev deployment, or a local stack that serves the release build
with `wrangler dev` (`apps/web/e2e/serve.sh`). The **Browser tests** job runs it against
that local stack on every pull request, one job per project. A failed job keeps its report,
traces and server log as an artifact. The
per-spec table, the local-stack commands, the settings a run needs, setup and
environment variables are in
[`apps/web/e2e/README.md`](https://github.com/TAJD/projektor/blob/main/apps/web/e2e/README.md).

```bash
pnpm --filter @projektor/web test:e2e
```

Three projects. Pick the narrowest one that answers your question:

- `desktop`: default viewport, Chromium.
- `mobile`: a 375×812 viewport with Chromium's mobile emulation. Fast, and good for layout
  and CSS regressions.
- `mobile-webkit`: the real WebKit engine (`devices["iPhone 13"]`). Use it for iOS Safari
  engine behaviour that Chromium can't reproduce, such as visual-viewport and on-screen
  keyboard resize events, or `position: fixed` under scroll. It caught the PROJ-397 and
  PROJ-566 mobile-modal bugs. It still doesn't replace a real device: there's no Safari
  chrome and no PWA install coverage. On Windows the project is left out, because
  Playwright's Windows WebKit build crashes on View Transitions where Linux WebKit doesn't
  (PROJ-1138). Run it in Docker with `e2e/webkit-linux.sh`.

```bash
pnpm --filter @projektor/web exec playwright test --project=mobile-webkit   # Linux, macOS
bash apps/web/e2e/webkit-linux.sh                                          # Windows (Docker)
```

## Git hooks (lefthook)

`pnpm install` runs `prepare`, which calls `lefthook install` and wires one hook from
`lefthook.yml`:

- **pre-commit**: `pnpm turbo type-check` (fast; turbo's cache makes it near-instant on
  unchanged packages) and `pnpm biome check --changed --no-errors-on-unmatched` (lint,
  changed files only).

There is deliberately no `pre-push` hook: CI is the gate (`main` is PR-protected), and the
old hook could report a successful push after its test step failed. Don't re-add one
without solving that. A checkout made before it was removed may still have a stale
`.git/hooks/pre-push` that prints the lefthook banner and runs nothing; delete the file.

CI runs the full set in [What runs where](#what-runs-where); the hook is only a fast subset.

**Bypass for WIP commits:** pass `--no-verify` (or `-n`) to git:

```bash
git commit --no-verify -m "wip: …"
```

Agent workers can also use `--no-verify` for intermediate commits, but must run the full CI
set before opening a PR.
