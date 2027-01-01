---
title: "Feedback widget integration"
description: "Collect end-user feedback from your own site or app and triage it into a projektor project."
editUrl: "https://github.com/TAJD/projektor/edit/main/scripts/gen-feedback-example-page.ts"
sidebar:
  order: 4
---
> **Note:** the code below is generated from [`apps/api/src/examples/feedback-widget-submit.ts`][src]
> by `scripts/gen-feedback-example-page.ts`, and is executed against a live projektor instance in
> [`apps/api/src/test/feedback-example.test.ts`][test] — edit that source file, not this page, and
> run `pnpm gen:docs`.

[src]: https://github.com/TAJD/projektor/blob/main/apps/api/src/examples/feedback-widget-submit.ts
[test]: https://github.com/TAJD/projektor/blob/main/apps/api/src/test/feedback-example.test.ts

A **feedback source** is a named collection point, such as "In-app rating widget" or
"Onboarding survey", with its own submit token. Your site or app posts ratings and
comments to projektor with that token, and they land in the project's feedback inbox,
where you can triage them or turn them into issues. A project can have any number of
sources, and each one can be paused, rotated or revoked without touching the others.

The flow:

1. A workspace owner or admin creates a source and copies its token.
2. Your site or app posts feedback to `/api/feedback/submit` with that token.
3. Anyone with access to the project reads the feedback; members triage it.

## 1. Create a feedback source

### In the web app

1. Open the project and choose the **Feedback** tab.
2. Choose **New source** (owners and admins only), and give it a name.
3. Optionally list **allowed origins**, one per line: the sites whose browser code will
   post to this source, as scheme and host (`https:` plus your app's host). Leave it
   empty for server-side callers or to accept any origin.
4. Choose **Create source**. The dialog shows the submit endpoint, the token, and a
   ready-to-paste `fetch` call with the token filled in, each with a **Copy** button.

Copy the token before closing the dialog: it is shown only once. If nobody kept it,
rotate the source (below) to get a new one.

### With an agent or the REST API

An agent with MCP access to the workspace can call `create_feedback_source` with the
project id and a name. Over REST:

```bash
curl -X POST https://your-projektor-instance/api/projects/<projectId>/feedback-sources \
  -H "Authorization: Bearer <your workspace API token>" \
  -H "Content-Type: application/json" \
  -d '{"name": "In-app rating widget", "allowedOrigins": ["https://your-site.example"]}'
```

`list_projects` (MCP) or `GET /api/projects` returns each project's `id`. The response
includes the one-time `token`.

### What the token is

The token (`fbk_…`) can only submit feedback to its own source. It is meant to ship
in client-side code, like a Sentry DSN or a Stripe publishable key. It cannot read
anything, and you can revoke or rotate it per source.

projektor stores only a hash of the token. The source's **Settings** tab (and
`list_feedback_sources`) shows a hint, `fbk_…` followed by the token's last four
characters, so you can check which token a site has deployed. Sources created before
hints existed show none until they are rotated.

### Allowed origins

`allowedOrigins` limits which sites' browser code can submit. A request whose `Origin`
header is not on the list, including `Origin: null`, is refused with `403` and nothing is
stored. Earlier releases stored such feedback anyway, so add every site that uses the
source before upgrading.

- Each entry must be an `http(s)` URL. It is saved as an origin: scheme, host and any
  non-default port, without a path or trailing slash. That must equal the browser's
  `Origin`.
- A request with no `Origin` header, such as a server-to-server call, is accepted.
- A source with no list (or an empty one) accepts every origin.

It is not authentication: a caller outside a browser can leave the header out or set it
to anything. The token is what authenticates. The preflight (`OPTIONS`) answers any
origin, and an accepted response carries `Access-Control-Allow-Origin` only for a listed
origin, so browser code can read the result only on a source with a list.

Change the list later in the source's **Settings** tab, with `update_feedback_source`,
or with `PATCH .../feedback-sources/:id {"allowedOrigins": [...]}`. The new list
replaces the old one; `null` or `[]` removes the restriction.

### Managing a source

