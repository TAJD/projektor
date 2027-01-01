---
title: "MCP changes by release"
description: "What changed in Projektor's MCP tools in each release: reshaped results, new validation, new tools and parameters, and how to get the old behaviour back."
sidebar:
  order: 7
---
Agents read Projektor's tool descriptions when they connect, so a new release reaches
them on their next connection. Some MCP clients cache the tool list for a whole session:
reconnect, or restart the client, after you upgrade. Prompts, scripts or skills written
against an older release may rely on fields or errors that have since changed. This page
lists those changes, newest first. The REST API (`/api/*`) is not covered here: its rows
keep the full shape.

## Unreleased

- **`search_issues` and `search_wiki` take `titlePrefix`** (PROJ-1286). `true` matches titles
  only, with the last word as a prefix, so half a word finds a hit; `search_issues` then
  leaves out exact-label hits. Without it both behave as before.
- **`patch_wiki_page` has a `set_tasks` op** (PROJ-1335). It takes `baseRevisionId` and
  `tasks: [{line, checked}]`, with 1-based lines of the page's full Markdown, and ticks or
  unticks those items. It conflicts only if the page changed at or above a named line, other
  ticks aside. Nothing changed means no new revision.

## v0.19.4

- **`agentSessionId` must be a session you control** (PROJ-1220). `add_comment`,
  `create_issue` and `update_issue` refuse another user's session with `forbidden`, and an
  unknown one with `not_found`. They used to accept it and ignore it. Owners and admins may
  still name any session, but only their own is recorded as the author.
- **`start_work` and `claim_issue` refuse a closed issue** (PROJ-1267) with `conflict`. Set
  its status to an open one with `update_issue` first. An agent that already holds the lease
  can still finish or release it.
- **`update_issue` clears a custom field** (PROJ-1290). `null` or an empty string in
  `customFields` removes the value, as it does for sprints. It used to be ignored.
- **Issue custom fields follow the issue's project** (PROJ-1291). `create_issue`,
  `create_issues` and `update_issue` use the project's field for a key, else the
  workspace-wide one. A key that only another project defines is now refused as unknown. A
  value stored earlier on another field stays readable until that key is next written.
- **Feedback follows its issue** (PROJ-1177). `list_feedback` and `update_feedback_status`
  have two more statuses. Feedback becomes `resolved` when the issue made from it is done and
  `declined` when that issue is cancelled, and goes back to `actioned` if the issue reopens.
  Feedback that was `actioned` on an issue already closed changes when you upgrade.
- **Allowed origins are checked** (PROJ-1236). `create_feedback_source` and
  `update_feedback_source` refuse an `allowedOrigins` entry that isn't an `http(s)` URL, and
  save the rest as plain origins, so `https://Acme.test/` is saved as `https://acme.test`.
- **`[[Old title]]` links survive a rename** (PROJ-1284). After `update_wiki_page` changes a
  title, `get_backlinks` still lists pages that link by the old title, and
  `list_broken_wiki_links` doesn't. Another page that takes the old title takes those links
  over. Upgrading also reconnects links broken by earlier renames that page history shows.

## v0.19.3

- **Deployment administrators no longer own every workspace** (PROJ-1276). Their tokens and
  connected apps reach the workspaces they belong to, as before, but they aren't added to new
  ones. Upgrading changes no one's role. They manage the list and take ownership from the new
  **Deployment** page, in the web app only: there are no MCP tools for it.

## v0.19.0

- **Custom fields on sprints** (PROJ-1281). A field definition now has `appliesTo`: `issue`
  (the default, and every existing field) or `sprint`. It can't be changed later.
  `create_sprint` and `update_sprint` take `customFields` keyed by field key (`null` clears
  one), `get_sprint` and `list_sprints` return them, and `list_sprints` filters by them with
  `customFields`, where a sprint must match every value. A project's sprint field wins over a
  workspace-wide one with the same key.
- **`list_custom_field_defs` returns issue fields unless `appliesTo` is `sprint`**, so existing
  calls see the same fields. Sprint fields also carry `sprintCount`. The same key can exist once
  for issues and once for sprints.
- **`update_custom_field_def` takes `renameOption: {from, to}`**, which renames a select option
  and every value holding it. An option that sprints use can't be removed.
