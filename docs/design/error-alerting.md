# Design: Flarebell, error alerting on Cloudflare

Status: proposal v2 · 2026-12-18

## Problem

A deployment starts returning 500s and nobody finds out until a user complains. Today
`apps/api` `app.onError` writes the error to `console.error` and nothing else happens.
We want a small, serverless service that notices errors in a deployment, groups them, and
tells the right person (by email first, then webhook or Slack) within about a minute,
without paging them 400 times for one bug.

Cloudflare's built-in Notifications cover zone-level origin error rates only. They don't
group by error, link an error to a deploy, or route alerts per service, so they don't
cover this case.

## Goals / non-goals

- **Goals:** detect 5xx responses and uncaught exceptions in Workers on the free plan
  (in-app middleware), with a no-code Tail Worker option on Workers Paid; group them by error; link each incident to the deploy (script version)
  that introduced it; send email alerts with dedupe, cooldown and
  auto-resolve; accept errors from producers that are not Workers over HTTP.
- **Non-goals:** full log search or APM tracing (use Workers Logs or Logpush for that),
  on-call schedules or escalation trees (v2 at the earliest), and storing request bodies.

## Architecture

```
 producer Worker (same account)          other apps (Elixir, Node, …)
  Hono middleware, ctx.waitUntil            │ POST /v1/events (scoped token)
        │ service binding (free)            │
        ▼                                   ▼
 ┌────────────────────────────────────────────────┐
 │ flarebell report entrypoint / ingest API       │◀── flarebell-tail (optional
 │ validate · scrub · fingerprint                 │    Tail Worker, Workers Paid)
 └──────┬─────────────────────────────────────────┘
        ▼
   Queue: error-events ──(DLQ)      (if full: straight to the DO)
        │ batch consumer
        ▼
 Durable Object: Incident (one per service+fingerprint)
   counts in a sliding window, state machine, cooldown, alarms
        │ on state transition
        ▼
   Queue: notifications ──(DLQ)
        │ consumer: notifier
        ▼
   send_email binding (alerts subdomain) → every verified team member

 D1: services, teams, rules, incidents, notification log
 KV: rules cache, token revocation · R2: sampled raw events, 30-day lifecycle
 Analytics Engine: request counts for error-rate rules (phase 2)
 Cron: 1-minute synthetic probes (phase 4); daily digest
```

### Cloudflare building blocks

| Need | Abstraction | Why |
|---|---|---|
| Capture from Workers (default) | Hono middleware + **service binding** | Free plan, private (no public URL or key), no extra request fee; sends in `ctx.waitUntil` |
| Capture from Workers (optional) | **Tail Worker** (`tail_consumers`) | Workers Paid only; no code change; also sees CPU and memory limit kills |
| Capture from anything else | Worker `POST /v1/events` | Same event shape; short-lived scoped tokens from a GitHub-App-style key exchange |
| Error rate (not just count) | **Workers Analytics Engine** | The middleware counts every request cheaply; only errors go further |
| Absorb bursts, retry | **Queues** + dead-letter queues | Decouples ingest from alerting; a 500 storm becomes batches |
| Per-incident state, dedupe, timers | **Durable Objects** + alarms | One serialized writer per fingerprint, so there are no race conditions on "first occurrence"; alarms run cooldown, auto-resolve and digests |
| Config and history | **D1** | Relational: services → rules → channels |
| Sample payloads | **R2** | Stacks are large and rarely read |
| Email | **`send_email` binding** (Cloudflare Email Service) | Native. Fallback: verified Email Routing destinations, or a provider such as Resend behind the same `Notifier` interface |
| "Is it down at all?" | **Cron Triggers** | Probes catch total outages, where the app never runs and so reports nothing |
| Dashboard and auth | Workers Static Assets + **Cloudflare Access** | Same pattern Projektor uses |

## Event pipeline

1. **App middleware** runs after each request. If `c.error` is set or the status is 5xx,
   it scrubs the event (drops query strings, `authorization`/`cookie` headers and emails in
   messages; caps the stack at 4 KB), dedupes in the isolate (1 event per fingerprint per
   10s, with a skipped count) and calls the Flarebell service binding inside
   `ctx.waitUntil`. The optional Tail Worker and the ingest API produce the same
   `ErrorEvent`.