Owners and admins manage sources from the **Settings** tab, the MCP tools
(`update_feedback_source`, `rotate_feedback_source_token`, `revoke_feedback_source`)
or the `feedback-sources` REST endpoints:

| Action | Effect | Use it when |
|---|---|---|
| **Edit** (`PATCH .../feedback-sources/:id`) | Changes the name, description or allowed origins. | The integration moves or grows. |
| **Pause / Resume** (`PATCH ... {"isActive": false}`) | While paused, submissions get `403`. Resuming keeps the same token. | A source is being spammed or is misconfigured. |
| **Rotate** (`POST .../feedback-sources/:id/rotate`) | Issues a new token; the old one stops working at once. The source's id, settings and history stay. | A token leaked, or nobody kept it. |
| **Revoke** (`DELETE .../feedback-sources/:id`) | The token stops working for good. Past feedback is kept. | The integration is retired. Create a new source to replace it. |

### Abuse controls

`POST /api/feedback/submit` has its own defences, separate from the authenticated
API's rate limits:

- **Rate limits on two keys.** The token and the caller's IP are counted separately;
  either one over its limit returns `429`. The defaults are 30 requests per token and
  100 per IP per 60-second window (`RATE_LIMIT_FEEDBACK_MAX`,
  `RATE_LIMIT_FEEDBACK_IP_MAX`, `RATE_LIMIT_WINDOW_SECS`).
- **Size limit.** A request body over 80 KB returns `413`. That fits every field at its
  maximum length, however the JSON is escaped.
- **Rate limits fail open.** If the rate counter is unavailable, submissions are still
  accepted.
- **Pause, rotate and revoke** stop a noisy or leaked source at once.

There is no bot check (such as Cloudflare Turnstile) yet.

### Cloudflare Access prerequisite (self-hosted instances)

If a Cloudflare Zero Trust Access application protects your instance's whole hostname
(the default), anonymous traffic cannot reach `POST /api/feedback/submit`. Exclude that
path from Access, with a path-scoped bypass policy or a separate Access application for
just this path, before you point real users at a source. This is configuration in your
deploy setup, not in projektor.

## 2. Send feedback from your site or app

### The request

`POST /api/feedback/submit` on your instance, with the headers
`Authorization: Bearer <source token>` and `Content-Type: application/json`, and a
JSON body:

| Field | Type | Notes |
|---|---|---|
| `rating` | integer | `-1` or `1` when `ratingScale` is `"thumbs"`; `1`–`5` when it is `"five_star"`. |
| `ratingScale` | `"thumbs"` or `"five_star"` | Required with `rating`, and not allowed without it. |
| `body` | string, up to 10,000 characters | The user's comment. |
| `submitterLabel` | string, up to 200 characters | Who sent it, such as an email address or a username. |
| `sourceUrl` | string, up to 2,000 characters | The page or item the feedback is about. Its query parameters are shown as context in the inbox. |
| `appVersion` | string, up to 100 characters | Your release. The source's **Summary** tab groups ratings by it. |

Send at least one of `rating` and `body`. projektor takes the project and workspace
from the token; ids in the body are ignored.

### Responses

| Status | Meaning |
|---|---|
| `201` | Stored. The body is `{"id": "<feedback id>"}`. |
| `400` | The body is invalid: neither `rating` nor `body`, a rating outside its scale, or `rating` without `ratingScale`. |
| `401` | The token is missing, unknown or revoked. |
| `403` | The source is paused, or the request's `Origin` is not on the source's list. |
| `413` | The request body is over 80 KB. |
| `429` | Rate limited. Retry later. |

### From the browser

A minimal, framework-agnostic client:

