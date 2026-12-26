---
title: "Response conventions"
description: "How MCP tool results are shaped: summary/full views, fields, dropped nulls and internal ids, the {items, next} list shape, and the 20,000-character cap."
sidebar:
  order: 3
---
MCP tool results are metered in tokens, so they are shaped to carry only what an agent
can act on. REST (`/api/*`) is unchanged: it always returns the full row shape. For what
changed in each release, see [MCP changes by release](/projektor/agents/mcp-changes/).

## Dropped fields

Unless you pass `verbose:true`, a result omits:

- `null` values, empty arrays, zero rollups and `false` defaults (an omitted key means null / empty / false).
- Internal ids: `workspace_id`, `project_id`, `type_id`, `status_id`, `created_by_id`.
- Duplicated name/key pairs: `project_key`, `project_name`, `type_key`, `type_name`, `status_key`, `status_name`. The kept equivalents are `ref` (`PROJ-42`), `type`, `status` and `priority`.

`labels` is a real array (`["mcp","api"]`), not a JSON string. A custom workflow status is kept as `status_key` when it differs from the legacy `status`. `verbose:true` returns the raw row.

## `author_kind`: human or agent

Issues and comments record how their author signed in when they wrote them:

- `human`: a browser session (a Cloudflare Access sign-in).
- `agent`: an API token or an OAuth grant. A grant is `agent` even when a person approved its consent screen: the grant, not the person, made the call.
- `null`: written before Projektor recorded it. It is never guessed.

