#!/usr/bin/env bash
set -euo pipefail
export MSYS_NO_PATHCONV=1

: "${E2E_BASE_URL:?Set E2E_BASE_URL first (see e2e/README.md)}"
web="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$web" && git rev-parse --show-toplevel)"
version="$(cd "$web" && node -p "require('@playwright/test/package.json').version")"
base_url="$(printf '%s' "$E2E_BASE_URL" | sed -E 's@//(localhost|127\.0\.0\.1)([:/]|$)@//host.docker.internal\2@')"

mkdir -p "$web/test-results"
docker run --rm --ipc=host \
	-v "$repo:/repo:ro" \
	-v "$repo/apps/web/test-results:/tmp/web/test-results" \
	-e E2E_BASE_URL="$base_url" \
	-e PUBLIC_WORKSPACE_SLUG -e CF_ACCESS_CLIENT_ID -e CF_ACCESS_CLIENT_SECRET \
	-e PROJEKTOR_API_TOKEN -e E2E_MEMBER_EMAIL -e E2E_MEMBER_TOKEN \
	"mcr.microsoft.com/playwright:v$version-noble" \
	bash -c '
		set -e
		cp -r /repo/apps/web/e2e /repo/apps/web/playwright.config.ts /tmp/web/
		rm -f /tmp/web/e2e/.e2e-ctx.json
		cd /tmp/web
		npm init -y >/dev/null
		npm install --silent --no-audit --no-fund "@playwright/test@$0"
		npx playwright test --project=mobile-webkit --reporter=line "$@"
	' "$version" "$@"
