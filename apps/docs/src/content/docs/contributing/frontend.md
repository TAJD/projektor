---
title: "Frontend: project identity"
description: "How the web app's islands share the current project through a module-level signals store."
sidebar:
  order: 3
---
> Reference detail moved out of [`AGENTS.md`](https://github.com/TAJD/projektor/blob/main/AGENTS.md), which keeps only the rules every change must follow.

The store lives in `apps/web/src/lib/project-context.ts`.

Islands are separate `client:load` roots (each its own Preact tree), so Preact context can't
cross between them. Project identity instead lives in a module-level `@preact/signals` store:
`currentProject`, `projectsList`, `projectError`, `projectReady`. Module state survives Astro's
`ClientRouter` navigations, so whichever island resolves first writes it and every sibling
island, plus the next in-app navigation, reads it without a refetch.

Islands call `ensureProjectResolved(workspaceSlug, urlHint?, matches?)` (or the `useCurrentProject`
hook) instead of parsing `?projectId=`/`?id=` or fetching `/api/projects` themselves. Resolution
persists the resolved id back to the address bar via `history.replaceState` (see
`resolve-project-id.ts`'s `persistProjectId`), so copied URLs stay shareable. This is the only
`@preact/signals` usage in the codebase and the only module-level store pattern for cross-island
state — reach for it, don't invent a second one, before adding a new island that needs project
identity.

Every page is scoped to one project; there are no All Projects views (PROJ-1155). The project
comes from the URL, or failing that from the store, which carries it across in-app
navigation. Nothing else is consulted: no `localStorage` key, no "first project" fallback.
When neither names a project, `ensureProjectResolved` resolves to no project and the page
calls `useProjectPickerRedirect(projectId)`, which sends the user to the project picker (`/`).
`/issues` needs `?project=KEY`. A sprint board lives at `/projects/KEY/sprints/N/slug`, where
`N` is the sprint's per-project number and the slug is decorative; `sprintBoardUrl(key, sprint)`
builds it, and `spaFallbackPage` serves it the issue list page, which reads the sprint by its
ref `KEY/sprint/N` (PROJ-1187). Sprint numbers are never reused, so a shared link keeps
pointing at the same sprint after another one is deleted. An old `/issues?sprintId=S` link
still works: it is rewritten to `/issues?project=KEY&sprintId=S` from the sprint's own
project. My Issues is the one cross-project page, since it is a personal view.
Sprint-field choices are `field.<key>=<value>` parameters on `/issues` and `/sprints`
(`islands/sprint/fields.ts`). A person's pick is a `pushState` that keeps `history.state`, so
Astro's router rebuilds the page from the address on Back; other filter changes replace.

Read the result with `resolvedProjectId(urlHint?)`, not `currentProject`/`projectReady` directly.
The store survives navigation, so on a new page's first render it can still hold the previous
page's project; `resolvedProjectId` returns `undefined` (still resolving) until the stored
project is the one the URL names (PROJ-1151). When the page shows an entity that belongs to a
project (a sprint, a wiki page), take the project from that entity, not from the store
(PROJ-1150, PROJ-1152).

The identity param is a boundary concern, not a transport mechanism: links between pages that
stay within the resolved project (`ProjectNav`'s tabs, in-app links to a project's own issues,
wiki pages, etc.) carry no project param at all — the store survives the `ClientRouter`
navigation those `<a>` tags trigger, so the destination resolves instantly with no refetch.
`?projectId=` (the project UUID) is written only where identity actually crosses a boundary: the
cold-start entry point (`ProjectList`'s project cards), a full non-SPA reload
(`window.location.href` assignments, which drop all in-memory state), or an explicit project
switch. `?id=` is reserved for a page's own entity (an issue on `/issues/view`, for example) and
is never used for project identity in newly-written links — the resolver still accepts it (along
with `?project=`) on read, for backward compatibility with existing shared URLs.

## Recently viewed projects

`ProjectNav` records that the user opened its project, through `useRecordProjectView`, which
feeds `orderBy=recent` on the project lists (PROJ-1197). A project page without `ProjectNav`,
such as a wiki page, must call the hook itself.

## Active tab

`ProjectNav` marks the tab whose path matches `window.location.pathname`, ignoring a
trailing slash: a deployed instance serves each page at `/issues/`, the dev server at
`/issues`.

`ProjectNav` renders nothing until it has mounted and read the URL, even when the store
already holds a project. The server-rendered HTML is empty, so the first client render after a
`ClientRouter` navigation must be empty too, or `astro dev` reports a hydration mismatch.