- **`delete_custom_field_def` on a sprint field deletes its values** and returns
  `removedValues`. An issue field in use is still refused.
- **`list_issues` `cfKey` works when several projects define the key** (PROJ-1046). It used to
  filter on one project's field, chosen arbitrarily.

## v0.18.0

- **Tokens expire** (PROJ-1204). Every API token now has an expiry, up to the workspace limit
  (90 days by default, 365 at most). Tokens that had none expire 90 days after the upgrade,
  and expiries more than a year away are cut to a year. An expired token gets `401` with
  `Token expired. …`.
- **Credentials lapse** (PROJ-1205). API tokens and connected apps stop with `401`
  `Credential lapsed: …` when their owner has not signed in to the web app for the workspace's
  period (30 days by default). Headless agents run on their token owner's sign-in. The owner
  signs in to renew; there is nothing to reconnect or replace. No tool changed.
- **`list_audit_log` includes tokens for all workspaces** (PROJ-1263). Creating or revoking a
  personal token tied to no workspace now adds a `credential` row, with `diff.allWorkspaces`,
  to the log of each of the owner's workspaces. A join's `member` row has
  `diff.allWorkspaceTokens` when the person already holds unexpired tokens of this kind.
- **`create_workspace` needs a membership** (PROJ-1270). A caller who belongs to no workspace
  and is not in `ADMIN_EMAILS` gets `forbidden`. MCP calls already go through a workspace you
  belong to, so this changes REST callers.

## v0.16.8

- **New tool `list_audit_log`** (PROJ-1203). Owners and admins can read who changed access to
  the workspace: members, API tokens, OAuth grants, groups and project grants. It returns
  `{items, next?}`; pass `next` back as `cursor`.

## v0.16.6

- **`create_link_attachment` answers a hidden target like a missing one** (PROJ-1233). An
  issue or page you can't see, including a wiki page that belongs to no project (unless you
  are an owner or admin), returns `not_found` with the message `Not found`. A workspace
  `viewer` gets the same for an id that matches nothing, where it used to get `forbidden`.
  Members can still attach to an id that matches nothing.
- **A feedback source's `allowedOrigins` now refuses other sites** (PROJ-1215). It used to
  only withhold the CORS header while still storing the feedback. A submission whose
  `Origin` is not on the list now gets `403`, so check the lists you set with
  `create_feedback_source` or `update_feedback_source`. Requests with no `Origin` header
  are unaffected.
- **`remove_member` revokes the person's credentials for the workspace** (PROJ-1232). Their
  workspace-scoped API tokens are deleted and their connected apps for that workspace are
  disconnected, so after a re-invite they create a new token or reconnect the app. Personal
  access tokens minted without a workspace are kept. If the apps can't be disconnected, the
  call returns a `conflict` error although the person is already removed: call it again.
- **A credential confined to one workspace stays in it** (PROJ-1214). For a
  workspace-scoped API token or a connected app, `list_workspaces` returns only that
  workspace and `create_workspace` returns a `forbidden` error. To work across
  workspaces or create one, use a personal access token minted without a workspace, or the
  web app. The REST routes behave the same way.
- **Writing comments needs edit access to the project** (PROJ-1213). `add_comment`,
  `update_comment` and `delete_comment` return a `forbidden` error to a caller with only a
  viewer grant on the issue's project, their own comments included.
- **`delete_attachment` needs write access to the owning project** (PROJ-1227). It returns
  a `forbidden` error with only a viewer grant. An attachment on a wiki page that belongs to
  no project is `not_found` to anyone but an owner or admin.
- **`invite_member` starts with no group memberships** (PROJ-1226). `remove_member` now
  removes the person from the workspace's groups, so add them again after re-inviting them.
- **A project `member` grant now includes commenting and attaching files, also for a
  workspace `viewer`** (PROJ-1229). `add_comment`, `create_link_attachment`,
  `delete_attachment` and the REST file upload follow the same rule as `update_issue`. With
  only a viewer grant, or none, they stay refused.

## v0.16.5

