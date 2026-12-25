---
title: "Connect Claude and other MCP clients to Projektor"
description: "Connect the Claude app, Claude Code or any MCP client to your Projektor instance: OAuth sign-in first, API tokens for headless agents."
sidebar:
  label: "Connect Claude"
  order: 1
---
This is the one page for connecting an agent to Projektor. Every other page links here.

**You need one thing:** your workspace's **server URL**. In Projektor, open **Connect Agent**
in the sidebar and copy it. It looks like this, with the workspace UUID (not the slug) at
the end:

```text
https://<your-host>/mcp/<workspace-id>
```

## Which credential when

- **Sign-in (OAuth)**: for the Claude app, claude.ai, and Claude Code on your own machine.
  Any member creates one by approving a consent screen. Each person gets their own grant,
  capped by their workspace role.
- **Workspace API token** (`pk_…`): for headless agents, CI and scripts, where no one is
  there to sign in. A workspace admin or owner creates it from a signed-in browser session.
- **Cloudflare Access service token**: sent *alongside* an API token when the instance is
  behind Cloudflare Access. It gets the request through Access; it is not a Projektor
  credential. Whoever administers your Cloudflare Zero Trust account creates it.

Personal access tokens (`POST /auth/tokens`) also exist, but they are a human-only action
(see [Tokens](#tokens)). Agents cannot mint any kind of token.

## 1. Claude app or claude.ai (sign-in)

1. In Claude, open the **Connectors** settings and click **Add custom connector**. On a
   Team or Enterprise plan, an owner adds it once for the organization, and members then
   click **Connect** on it.
2. Paste the server URL. Leave the advanced settings empty, then click **Add**.
3. Claude opens Projektor's sign-in. Approve the consent screen, which names the
   workspace, your identity and the permissions being granted.
4. In a chat, enable the connector from the **+** menu → **Connectors**.

The Claude-side steps follow Anthropic's
[custom connectors guide](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)
(custom connectors need a Pro, Max, Team or Enterprise plan). The connector works in
Claude Desktop too.

Your grant is scoped to one workspace and can never exceed your role there. If you leave
the workspace, it stops working on the next request. It lasts 30 days, and reconnecting
issues a fresh one. To review or withdraw it, see the **Connected applications** list on
the **Connect Agent** page. The list shows only your own grants; no one else can see or
revoke them.

| Scope | What it allows |
| --- | --- |
| `projektor:read` | Read issues, wiki pages, projects and comments |
| `projektor:write` | Create and change issues, wiki pages, projects and comments |

A connector that requests no scopes is granted both. Your own access is still the ceiling: a
workspace `viewer` who grants `projektor:write` can write only in projects where they have a
`member` or higher grant.

## 2. Claude Code

**Sign in (recommended on your own machine):**

```bash
claude mcp add --transport http projektor "https://<your-host>/mcp/<workspace-id>"
```

Then start `claude`, run `/mcp`, pick `projektor` and follow the sign-in in your browser.
Until you do, `claude mcp list` shows `projektor … ! Needs authentication`.

**With a workspace API token (headless):**

```bash
claude mcp add --transport http projektor "https://<your-host>/mcp/<workspace-id>" \
  --header "Authorization: Bearer pk_<token>"
```

Put the server name and URL **before** `--header`. `--header` takes several values, so on
current Claude Code a command that puts the headers first fails with
`error: missing required argument 'name'`. If you write the headers first, end them with
`--` (`claude mcp add --transport http --header "…" -- projektor "<url>"`), which is the
form the token dialog and `/bootstrap` print.

`X-Workspace-Slug` is optional on the MCP endpoint, because the UUID in the URL already
names the workspace.

**Load only the tools you need.** The full tool list is over 100KB of definitions. An agent
that only works issues doesn't need the wiki or admin tools in its context, so add
`?domains=` to the URL with the domain slugs it uses:

```bash
claude mcp add --transport http projektor \
  "https://<your-host>/mcp/<workspace-id>?domains=agents,issues,comments,issue-links,workflow" \
  --header "Authorization: Bearer pk_<token>"
```

`?domains=` filters `tools/list` only; an unknown slug is rejected with the valid list.
Each domain's slug is in brackets after its heading in the
[MCP tool catalog](/projektor/agents/tool-catalog/). Use `get_tool_usage` to see which
tools your agents actually call and how many bytes they read.

The server is added for the current project only. Add `--scope user` to use it in every
project, or `--scope project` to write a shared [`.mcp.json`](#project-mcpjson-claude-code-shared-with-your-team).

## 3. Copy-paste configs

For Claude Code on the command line, see [§2](#2-claude-code). Every config below uses
the same server URL from **Connect Agent**: replace `<your-host>` and `<workspace-id>`.
Keep tokens out of files you commit; the token configs read them from the environment.

### Project `.mcp.json` (Claude Code, shared with your team)

Commit this at the repository root. Sign-in, with nothing secret in the file:

```json
{
  "mcpServers": {
    "projektor": {
      "type": "http",
      "url": "https://<your-host>/mcp/<workspace-id>"
    }
  }
}
```

With a token, read from each person's environment:

```json
{
  "mcpServers": {
    "projektor": {
      "type": "http",
      "url": "https://<your-host>/mcp/<workspace-id>",
      "headers": {
        "Authorization": "Bearer ${PROJEKTOR_TOKEN}"
      }
    }
  }
}
```

Claude Code asks once per project before it trusts servers from `.mcp.json`.

### Claude Desktop

Use the connector from [§1](#1-claude-app-or-claudeai-sign-in): it is the same feature
in the desktop app, and it needs no config file. If you must use a token instead (for
example on a plan without custom connectors), `claude_desktop_config.json` only starts
local programs, so bridge to the remote server with
[`mcp-remote`](https://github.com/geelen/mcp-remote):

```json
{
  "mcpServers": {
    "projektor": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://<your-host>/mcp/<workspace-id>",
        "--header",
        "Authorization:${AUTH_HEADER}"
      ],
      "env": { "AUTH_HEADER": "Bearer pk_<token>" }
    }
  }
}
```

The file lives at `~/Library/Application Support/Claude/claude_desktop_config.json` on
macOS and `%APPDATA%\Claude\claude_desktop_config.json` on Windows. There is no space
after `Authorization:`, because Claude Desktop on Windows mangles spaces in `args`; the
space goes in the `env` value instead (mcp-remote's documented workaround). This file
holds the token in plain text.

### Cursor

`.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project:

```json
{
  "mcpServers": {
    "projektor": {
      "url": "https://<your-host>/mcp/<workspace-id>",
      "headers": {
        "Authorization": "Bearer ${env:PROJEKTOR_TOKEN}"
      }
    }
  }
}
```

Cursor's sign-in with Projektor is untested: Projektor registers clients through
Client ID Metadata Documents, not dynamic client registration, so use a token here.

### Any other MCP client

Projektor speaks MCP over Streamable HTTP (JSON-RPC 2.0 over `POST`). Server-to-client
notifications use a `text/event-stream` response only for a `subscriptions/listen`
request; ordinary calls return JSON. Any client that supports remote HTTP servers works:
give it the server URL, and either let it run the OAuth sign-in or send
`Authorization: Bearer pk_<token>`.

**How these were checked:** the Claude Code commands, both `.mcp.json` files and the
`mcp-remote` bridge were run against a local instance (`claude mcp list` → `Connected`, or
`Needs authentication` before sign-in; `mcp-remote` returned the tool list). The
Claude Desktop and Cursor file formats follow those clients' own docs
([Claude Code MCP](https://code.claude.com/docs/en/mcp), [mcp-remote](https://github.com/geelen/mcp-remote),
[Cursor MCP](https://cursor.com/docs/context/mcp)) and were not loaded in the apps themselves.

## 4. Behind Cloudflare Access (headless agents)

A browser session gets through Access by logging in. A headless agent can't, so it sends
a Cloudflare Access [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
alongside its API token:

```bash
claude mcp add --transport http projektor "https://<your-host>/mcp/<workspace-id>" \
  --header "Authorization: Bearer pk_<token>" \
  --header "CF-Access-Client-Id: <client-id>" \
  --header "CF-Access-Client-Secret: <client-secret>"
```

Cloudflare Access forwards a service-token JWT to the Worker, and that JWT has no email.
Projektor ignores it when an `Authorization: Bearer` token is present, and the API token
decides. The same JWT with no bearer token is rejected with
`401 {"error":"Invalid Access token"}`: the service token only gets the request through
Access, and a Projektor credential is still required.

:::note[Not yet checked against a live Access instance]
This behaviour is covered by tests that send a signed, email-less Access JWT alongside a
`pk_` token. It has not been re-tested against a real Cloudflare Access deployment.
:::

The sign-in flow needs no service token, but the operator must exempt two OAuth paths
from Access first. See [For operators](#for-operators).

## Verify it worked

1. `claude mcp list` should print `projektor: https://<your-host>/mcp/<workspace-id> (HTTP) - √ Connected`.
2. Without any agent, this request should return `200` with `"serverInfo":{"name":"projektor",…}`:

   ```bash
   curl -s -X POST "https://<your-host>/mcp/<workspace-id>" \
     -H "Authorization: Bearer pk_<token>" \
     -H "Content-Type: application/json" \
     -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
   ```

3. In Claude, ask: "List the projects in this workspace."

## If it doesn't work

**`404 {"error":"Workspace not found"}`** (Claude Code: `MCP endpoint not found`). The URL
holds the workspace slug, or a UUID that doesn't exist. Copy the server URL from
**Connect Agent**; the path takes the UUID.

**`401 {"error":"Unauthorized"}`** (Claude Code: `Server rejected the configured
Authorization header (HTTP 401)`). The token is wrong, revoked or expired, or the `Bearer `
prefix is missing. Get a new token from an admin, and send it as
`Authorization: Bearer pk_…`.

**`403 {"error":"Forbidden"}`**. The token belongs to a different workspace: a workspace
token works only in the workspace it was created in. You also get a 403 if you are not a
member of this workspace. Use the server URL of the token's own workspace, or create a
token in this one.

**The connector never shows a sign-in, or discovery returns `302`.** Cloudflare Access is
answering the OAuth discovery request with a login redirect. The operator adds the
[Access carve-outs](#for-operators).

### Replies arrive but the agent waits

Three failures look the same to a user. Check the client's last decision and evidence
first: the server cannot see the client's pending question, own-sent ids or processed ids.

1. **The subscription was never established.** The listen POST returns a JSON error before
   SSE (for example `401`, `403`, `400`, `429`, or a retryable `503`), or the SSE
   acknowledgement is empty and followed by a completion. Check the HTTP status, the
   JSON-RPC error's `data.reason`/`data.retryable`, and the acknowledged URI count.
   `server/discover` omits `subscribe` when the hub (or the MCP-only switch) is unavailable.
   Do not loop on `401`/`403`/invalid params; back off with jitter and poll on retryable
   `503`/`429`. Honor `Retry-After` when the request rate limiter supplies it; a JSON-RPC
   `-32000` with `error.data.limit` is the 50-stream hub quota, so close unused streams
   before retrying.
2. **The notification was lost or the stream ended.** Check the accepted URI count, last
   stream error/close, the client's reconnect count and `lastSuccessfulReadAt`; a completion
   carries no close cause, so record the client-side reason for reconnecting. A fresh
   `resources/read` shows whether the reply exists. Notifications are hints: read
   immediately after every acknowledgement, completion and reconnect, and reconcile at
   least every 60 seconds while subscribed by scheduling the host loop from `nextCheckAt`
   (the reference client has no built-in timer). A completion is a clean end, not proof of
   delivery.
3. **The client filtered the reply.** A notification carries only the URI; only the client
   knows its pending question, own-sent ids, processed ids, cursor and scan status. Inspect
   the reference client's decision evidence: new comment ids with `authorKind`/
   `agentSessionId` context, own/processed/duplicate counts, and whether the resource
   window was truncated. Never filter by `authorId == viewer`; same-account human and
   agent comments share that id. To rule out delivery, read the exact issue URI and page
   `list_comments` independently.

Safe diagnostics are counts, status/error codes, durations, close causes and opaque ids (or
short hashes). Never log comment bodies, credentials/tokens or full resource URIs. The
server currently records the listen request's status/duration, hub refresh errors and safe
tool telemetry; accepted URI count, failure `data.reason` and the client's last successful
read are returned to the client, but are not yet server-side structured events. A listen
event with accepted count, failure reason, close cause and notification count is the
natural safe addition.

## Tokens

**Workspace API tokens** (the `pk_` kind, for agents) are made on the **Connect Agent** page
under **API tokens — admins only** → **+ New token**. Pick a name, **Read + Write** or
**Read-only**, and an optional expiry in days. The token is shown once. The REST route
behind that dialog is `POST /api/workspaces/<slug>/tokens`, with a body like
`{"name": "ci-agent", "scopes": ["read", "write"], "expiresInDays": 90}`. It returns
`{"id", "token": "pk_<64 hex chars>", "name", "scopes", "expiresAt"}`. `scopes` takes
`"read"`, `"write"` or `"*"`; `expiresInDays` is 1 to 365, or leave it out for no expiry.

Creating or revoking a token requires a **signed-in browser session** as a workspace admin
or owner. A request made with an API token or an OAuth grant gets `403` ("Workspace
tokens can only be created or revoked from a signed-in browser session…"), so an agent
can never mint a sibling credential (PROJ-917). Listing tokens (`GET`) works with any
admin credential, since it returns no secrets.

**Personal access tokens** (`POST /auth/tokens`) follow the same rule: signed-in browser
sessions only, and they are not offered in the UI (PROJ-903). They have **no** `pk_` prefix: the response is `{"token": "<72 characters: two UUIDs run together>"}`.
Agents should use a workspace token or the sign-in flow instead.

## For operators

The sign-in flow needs four things in the Worker configuration. Without them, the
instance still serves `pk_` tokens but cannot complete a sign-in. Details are in the
[deployment guide](/projektor/guides/deploying/).

- An `OAUTH_KV` namespace binding. The name is fixed.
- The `JWT_SECRET` secret (`wrangler secret put JWT_SECRET`), which signs the consent step.
- `/.well-known/*` in `run_worker_first`, so discovery reaches the Worker instead of the
  site's HTML shell.
- The `global_fetch_strictly_public` and `cache_option_enabled` compatibility flags.

Behind Cloudflare Access, `/.well-known/*` and `/oauth/token` must **bypass** Access, and
`/oauth/authorize` must stay **protected**: see
[Deploying → Cloudflare Access carve-outs for OAuth](/projektor/guides/deploying/#6-cloudflare-access-carve-outs-for-oauth).

### Disabling or rolling back subscriptions

- **MCP subscriptions only:** set `MCP_SUBSCRIPTIONS_ENABLED=false` (also `0`, `no` or
  `off`; unset or any other value keeps them enabled). New listen requests acknowledge
  nothing and complete, `server/discover` drops `capabilities.resources.subscribe`, and
  clients fall back to polling. `resources/read`, MCP tools/prompts and browser live
  updates keep working because the shared `WORKSPACE_HUB` binding is untouched. The switch
  gates new requests during the normal configuration rollout; already-open streams end
  through their normal close or 30-minute lifetime.
- **Shared realtime hub off:** removing or commenting out `WORKSPACE_HUB` also stops browser
  live updates (their route returns `501`). Resource reads and MCP tools keep working,
  listen acknowledges nothing and completes, and discovery omits `subscribe`. Keep the
  `WorkspaceHub` `v1` migration when removing the binding.
- **Previous release:** `resources/*` and `subscriptions/listen` answer unknown-method
  errors; legacy MCP tools/prompts and browser live updates (if the hub binding stays) keep
  working. Clients fall back to `get_issue`, `list_comments` and `list_project_activity`
  (or `resources/read` where the newer release is deployed).

## Local development

`GET /bootstrap` seeds a workspace, a user and a `pk_` token on a local stack (only when
`ENVIRONMENT=development` and `BOOTSTRAP_SECRET` is set; see `AGENTS.md` → *Dev workflow*):

```bash
curl -s http://127.0.0.1:8787/bootstrap -H "X-Bootstrap-Secret: localdev"
```

The response has `workspace.id`, `token`, `mcpUrl` and a ready-to-run `mcpAddCommand`.

The local sign-in flow needs a real browser: the dev auth bypass is deliberately off on
`/mcp/`, so an unauthenticated MCP request gets the `401` challenge that starts OAuth.

## Next

- Every tool, generated from source: [MCP tool catalog](/projektor/agents/tool-catalog/).
- What to ask for, and how agents coordinate: [Agentic workflows](/projektor/agents/agent-workflows/).

---

## Protocol reference

### Endpoint

```
POST /mcp/<workspaceId>
Content-Type: application/json
```

**Transport:** MCP Streamable HTTP (JSON-RPC 2.0).
**`<workspaceId>`** is the workspace UUID (not the slug). The bootstrap response and `GET /api/workspaces` both return it.

### Required headers

| Header | Value |
|--------|-------|
| `Authorization` | `Bearer pk_<64 hex chars>` (workspace token) or the OAuth access token Claude obtained |
| `X-Workspace-Slug` | `<slug>` (optional on the MCP route — see below) |

A workspace token or OAuth grant is confined to its workspace: used on another workspace's URL it gets `403`.

`X-Workspace-Slug` is **optional for `POST /mcp/<workspaceId>`**: when it's absent, the
workspace is resolved from the UUID in the path, so a client can connect with only the
`Authorization` header. Every other endpoint still requires it. The
token-workspace scope check is unchanged either way — it, not the header, is the security
boundary.

### initialize

```json
{ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }
```

```json
{
  "jsonrpc": "2.0", "id": 1,
  "result": {
    "protocolVersion": "2025-11-25",
    "capabilities": { "tools": {}, "prompts": {}, "resources": {} },
    "serverInfo": { "name": "projektor", "version": "<the deployed release's version, e.g. from its git tag>" },
    "instructions": "<one-paragraph pointer to get_workflow>"
  }
}
```

`protocolVersion` is `"2025-11-25"` — the latest protocol revision that still uses this
`initialize` handshake. The endpoint also accepts the 2026-07-28 "modern" era, whose
requests carry their version, client identity and capabilities in `_meta`
(`io.modelcontextprotocol/*`) instead of an `initialize` call. Those requests must also
send the matching `MCP-Protocol-Version` and `Mcp-Method` headers, plus `Mcp-Name` for
the name-addressed methods. `server/discover`, `resources/*` and `subscriptions/listen`
are available that way, and the existing tool and prompt methods answer both eras.

### tools/list

`tools/list` results also carry cache hints per the 2026-07-28 spec (SEP-2549):

```json
{
  "jsonrpc": "2.0", "id": 2,
  "result": {
    "tools": [ /* ... */ ],
    "ttlMs": 60000,
    "cacheScope": "private"
  }
}
```

These hints are advisory only — projektor has no server-side cache backing them. If you
cache `tools/list` client-side, key on the full request URL (path + query string), not
the path alone: the list varies by `?domains=`, so a path-only cache key will serve a
stale or wrongly-filtered catalog.

`cacheScope` follows HTTP `Cache-Control` semantics (`"private"` here, since the list
isn't currently filtered per-caller, but isn't safe for a shared/intermediary cache to
serve across different callers either).

### prompts/list and prompts/get

The playbooks are also exposed as MCP prompts (for example `epic-goal`, argument
`epicRef`). `prompts/get` fills the template with live data the same way the
`compose_playbook` tool does, and needs the same access.

### Resources and subscriptions

Two read-only resources expose one issue without a tool call:

- `projektor://projects/<projectId>/issues/<issueId>` — issue state (status, `statusCategory`, server-computed `closed`, assignees, priority and timestamps)
- `projektor://projects/<projectId>/issues/<issueId>/comments` — the most recent 100 comments, oldest first; the payload sets `truncated: true` when older comments exist (use `list_comments` to page the full thread)

`resources/list` pages through the issues you can see, `resources/templates/list`
advertises both templates, and `resources/read` applies the same project access check as
the issue and comment read tools. An unreadable or unknown URI answers
`Resource not found`, so existence is not leaked. A read payload includes `viewer` (your
user id) and a `cursor` you can save. Resources and subscriptions require the
credential's `read` scope.

To wait without polling, send a 2026-07-28 `subscriptions/listen` request with the URIs in
`notifications.resourceSubscriptions` (headers:
`MCP-Protocol-Version: 2026-07-28` and `Mcp-Method: subscriptions/listen`):

```json
{
  "jsonrpc": "2.0", "id": 9, "method": "subscriptions/listen",
  "params": {
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {}
    },
    "notifications": {
      "resourceSubscriptions": ["projektor://projects/<projectId>/issues/<issueId>/comments"]
    }
  }
}
```

The response is an SSE stream. Its first message is
`notifications/subscriptions/acknowledged`, sent only after the realtime hub has applied
and validated the requested project and event-type filters. The acknowledged list is the
part the server accepted: a request can be partially accepted, and URIs that are omitted
are not delivered. If the hub cannot validate the request (send failure, a reply timeout
of 5 seconds, or a malformed `subscribed` reply), the listen POST returns a JSON-RPC error
before opening SSE; retryable failures carry `data.retryable` and `data.reason`. Without
`WORKSPACE_HUB` (or with `MCP_SUBSCRIPTIONS_ENABLED=false`), the stream acknowledges
nothing and completes so clients keep polling. A listen request accepts at most 50 URIs
(each up to 512 characters). Each credential may hold at most 50 streams per workspace,
and a stream ends after at most 30 minutes. A consumer that leaves notifications pending
without reading is ended after 60 seconds. Anonymous visitors on a `PUBLIC_READ_ONLY`
instance cannot open streams and keep polling. Waiting is read-only: it does not renew
issue leases or agent-session heartbeats.

#### Reconnect, cursor and client state

A notification carries only the URI, never a comment body. There is no server-side replay
or cursor, so the client must bring its own state across reconnects and restarts:

- the pending question and the id of its own question comment;
- the comment ids it sent itself for that pending work;
- the comment ids it has already processed;
- the last processed comment id (`cursor`) and the last successful read time;
- accepted URIs, the last decision with its evidence, and any retry counter.

**Never filter by `authorId == viewer`.** An agent and a human using the same account share
that id. Filter only comment ids the client sent itself and ids it has already processed;
`authorKind`, `authorId` and optional `agentSessionId` are context. A comment is never an
approval: it only triggers a fresh evaluation of whether work should continue.

After the initial acknowledgement and after every reconnect, immediately read the issue
and comments resources before waiting. If a notification arrives while a read is in flight,
mark the state dirty and read again; do not drop it. The comments resource returns the
newest 100 comments, oldest first, and sets `truncated: true` when older comments exist.
Its `cursor` is the id of the last comment in that window (`null` when empty).

If the saved cursor is present in the window, process only newer comments and skip ids you
already processed or sent. If the cursor is missing (for example more than 100 new replies,
the saved comment was deleted, or a truncated window no longer contains it), scan from the
first page:

1. Call `list_comments` with the issue id and no cursor, then follow each returned `next`
   value unchanged. Do not pass the resource cursor to the tool: the resource cursor is a
   comment id, while `list_comments` pages by numeric offset.
2. Compare scanned ids with the persisted processed/sent sets. Use `author_kind` and
   `agentSessionId` only as context.
3. Treat the scan as complete only if the pages are consistent: the same `total` on every
   page, no capped page that lost `next`, no duplicate ids, a fresh first-page check that
   still matches, and a final comments-resource window/cursor contained in the scan. If the
   scan is interrupted or any check fails, leave processed ids, cursor and
   `lastSuccessfulReadAt` at their last good values, return `wait` with the reason, and
   retry with exponential backoff and jitter.

Example of the two pagination keys (the resource cursor is not a `list_comments` cursor):

```text
# C is missing from the resource window, so scan from the first list_comments page.
tools/call list_comments { "issueId": "<issueId>", "limit": 50, "bodyChars": 1 }
=> { "items": [ { "id": "<commentId>", "author_kind": "human", ... } ], "next": "50", "total": 123 }
tools/call list_comments { "issueId": "<issueId>", "limit": 50, "cursor": "50", "bodyChars": 1 }
=> { "items": [ ... ], "next": "100", "total": 123 }
# Continue with "100" until next is absent. `bodyChars` keeps pages under the result cap.
```

Only after a settled complete window read or a stable scan may the client commit new
processed ids, cursor and last-successful-read time. A read invalidated by a notification is
provisional: re-read before acting, do not start work or commit progress from it, and keep
new comment ids accumulated across re-reads. If notifications are still pending at the pass
limit, return `wait/notification_pending` without starting work or advancing progress. A
deletion between pages shifts numeric offsets and positional paging can skip a row; the
`total` and fresh-page checks catch that case and the client retries instead of treating a
partial scan as complete. A delete plus insert that preserves every check is not detectable
with the current tool; a hard snapshot guarantee would need an id-keyed pagination cursor.
This is a retry-until-stable guarantee, not an atomic snapshot.

The pending question is the reply boundary. After posting it, the reference client reads the
comments again and treats only comments after the question's server-order position as
replies; the question itself and everything before it are baseline/own context. If the
question is missing from a truncated window or cannot be ordered reliably, the client returns
`wait/question_boundary_ambiguous` and starts no work.

History scans are a fallback, not the normal read cost. `list_comments` currently loads the
thread before slicing pages, so a five-page scan of a 250-comment thread can read the thread
per page (about 1,500 comment rows) even though `bodyChars` keeps the payload small. The
comments resource's normal tail is bounded to 101 SQL rows; pushing offset/limit into the
comments query is a separate follow-up.

#### Assignment and lease decisions

A subscription watches issue URIs the client already knows. It does not discover newly
assigned issues; that is a separate product decision. On every reconciliation, including
after a notification, reconnect and periodic recheck:

1. Read the issue resource and evaluate the current assignees and its server-computed
   `closed` flag. Do not use status key names or skip this because `updatedAt` is unchanged
   or two assignments share the same second.
2. Read live leases separately with `list_issue_leases({ "issueId": "<issueId>" })`.
3. Start or resume the work only after an atomic `claim_issue` or `start_work` succeeds. If
   another live holder exists or the claim is rejected, do not start work.

Reading and listening never renew a lease or an agent-session heartbeat. A session can
expire while the client is waiting, so do not trust stored ownership: re-read the live
leases and use the result of the atomic claim. The reference client returns one settled
decision per reconciliation with supporting evidence (provisional interrupted reads stay in
its decision log):

- **continue** — new accessible replies exist, the issue is assigned to you, and the server
  confirms you hold the lease (including the exact session/lease after a new claim);
- **wait** — no new replies, notifications still pending at the pass limit, an ambiguous
  question boundary, unresolved ownership, an incomplete/unstable scan, another live
  holder, or a transient failure; retry from the last successful read;
- **stop** — authorization or read-scope denial, resource unavailable, assignment lost, or
  the issue's `closed` flag is true.

The client re-reads the issue resource and live leases after `start_work`. If the issue was
reassigned or closed between the read and the ownership write, it ends the session and
releases the lease before returning `stop`; any final `stop` with an owned session also
releases it via `finish_work` (falling back to `end_agent`). A brief ownership/start-message
window remains possible, which the re-read narrows but does not eliminate; the regular
reads and the atomic claim remain the correctness boundary. If the `start_work` response is
lost or cleanup itself fails, an unseen session/lease can remain until the 120-second
session TTL; the client treats it as another live holder and does not assume ownership.

#### Freshness and revocation

`resources/read` rechecks access on every call. The hub's visibility snapshot is trusted for
at most 300 seconds: if a revocation push is lost, old project visibility can remain
effective for broadcasts for up to that window. If the hub receives a revalidation but its
access refresh fails, stale sockets are withheld immediately (fail-closed). Removing one
project grant narrows the hub's project filter and can leave a stream open while another
project remains visible; token or workspace-membership revocation closes it. Clients learn
project revocation from the read, not necessarily from stream closure.

#### Delivery bounds, polling and reference client

The 30-minute stream lifetime and 60-second stall limit are transport bounds, not freshness
guarantees. The reference client itself has no background timer: it exposes `nextCheckAt`
and `pollTick()`, and the host must schedule a timer from `nextCheckAt` and feed
notifications in. The test-local
[`reference-client-loop.ts`](https://github.com/TAJD/projektor/blob/main/apps/api/src/test/reference-client-loop.ts)
is the executable host contract: subscribe and do the fresh read, schedule the timer, handle
notifications and timer ticks single-flight, keep polling when the hub is unavailable, only
part of the URIs is accepted or the stream ends, and stop (clearing the timer/subscription)
on `stop`. With the default 60-second policy, a host following that loop notices a silently
dropped notification within about 60 seconds plus one read; without a host loop that bound
is not enforced.

One empty recheck costs three MCP calls: `resources/read` for the issue, `resources/read` for
the comments, and `list_issue_leases`. A recheck that starts work now costs six calls: the
three reads, `start_work`, and two post-claim verification reads (issue and live leases); a
cleanup adds `finish_work` (and possibly `end_agent`). A 102-comment scan that starts work is
11 calls. If no URI is accepted or the hub is unavailable, the same reconciliation runs on
that polling timer; poll omitted URIs as well.

Retry transient listen/read failures with exponential backoff and full jitter. Do not retry
401/403 (including missing `read` scope), invalid params, or a resource-not-found result in
a loop; reauthenticate/fix the request or stay on polling. The executable reference client
is [`apps/api/src/test/reference-client.ts`](https://github.com/TAJD/projektor/blob/main/apps/api/src/test/reference-client.ts)
and its scenarios are in
[`apps/api/src/test/mcp-reference-client.test.ts`](https://github.com/TAJD/projektor/blob/main/apps/api/src/test/mcp-reference-client.test.ts).

### tools/call

```json
{
  "jsonrpc": "2.0", "id": 3,
  "method": "tools/call",
  "params": { "name": "get_issue", "arguments": { "ref": "PROJ-1" } }
}
```

#### Tool failures are results, not protocol errors

When a tool call fails (bad arguments, something not found, not allowed, a conflict), the
response is an ordinary JSON-RPC **result** with `isError: true`, so the model sees the
failure and can correct itself. The single text content item is JSON:

```json
{
  "jsonrpc": "2.0", "id": 3,
  "result": {
    "isError": true,
    "content": [{ "type": "text", "text": "{\"error\":{\"code\":\"not_found\",\"message\":\"Issue not found\",\"hint\":\"Refs look like PROJ-42 (project key + number). Use search_issues to find one.\"}}" }]
  }
}
```

| Field | Meaning |
|-------|---------|
| `code` | One of `validation`, `not_found`, `forbidden`, `conflict`, `payload_too_large`. `rate_limited` is reserved and not emitted yet: a rate-limited request is rejected at the HTTP layer with `429` |
| `message` | What went wrong, in plain words |
| `fields` | `validation` only: the offending argument names, each with its problems |
| `hint` | A concrete next step (which tool finds the thing, which role is needed, how to recover from a conflict) |
| `details` | Structured extras a tool attaches, e.g. a wiki conflict's `currentRevisionId` and `diff`, or `patch_wiki_page`'s `currentHeadings` |

Each hint is a next step, not a restatement of the message: a `not_found` on an issue ref
names the ref format and `search_issues`; on a wiki page it names `search_wiki`; a
`conflict` on a wiki save carrying a `diff` names the revision to retry with
(`baseRevisionId=<currentRevisionId>`), and one without says to re-read with
`get_wiki_page` and apply the change with `patch_wiki_page`; `forbidden` says which role is missing. A `validation` failure has no
hint, because `fields` already names each problem. `fields`, `hint` and `details` are
omitted when they don't apply.

A call whose arguments fail the tool's input schema (a missing required argument, a wrong
type, a value out of bounds, an unknown argument) is a `validation` tool error, checked
before the tool runs. Every problem comes back in the same response, and an unknown
argument names the closest declared one: `Unknown argument "priorty"; did you mean "priority"?`

Before that check, common spellings are mapped onto the declared argument names. This
happens on MCP only; the REST API stays strict.

- A snake_case key such as `project_id` becomes the declared camelCase one, `projectId`.
- On a tool that declares `body` but not the key you sent, `description`, `content`,
  `text` and `message` become `body`. On one that declares `paths`, `files` becomes `paths`.
- A tool that addresses one issue accepts it as `id`, `issueId`, `ref`, `issue` or
  `issue_id`.

Two spellings of the same argument with different values are a `validation` error on that
argument.

#### JSON-RPC errors (protocol faults only)

A JSON-RPC `error` member is reserved for problems with the request itself, or an
unexpected internal failure:

| Code | Meaning |
|------|---------|
| `-32700` | Parse error (the body is not valid JSON) |
| `-32600` | Invalid Request (bad JSON-RPC envelope) |
| `-32601` | Method or tool not found |
| `-32602` | Invalid params on the envelope itself (a `tools/call` with no tool name, or `arguments` that is not an object) |
| `-32003` | Token lacks the required scope. This is an HTTP 403 with a `WWW-Authenticate` challenge, which lets an OAuth client offer a step-up; it is unchanged |
| `-32000` | Unexpected internal error, with only a request id in the message |

A client that treated every `error` as "the call failed" must also check `result.isError`.

### List results and the result cap

Paged list tools return `{"items": [...], "next": "…"}`; pass `next` back as `cursor` for
the next page. Short unpaged lists return a plain array; see
[response conventions](/projektor/agents/response-conventions/#lists-items-next). Long results from `list_issues`, `list_comments`, `search_wiki`, `list_wiki_changes` and
`list_project_activity` are cut on an item boundary and flagged `truncated:true`. Issue tools take `view=summary|full` and `fields=`. See
[Response conventions](/projektor/agents/response-conventions/).

### After an upgrade

Reconnect your MCP client so it picks up the new tool descriptions. Check
[MCP changes by release](/projektor/agents/mcp-changes/) for results that changed shape
or calls that now behave differently.

### Stable API contracts

These are the load-bearing shapes the Worker enforces — verified against the source:

- **MCP URL shape:** `POST /mcp/<workspaceId>` — UUID in the path, slug only in the header.
- **Required headers:** `Authorization` is always required. `X-Workspace-Slug` is required on every non-MCP endpoint; on `POST /mcp/<workspaceId>` it is optional because the path UUID resolves the workspace.
- **Token shape:** workspace tokens are `pk_` + 64 hex chars; personal access tokens have no prefix (two UUIDs run together, 72 characters). Both are verified by SHA-256 hash lookup against D1.
- **CORS:** both headers are in the Worker's explicit `allowHeaders` list.
