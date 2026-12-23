---
title: "Versioning and releasing"
description: "How Projektor is versioned, how a release is cut, and what the release artifact contains."
sidebar:
  order: 4
---
> Reference detail moved out of [`AGENTS.md`](https://github.com/TAJD/projektor/blob/main/AGENTS.md), which keeps only the rules every change must follow.

## Versioning

**`apps/web/package.json` is the single version source** for the whole monorepo -
bumped by `release-prepare.yml`, tagged by `release-tag.yml`, and read by
`release.yml`/`scripts/build-release.sh` to produce the release artifact (embedded
as `VERSION` in the tarball and injected into the MCP `serverInfo.version` via
esbuild `--define`). Every other `apps/*`/`packages/*` package's `package.json`
`version` field is a fixed `0.0.0-workspace` placeholder — those packages are
workspace-internal and not independently released, so their version field is unused
and intentionally never bumped. `plugins/*` packages carry their own unused
placeholder versions (e.g. `0.0.0`, `0.0.1`), not `0.0.0-workspace`.

**Releasing:** run the `release-prepare.yml` workflow (patch/minor/major); it opens a
`release`-labelled version-bump PR, renaming `## Unreleased` in
[MCP changes by release](https://tajd.github.io/projektor/agents/mcp-changes/) to the new version. Merging it fires `release-tag.yml`, which tags `vX.Y.Z`
and triggers `release.yml` to build the artifact that the config-only deploy repo
(`projektor-deploy-example`) ships. Don't tag by hand. See the
[deploy guide](https://tajd.github.io/projektor/guides/deploying/).

## Dependabot security PRs

`dependabot-merge.yml` runs daily and handles open Dependabot security PRs into `main`. It
squash-merges one only if every commit is a verified Dependabot commit, every check the
`main` ruleset requires succeeded, it has no conflicts, it changes only `package.json`
files and `pnpm-lock.yaml`, and no package moves to a new major version. The major version rule covers only the packages Dependabot names, not new
majors of transitive packages in the lockfile; those are left to CI.

A PR is **stuck** if a required check failed, a package changes major version, it touches
other files, its update metadata can't be read, or it has been unmergeable for more than 3
days since it was opened (never while a check is still running). Each stuck PR gets one high
priority bug in the `PROJ` project, then the `stuck-ticketed` label, which must already exist
in the repository. Remove the label to have it filed again.

Filing needs the secrets `PROJEKTOR_URL`, `PROJEKTOR_WORKSPACE` and `PROJEKTOR_TOKEN`;
without them a run with a stuck PR fails.

## Security patch releases

After the merge job, the same workflow releases a patch if `pnpm audit --prod` reports a high
or critical advisory for the last `vX.Y.Z` tag's lockfile that it no longer reports for
`main`'s. The docs site is left out of both, because a release doesn't pack it. It opens the
release PR, waits up to 45 minutes for the required checks and squash-merges it. The release
then waits for the `production-release` approval, unless [the switch below](#releasing-without-approval)
is on and it passes every rule. Everything unreleased on `main`
ships with it.

If the release PR's checks fail or don't finish in time, or GitHub refuses the merge, the run
fails and files one ticket, as for a stuck Dependabot PR. Nothing more is released while that
PR is open: merge or close it by hand.

The run also fails if the audit can't be read, if a release PR is open without the
`stuck-ticketed` label (including one you started by hand and haven't merged), or if `main`'s
version is ahead of the last tag with no release PR open.

To preview a run, start the workflow by hand with `dry_run` left on. To pause it, disable
the workflow in the Actions tab.

## Releasing without approval

`release.yml` judges every release after its CI gate and writes each rule, passed or failed,
to the run summary. It skips the approval only if the repository variable
`AUTO_SECURITY_RELEASE` is `true` and all of these hold, compared with the highest `vX.Y.Z`
tag below the new one:

1. A pushed tag on a commit of `main`, one patch above the last, with no deployment to
   `security-release` in the past 24 hours. The last release must have a published GitHub
   Release, and its tag must still point at the commit recorded by its release deployment.
2. The only changes are `package.json` files (versions of dependencies and of the package,
   `pnpm.overrides` and `engines`), `pnpm-lock.yaml`, docs, tests and `docs.yml`. Every
   other workflow needs approval.
3. It fixes a high or critical advisory and brings in no new one, audited as above.
4. Every new package version in the lockfile is from the npm registry, was published at least
   3 days ago, is higher than the versions it replaces on the same major version (for 0.x, the
   same minor version), and adds no install script. A package the last release didn't have
   fails this rule. So does a lockfile whose entries don't agree with each other, with
   `package.json` or with what each new or rewired package was published with.

Anything that fails or can't be read means the release waits for `production-release`, as it
does if the deciding job itself fails. A failed CI gate stops the release either way.

Expect approval often: a fix that adds a package (a new platform binary, say) or moves a 0.x
dependency to a new minor version fails rule 4.

The job runs the decision scripts of the **last** release, with the new tag's files as data,
so a change to the rules first applies to the release after the one that ships it. They run only
from a commit with a successful release deployment. If there is none, or it has no such
scripts, approval is needed. `release.yml` itself is read from the new
tag; rule 2 catches a change to it only as far as the changed file still runs those scripts.

**To turn it on**, limit who can create, move and delete `v*` tags with a tag ruleset,
create the environment `security-release`, limited to `v*` tags and with no reviewer, then
set the variable. These rules guard against mistakes and bad dependencies, not against someone
who can push a `v*` tag. **To turn it off**, delete the variable or set it to anything other
than `true`. That affects releases that have not yet reached the release job.

## What ships

projektor publishes a self-contained **release artifact** on each `v*` tag; a config-only deploy repo (e.g. `projektor-deploy-example`) downloads it and ships it with `wrangler` — no submodule, no source checkout downstream. The Worker (`apps/api`) and the built frontend (`apps/web/dist`) ship together: the deploy repo's `wrangler.toml` (from `scripts/release-assets/wrangler.example.toml`) declares an `[assets]` binding with `run_worker_first = ["/api/*", "/mcp/*", "/wiki", "/.well-known/*"]`, so those paths always hit the Hono Worker while every other path serves the static Astro output (per-route HTML, asset-first). The release build compiles `apps/web` and bundles the Worker into a single `worker.js`.

The root `pnpm deploy` script is not the release path: it runs `wrangler deploy` in
`apps/api` with the placeholder resource ids from `apps/api/wrangler.toml`, applies no
migrations and ships no frontend. Deploy through the release artifact instead.