```ts
/**
 * Minimal, framework-agnostic example: submit end-user feedback from your own
 * product's client code to a projektor feedback source.
 *
 * This file is the single source of truth for the code block in
 * apps/docs/src/content/docs/guides/feedback-widget-integration.md (mirrored
 * in by scripts/gen-feedback-example-page.ts) and is executed against a real
 * projektor instance in apps/api/src/test/feedback-example.test.ts. If either
 * drifts from this file, CI fails — see the "Generated docs are fresh" step.
 */

export interface FeedbackPayload {
	/** -1 or 1 for a "thumbs" ratingScale, or 1-5 for "five_star". */
	rating?: number;
	ratingScale?: "thumbs" | "five_star";
	/** Free-text comment. At least one of rating or body is required. */
	body?: string;
	/** Optional label for who submitted this (e.g. an email or username). */
	submitterLabel?: string;
	/** Optional context URL — e.g. the page or generated-content URL this feedback is about. */
	sourceUrl?: string;
	appVersion?: string;
}

/**
 * POSTs to a projektor feedback source's public submit endpoint.
 *
 * `token` is the public submit token minted for a feedback source (via the
 * create_feedback_source MCP tool or the feedback-sources REST API) — it is
 * meant to be embedded in client-side code, the same trust category as a
 * Sentry DSN or a Stripe publishable key.
 */
export async function submitFeedback(
	endpoint: string,
	token: string,
	feedback: FeedbackPayload
): Promise<{ id: string }> {
	const res = await fetch(endpoint, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(feedback),
	});
	if (!res.ok) {
		throw new Error(`Feedback submit failed: ${res.status} ${await res.text()}`);
	}
	return res.json();
}
```

Call it at the moment that suits your product: a thumbs up or down after generating
something, a rating prompt when a task completes, or an in-app "Send feedback" form:

```ts
await submitFeedback("https://your-projektor-instance/api/feedback/submit", token, {
  rating: 1,
  ratingScale: "thumbs",
  sourceUrl: window.location.href,
  appVersion: "2.3.1",
});
```

### From a server

With `PROJEKTOR_URL` set to your instance's base URL:

```bash
curl -X POST "$PROJEKTOR_URL/api/feedback/submit" \
  -H "Authorization: Bearer fbk_…" \
  -H "Content-Type: application/json" \
  -d '{"body": "Export fails on Safari", "submitterLabel": "ana@example.com", "appVersion": "2.3.1"}'
```

### Tips

- **Send each rating once.** Every row with a rating counts towards the summary. If a
  user rates something and then writes a comment, send the comment without repeating
  the rating.
- **Put context in `sourceUrl`.** Query parameters such as `?seed=abc&step=3` appear
  as a **Context** panel on the item, so you can pass app state without projektor
  needing to know what it means.
- **Send `appVersion`** to compare how releases are received.

## 3. Triage feedback

The project's **Feedback** tab opens on the inbox: feedback from every source, newest
first, showing **New** items by default. Filter by status or source; each source's card
below the inbox shows how many items are new. Open a source for its own list, a
**Summary** by app version (thumbs-up share, average stars, comment count) and, for
owners and admins, its **Settings**.

Each item moves through five statuses:

- **New**: just submitted.
- **Reviewed**: someone has read it (**Mark reviewed**).
- **Actioned**: it became an issue (**Convert to issue**). The issue's title comes
  from the comment, and the item links to the issue. The issue shows the feedback
  it came from in a **Feedback** section, and `get_issue` returns it as `feedback`.
- **Resolved**: the issue it became is done. Set automatically.
- **Declined**: the issue it became was cancelled. Set automatically.

Resolved and Declined follow the issue: when the issue is closed they are set on every
linked item, and when the issue is reopened the items go back to Actioned.

Select several items to mark them reviewed or convert them in one go.

Who can do what:

| Role in the project | Read feedback and sources | Triage | Create and manage sources |
|---|---|---|---|
| Viewer | Yes | No | No |
| Member | Yes | Yes | No |
| Workspace owner or admin | Yes | Yes | Yes |

Agents triage with the MCP tools `list_feedback`, `update_feedback_status` and
`convert_feedback_to_issue`. The bulk actions are REST-only for now
(`POST .../feedback/bulk-mark-reviewed`, `POST .../feedback/bulk-convert-to-issue`).

## See also

- [MCP tool catalog](/projektor/agents/tool-catalog/): the feedback tools, with their
  exact inputs
- [REST endpoints](/projektor/agents/rest-endpoints/): `POST /api/feedback/submit`
  is public and REST-only; there is no MCP tool for end-user submission