2. The **report entrypoint** validates and scrubs again, then queues the event. The
   **queue consumer** looks up the service and its rules (cached in KV for 60s), adds
   a fingerprint, writes about 1% of events (and always the first per fingerprint) to R2,
   and calls `Incident.record(events[])` on the DO with id `service:fingerprint`.
3. The **Incident DO** updates its counters and runs the state machine (below). A state
   change enqueues one message to `notifications`.
4. The **notifier** renders the alert, applies per-channel rate limits, sends it, and
   logs the result to D1. Failures retry with backoff, then go to the DLQ, where a cron
   job reports them in the daily digest.

### Fingerprint

`sha1(service, exception.name, normalize(message), topFrame(stack), routeTemplate)`.
`normalize` replaces ids, UUIDs, numbers and quoted strings with placeholders. A 5xx with
no exception uses `(service, method, routeTemplate, status)`. Workers send the matched
Hono route (`c.req.routePath`); API clients send it in the event. Without one, we fall
back to the path with id-like segments collapsed.

### Incident state machine

```
         first event                 threshold met                      ack link / UI
 (none) ───────────▶ observing ───────────────────▶ OPEN ──notify──▶ ACKED
                        │ quiet 30m                  │  ▲                │
                        ▼                            │  │ recurs after   │ quiet for resolve_after
                    (expired)        quiet for       ▼  │ resolve        ▼
                                     resolve_after  RESOLVED ◀──────────┘
                                                    (notify "resolved")
                                     recurs ─▶ REGRESSED (= OPEN, notify "regressed")
```

A rule fires when **any** of these hold. Every number below is a per-rule setting in D1,
editable per service (and per route pattern), not a constant; the values shown are only
the defaults a new service starts with:

- `count >= N` within `W` minutes (default N=5, W=5);
- error rate `>= P%` over `W` with at least `M` requests (rate from Analytics Engine,
  default P=2, M=50);
- **new after deploy**: first seen on a `scriptVersion` deployed less than `D` minutes ago
  (default D=30; fires on the first event, because that is the "deploy broke it" signal);
- probe failure: `K` consecutive failed probes (default K=2).

Cooldown, resolve-after quiet period and per-channel hourly cap are configurable per rule
in the same way. Rules can be set to off, and a per-route override wins over the service
rule (for example, a noisy `/api/import` with a higher threshold).

Noise controls: one notification per transition, no matter how many events arrive.
While an incident is open, a 30-minute cooldown allows at most one "still firing, ×1,240"
update. Each channel gets at most 20 messages an hour, and anything over that goes to a
single summary. Snooze and mute are stored on the DO.

### Deploy correlation

The middleware reads the Worker's version from the `CF_VERSION_METADATA` binding (id, and
tag when the deploy sets one, e.g. `wrangler deploy --tag v0.14.0`); Tail Worker events
carry `scriptVersion`, and API events carry `release`. The DO stores `first_seen_version`, and the
consumer keeps a `deployments` table up to date (first time each version is seen). The
alert then says: *"Started 3 minutes after deploy v0.14.0 (a1b2c3). 0 occurrences on the
previous version."* It includes a `wrangler rollback` hint.

## Example alert (email)

```
Subject: [flarebell] projektor-api: TypeError in GET /api/projects/:id (new after v0.14.0)

312 errors in 5 min (4.1% of requests) since 14:02 UTC.
First seen on version v0.14.0, deployed 14:00 UTC. None on v0.13.2.

TypeError: Cannot read properties of undefined (reading 'slug')
  at projectRoute (src/routes/projects.ts)

Acknowledge:  https://flarebell.example/a/<signed-token>
Snooze 1h:    https://flarebell.example/s/<signed-token>
Details:      https://flarebell.example/incidents/<id>
Rollback:     wrangler rollback --name projektor-api
```