- **Agent-coordination writes need edit access** (PROJ-1211). `post_message`,
  `register_agent`, `start_work`, `finish_work`, `heartbeat_agent`, `end_agent`,
  `claim_issue`, `release_issue`, `claim_files` and `release_files` return a `forbidden`
  error to a caller with only viewer access to the issue's or project's grant. A workspace
  `viewer` can also no longer post to the workspace channel or register a session that
  has no issue.
- **A session, its lease and its claims belong to the user who registered it**
  (PROJ-1211). Only that user, with any of their tokens or connected apps, or a workspace
  owner or admin can call `heartbeat_agent`, `end_agent`, `finish_work`, `release_issue`
  or `release_files` against them, or name the session as `agentId` on `post_message`,
  `claim_issue` or `claim_files`. To take over a stuck agent's files, use `claim_files`
  with `force: true`. It needs edit access to both your issue's project and the holder's,
  and is recorded on both issues' channels.
- **`agentSessionId` on `create_issue` and `update_issue` only refreshes your own
  session's heartbeat** (PROJ-1211). Another user's session is still accepted for
  attribution.
- **Browser-registered sessions that were open during the upgrade need re-registering**
  (PROJ-1211). They have no recorded user, so only an owner or admin can control them.
  A session registered through a connected app (OAuth) before the upgrade stays usable
  through that same connection.
- **Anonymous visitors to a `PUBLIC_READ_ONLY` instance can only read** (PROJ-1210). Every
  tool that isn't a read, `create_workspace` and `compose_playbook` included, returns a
  `forbidden` error for them, whatever role or grant the shared public viewer holds.
  `get_link_preview` refuses external URLs for them and still previews links to published
  issues, wiki pages and sprints. Signed-in users, API tokens and connected apps are not
  affected.

## v0.16.4

- **`invite_member` limits the role to what the caller may grant** (PROJ-1199). An admin
  can invite only a `member` or `viewer`; inviting an `admin` or `owner` now returns a
  `forbidden` error and adds nobody. An owner can still invite at any role.
- **Only an owner can re-invite someone who was removed** (PROJ-1199). `invite_member`
  returns `forbidden` when an admin tries it, at any role.
- **A workspace keeps at least one owner** (PROJ-1199). `update_member_role` and
  `remove_member` return a `conflict` error instead of demoting or removing the last
  owner. Make someone else an owner first.
- **`update_member_role` returns `not_found`** (PROJ-1199) when the user isn't a member of
  the workspace. It used to report success and change nothing.

## v0.16.3

- **`get_issue` returns `feedback`** (PROJ-1176) when the issue was made from user
  feedback: `{total, items}` with the newest 20 items, each with its `projectId`,
  rating, comment, sender, app version, source and status. Comments are cut to 1,000
  characters and marked `bodyTruncated: true`. The key is left out when there is no feedback, or none in a
  project you can see. `list_issues` and `get_issues` don't return it, and naming it in
  `get_issues`' `fields` is a validation error. `start_work` leaves it out of the issue it
  returns: call `get_issue` for it.
- **`list_projects` takes `orderBy`** (PROJ-1197). `"name"`, the default, is alphabetical
  as before. `"recent"` puts the projects you opened most recently in the web app first,
  then the rest by name. The order is personal: it follows the user the token belongs to.
  Calling MCP tools doesn't count as opening a project.

## v0.16.0

- **New tool: `rank_issue`** (PROJ-1188). Moves an issue in the manual order: `beforeId`
  places it just above that issue, `afterId` just below; both take a UUID or a ref like
  `PROJ-42`. The order is workspace-wide, so a project, sprint or board column shows a
  slice of it. Returns `{id, rank}`. Over REST it is `POST /api/issues/:id/rank`.
- **`list_issues` takes `orderBy`.** `"created"`, the default, is newest first as before.
  `"rank"` returns the manual order. A cursor continues only the order it came from.
- **Issues carry `rank`** in the full view and over REST (summary rows leave it out). It
  is an opaque string key: lower sorts first, compared as plain binary strings, not by
  locale. `create_issue` and `create_issues` return it. New issues
  go to the top of the order. Don't store a rank: the nightly run may rewrite it to a
  shorter key without changing the order.
