#!/usr/bin/env bash
# 画面を作り、D1 の migration を当て、ideaboost-scrum を出す。リポジトリの直下で: bash deploy/laminar/deploy.sh
# wrangler は apps/api の依存を使う（上流と同じ版）。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
CONFIG="$PWD/deploy/laminar/wrangler.jsonc"
PUBLIC_WORKSPACE_SLUG=projektor pnpm --filter @projektor/web build
node deploy/laminar/brand.mjs
pnpm --filter @projektor/api exec wrangler d1 migrations apply ideaboost-scrum --remote --config "$CONFIG"
pnpm --filter @projektor/api exec wrangler deploy --config "$CONFIG"