The ack and snooze links are single-purpose HMAC tokens that expire after 7 days, so they
work from a phone with no login.

## Capture: in-app reporting by default

Apps report their own errors and 5xx responses as they happen, which is how Sentry,
Rollbar, Honeybadger and Datadog Error Tracking work. For a Cloudflare Worker this is
a few lines of Hono middleware that call Flarebell over a **service binding** inside
`ctx.waitUntil`. The user's response is never delayed, a failed report is swallowed, and
it runs on the **Workers Free plan**. Queues, Durable Objects, D1 and KV all have free
tiers.

```ts
// Hono catches handler errors itself and exposes them as c.error
app.use(async (c, next) => {
  await next()
  if (!c.error && c.res.status < 500) return
  const e = c.error
  c.executionCtx.waitUntil(c.env.FLAREBELL.report({
    route: c.req.routePath, method: c.req.method, status: c.res.status,
    error: e && { name: e.name, message: e.message, stack: e.stack },
    version: c.env.CF_VERSION_METADATA,
  }).catch(() => {}))   // reporting never breaks the app
})
```

**Tail Worker becomes an optional upgrade.** Tail Workers are only available on Workers
Paid and Enterprise. They need no code change and also catch CPU and memory limit kills,
which in-app code cannot see. Both paths emit the same `ErrorEvent`.

Free-plan ceiling: Queues on the free plan allow 10,000 operations a day, about 3,300
messages. The middleware dedupes in the isolate (at most 1 event per fingerprint per
10s, with a count), and the entrypoint writes straight to the Incident DO if the queue
is full.

## Adding a service

Every source produces the same `ErrorEvent`, so everything after ingest (Queue →
Incident DO → email) is identical. For now there are **no SDKs**: anything that isn't a
Worker calls the ingest API directly.

| Where it runs | How it connects | App change |
|---|---|---|
| Cloudflare Worker (default, free) | Middleware → service binding | About 5 lines of middleware plus a `services` binding |
| Cloudflare Worker (optional, Workers Paid) | Tail Worker | `tail_consumers = [{ service = "flarebell-tail" }]` in `wrangler.toml` |
| Anything else (Elixir, Node, Python, Go, VMs, containers) | Ingest API, authenticated as an *integration* (below) | Hold a private key; sign a token; POST events |
| Any HTTP service ("is it down?") | Cron health probe from Flarebell | None; register a URL |

## Ingest API and authentication

Modelled on GitHub Apps: a long-lived **private key that never leaves the client** is
used only to obtain **short-lived, narrowly scoped access tokens**. No long-lived bearer
secret is ever sent with event traffic.

### Integrations

An *integration* is a registered sender, owned by a team and bound to one service and
environment (for example `projektor-api / production`).

- The team admin creates it in the admin API and **uploads an Ed25519 public key**. The
  client generates the key pair; Flarebell never sees the private key. (A "generate for me"
  option can return the private key once, like GitHub's `.pem` download, and store only
  the public half.)
- Up to **two active keys** per integration, so rotation needs no downtime: add the new
  key, deploy, remove the old one.
- Permissions are fixed per integration: `events:write` for one service and environment.
  An ingest token can never read incidents, change rules or send to another service.

### Token exchange

```
1. client → POST /v1/auth/token
     Authorization: Bearer <assertion JWT>
       header  { alg: EdDSA, kid: <key id> }
       claims  { iss: <integration id>, aud: "flarebell", iat, exp: iat+≤10m, jti }
   Flarebell: verify signature with the stored public key (WebCrypto Ed25519),
              check exp/aud, reject a reused jti (Durable Object per integration, 10m window),
              check the integration and key are active.
   ← 201 { token: "fbt_…", expires_at: +1h, service, environment, permissions }

2. client → POST /v1/events            (batch of ≤100 events, ≤256 KB)
     Authorization: Bearer fbt_…
   ← 202 { accepted, dropped }
```

- **Access tokens** are signed by Flarebell (Ed25519, `kid` for its own key rotation) and
  checked in the Worker with no database read. They last 1 hour; clients refresh
  them ahead of time.