- **Sprints have a per-project `number`** (PROJ-1187), counted from 1 in creation order and
  never reused. `get_sprint` accepts a ref, `"PROJ/sprint/3"`, as well as a UUID; over REST,
  percent-encode the slashes. Project rows carry `sprintSeq`, the last number handed out.
- **`get_link_preview` previews sprint links.** `/projects/PROJ/sprints/3` (with or without
  the name slug after it) and the older `/issues?project=PROJ&sprintId=<uuid>` return the
  sprint's ref, status, dates and issue count.

## v0.14.0

- **Labels are project tags.** Each project has its own tag list with a colour per tag.
  `create_issue`, `create_issues` and `update_issue` still take `labels` as names. A name
  matches the project's tag regardless of case and keeps the tag's spelling, so `"BUG"`
  on an issue in a project with a `bug` tag is stored and returned as `bug`. A name the
  project doesn't have yet becomes a new tag, so existing calls keep working. Every
  existing label was converted to a tag in its issue's project.
- **`labels` may be a JSON-array string, and a label can't hold one** (PROJ-1109).
  `labels: "[\"a\",\"b\"]"` is read as two labels, and a lone string is read as one
  label. A label whose text is itself a JSON array is a validation error. Labels that
  had been stored as a JSON array string were split into their names. Leading and
  trailing spaces are trimmed, and blank labels are dropped.
- **The `labels` filter of `list_issues` and `search_issues` reads a JSON-array string
  too** (PROJ-1170). A plain string is still split on commas, so `"a,b"` means two tags.
  To filter by one tag whose name contains a comma, pass `["a,b"]` as an array, or as the
  string `"[\"a,b\"]"` over REST.
- **Label filters and the exact-label search hit ignore case.** `list_issues` and
  `search_issues` with `labels: ["Bug"]` match issues tagged `bug`. They used to match
  exact case only.
- **Issues carry `tags`.** The full view (and REST) adds `tags: [{id, name, color}]`
  next to `labels`.
- **`update_issue` returns `tags` when `labels` is set.** The result adds the issue's
  tags after the update, as `tags: [{id, name, color}]`, including any tag the call
  created, so you don't need a `get_issue` to learn a new tag's id or colour. Calls that
  don't set `labels` return what they did before.
- **`labels` come back sorted by name, ignoring case,** not in the order they were given
  or stored. `tags` uses the same order. Don't rely on a label's position.
- **`labels: ""` is still a validation error.** Pass `[]` to clear an issue's labels.
- **Labels keep their inner spaces.** Only leading and trailing spaces, tabs and line
  breaks are trimmed; other whitespace, such as a non-breaking space, is part of the
  name. Existing labels longer than 50 characters were cut to 50.
- **REST returns `labels` as an array.** `GET /api/issues` and `GET /api/issues/:id`
  used to return `labels` as a JSON string. Scripts that `JSON.parse` it must stop.
- **New tools:** `list_project_tags` (with usage counts), `create_project_tag`,
  `update_project_tag` (rename or recolour; renaming onto another tag's name merges the
  two) and `delete_project_tag` (removes the tag from its issues). Listing needs read
  access to the project. Managing tags needs admin on the project: a workspace owner or
  admin, or a group grant with the admin role.
- **`create_wiki_page` requires `projectId`.** Every wiki page now belongs to a project.
  Leaving `projectId` out is a validation error. Existing workspace-level pages were
  moved into each workspace's oldest live project (or a new project named "Wiki"), so
  only owners, admins and that project's grantees can see them.
- **`includeWorkspacePages` is ignored.** `list_wiki_pages`, `wiki_tree`, `search_wiki`,
  `list_broken_wiki_links` and `list_stale_pages` still accept it, but there are no
  workspace-level pages left to add. A call without `projectId` returns pages from every
  project you can see.
- **A whole-space wiki export requires `projectId`.** The export is REST-only
  (`GET /api/wiki/export?scope=space`), but scripts that agents run against it now get a
  400 without `projectId`. It exports that one project's pages.
- **Wiki templates belong to one project.** Every project has its own copy of the
  built-in runbook, ADR and spec templates. Slugs are unique per workspace, so a
  project's template slugs can be the plain `templates-adr` style or end in its key
  (`templates-adr-shop`) or key and id prefix. Don't hard-code them: call
  `list_wiki_templates` with the page's `projectId` to get them. `create_wiki_page`'s
  `templateSlug` must name a template in that project; a template from another project is
  a validation error.
