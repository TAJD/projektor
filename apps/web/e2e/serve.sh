#!/usr/bin/env bash
# Serve the release build (production web build + bundled Worker) in Miniflare with a
# throwaway local database, as the E2E suite's target.
#
#   apps/web/e2e/serve.sh <empty-or-previous-state-dir> [port]
#
# Runs in the foreground until interrupted. Reusing a state dir keeps its database.
set -euo pipefail

mkdir -p "${1:?usage: serve.sh <state-dir> [port]}"
STATE="$(cd "$1" && pwd)"
PORT="${2:-8791}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

# The settings pages need a workspace slug, and take it from the hostname unless one is
# built in. 127.0.0.1 has none; the fixtures swap in the run's own workspace.
# BLOCK_EDITOR_TEST_PAGE adds the page the editor's browser tests open; build-release.sh
# allows it only for a version ending in -e2e.
PUBLIC_WORKSPACE_SLUG=projektor BLOCK_EDITOR_TEST_PAGE=1 bash "$ROOT/scripts/build-release.sh" v0.0.0-e2e

rm -rf "$STATE/vendor"
cp -r "$ROOT/dist/release-stage" "$STATE/vendor"
cp "$STATE/vendor/wrangler.example.toml" "$STATE/wrangler.toml"
# A leftover web build runs `astro check` (the pre-commit hook) out of memory.
rm -rf "$ROOT/apps/web/dist"

CI=1 pnpm --dir "$ROOT/apps/api" exec wrangler d1 migrations apply projektor --local \
	--config "$STATE/wrangler.toml" --persist-to "$STATE/data"
exec node "$ROOT/apps/web/e2e/serve.mjs" "$STATE" "$PORT"