- **Revocation:** disabling an integration or key writes `revoked_before:<integration>`
  to KV, and each request checks it (cached at the edge for 60s), so revocation takes
  effect within about a minute.
- **Prefixes** (`fbt_` for access tokens) let GitHub secret scanning and log scrubbers
  spot leaked tokens.

### Protecting the endpoint

- **Rate limits** per integration through the Workers Rate Limiting binding (default
  1,000 events/min, configurable); over the limit returns 429 with `Retry-After`, and the
  Incident records that events were dropped.
- **Validation:** a strict schema (zod) with size caps per field, unknown fields
  dropped, and Flarebell **scrubs again on the server** rather than trusting the client.
- **Separate surfaces:** `/v1/auth/token` and `/v1/events` are the only public routes.
  The **admin API** (services, teams, rules, integrations) sits behind **Cloudflare
  Access**: SSO for people and Access service tokens for automation. Ingest credentials
  have no admin rights.
- **Audit log** in D1: integration and key created, rotated or revoked; token issued
  (sampled); auth failures. A burst of auth failures is itself an alert to the owning
  team.
- **Optional hardening:** Cloudflare API Shield mTLS for senders that can hold a client
  certificate, and an IP allowlist per integration.

### Elixir example (no SDK)

About 30 lines in the app with `JOSE` and `Req`: a GenServer caches the access token and
refreshes it 5 minutes before expiry. Errors are sent from an Erlang `:logger` handler
(process crashes) and a telemetry handler on
`[:phoenix, :router_dispatch, :exception]` (request errors, with the route template from
telemetry metadata). The release comes from `RELEASE_VSN`. Events are batched in the
background with a capped buffer so the app never blocks on Flarebell.

```elixir
jwk = JOSE.JWK.from_pem(System.fetch_env!("FLAREBELL_PRIVATE_KEY"))
now = System.system_time(:second)
claims = %{"iss" => integration_id, "aud" => "flarebell",
           "iat" => now, "exp" => now + 300, "jti" => Ecto.UUID.generate()}
{_, assertion} = JOSE.JWT.sign(jwk, %{"alg" => "EdDSA", "kid" => key_id}, claims)
                 |> JOSE.JWS.compact()
%{body: %{"token" => token}} =
  Req.post!("https://flarebell.example/v1/auth/token", auth: {:bearer, assertion})
```

A thin SDK can wrap this later without any change to the API.

## Sentry-compatible and OTLP ingest (phase 3)

Apps already instrumented with a Sentry SDK or OpenTelemetry only change the destination
URL. Both formats are translated into the same `ErrorEvent` at the edge.

**Compatibility keys (agreed).** Sentry SDKs and most OTLP exporters can only send
a static key, not a refreshed token. Proposal: opt-in, write-only `fbk_` keys per
integration. They are stored hashed and shown once, rate-limited, can be IP-allowlisted,
and revocation takes effect within about 60s. This is an explicit exception to
"signed keys only". Apps that can do the token exchange keep using it.

- **Sentry:** `POST /api/<integration>/envelope/`, with the key in `X-Sentry-Auth`. The DSN is
  `https://fbk_…@flarebell.example/<integration>`. Only `event` items are read; sessions,
  transactions, replays and attachments are acknowledged and dropped. Mapping:
  `exception.values[]` (type, value, frames; the last frame is the crash site) → error;
  `release` → version; `environment` → environment; `transaction` → route;
  `request.method` → method; `fingerprint` is used as-is when set. This covers every Sentry
  SDK, including `@sentry/cloudflare`. The community Workers SDK toucan-js was archived in
  January 2026.
- **OTLP over HTTP:** `POST /v1/traces` and `/v1/logs`. JSON first, protobuf later. Auth is a
  bearer token, or a compatibility key in a header. `exception` span events
  (`exception.type`, `.message`, `.stacktrace`) and server spans with
  `http.response.status_code >= 500` become errors, as do log records at ERROR or above
  with `exception.*` attributes. Mapping: `http.route` → route; `service.name` → service;
  `service.version` → deploy; `deployment.environment.name` → environment. Successful
  spans are counted, not stored, so they feed error-rate rules.