- **`update_wiki_page` moves a page to another project.** Pass `projectId` to move the
  page and all its descendants, live and trashed, in one write. You need the right to
  delete pages in the source project (a project admin grant, or workspace owner/admin)
  and write access to the target, which must not be archived. The page leaves its old
  parent unless you also pass a `parentId` in the target project, and a `parentId` in
  another project is a validation error. A moved template goes under the target
  project's Templates page. A page that holds templates can't move; move each template on
  its own. Passing the page's current project changes nothing. The result gains
  `projectId` and `movedPageCount`, and watchers get a "Moved to <project>" notification.
  Share links keep working only while their creator can read the page's new project.
- **`create_wiki_page` refuses an archived project.** It used to create the page; it is
  now a validation error. A create or reparent whose parent page moves to another project
  or is deleted mid-request returns a conflict; re-read and retry. So does a
  `delete_wiki_page` (without `cascade`) whose page or parent moves mid-request.
- **`list_projects` takes `writable`.** `writable: true` returns only the projects you can
  write to, and each row carries your `role` there (`member` or `admin`). Moving a page out
  of a project needs `admin` there.

## v0.11.1

- **Closing with a token is audited with or without `agentSessionId`.** A `done`
  transition made with an API token or OAuth grant is treated as agent-initiated when it
  closes an issue an agent has leased, or supplies a `completionReport`. Freeform
  verification then sets `needsAudit:true`, where leaving out `agentSessionId` used to
  avoid it. To stay unflagged, put a PR, CI run or commit link in
  `completionReport.verification`.
- **A bare commit SHA must mix digits and letters to count as evidence.** A plain number
  or a hex-looking word in `verification` no longer clears the audit. A link is the
  reliable form.
- **`list_comments` items carry `agentSessionId`** when an agent session wrote the
  comment (completion reports, and comments sent with `create_issue` or `update_issue`
  alongside an `agentSessionId`). Other comments are unchanged.
- **`mark_wiki_notifications_read` accepts its full 200 ids.** More than about 98 used to
  fail on a deployed instance.
- **`list_issues` `priorities` ignores unknown and repeated values.** A filter made up
  only of unknown values still matches nothing.

## v0.11.0

- **`list_messages` returns `{items, next?}`** like the other paged lists, instead of
  `{items, nextCursor}`. Pass `next` back as `cursor`; the cursor value is unchanged. The
  REST endpoint still returns `nextCursor`.

## v0.10.2

- **`release_files` takes a session name as `agentId`.** It resolves among your
  credential's active sessions, live ones first. A name that matches none, or several,
  is a validation error that lists them. `issueRef` and `issue_ref` now name the issue
  on every tool that takes one.
- **`get_flow_metrics` collaboration and health figures were redefined.** The REST
  `/flow-metrics` endpoint changed too. Figures from earlier releases aren't comparable.
  See [Flow metrics](/projektor/agents/flow-metrics/).
  - `humanInterventions` counts review decisions (bounces out of review plus the
    sign-off), not comments.
  - `autonomyRatio` and `flowEfficiency` skip issues that never held an agent lease.
  - `factoryHealth.abandonedClaims` counts sessions that went silent holding claims,
    once each, rather than every claim a clean `finish_work` left open.

## v0.10.1

- **`fields` returns `labels` as an array.** `list_issues`, `get_issue` and `get_issues`
  with `fields` naming `labels` returned the raw JSON string (`"[\"a\"]"`). They now
  return an array (`[]` if the issue has none), the same as the `full` view.
  `verbose:true` still returns the raw row.
- Label search, label filters, `get_prioritized_issues` and the project list read far
  fewer rows. Results are unchanged.

## v0.10.0

### Results that changed shape