A person and their agents often share one user, so `author_kind` and the write-time `agentName` / `agent_name` snapshot (the acting agent session's name, when the call names it) show whether a human or a specific agent session acted on the account's behalf.

| Where | Shape |
| --- | --- |
| Issues in the `full` view (`get_issue`, `get_issues`) | `author_kind`, dropped when null |
| `list_comments` (every view, and REST `GET /api/issues/:id/comments`) | `author_kind` on every comment (`null` included); `agentName` (MCP slim) / `agent_name` (REST & verbose) when present |
| `list_project_activity` (and REST `GET /api/projects/:id/activity`) | `actor_name` when present; `author_kind` (`null` included) and `agent_name` (when present) on `issue_created`, `issue_commented`, and `issue_status_changed` |

## `view=summary|full`

List and get tools for issues take `view`. `list_issues` and `search_issues` default to
`summary`; `get_issue` and `get_issues` default to `full`. These defaults are the MCP
tools'; REST `GET /api/issues` returns full rows unless you pass `view=summary`, and then
its rows carry no `customFields`.

| View | Issue fields |
| --- | --- |
| `summary` | `ref`, `title`, `status`, `status_key?`, `priority`, `type?`, `parent?`, `assignee?`, `updated`, `rollup?` |
| `full` | everything non-empty: the summary fields plus `body` (when requested), `labels`, `status_category`, `assignee_id`/`assignee_name`, `sprint_id`, `parent_ref`, `created_at`, `updated_at`, `completed_at`, `needs_audit`, `rollup`, `links`, `customFields`, `url` |

`parent` is the parent's ref (e.g. `PROJ-42`); it is omitted when the parent is in a
project you can't see. `assignee` is the assignee's name. Each of `get_issue`'s `links`
is `{type, ref, title, status?}`; `list_issue_links` returns link ids.

## `fields=`

`fields` is an explicit allowlist and wins over `view`. Pass an array or a comma-separated string:
`fields: "ref,title,updated"`. Every named field is always present, with `null` if the
issue has no value for it. `labels` is an array here too (`[]` when the issue has none).
Unknown names are a validation error.

Naming `body` in `fields` loads the body on `get_issues`, `list_issues` and `search_issues`
(`get_issue` always returns it). On those three tools each body is cut to 1,000 characters
with `bodyTruncated:true` when longer; `includeBody:true` returns whole bodies, and `get_issue`
returns up to 16,000. A `null` or empty `body` means the issue has no body, never that it was
not loaded. `get_issues` items carry no `rollup`, `links` or `assignee_name`, so naming one of
those in `fields` is a validation error there; use `get_issue` for them.

## Lists: `{items, next}`

Lists that can grow large return `{items: [...], next?: "..."}`. When `next` is present,
pass it back unchanged as `cursor` to get the following page. When it is absent there are
no more. The table lists how each one pages; the coordination lists (`list_active_agents`,
`list_file_claims`, `list_issue_leases`) return `{items}` without paging.

Short lists with no paging (projects, members, workspaces, task types and statuses, custom
fields, groups, playbooks, and the wiki listing tools such as `list_wiki_pages`) return a
plain array.

| Tool | Continue with |
| --- | --- |
| `list_issues` | `cursor` (a `(created_at,id)` compound cursor); `total` is included |
| `search_wiki` | `cursor` (the next offset) |
| `list_wiki_changes` | `cursor` (in place of `since`); `next` is absent when there were no changes |
| `list_comments` | `cursor` (the next offset); `total` is included; `latest:N` for the newest N |
| `list_messages` | `cursor` (a `createdAt:id` cursor); `order`, `since` and `limit` also apply |
| `list_access_requests` | `cursor` (a `created_at:id` cursor); `limit` defaults to 50 and caps at 100 |
| `list_project_activity`, `search_issues` | `{items}` only; use `limit`/`since` |
| `wiki_tree` | `{items}` only, never cut |

Before and after for `list_issues` (50 issues): ~54 KB before; with `view=summary`, ~7 KB.

```jsonc
// before
{"items":[{"id":"…","workspace_id":"…","project_id":"…","number":42,"title":"Fix login",
  "status":"todo","priority":"high","assignee_id":null,"labels":"[]","parent_id":null,
  "type_id":"…","type_key":"bug","type_name":"Bug","status_id":"…","status_key":"todo",
  "status_name":"Todo","sprint_id":null,"created_by_id":"…","completed_at":null,
  "needs_audit":false,"project_key":"PROJ","project_name":"Projektor","customFields":[],"url":"…"}],
 "nextCursor":"1790200737:…","total":120}

// after: view=summary
{"items":[{"ref":"PROJ-42","title":"Fix login","status":"todo","priority":"high",
  "type":"bug","updated":1790201659}],"next":"1790200737:…","total":120}
```

## The 20,000-character cap

`list_issues`, `list_comments`, `search_wiki`, `list_wiki_changes` and `list_project_activity` cap a single
result at about 20,000 characters, cut on an item boundary so it is always valid JSON. When
it fires the result carries `truncated:true`:

- `list_issues`, `list_comments`, `search_wiki` and `list_wiki_changes` set `next` to resume right after the last item returned, so nothing is skipped. (`list_wiki_changes` never cuts in the middle of one second, because `since` is exclusive.)
- `list_project_activity` has no cursor: a `hint` says to lower `limit` or raise `since`.

`wiki_tree` is not cut, because a dropped tail could not be recovered.
A result is never a partial JSON document.

## Reading long content

Long text is read in windows so one call never returns an unbounded blob.

- **Lists**: `bodyChars=N` (0–1000, default 0) adds the first N characters of each item's `body`, with `bodyTruncated:true` when it was cut. `includeBody:true` still returns whole bodies. Read the rest with `get_issue`. `list_comments` is the exception: it returns whole bodies by default, and its `bodyChars` (1–10,000) shortens them to a preview.
- **`get_issue`**: `body` is returned up to 16,000 characters. If it is longer, the result has `bodyTruncated:true`, `bodyTotalChars` and `next`; pass `next` back as `cursor` for the rest.
- **`get_wiki_page`**: `content` is at most `maxChars` (default 8,000, max 20,000). `totalChars` is the full length and `outline` lists the page's headings. When `next` is present, pass it back as `cursor`. `section=<heading text or slug>` returns just that section (through the next heading of the same or higher level). An unknown section returns `sectionFound:false` and the `outline`, not an error. Frontmatter fields (`type`, `tags`, `status`, …) are still returned parsed. `revisionId` is the revision this content was read at; pass it as `baseRevisionId` on your next `update_wiki_page` or `patch_wiki_page`, and each of those returns the next `revisionId` to chain from. `contentTruncated:true` means `content` is only part of the page: never send it back to `update_wiki_page`, which would overwrite the page with the fragment; use `patch_wiki_page`.

Cursors are character offsets and always fall on whole characters, so a window never splits an emoji.

Tip: call `get_wiki_page` once, read the `outline`, then fetch only the `section` you need.

## Upgrading from 0.7.5

No stored data changes: migration 0067 only adds two nullable columns to `agent_sessions`
(apply it before deploying the new build). REST and the web app are unchanged. MCP clients
need these manual changes:

- **Lists**: read `{items, next}` and pass `next` back as `cursor`. The paged lists no longer return bare arrays, `nextCursor` or `{changes, nextSince}` on MCP (see [Lists](#lists-items-next)).
- **Errors**: a failed tool call is a result with `isError:true` and a JSON body `{error:{code, message, hint, …}}`, not a JSON-RPC error.
- **Issues**: `project_id`, `workspace_id`, `type_id`, `status_id` and `created_by_id` are dropped and `labels` is an array. Use `ref`, or pass `verbose:true` for the raw row.
- **Wiki**: `get_wiki_page` returns at most `maxChars` (default 8,000) of `content`. Do not send a windowed `content` back to `update_wiki_page`; use `patch_wiki_page`, or read with `maxChars:20000` and check `contentTruncated` is absent.
- **Sessions**: `heartbeat_agent` and `end_agent` accept `agentId` as an alias for `id`. Sessions registered before the upgrade have no recorded credential, so id-less calls work only after re-registering.