## MCP server (phase 5)

A remote MCP server, served by the same Worker over streamable HTTP and signed in with
Cloudflare Access. Read-only by default; write tools need `flarebell-admins`. Tools:

| Tool | What it does | Access |
|---|---|---|
| `list_incidents` | Open or recent incidents, filtered by service and state | read |
| `get_incident` | Stack, sample event, first-seen version, count timeline, notifications sent | read |
| `list_deployments` | Versions seen per service, with error counts before and after | read |
| `search_errors` | Search incidents by text, route or exception type | read |
| `ack_incident` / `snooze_incident` | The same actions as the email links | write |
| `create_projektor_issue` | File the incident as a Projektor issue with the stack and version | write |
| `get_rules` / `update_rule` | Inspect or change thresholds for a service | admin |

## Deploy to Cloudflare button (phase 3)

The README carries Cloudflare's "Deploy to Cloudflare" button, pointing at the flarebell
repo:
1. Click the button.
2. Cloudflare copies the repo and creates the Worker, D1, KV, R2 and Queues declared in
   `wrangler.toml`.
3. The build runs the D1 migrations, then deploys.
4. A `/setup` page creates the first admin and team, and checks Access, the email domain
   and DNS.
5. Copy the middleware into a Worker, or create an integration key for other apps.

Two steps stay manual: DNS for the email domain, and the Access application. When
building this, check which binding types the button provisions automatically.

## Data model (D1)

```
services(id, name, worker_script, route_patterns_json, team_id)
integrations(id, team_id, service_id, environment, status, created_at)
integration_keys(id, integration_id, public_key_jwk, status, created_at, last_used_at)
audit_log(id, actor, action, target, at, detail_json)
teams(id, name)
team_members(team_id, email, verified_at)          -- alert recipients
channels(id, kind['email'|'webhook'|'slack'|'projektor'], target, verified_at)  -- v1: email only, derived from team_members
rules(id, service_id, route_pattern NULL, kind, params_json, cooldown_min,
      resolve_after_min, channel_hourly_cap, enabled)
incidents(id, service_id, fingerprint, title, state, first_seen_at, last_seen_at,
          first_seen_version, count, sample_r2_key)
deployments(service_id, version_id, tag, first_seen_at)
notifications(id, incident_id, channel_id, transition, status, sent_at, error)
```

Counting happens in the DO, and D1 gets an update once per transition plus once every
5 minutes while an incident is open. This keeps writes to D1 limited during a storm.

## Failure modes

- **An app can't report its own death.** A Worker killed for exceeding its CPU or
  memory limit, or one that never runs, sends nothing. Cron probes and the "traffic dropped
  to zero" rule cover outages; the optional Tail Worker covers limit kills.
- **Bursts:** queue batches of 100 and one DO call per fingerprint per batch. The
  1,000-event-per-second hot spot is one DO, which is fine for counter increments.
- **Notifier outage:** queue retries, then the DLQ, then the digest. Alerts are never
  silently dropped.
- **Alerting on itself:** Flarebell's own middleware emails its errors directly, skipping
  the queue and the DO, so a bug in the main pipeline can't hide its own failures.
- **PII:** scrubbing happens in the app middleware (and again in Flarebell) before anything is stored. R2 samples
  expire after 30 days.

## Landscape (Dec 2026)

- **Cloudflare Workers Issues** (open beta since Sep 2026, free during beta) groups Workers
  exceptions and 5xx with no SDK, and sends issues to agents and webhooks. It has the
  biggest overlap for Workers. Its docs don't mention email alerts, deploy correlation or
  apps outside Workers.
- **Open-source trackers on Cloudflare** (Bicho, errorcloud, workers-sentinel, KVWN) are
  early, and none of them alerts.
- **Sentry** is source-available (FSL) and heavy to self-host. **GlitchTip** (MIT) needs
  Postgres.
- **Routing tools are shrinking:** Opsgenie reaches end of support in Apr 2027, and Grafana
  OnCall OSS was archived in Mar 2026.
