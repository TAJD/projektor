---
title: "REST endpoints"
description: "The small, stable slice of the REST API that guides depend on, alongside the primary MCP surface."
sidebar:
  order: 6
---
Projektor's REST API (`/api/*`) is the SPA's private, versionless contract — it can
change shape without notice, and agents should use [MCP](/projektor/agents/mcp-connection/)
instead wherever a tool exists. A handful of endpoints are the deliberate exception,
documented here as a stable subset you can depend on. Two kinds qualify:

- **No MCP equivalent** — things the browser can do that don't fit the JSON-RPC/tool-call
  shape at all (binary uploads, redirects, public unauthenticated links).
- **Fetchable without an MCP session** — the shipped specs and playbooks, which have MCP
  tools too, but which CI jobs and setup scripts need to pull over plain HTTP before any
  agent is connected.

All `/api/*` endpoints below require the same bearer-token auth as MCP
(`Authorization: Bearer pk_...` plus `X-Workspace-Slug`) unless marked **public**. The
`/auth/*` endpoints are the exception — they authenticate the *user*, not a workspace,
so they take a Cloudflare Access session (or no auth at all) instead.

## List shapes differ from MCP

REST list endpoints keep their existing shapes (`{items, nextCursor, total}` for issues,
`{changes, nextSince}` for wiki changes, bare arrays for most others) and always return the
full row. MCP lists return `{items, next}` with shaped items and a ~20,000-character cap;
see [Response conventions](/projektor/agents/response-conventions/).

## File attachments

Binary upload/download doesn't fit JSON-RPC, so those two are REST-only. Listing, link
attachments and delete are also MCP tools (`list_attachments`, `get_attachment`,
`create_link_attachment`, `delete_attachment`).

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/api/files` | List attachments for an issue or wiki page (`?entityType=issue\|wiki_page&entityId=`) |
| `POST` | `/api/files` | Upload a file (multipart) |
| `POST` | `/api/files/links` | Attach an external link instead of a binary |
| `GET` | `/api/files/:id` | Download an attachment |
| `DELETE` | `/api/files/:id` | Delete an attachment |

## Auth and tokens

Logging in and minting long-lived tokens are browser flows, not agent tool calls.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/auth/login` | Login redirect (browser only) |
| `POST` | `/auth/tokens` | Mint a personal access token for the current user (signed-in browser session only — API tokens and OAuth grants get 403) |
| `GET` | `/auth/tokens` | List your personal tokens for all workspaces (signed-in browser session only) |
| `DELETE` | `/auth/tokens/:id` | Revoke one of your personal tokens (signed-in browser session only) |
| `GET` | `/auth/admin/tokens` | List everyone's personal tokens with their owners, a page at a time: `?limit=` (1–100, default 50) and `?cursor=` (deployment admins, signed-in browser session only) |
| `DELETE` | `/auth/admin/tokens/:id` | Revoke anyone's personal token (deployment admins, signed-in browser session only) |
| `GET` | `/auth/admin/deployment` | Deployment administrators and every workspace with its owners (deployment admins, signed-in browser session only, as are the four below) |
| `GET` | `/auth/admin/deployment/activity` | Who added or removed an administrator or took ownership, newest first: `?before=` takes `nextCursor` |
| `POST` | `/auth/admin/administrators` | Add a deployment administrator: `{ "email" }` |
| `DELETE` | `/auth/admin/administrators/:email` | Remove one. `409` for the last, or for yourself before another has signed in |
| `POST` | `/auth/admin/workspaces/:id/ownership` | Make yourself an owner of a workspace |

## Workspace-scoped API tokens

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/api/workspaces/:slug/tokens` | Create a token scoped to a workspace (admin/owner, signed-in browser session only — API tokens and OAuth grants get 403) |
| `GET` | `/api/workspaces/:slug/tokens` | List a workspace's tokens (admin/owner; any credential — no secrets returned) |
| `DELETE` | `/api/workspaces/:slug/tokens/:tokenId` | Revoke a workspace token (admin/owner, signed-in browser session only) |
| `GET` | `/api/workspaces/:slug/credential-limits` | The token lifetime limit and sign-in lapse period (admin/owner) |
| `PATCH` | `/api/workspaces/:slug/credential-limits` | Change either (owner only, signed-in browser session only) |
| `GET` | `/api/workspaces/:slug/mcp-info` | Ready-to-use MCP connection details for a workspace |

## Public issue sharing

A share link lets someone without a Projektor account view a single issue — the
whole point is that it works without auth, so it can't be an MCP tool.

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/api/issues/:id/share` | Create a public share link for an issue |
| `DELETE` | `/api/issues/:id/share` | Revoke the share link |
| `GET` | `/api/share/:token` | **Public.** View the shared issue, no auth |

A link expires after 3 days. It also returns 404 as soon as any of these is no longer
true, checked each time it's opened:

- the issue still exists and its project isn't archived;
- the person who created the link can still see the issue's project (they're still a
  workspace member, and a workspace owner/admin or hold a group or direct grant on it).

Access is checked when the link is read, not by deleting links when access changes. So
revoking a grant hides the link right away, and restoring the grant brings it back.

## Public feedback submission

Feedback comes from end users of *your* product, not from an agent with a
workspace token — it has to be public.

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/api/feedback/submit` | **Public.** Submit feedback via a feedback-source key. See [Feedback widget integration](/projektor/guides/feedback-widget-integration/). |

## Workflow spec and playbooks

The [workflow spec](/projektor/agents/workflow-spec/) and the
[playbooks](/projektor/agents/playbooks/) are served from the same constants the MCP
tools read, so a fetch here and a `get_playbook` call can never drift. These have MCP
equivalents (`get_workflow`, `list_playbooks`, `get_playbook`) and an agent should
prefer those; the REST form is for everything that isn't an MCP client.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/api/workflow` | The workflow spec: definition of ready, state machine, review gates |
| `GET` | `/api/playbooks` | List the shipped playbooks |
| `GET` | `/api/playbooks/:name` | One playbook's full markdown |

These return the templates as shipped. To fill one with live epic data, use
`compose_playbook` (REST: `POST /api/playbooks/:name/compose`).

## The inverse case

The agent-facing tools have REST routes too: `get_prioritized_issues` is
`GET /api/issues/prioritized` and `compose_playbook` is `POST /api/playbooks/:name/compose`.

Everything — issues, sprints, wiki, comments, links, members, projects — is
available over MCP and should be called there. See the
[MCP tool catalog](/projektor/agents/tool-catalog/) for the full list.
