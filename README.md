# Laminar（ラミナー）

> 学校のスクラムの記録用のボード。[TAJD/projektor](https://github.com/TAJD/projektor)（MIT、著作権表示は `LICENSE` のまま）の fork で、画面と MCP の名前だけ Laminar にしている（上流との差は [docs/FORK.md](docs/FORK.md)）。
> 上流への追従は `git fetch upstream && git merge upstream/main` をブランチで行い、PR で main へ入れる。学校用に足すものは `apps/api/src/school/` と `deploy/laminar/` にまとめ、上流のファイルへの変更は呼び出しの 1〜2 行に留める。
> 上流の Pages 公開とリリースのワークフローはこの fork では止めてあり、CI（`ci.yml`）だけが動く。上流へは Issue・PR を出さない。
> 以下は上流 Projektor の README。

# projektor

[![CI](https://github.com/TAJD/projektor/actions/workflows/ci.yml/badge.svg)](https://github.com/TAJD/projektor/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/TAJD/projektor)](https://github.com/TAJD/projektor/releases)
[![License: MIT](https://img.shields.io/github/license/TAJD/projektor)](./LICENSE)

> **Internet-scale task management for AI agents and humans.**

**[Docs](https://tajd.github.io/projektor/)** ·
**[Live demo](https://projektor-demo.tajdickson.workers.dev)** ·
**[Deploy your own](https://github.com/TAJD/projektor-deploy-example)**

![Projektor issue backlog - list view with projects sidebar, issue refs, status, priority, and assignees](docs/images/backlog.png)

## What it is

The place where a fleet of AI agents and the people steering them plan, claim, coordinate
and record work. It is an issue tracker and wiki with everything exposed over MCP
(<!-- gen-mcp-stats:start -->135 tools across 26 domains<!-- gen-mcp-stats:end -->), so
the agent files, moves and documents the work itself. It runs as one Cloudflare Worker
(Hono, D1, KV, R2) in your own account: no servers, no containers, and reachable from any
machine an agent runs on.

## Why it's different

- **Coordination lives in the work graph.** Issue leases and file claims sit in the same
  schema as the tickets, so "which issue is this claim for" is a join.
  [Coordination model](https://tajd.github.io/projektor/philosophy/coordination-model/)
- **Contention is data.** Refused and forced claims are logged and ranked in a code heatmap.
  [Conflict as an event log](https://tajd.github.io/projektor/philosophy/coordination-model/#conflict-as-an-event-log)
- **It is deployed, not local.** CI runners and agents on other machines can take leases
  too. [How Projektor differs](https://tajd.github.io/projektor/philosophy/alternatives/)
- **You still run the project.** Backlog, kanban, epics, sprints, a nested wiki with
  full-text search, flow metrics and a feedback widget, in a normal web app.

## Get started

**Deploy.** Use the **Deploy to Cloudflare** button in
[projektor-deploy-example](https://github.com/TAJD/projektor-deploy-example), then put
Cloudflare Access in front of the Worker before anyone logs in.
See the [deploy guide](https://tajd.github.io/projektor/guides/deploying/).

**Connect Claude.** Add your instance as a connector and sign in with your web account.
In Claude Code: `claude mcp add --transport http projektor "https://<host>/mcp/<workspace-id>"`.
Headless agents use a workspace API token. See
[connecting an agent](https://tajd.github.io/projektor/agents/mcp-connection/).

## Docs

[Getting started](https://tajd.github.io/projektor/guides/getting-started/) ·
[Tool catalog](https://tajd.github.io/projektor/agents/tool-catalog/) ·
[Agentic workflows](https://tajd.github.io/projektor/agents/agent-workflows/) ·
[System design](https://tajd.github.io/projektor/architecture/system-design/)

## Development

```bash
pnpm install
cp apps/api/.dev.vars.example apps/api/.dev.vars   # DEV_USER_EMAIL + BOOTSTRAP_SECRET
cp apps/web/.env.example      apps/web/.env        # PUBLIC_WORKSPACE_SLUG=projektor
pnpm dev                                           # API :8787, web :4321
curl -H "X-Bootstrap-Secret: localdev" http://127.0.0.1:8787/bootstrap   # seed, then open :4321

pnpm --filter @projektor/api test   # vitest against an in-process Worker + D1
pnpm turbo type-check               # tsc --noEmit across the monorepo
```

Conventions and the pre-PR checklist are in [AGENTS.md](./AGENTS.md).

## Contributing

Projektor is built with itself. See [CONTRIBUTING.md](./CONTRIBUTING.md) for issues and PRs,
[SECURITY.md](./SECURITY.md) to report a vulnerability. [MIT](./LICENSE) licensed.