- **Where Flarebell fits:** alerting, email to the owning team, deploy correlation, apps
  beyond Workers, an OSI licence, and near-zero cost when idle.

## Roadmap

1. **MVP (FB-1):** middleware → entrypoint → Queue → Incident DO (count rule) → email to a
   verified team; admin API; end-to-end test; Projektor as the first service.
2. **Smarter rules:** error rate from Analytics Engine, the deployments table, the
   new-after-deploy rule, ack and snooze links, maintenance windows.
3. **Open ingest:** the signed-key API and `flarebell` key CLI, the Sentry envelope
   endpoint, OTLP over HTTP (JSON), the Deploy to Cloudflare button and a public README.
4. **Coverage:** cron probes, the traffic-dropped rule, inhibition, the Tail Worker option,
   and a Workers Issues webhook adapter (explore).
5. **Interfaces:** the MCP server, a read-only dashboard behind Access, and a Projektor
   issue channel.
6. **Channels and public (optional):** Slack and webhooks, coding-agent handoff, a status
   page, OTLP protobuf.

**To explore after the roadmap:**
- source maps per release;
- suspect commits;
- burn-rate and SLO alerts;
- anomaly detection;
- browser errors;
- a multi-tenant hosted option;
- a usage and cost view;
- export to R2 Parquet or Logpush.

## Decisions added in v2 (18 Dec 2026)

1. **Compatibility keys:** opt-in, write-only `fbk_` keys per integration are allowed for
   Sentry and OTLP senders, as an explicit exception to signed-keys-only.
2. **Workers Issues:** the middleware stays the default. A Workers Issues webhook adapter is
   prototyped in phase 4.
3. **Alert email domain:** alerts are sent from the custom domain Flarebell is deployed on,
   for example `alerts@flarebell.yourdomain`. The setup page reads the domain from the
   Worker's route and adds the SPF, DKIM and DMARC records. It is configurable.
   Flarebell needs a custom domain on a Cloudflare zone, because email can't be sent
   from `workers.dev`.

## Decisions

1. **Recipients:** alerts go to a **team list**. Each service belongs to one team, and
   every verified member gets the email. Recipients verify by confirmation link before
   they receive alerts.
2. **Channels:** **email only** for v1. The notifier keeps a `Notifier` interface so
   webhook and Slack can be added later without touching the pipeline.
3. **Home:** Flarebell (renamed from Tripwire, a registered trademark in security
   monitoring) gets **its own repo**. Projektor only adds the middleware and a
   `flarebell` service binding to `apps/api`.
4. **Ingest auth:** **signed-key flow only** (no static API keys).
5. **Capture:** **in-app reporting by default** (free plan). The Tail Worker is an optional upgrade.
6. **Email:** sent through Cloudflare Email Service from the **domain Flarebell is deployed on** (see v2 decisions) (SPF, DKIM, DMARC), with Resend as a fallback behind the `Notifier` interface.
7. **Free-plan ceilings:** the middleware sends at most 1 event per fingerprint per 10s (with a skipped count), and the entrypoint writes straight to the Incident DO when the queue is full.
8. **Route templates:** the Hono middleware sends the matched route (`c.req.routePath`); other apps send it in the API.
9. **Everything else in the open list (18 Dec 2026):**
   - alerts fire on 5xx, exceptions, and CPU or memory limit kills, but not on cancelled requests or 4xx;
   - admins are managed by the same Access identity provider as Projektor, in a `flarebell-admins` group;
   - single-tenant for now, with an `org_id` column so SaaS is possible later;
   - jti replay protection uses a Durable Object;
   - a local `flarebell` CLI handles keygen, register and rotate;
   - forwarded ack links are acceptable for v1;
   - retention: incidents 180 days, audit log 1 year, samples 30 days;
   - the licence is Apache-2.0;
   - maintenance windows come in phase 2 and inhibition in phase 4;
   - non-production environments are recorded but muted by default.
10. **Thresholds:** **fully customizable** per service and per route; the numbers in this
   doc are only starting defaults.