| Tool | Before | Now | Old shape |
|---|---|---|---|
| `list_issues` | full rows (without `body`) | summary rows `{ref, title, status, status_key?, priority, type?, parent?, assignee?, updated, rollup?}`: no `id`, `labels`, timestamps, `links`, `customFields` or `url` | `view:"full"`, or `fields:[…]` for just what you need |
| `list_issues` | `parent` was the parent's id | `parent` is its ref (`PROJ-42`), omitted when the parent is in a project you can't see; full rows carry `parent_ref` | `verbose:true` |
| `get_issue` | `links` were raw link rows | each link is `{type, ref, title, status?}` (`list_issue_links` still returns link ids) | `verbose:true` |
| `start_work` | session, lease and claim rows | `{sessionId, leaseId, paths, issue}`, where `issue` is the claimed issue as `get_issue` returns it | `verbose:true` |
| `register_agent` | the session row | `{id, name}` | `verbose:true` |
| `claim_issue` | the lease row | `{leaseId, issueRef}` | `verbose:true` |
| `finish_work` | session and issue rows | `{sessionId, issueRef, status?, followUp?}` | `verbose:true` |
| `list_active_agents`, `list_issue_leases` | raw rows | `{id, name, issueRef?, live, startedAt, lastHeartbeatAt}`; lease rows drop `workspaceId` and `issueId` | `verbose:true` |
| `get_issue`, `get_wiki_page`, `get_playbook` | | add `version`. Pass it back as `ifVersion` and an unchanged result comes back as `{unchanged:true, version}` | omit `ifVersion` |
| `update_wiki_page`, `patch_wiki_page`, `verify_wiki_page` | `{ok, url}` | `{ok, url, revisionId}`; pass `revisionId` as the next `baseRevisionId` (`create_wiki_page` returns `revisionId: null`) | |
| `get_tool_usage` | counted from D1 | read from Workers Analytics Engine, adding `avgLatencyMs` and per-tool `errorCodes`. Returns `available:false` until the deployment configures read-back (see [Deploying](/projektor/guides/deploying/)); history recorded before the upgrade is gone | |

### Calls that now behave differently

- **`list_wiki_changes`**: `since` was required; it now defaults to seven days ago.
- **Stale agent sessions are revived.** `claim_issue`, `claim_files`, `post_message` and
  `update_issue` used to fail with "Agent session is not live" once a session's heartbeat
  expired. They now revive it, but only for the credential that registered it. Ended
  sessions still fail.
- **`start_work`** checks for a live lease conflict before registering a session, so a
  conflict no longer leaves an ended session behind.
- **Lease conflicts** name the holder: `PROJ-42 is leased by agent "x" (session …),
  claimed N min ago`, with `details {holder, issueRef, leaseAgeMinutes}`. Pick another
  issue rather than retrying.
- **Wiki conflicts** that carry a diff name the revision to retry from, as
  `baseRevisionId=<currentRevisionId>`.
- **`create_issue`** straight into `in_progress`, `in_review` or `done` stamps the same
  flow timestamps as an update, so those issues now count in `completedAfter` filters and
  flow metrics. With `agentSessionId`, creating into `in_review` or `done` needs a
  `completionReport`, as `update_issue` does.
- **`update_issue`** rejects:
  - a `comment` with nothing else to change (use `add_comment`);
  - `body` together with `appendBody` or `bodyEdits`;
  - a `bodyEdits` `find` that matches no text or more than once, in which case nothing
    in the call is written;
  - a resulting body over 50,000 characters.

  A body edit that races another change to the body returns a conflict instead of
  overwriting it.

### New

- **Tools:**
  - `create_issues`: up to 50 issues in one call, with a per-item error for an item
    that was rejected;
  - `create_issue_links`: up to 100 links, also with per-item errors.
- **`create_issue`** takes `agentSessionId`, `completionReport`, `comment` and
  `links:[{type, target}]`, all committed together.
- **`update_issue`** takes `comment`, `appendBody` and `bodyEdits:[{find, replace}]`.
- **`get_prioritized_issues`** takes `bodyChars` (0–1000) for a body preview.
- **`list_wiki_pages`** takes `sort` (`title` or `updated`) and `limit` (1–500).
- **`get_project`** accepts a project's URL slug as well as its id.
- **`get_flow_metrics`** takes `agingWipLimit` (1–50, default 10) and `verbose`.

See [Response conventions](/projektor/agents/response-conventions/) for `view`,
`fields` and `verbose`.
