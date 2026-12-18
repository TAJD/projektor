# Design: Flarebell, error alerting on Cloudflare

Status: proposal · 2026-12-18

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

- **Goals:** detect 5xx responses and uncaught exceptions in Workers with no code change
  in the producer; group them by error; link each incident to the deploy (script version)
  that introduced it; send email and webhook alerts with dedupe, cooldown and
  auto-resolve; accept errors from producers that are not Workers over HTTP.
- **Non-goals:** full log search or APM tracing (use Workers Logs or Logpush for that),
  on-call schedules or escalation trees (v2 at the earliest), and storing request bodies.

## Architecture

```
 producer Worker(s)                      non-Worker apps
  (tail_consumers = ["flarebell-tail"])     │ POST /v1/events (scoped token)
        │ TraceItem per invocation          │
        ▼                                   ▼
 ┌──────────────┐  every invocation  ┌──────────────┐
 │ flarebell-tail│ ─────────────────▶ │ Analytics    │  request + error counts
 │ (Tail Worker)│                    │ Engine       │  (error-rate denominators)
 └──────┬───────┘                    └──────────────┘
        │ errors only, scrubbed
        ▼
   Queue: error-events ──(DLQ)
        │ batch consumer: flarebell-api
        ▼
 Durable Object: Incident (one per service+fingerprint)
   counts in a sliding window, state machine, cooldown, alarms
        │ on state transition
        ▼
   Queue: notifications ──(DLQ)
        │ consumer: notifier
        ▼
   send_email binding · webhook (Slack, Discord, generic) · Projektor issue (optional)

 D1: services, rules, channels, incidents, notification log
 R2: sampled raw events (stack, scrubbed request metadata), 30-day lifecycle
 Cron: 1-minute synthetic probes; daily digest
```

### Cloudflare building blocks

| Need | Abstraction | Why |
|---|---|---|
| Capture errors with no producer code | **Tail Worker** (`tail_consumers`) | Gets `outcome`, `exceptions[]`, `logs[]`, response `status` and `scriptVersion` for every invocation of the producer |
| Capture from anything else | Worker `POST /v1/events` | Same event shape; short-lived scoped tokens from a GitHub-App-style key exchange |
| Error rate (not just count) | **Workers Analytics Engine** | Cheap writes for every invocation; only errors go further |
| Absorb bursts, retry | **Queues** + dead-letter queues | Decouples ingest from alerting; a 500 storm becomes batches |
| Per-incident state, dedupe, timers | **Durable Objects** + alarms | One serialized writer per fingerprint, so there are no race conditions on "first occurrence"; alarms run cooldown, auto-resolve and digests |
| Config and history | **D1** | Relational: services → rules → channels |
| Sample payloads | **R2** | Stacks are large and rarely read |
| Email | **`send_email` binding** (Cloudflare Email Service) | Native. Fallback: verified Email Routing destinations, or a provider such as Resend behind the same `Notifier` interface |
| "Is it down at all?" | **Cron Triggers** | Probes catch total outages where no invocation, and so no tail event, happens |
| Dashboard and auth | Workers Static Assets + **Cloudflare Access** | Same pattern Projektor uses |

## Event pipeline

1. **Tail Worker** gets `TraceItem[]`. For each item it:
   - writes one Analytics Engine data point `(service, scriptVersion, route, status)`;
   - treats the item as an error if `outcome !== "ok"`, `exceptions.length > 0`, or
     `response.status >= 500`, and only then continues;
   - scrubs the item: drops query strings, `authorization`/`cookie` headers and emails
     in messages; caps the stack at 4 KB;
   - normalizes it into an `ErrorEvent` and sends it in batches to `error-events`.
2. The **queue consumer** looks up the service and its rules (cached in KV for 60s), adds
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
no exception uses `(service, method, routeTemplate, status)`. Route templates come from
a per-service list of patterns. Without them, we fall back to the path with id-like
segments collapsed.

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

Each tail event includes `scriptVersion.id` (and `.tag`/`.message` when the deploy sets
them, e.g. `wrangler deploy --tag v0.14.0`). The DO stores `first_seen_version`, and the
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
              check exp/aud, reject a reused jti (KV, TTL = 10m),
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

- **Tail delivery is best-effort,** and a producer that never runs produces no tail
  event. Cron probes and the Analytics Engine "traffic dropped to zero" rule cover this.
- **Bursts:** queue batches of 100 and one DO call per fingerprint per batch. The
  1,000-event-per-second hot spot is one DO, which is fine for counter increments.
- **Notifier outage:** queue retries, then the DLQ, then the digest. Alerts are never
  silently dropped.
- **Alerting on itself:** Flarebell's own Workers send their errors to a second, minimal
  Tail Worker that emails directly with no queue or DO, so a bug in the main pipeline
  can't hide its own failures.
- **PII:** scrubbing happens in the Tail Worker before anything is stored. R2 samples
  expire after 30 days.

## Rollout

1. **MVP (about 1 week):** middleware → service binding → Queue → DO (count-threshold rule only) → email
   to every verified member of the service's team. Rule parameters are editable from day
   one (CLI or a small admin endpoint), with no UI yet. Projektor `apps/api` is the first producer: add the middleware and a
   `flarebell` service binding.
2. **Deploy correlation and error rate:** Analytics Engine, the `deployments` table, the
   "new after deploy" rule, and ack/snooze links.
3. **Channels and UI:** webhook/Slack (deferred; email is enough for now), a Projektor issue channel (opens an issue through
   MCP `create_issue` with the stack and version), a read-only incident dashboard behind
   Access.
4. **Ingest API:** integrations, token exchange, `/v1/events`, rate limits, audit log.
5. **Probes:** cron synthetic checks.

## Decisions

1. **Recipients:** alerts go to a **team list**. Each service belongs to one team, and
   every verified member gets the email. Recipients verify by confirmation link before
   they receive alerts.
2. **Channels:** **email only** for v1. The notifier keeps a `Notifier` interface so
   webhook and Slack can be added later without touching the pipeline.
3. **Home:** Flarebell (renamed from Tripwire, a registered trademark in security
   monitoring) gets **its own repo**. Projektor only adds a `tail_consumers`
   entry to `apps/api/wrangler.toml`.
4. **Ingest auth:** **signed-key flow only** (no static API keys).
5. **Capture:** **in-app reporting by default** (free plan). The Tail Worker is an optional upgrade.
6. **Email:** sent through Cloudflare Email Service from an **alerts subdomain** (SPF, DKIM, DMARC), with Resend as a fallback behind the `Notifier` interface.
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
