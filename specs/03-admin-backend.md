---
title: "Admin backend"
spec: "03"
status: Normative
scope: The admin HTTP API, the realtime WebSocket and live view, static serving, authentication and authorization, the SQLite data model behind them, repositories, retention, and notifications.
audience: Contributors implementing or changing the HTTP, WebSocket, auth or persistence layers; dashboard developers consuming the API; reviewers of API and schema changes.
related:
  - 00-decisions.md
  - 01-overall-architecture.md
  - 02-mcp-and-tools.md
  - 04-admin-frontend.md
  - 10-error-handling-and-telemetry.md
---

# 03 — Admin Backend

> **Conventions.** The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be interpreted as described in
> RFC 2119 when they appear in uppercase. `D-NN` identifiers refer to entries in the
> [decision log](00-decisions.md). Terminology follows the [specification index](README.md#conventions).

Scope: the HTTP API, the realtime WebSocket, static serving, authentication and authorization, the data model behind them, retention, and notifications. The layer rules are in `01-overall-architecture.md` §4.

Everything here runs in the single `Bun.serve` on `--port` (D-02). The admin surface is enabled by `admin=true`; the auth, `/health`, and `/mcp` routes exist regardless.

---

## 1. Layering and the routes-as-data model

### 1.1 Where the code lives

```
core/src/interface/http/
  app.ts               builds the OpenAPIHono app: middleware stack + route tables + static + openapi doc
  define-route.ts      defineRoute() helper (§1.2)
  middleware/          request-id, access-log, secure-headers, host-guard, origin-guard, body-limit, auth, authorize, rate-limit, error-handler
  routes/              one file per resource: auth, sessions, tool-calls, pages, attention, vault, blocklist, system, logs, notifications, channels, preferences, metrics, activity, artifacts, templates, site-packs (spec 13)
  serializers/         row/domain → wire DTO mappers (the only place that knows both shapes)
  problem.ts           problem+json helper (D-07)
core/src/interface/ws/
  hub.ts               connection registry, topics, replay buffer, backpressure
  protocol.ts          re-exports contracts/ws + dispatch table
  commands/            screencast, input, viewport, subscribe
  live-view.ts         CDP screencast bridge
core/src/interface/static/
  spa.ts, trace-viewer.ts
```

`interface/` imports application services from `app/` and types from `contracts`. It never imports a repository, `kysely`, `bun:sqlite`, or `playwright` (dependency-cruiser rule, 01 §4).

### 1.2 `defineRoute`

Every REST endpoint is a data object. The same descriptor table produces the Hono handlers, the OpenAPI document, the authorization matrix, and (for the subset that is also a WS command) the WS command table.

```ts
export const terminateSession = defineRoute({
  method: 'post',
  path: '/sessions/{session_id}/terminate',
  operationId: 'terminateSession',
  tags: ['sessions'],
  scope: 'sessions:write',              // Authorizer scope (D-09)
  auth: ['password-session', 'bearer'], // accepted providers; [] = public
  params: SessionIdParams,              // zod, from contracts/http
  body: undefined,
  responses: { 200: TerminateResult, 404: Problem, 409: Problem },
  handler: async ({ input, principal, services, ctx }) => {
    const r = await services.sessions.terminate(input.params.session_id, { by: principal });
    return { status: 200, body: r };
  },
});
```

Handler contract: **validate → authorize → service → serialize**. Validation and authorization are performed by the dispatcher before `handler` runs; the handler receives typed input and a `RequestPrincipal`. Handlers return `{status, body}` typed against `responses`; returning a shape that does not satisfy the schema is a compile error (`@hono/zod-openapi`, D-05). Anything thrown is an `AppError` or is wrapped as `INTERNAL_ERROR` by the error handler.

`services` is a narrow record (`sessions`, `attention`, `vault`, `auth`, `blocklist`, `analytics`, `notifications`, `channels`, `publicUrl`, `system`, `logs`, `preferences`, `artifacts`, and `templates`, `sitePacks` from spec 13) injected at composition. No handler touches storage.

### 1.3 Versioning

All routes are under `/api/v1`. Breaking changes bump the prefix; additive changes do not. `Deprecation` and `Sunset` headers are emitted on routes marked `deprecated: true`. The WS protocol carries its own version (`browserhive.v1`).

---

## 2. Middleware stack (in order)

| # | Middleware | Behavior |
|---|---|---|
| 1 | `requestId` | Accepts `X-Request-Id` (≤ 128 chars, `[A-Za-z0-9_-]`) or mints a ULID; echoes it; seeds the request context (10 §telemetry). |
| 2 | `accessLog` | One structured line (`http.access` "request completed") per request on completion: `route_pattern`, method, status, `duration_ms`, principal subject, bytes, request id. Level (`accessLogLevel()`): `debug` for health checks, non-API paths (dashboard assets, SPA `index.html`, trace viewer) and successful (`< 400`) `GET`/`HEAD` API requests by a password-session operator (the dashboard's own reads); `info` for everything else (mutations, bearer/agent REST, `/mcp`, any status ≥ 400). Absent correlation keys are omitted, never `null`. |
| 3 | `secureHeaders` | `Content-Security-Policy` (below), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (except the trace-viewer path which is `SAMEORIGIN`), `Referrer-Policy: no-referrer`, `Permissions-Policy` minimal, `Cross-Origin-Opener-Policy: same-origin`. HSTS only when the request arrived over TLS behind `--trustedProxies`. `X-BrowserHive-Version: <version>` on every HTTP response, error responses included (not on the WebSocket `101`, which a service worker never sees). The listener's pre-app `503 starting` fallback in `listeners-http.ts`, which runs outside the middleware chain, sets it too: the installed app's service worker uses it to tell this daemon from another program on the same address (D-59, 04 §18.5.4). The version is already public through `/health`. |
| 4 | `hostGuard` | Host allow-list, compared by name with the port ignored: the canonical loopback names (`localhost`, `127.0.0.1`, `::1`), the configured `--host`, `--allowedHosts` entries, the host of `--publicUrl` (08 §5.8, D-37), and any IP literal that is not a loopback alias when `host` is a wildcard bind. Other loopback aliases (`*.localhost`, the rest of 127/8, IPv4-mapped forms) are refused since spec 13 PR T1a-2: no cookie can be scoped to them, so a template browser's marker could not reach the daemon through them (13 §3.8). Mismatch → 421 `HOST_NOT_ALLOWED`. This is the DNS-rebinding defense. The MCP handler runs the same `isHostAllowed` (02 §1.2), so `/mcp` and the dashboard can never disagree about a Host. Then `templateHostGuard`: a request carrying the template-host marker cookie (`browserhive_template_host`) → 403 `ORIGIN_NOT_ALLOWED`, on every path (13 §3.8). |
| 5 | `originGuard` | On mutating methods and WS upgrades: `Origin` (or `Sec-Fetch-Site`) must be same-origin (loopback aliases equal, port-aware), or equal to the origin of `--publicUrl` (a reverse proxy that rewrites `Host` to the upstream address still passes, D-37). Missing both headers → allowed only when authenticated by bearer (non-browser client). Failure → 403 `ORIGIN_NOT_ALLOWED`. |
| 6 | `bodyLimit` | 1 MiB default; 64 KiB on `/auth/login`; 16 MiB on `/vault/import`. Exceeded → 413 `PAYLOAD_TOO_LARGE`: a declared `Content-Length` before reading, a chunked body as soon as the bytes read pass the cap (the rest is never read or buffered). |
| 7 | `authenticate` | Runs the provider chain (§3.2). Sets `principal` or leaves it null for public routes. Present-but-invalid credential → 401 immediately. |
| 8 | `passwordChangeGate` | If `principal.must_change_password`, only `/auth/me`, `/auth/change-password`, `/auth/logout` proceed; everything else (incl. WS upgrade) → 403 `PASSWORD_CHANGE_REQUIRED`. |
| 9 | `authorize` | `Authorizer.can(principal, route.scope, resource)`; failure → 403 `FORBIDDEN`. Public routes skip. |
| 10 | `rateLimit` | Token buckets keyed by principal (or client IP for public routes): default 600 req/min (`DEFAULT_RATE`, bucket `default:<key>`); **operator reads** — `GET`/`HEAD` by a principal authenticated with the password-session cookie on a route without its own rule, including `/auth/me` — get a separate 6000 req/min bucket (`OPERATOR_READ_RATE`, bucket `read:<key>`), because every dashboard tab shares the operator principal and one page load issues 12–17 reads; mutations, bearer and grant callers stay on the default bucket; `/auth/login` 5/min/IP with 5-minute lockout after the 6th; `/vault/unlock` 5/min; `/search` and `/client-errors` 30/min; `/channels/{id}/test` 10/min (it makes an outbound request); `/channels/telegram/connect` 6/min; `/templates/{id}/probe`, `/templates/{id}/recording` and `/site-packs/check` 6/min (spec 13 §11.1). Emits `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, and `Retry-After` on 429 `RATE_LIMITED`. Buckets swept every 60 s. |
| 11 | `loginSemaphore` | At most 2 concurrent Argon2 verifications process-wide; excess → 503 `RATE_LIMITED` with `Retry-After: 1`. Prevents the 64 MiB-per-attempt memory DoS. |
| 12 | `etag` | Weak ETag on JSON GET responses; `If-None-Match` → 304. |
| — | `errorHandler` (`app.onError`) | `AppError` → problem+json with its status; unknown → 500 `INTERNAL_ERROR`, private message logged with stack, public message generic. `notFound` → 404 problem; wrong method → 405 with `Allow`. |

`/mcp` bypasses this REST stack (its own auth runs first; its body cap is the MCP transport's 4 MiB, 02 §1.2, D-46) and, once authenticated, lifts Bun's per-connection idle timeout (default 10 s) for that request (`disableIdleTimeout` → `server.timeout(request, 0)`): a blocked tool call (`request_attention`, vault-confirm-gated `vault_fill`, `get_attention_result`) writes nothing to its SSE stream until an operator decides, and the 25 s keep-alive is slower than 10 s, so otherwise Bun cuts the stream and the result is never delivered. REST and static routes keep the default idle timeout.

Client IP: the socket address from `Bun.serve` unless the peer is in `--trustedProxies` (CIDR list), in which case the right-most untrusted `X-Forwarded-For` hop is used. `X-Forwarded-For` is otherwise ignored.

CSP for the dashboard: `default-src 'self'; script-src 'self' 'nonce-<per-response>'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'`. The inline theme bootstrap in `index.html` carries the nonce, injected when `index.html` is served (it is templated, not static). The trace viewer is served at `/trace-viewer/` with its own CSP (`sandbox allow-scripts allow-same-origin; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'`) because it is third-party code.

---

## 3. Authentication and authorization (D-09)

### 3.1 `RequestPrincipal`

```ts
interface RequestPrincipal {
  subject: string;                       // principals.principal_id
  kind: 'operator' | 'agent' | 'service';
  display: string;
  auth: { method: 'password-session' | 'bearer' | 'grant'; session_id?: string; credential_id?: string; expires_at?: number };
  scopes: readonly Scope[];              // resolved from kind + credential scopes
  tenant_id: string | null;              // always null in v1
  must_change_password: boolean;
}
```

The MCP `caller` is the same object; `resolveCaller` reads `principal.subject`. Under `auth=off` the MCP front door synthesizes `{subject:'local', kind:'agent', scopes: AGENT_SCOPES}`; the admin API never uses `local`.

### 3.2 Providers

Ordered chain; the first provider that recognizes a credential decides. A recognized-but-invalid credential fails with 401 `UNAUTHORIZED`; nothing falls through.

| Provider | Credential | Yields |
|---|---|---|
| `password-session` | Cookie `browserhive_session=<token>` | operator principal from `auth_sessions` (sliding validate) |
| `bearer` | `Authorization: Bearer <token>` | agent principal (MCP tokens) **or** operator principal when the token's credential kind is `api_token` with `owner_kind='operator'` (scripting the admin API without a browser) |
| `grant` | `?grant=<token>` on grant-enabled routes only (`trace.zip`, screenshot images opened in a new tab) | the parent session's principal, single-use per route, 10-minute TTL, revoked with the parent session |

Tokens at rest: `credentials.secret_hash` = SHA-256 of the token; `public_prefix` = first 8 chars for listing/revocation. Lookup by prefix then constant-time compare. Bearer tokens are `bh_<kind>_<base64url 32 bytes>`.

### 3.3 Operator sessions (`auth_sessions`)

- Created on login; token 32 random bytes base64url, stored hashed.
- Idle timeout 15 minutes, slid on every authenticated request **and** on any WS command including `ping`, because an operator watching a live view without clicking is still active and must not be signed out mid-takeover. Absolute lifetime 8 hours.
- Cookie: `browserhive_session`, `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` when the request is HTTPS (direct TLS is not supported; `Secure` is set when a trusted proxy reports `X-Forwarded-Proto: https`), `Max-Age=28800`.
- `GET /auth/sessions` lists the caller's sessions (id prefix, created, last seen, user agent, ip); `DELETE /auth/sessions/{id}`; `POST /auth/sessions/revoke-all`. Password change revokes all other sessions. Logout destroys the session and closes its WS connections with `4401`.
- Expired rows are swept every 5 minutes.

### 3.4 Passwords and the seed flow

- Argon2id via `Bun.password.hash(pw, { algorithm: 'argon2id', memoryCost: 65536, timeCost: 3 })`; verify with `Bun.password.verify`.
- Policy: length ≥ 12, ≤ 256, must differ from the current password. No composition rules.
- First start with no operator principal: create `principals(kind='operator', display='admin')` + a `password` credential from a 24-character seed drawn with rejection sampling over `ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789` (no modulo bias), `must_change_password=1`. The seed is printed once to stdout (never under stdio transport) and written to `<data-dir>/admin/credentials.txt` (0600). After the first successful change the file is overwritten with zeros and unlinked.
- `browserhive admin reset-password` (CLI, requires filesystem access to the data dir, refuses while the daemon holds the DB lock unless `--force`) re-seeds and sets `must_change_password`.
- Every login success/failure, logout, password change, token issue/revoke, lockout, and grant issue writes an `auth_events` row and a log line at `info` (`warn` for failures).

### 3.5 Authorization

Scopes (v1): `sessions:read`, `sessions:write`, `sessions:takeover`, `attention:read`, `attention:resolve`, `vault:read`, `vault:write`, `vault:confirm`, `blocklist:read`, `blocklist:write`, `system:read`, `system:write`, `logs:read`, `notifications:read`, `notifications:write`, `channels:read`, `channels:write`, `preferences:write`, `mcp:tools`, plus `templates:read`, `templates:write`, `templates:login`, `sitepacks:read` and `sitepacks:write` (spec 13 §6.2, D-52). `channels:*` are separate from `notifications:*` because a channel is a delivery target that leaves the machine: a token that may dismiss notifications may not add a webhook. Operators hold all scopes; agents hold `mcp:tools` only; an operator `api_token` may be issued with a subset. **The credential decides, not the principal kind:** an operator authenticated by a dashboard session (a `password-session` cookie, or a `grant` minted from one) holds every scope; every principal authenticated by an API token (`bearer`), operator or agent, holds exactly the scopes its credential carries, on REST, on every WS command and topic, and on `/mcp` (which needs `mcp:tools`). A token issued without `scopes` holds the kind's full set: an operator token stores `[]`, which reads as the operator's full set and so keeps every scope a later release adds (migration v8 rewrote operator tokens issued before 0.2.3 with the full list of their release to `[]`). Only a stored `[]` expands: a non-empty stored list keeps the scopes the binary knows and drops the rest, so a list whose every entry is unknown (a newer release's scopes read after a downgrade) holds no scope, never the full set (spec 13 §2.5). `/auth/me` reports the token's real scopes. Ownership never restricts an operator, by session or by token; every other principal must own a resource that names an owner. The scope-less operator routes of §4.1 that administer the account (`/auth/tokens`, `/auth/grants`, `/auth/sessions`, `/auth/change-password`) need the whole operator: a dashboard session or an operator token holding every operator scope (`Authorizer.hasFullOperatorAccess`), so a narrowed token can never mint a wider one; a narrowed operator token reaches only `/auth/me`, `/auth/logout`, `GET /me/preferences`, `/client-errors` and the WS upgrade, and gets 403 `FORBIDDEN {scope:'operator'}` elsewhere. `Authorizer.can()` is the only enforcement point; route descriptors declare the scope; WS commands map to the same scopes (`input` → `sessions:takeover`). A `tenant_id` filter is applied in one data-access chokepoint (`ScopedRepositories(principal)`), a no-op in v1.

**Reserved subjects** (spec 13 T0f). The principal subjects `local`, `browserhive` and `system`, and every subject starting with `template:`, are BrowserHive's own: `local` owns every session created under `auth=off` and every saved auth state without an owner, `browserhive` owns maintenance sessions, and `template:<id>` is the principal of a template's vault auto-relogin. Agent token creation refuses them, whether the subject is given (the CLI's `admin tokens create <principal>`) or derived from `display` (`sanitizeSlug`): 400 `VALIDATION_FAILED`, `detail: 'subject is reserved'`, one issue `{path: 'subject'|'display', message: 'subject is reserved', code: 'reserved'}`. The comparison is case-insensitive after Unicode compatibility folding and trimming, and also applies to the `sanitizeSlug` form, so `Local`, `local `, `ＬＯＣＡＬ` and `-local-` are all refused; `local-runner` is not. The list is `RESERVED_SUBJECTS` / `isReservedSubject` in `domain/auth/reserved-subjects.ts`. Tokens issued before this rule keep working and are never revoked automatically: `browserhive doctor` (check `reserved subjects`) and one boot warning (`reserved subjects in use`) name each such token by subject, credential id and prefix, and each `authTokens` item with a reserved name, so the operator can revoke or rename them.

---

## 4. REST API reference (`/api/v1`)

Conventions (§5) apply to every list. `Auth` column: **S** operator session or operator bearer, **A** agent bearer, **G** grant, **P** public. All bodies and responses are snake_case JSON; timestamps are epoch ms. Errors are problem+json; codes named per route are additional to the universal `UNAUTHORIZED`, `FORBIDDEN`, `VALIDATION_FAILED`, `RATE_LIMITED`, `INTERNAL_ERROR`.

### 4.1 Health and auth

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/health` | P | — | `{status:'starting'|'ready'|'degraded'|'stopping', phase, version, uptime_ms, instance_id, checks:{db, browser, listeners}}` (`instance_id` is random per start; the `publicUrl` check compares it, 08 §5.8); 200 when ready; otherwise 503 with **the same JSON body** (`application/json`, not problem+json) so a client can render the degraded state | — |
| POST | `/auth/login` | P | `{password}` | `{ok:true, must_change_password, session:{id_prefix, expires_at}}` + `Set-Cookie` | 401 `INVALID_CREDENTIALS`, 429 `RATE_LIMITED` (`retry_after_ms` in details) |
| POST | `/auth/logout` | S | — | `{ok:true}`; clears cookie; closes the session's WS connections | — |
| GET | `/auth/me` | S/A | — | `{principal:{subject, kind, display, scopes, must_change_password}, session?:{id_prefix, created_at, last_seen_at, expires_at}}` | — |
| POST | `/auth/change-password` | S | `{current_password, new_password}` | `{ok:true, revoked_sessions:n}` | 400 `BAD_CURRENT_PASSWORD`, 400 `WEAK_PASSWORD` (details: `{min_length}`) |
| GET | `/auth/sessions` | S | — | `{data:[{id_prefix, created_at, last_seen_at, user_agent, ip, current}]}` | — |
| DELETE | `/auth/sessions/{id_prefix}` | S | — | `{ok:true}` | 404 |
| POST | `/auth/sessions/revoke-all` | S | — | `{ok:true, revoked:n}` (keeps current) | — |
| GET | `/auth/tokens` | S | — | `{data:[{credential_id, public_prefix, owner_kind, subject, scopes, created_at, last_used_at, expires_at}]}` | — |
| POST | `/auth/tokens` | S | `{owner_kind:'agent'|'operator', display, scopes?, expires_in_ms?}` | `{credential_id, token}` (token shown once) | 400 `VALIDATION_FAILED` (scopes not a subset of the owner kind's; `subject is reserved` for an agent whose subject would be reserved, §3.5) |
| DELETE | `/auth/tokens/{credential_id}` | S | — | `{ok:true}` | 404 |
| POST | `/auth/grants` | S | `{route:'trace'|'screenshot', resource_id}` | `{grant, expires_at}` | 400 |

### 4.2 Sessions

`SessionSummary` (the one shape used by lists, detail, and WS): `session_id, slug, owner, tenant_id, channel, engine, headless, incognito, persistence_mode, current_url, created_at, closed_at, closed_reason, archived_at, lease_expires_at, lease_paused_at, lease_remaining_ms, state ('reserved'|'launching'|'live'|'paused'|'draining'|'closed'|'crashed'), live, disable_evaluate, vault_enabled, stealth, fingerprint, humanize, stealth_recorded, identity, browser?:{version, sandboxed}, proxy_label, counts:{tool_calls, errors, pages, blocked, attention_open, vault_access}, has_live_viewers, harness, harness_declared?, client:{name, version, agent_name?, model?, harness?, harness_label?, harness_source?, model_source?, workspace?, title?, protocol_version?, meta?}` — `browser` is the browser's real version (`null` when the driver has no `Browser` object to read it from; Chromium persistent contexts do expose one, measured) and whether it runs inside Chromium's sandbox (D-27, D-31): for a session whose browser is running it is read from the live handle; otherwise (closed, crashed, draining after teardown, or served from the stored row) it is the value recorded at launch (`sessions.sandboxed`, `sessions.browser_version`, schema v4). It is **absent** when nothing was recorded: sessions created before schema v4, sessions whose browser never launched (`reserved`, `launching`, `closed_reason = 'launch_failed'`) and drivers that report no launch facts. Absent means "not recorded", never "not sandboxed"; clients MUST NOT read it as `sandboxed: false`; `harness` is the harness that launched the session (02 §1.4), fixed at launch (`sessions.harness`), always present (and `harness_declared`, the launch declared name, only when one was declared, D-48): a slug, or `unknown` for sessions whose launch identified nothing and for sessions created before schema v3. `client` is the launching MCP connection's self-reported identity (02 §1.4): `name`/`version`/`title` from `clientInfo`, `protocol_version`, `harness` (slug) with `harness_label` and `harness_source`, `model` with `model_source`, `workspace` (also as `agent_name`, kept for compatibility) and the capped `meta` bag; absent values are omitted. For a live session it is the identity resolved when it launched; for a stored session, the connection row's latest resolution. It is `null` when the session has no connection row, or when the client reported nothing at all (no name, version, workspace or model, and harness `unknown`). Template sessions (spec 13) also carry `template: {template_id, name, version, mode: 'live'|'maintenance'}` and `sealed`; a virtual session reports `persistence_mode: 'memory'` and has no trace.

`counts` are live and identical in list rows, `GET /sessions/{id}` (`.session.counts` and top-level `counts`) and WS `session.updated`. For a live session they come from the in-memory aggregate (`app/sessions/session-counters.ts`), which subscribes to the same bus events the recorder persists: `tool.called` → `tool_calls` +1 and `errors` +1 when `error_code` is set (soft failures count); `page.visited` → `pages`; `blocklist.hit` → `blocked`; `vault.access` → `vault_access`; `attention.created`/`attention.resolved` → `attention_open` ±1. Every change publishes `session.updated` (coalesced 250 ms per session). `attention_open` counts pending **attention** requests only (vault confirms excluded, in the DB view too). A blocked `request_attention` counts in `tool_calls` once it returns. The takeover gate needs an open request with `mode = 'takeover'`; `attention_open > 0` alone is not sufficient.

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/sessions` | S | filters: `state[]` (enum), `view` (`all|live|closed|archived`, default all-non-archived), `archived` (`exclude|include|only`), `owner`, `channel[]`, `persistence_mode[]`, `harness[]` (slugs; `unknown` matches sessions without a launch harness), `template[]` (template ids, spec 13), `maintenance` (`exclude` default \| `include` \| `only`, spec 13 maintenance sessions), `q`, `since`, `until`; sort: `created_at|slug|channel|last_activity_at|errors|lease_expires_at|closed_at|owner|persistence_mode|blocked|harness` | `Page<SessionSummary>` + `facets:{owners, channels, persistence_modes, states, harnesses}` with counts (`harnesses` counts `unknown` like any slug) | — |
| POST | `/sessions/bulk` | S | `{action:'archive'|'unarchive'|'terminate'|'delete', session_ids[≤100]}` + `Idempotency-Key` | `{results:[{session_id, ok, error?:{code,title}}], ok_count, error_count}` (207-style body, status 200) | 400 |
| GET | `/sessions/{session_id}` | S | — | `{session: SessionSummary, trace:{enabled, path, viewer_available, size_bytes?}, data_dir:{path, persistent}, counts, now}` (no embedded arrays) | 404 `SESSION_NOT_FOUND` |
| GET | `/sessions/{session_id}/tool-calls` | S | filters `tool[]`, `ok` (bool), `error_code[]`, `q`, `since`, `until`; sort `ts|duration_ms` | `Page<ToolCallRow>` — `event_id, tool, tab_id, ok, error_code, error_message, duration_ms, result_size_bytes, ts, trace_id, has_screenshot, harness?, args_json?, result_text?` (`args_json`/`result_text` only with `?expand=detail`; `args_json` is the redacted arguments as stored, at most 64 KiB serialized, and over that the marker `{_truncated: true, bytes, preview}` (D-47); `result_text` at most 16 KiB (D-20); `harness` is the harness of the connection that made the call, falling back to the session's launch harness, else `unknown`; always present in REST rows and in the `tool.called` feed row) | 404 |
| GET | `/sessions/{session_id}/tool-calls/{event_id}` | S | — | full `ToolCallRow` + `screenshot?` | 404 |
| GET | `/sessions/{session_id}/pages` | S | filters `category[]`, `domain`, `tab_id`, `q`; sort `ts` | `Page<PageRow>` — `event_id, tab_id, url, title, domain, category, ts` | 404 |
| GET | `/sessions/{session_id}/attention` | S | filters `status[]`, `mode[]` | `Page<OperatorRequestRow>` | 404 |
| GET | `/sessions/{session_id}/vault-access` | S | as `/vault/log` | `Page<VaultAccessRow>` | 404 |
| GET | `/sessions/{session_id}/blocked` | S | as `/blocklist/attempts` | `Page<BlockedRequestRow>` | 404 |
| GET | `/sessions/{session_id}/screenshots` | S | filters `kind[]` | `Page<ScreenshotRow>` — `event_id, tool, kind, content_type, width, height, size_bytes, ts, url` | 404 |
| GET | `/sessions/{session_id}/timeline` | S | `kinds[]` (`tool|page|attention|vault|blocked`), `errors_only`, `q` (1..200), cursor | `Page<TimelineItem>` — `{kind, id, ts, seq, row}` merged server-side, sorted by `(ts, id)` desc with a cursor stable across kinds. `id = "<kind>:<row.event_id>"` (tool, page, vault, blocked) or `"attention:<row.request_id>"`: unique and stable (a navigate call and its page row share `event_id`, never `id`); live feed events carry no `id` and clients derive it with the same formula. `q` matches per kind: tool (tool, error_code, error_message, tab_id), page (url, title), attention (reason, session_id), vault (entry_name, page_url, session_id), blocked (url, pattern). `errors_only` keeps tool calls with an `error_code` (soft failures too), attention ended `rejected|timeout|cancelled`, vault results other than `success`, and every blocked request; pages are excluded | 404 |
| GET | `/sessions/{session_id}/screenshots/{event_id}` | S/G | — | image bytes; `Content-Type` from row; `Cache-Control: private, max-age=86400, immutable` | 404 `NOT_FOUND`, 404 `SCREENSHOT_UNAVAILABLE` |
| GET/HEAD | `/sessions/{session_id}/trace.zip` | S/G | `Range` (single range incl. suffix) | 200/206 zip stream, `Accept-Ranges`, `Content-Range`, `Cache-Control: no-store` | 404 `TRACE_UNAVAILABLE` (`details.enabled`), 416 |
| GET | `/sessions/{session_id}/trace` | S | — | `{enabled, viewer_available, path, size_bytes, command:'npx playwright show-trace <path>', viewer_url}` | 404 |
| POST | `/sessions/{session_id}/data-dir/reveal` | S | — | `{path, exists, desktop, opened, reason?:'no_desktop'|'missing'|'unsupported'|'failed', detail?}` | 404 |
| POST | `/sessions/{session_id}/terminate` | S | — | `{ok:true, closed:boolean}` | 404, 409 `SESSION_NOT_LIVE` |
| POST | `/sessions/{session_id}/archive` | S | — | `{ok:true}` | 404, 409 `SESSION_LIVE` |
| POST | `/sessions/{session_id}/unarchive` | S | — | `{ok:true}` | 404 |
| DELETE | `/sessions/{session_id}` | S | — | `{ok:true, deleted:{rows, bytes}}`; terminates first | 404 |
| POST | `/sessions/{session_id}/viewport` | S | `{width, height}` (200..10000) | `{ok:true, width, height, clamped?}` | 404, 409 `SESSION_NOT_AVAILABLE` |
| POST | `/sessions/{session_id}/input` | S (`sessions:takeover`) | `{inputs: LiveInput[≤64]}` | `{accepted:n, rejected:[{index, code}]}` — the scripting equivalent of the WS `input` command (same gate and audit) | 404, 409 `INPUT_NOT_PERMITTED` |
| GET | `/sessions/{session_id}/export` | S | `Accept: application/x-ndjson|text/csv`, `kinds[]` | streamed export of the timeline, capped at 100k rows (`X-Truncated: true`) | 404, 406 |

### 4.3 Cross-session activity and metrics

| Method | Path | Auth | Request | Response |
|---|---|---|---|---|
| GET | `/tool-calls` | S | filters `session_id`, `has_session` (`true` = only calls that ran in a session, `false` = only session-less calls, omitted = both), `tool[]`, `ok`, `error_code[]`, `harness[]`, `q`, `since`, `until`; sort `ts|duration_ms` | `Page<ToolCallRow & {session_slug}>` (seed for the live feed and fleet error views); session-less calls (e.g. a failed `launch_session`) carry `session_id: null, session_slug: null` |
| GET | `/activity` | S | `since`, `until` (default last 7 d), `bucket_ms` (60 000..86 400 000, default auto ≤ 720 buckets), `group_by?` (`tool|error_code|session`) | `{buckets:[{ts, tool_calls, errors, sessions_started, sessions_closed, blocked, attention, groups?}], summary:{sessions_total, sessions_live, sessions_window, tool_calls_window, tool_calls_total, errors_window, errors_total, blocked_window, blocked_total, attention_open, active_screencasts}, window:{since, until, bucket_ms}, now}` — gap-filled, axis aligned, never more than 720 buckets |
| GET | `/metrics/tools` | S | `since`, `until`, `group_by` (`tool|error_code|tool,error_code`), `session_id?` | `{data:[{tool, error_code?, calls, errors, error_rate, p50_ms, p95_ms, p99_ms, max_ms}], now}` |
| GET | `/metrics/harnesses` | S | `since`, `until` (default last 7 d) | `{data:[{harness, label, sessions, sessions_live, tool_calls, errors}], window:{since, until}, now}` — per harness over the window: sessions created, of those still live, tool calls and failed tool calls (harness of a call as in `ToolCallRow`); `unknown` is always present (zero counts included); sorted by sessions, then tool calls, descending, `unknown` last |
| GET | `/pages` | S | filters `category[]`, `session_id`, `domain`, `q`, `since`, `until`; sort `ts|domain|category|session` | `Page<PageRow & {session_slug}>` + `facets:{category:[{value, count}]}` (always present, disjunctive: every filter except `category` applies; zero-count categories omitted) |
| GET | `/pages/recent` | S | `limit` ≤ 200 | `{data:[PageRow & {session_slug}], now}` |
| GET | `/pages/domains` | S | `since?`, `until?`, `limit` ≤ 100 | `{data:[{domain, count}], window, now}` |

### 4.4 Operator requests (attention and vault confirm)

One broker (D-15) backs two resource views; paths stay recognizable. Each view settles only its own kinds: `/attention` resolves attention requests and security intercepts, `/vault/confirm` only vault confirmations; an id of another kind answers 404 `NOT_FOUND` (an `attention:resolve` token never approves a credential fill, a `vault:confirm` token never a held write), on the single and bulk routes and from act buttons alike.

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/attention` | S | filters `status[]` (`pending|resolved|rejected|timeout|cancelled`), `mode[]`, `session_id`, `q`, `since`, `until`; sort `created_at|resolved_at|waited_ms` | `Page<OperatorRequestRow>` — `request_id, kind:'attention'` (or `'security_intercept'` for site-pack requests, spec 13 §9.5), `session_id, session_slug, owner, reason, mode, options, status, message, resolved_by, created_at, resolved_at, deadline_at, waited_ms, page_url, tool, event_id` + `open_count` + `facets:{status:[{value, count}], mode:[{value, count}]}` (always present, disjunctive: each dimension applies every filter except its own; zero counts omitted) | — |
| POST | `/attention/{request_id}/resolve` | S (`attention:resolve`) | `{decision:'resolve'|'reject', message?}` (enum, not "anything else") | `{ok:true, status}` | 404, 409 `ATTENTION_NOT_OPEN` |
| POST | `/attention/bulk` | S | `{action:'resolve'|'reject', request_ids[], message?}` + `Idempotency-Key` | per-item results | — |
| GET | `/vault/confirm` | S | filters `status[]` | `Page<OperatorRequestRow>` with `kind:'vault_confirm'`, `entry_name`, `page_url`, `tool`, `deadline_at` | 404 `VAULT_NOT_CONFIGURED` |
| POST | `/vault/confirm/{request_id}/resolve` | S (`vault:confirm`) | `{decision:'approve'|'deny', reason?}` (reason ≤ 500, audit only) | `{ok:true, status}` | 404, 409 `CONFIRM_NOT_OPEN` |
| POST | `/vault/confirm/bulk` | S | `{action, request_ids[], reason?}` | per-item results | — |

### 4.5 Vault (D-14)

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/vault` | S | — | `{backend:{id, capabilities:{unlock:'none'|'passphrase'|'token', grouping:'none'|'flat'|'tree', writable, totp, sync}}, unlock:{required, mode, hint}, unlocked, bindings_count, policies_count, now}` — never shells out | 404 `VAULT_NOT_CONFIGURED` |
| GET | `/vault/status` | S | — | `{unlocked, checked_at}` (may call the backend) | 404, 502 `VAULT_BACKEND_ERROR` |
| POST | `/vault/unlock` | S (`vault:write`) | exactly the field `unlock.mode` names: `{token}` (Bitwarden: a `BW_SESSION` token from `bw unlock --raw`, whitespace trimmed, verified with `bw status`; never a master password) or `{passphrase}` | `{ok:true, unlocked:true}` | 400 `VALIDATION_FAILED` (wrong field for the mode), 401 `VAULT_UNLOCK_FAILED`, 404 |
| POST | `/vault/lock` | S | — | `{ok:true}` | 404 |
| POST | `/vault/sync` | S | — | `{ok:true, items, groups, synced_at}` | 400 `VAULT_SYNC_UNSUPPORTED`, 409 `VAULT_LOCKED`, 404 |
| GET | `/vault/groups` | S | — | `{data:[{group_id (null = ungrouped), name, path?, item_count, bound_count, policy}], duplicates:[{group_id, name, ids[]}]}` | 409 `VAULT_LOCKED` |
| PUT | `/vault/groups/{group_id}/policy` | S (`vault:write`) | `{access_mode:'manual'|'allow_all'|'reject_all', allow_all_sessions?, session_slug_globs?, authorized_principals?, dashboard_confirm?, require_no_evaluate?, redact_username?, harnesses?: string[]|null}` + `If-Match` (row version); `harnesses`: absent keeps, `null` clears (all harnesses), `[]` allows none (D-48) | `{ok:true, policy}` (`policy.harnesses` present only when set) | 400 `VALIDATION_FAILED` (malformed `harnesses`: ≤ 32 entries of 1–64 characters, no control characters), 404, 409 `CONFLICT` |
| GET | `/vault/items` | S | `group_id?`, `q?`, cursor | `Page<{item_id, name, group_id, login_uris, handle, bound}>` | 409 `VAULT_LOCKED` |
| GET | `/vault/bindings` | S | `group_id?`, `q?`, cursor | `Page<VaultBinding>` — `handle, title, item_name, item_id, group_id, allowed_origins, authorized_principals, authorized_session_slugs, allow_all_sessions, redact_username, require_no_evaluate, dashboard_confirm, harnesses? (present only when set, D-48), created_at, updated_at, version` | 404 |
| PUT | `/vault/bindings/{handle}` | S (`vault:write`) | binding fields (all optional on update; `item_name` required on create; `harnesses?: string[]|null` as for group policies) + `If-Match` | `{ok:true, binding}` | 400 (`VALIDATION_FAILED`, field-level for `harnesses`), 404, 409 `CONFLICT` |
| GET | `/vault/harnesses` | S | — | `{data:[{harness, label, declared, sessions, last_seen_at}], principals, window:{since, until}, now}` — the harness picker's data (D-48): every distinct (launch harness, launch declared name) of sessions created in the last 30 days, plus open connections (`sessions: 0`), most recent first; `principals` = distinct session owners in the window (the shared-principal warning) | 404 |
| DELETE | `/vault/bindings/{handle}` | S (`vault:write`) | — | `{ok:true, removed}` | 404 |
| POST | `/vault/bindings/resolve` | S | `{url, session_slug?, principal?, harness?, harness_declared?}` — `harness` a harness slug (`[a-z0-9-]`, `unknown` included), `harness_declared` the exact declared name (1–64 characters); a declared name alone is normalised into `harness` as a declared signal would be (D-48) | `{would_fill:[handle], blocked:[{handle, reason, rule?}], harness_lists_unchecked:[handle]}` — server-side dry run of the fill gates in the broker's order (group `reject_all` → principal → slug → harness → origin; the evaluate gate is not applied). Subject parts are checked only when given. With a harness, a refusal by a harness list is `reason: 'harness_not_allowed'` with `rule: 'binding'|'group'`, from the broker's own `checkHarnessRules`; without one no list is checked and `harness_lists_unchecked` names the bindings whose binding or group list would have applied (empty when a harness was given). Operator-only output | 400 `VALIDATION_FAILED`, 404 |
| GET | `/vault/log` | S | filters `result[]`, `origin_check[]`, `evaluate` (`on|off`), `session_id`, `entry_name`, `q`, `since`, `until`; sort `ts|entry_name|result|session` | `Page<VaultAccessRow>` | 404 |
| GET | `/vault/export` | S | — | `{version:3, bindings[], policies[]}` JSON (`harnesses` per binding and policy only when set; it round-trips through import, and a document without it imports as all harnesses) | 404 |
| POST | `/vault/import` | S (`vault:write`) | export document; `?mode=merge|replace` | `{ok:true, imported:{bindings, policies}}` | 400 |

### 4.6 Blocklist (D-22)

| Method | Path | Auth | Request | Response |
|---|---|---|---|---|
| GET | `/blocklist` | S | `since?`, `until?` | `{configured, path, loaded_at, patterns:[{pattern, line, hits, last_ts}], skipped:[{line, text, reason}], stats:{attempts, sessions, domains, total_all_time, top_patterns, top_domains}, window, now}` |
| POST | `/blocklist/reload` | S (`blocklist:write`) | — | `{ok:true, patterns, skipped, loaded_at}`; 400 `BLOCKLIST_LOAD_FAILED` (list left unchanged) |
| GET | `/blocklist/attempts` | S | filters `session_id`, `pattern`, `domain`, `source[]`, `q`, `since`, `until`; sort `ts|domain|pattern|session|source` | `Page<BlockedRequestRow & {session_slug}>` |

### 4.6.1 Saved logins (auth states)

Snapshots agents saved with `save_storage_state` / `save_full_profile` (02 §6). Session artifacts, so they reuse the `sessions:*` scopes. Never expired automatically.

| Method | Path | Auth | Request | Response |
|---|---|---|---|---|
| GET | `/auth-states` | S | — | `{data:[{name, kind:'storage'\|'profile', owner, size, saved_at, source_session_id, source_session_slug}], now}` every principal's, newest first; `source_session_slug` is `null` once the session's record is gone |
| DELETE | `/auth-states/{owner}/{name}` | S (`sessions:write`) | — | `{ok:true, deleted: AuthStateRow}`: payloads, identity seed and manifest; sessions already restored keep running; one `operator_actions` row (`action:'delete'`, `resource_kind:'auth_state'`, `resource_id:'<owner>/<name>'`, details `{owner, name, kind, size, source_session_id}`); 404 `AUTH_STATE_NOT_FOUND`; 400 for a name outside the auth-state name rule |

Every save and delete publishes `auth_state.changed` on the `auth-states` topic (§6.6).

### 4.7 System, config, logs

| Method | Path | Auth | Request | Response |
|---|---|---|---|---|
| GET | `/system` | S | — | `{version, transport, uptime_ms, started_at, host, port, admin, capacity:{live, max, max_source:'config'|'derived', browsers}` (`browsers`: exclusive sessions plus starting or running template hosts, what `max` bounds; `live` counts sessions including virtual ones, spec 13 §6.3, D-56)`, open_attention, active_screencasts, realtime:{connections}, allow_evaluate, persistence_mode, stealth:{profile, driver, cors_preflights?:'enforced'|'pending'|'refused', fingerprint, humanize, captcha}, vault:{enabled, backend}, blocklist:{configured, path, patterns}, retention:{days, bytes, last_run_at, last_result, next_run_at, pruned_rows, artifacts_pending}, storage:{db_bytes, schema_version, min_reader_version, migrations:[{version, name, applied_at, duration_ms, app_version}], dropped_writes_total, write_queue_depth, last_backup_at, backups_count}, otel:{enabled, endpoint, protocol}, degradations:[SystemEvent], now}` plus `auth_mode:'off'|'token'` (the `auth` key: `token` requires a bearer on `/mcp`), `runtime:{bun, sqlite, playwright, patchright, chromium}`, `data_dir`, `mcp:{connections}`. `runtime.patchright` is the version of the driver (the only one, D-65). `runtime.playwright` is kept for `/api/v1` compatibility and marked deprecated: it is a deprecated alias of `runtime.patchright` (the same string, `unknown` when that is `null`; Patchright's major.minor tracks Playwright's, its patch number is its own); clients read `patchright`. `stealth.driver` is always `patchright`. `runtime.chromium` is the version of the Chromium build Patchright launches (`browsers.json` of `patchright-core`; `bundledChromiumVersion()`), reported only when the boot probe found that executable (the same check as `health.checks.browser`); `null` means the binary is missing. Backup timestamps (`last_backup_at`, backup `created_at`) are integer epoch ms (filesystem mtimes are floored). Additive `browser?:{default_channel, sandbox_mode, running_as_root, channels:[{channel, label, source:'bundled'|'installed', installed, version, executable, sandbox:'sandboxed'|'unavailable'|'unknown', sandbox_reason}]}` (D-26, D-27): the browsers found on the host (detected once, on the first request, with the same lookup `init` and `doctor` use) and each executable's sandbox verdict, read live from the sandbox policy (`unknown` until a launch or the `sandbox=on` boot check decided; `sandbox_reason` is Chrome's own sentence) |
| GET | `/system/config` | S | — | `{keys:[{key, value, source:'default'|'env'|'env(otel)'|'file'|'cli'|'derived', refs?, template?, shadowed:[{source, value, refs?}], secret}]}` — secret values `"[REDACTED]"`. `refs` lists the `{env:NAME}` references a config-file value used, `[{scheme:'env', ref, from:'value'|'default', at?}]`; `template` is the value as written in the file, never present when `secret`. `secret` is decided per run: keys flagged secret, plus keys whose value came through a reference with a credential-looking name (08 §3.1) |
| GET | `/system/realtime` | S | — | `{connections:[{connection_id, principal, connected_at, last_seen_at, topics, screencasts, buffered_bytes, dropped_frames, messages_out}]}` |
| GET | `/system/mcp/connections` | S | `limit` 1..200 (default 50), `offset` ≥ 0 (default 0) | `{connections:[McpConnectionRow], live, total, now}` — live connections first (most recently seen first), then recent closed ones; skips `offset` rows of that order and returns up to `limit`; `live` counts open rows and `total` every stored row, so a client pages with `offset` += `limit` while `offset < total`. `McpConnectionRow` = `connection_id, transport, principal, live, harness, harness_label, harness_source, harness_declared? (the raw declared name, D-48), model, model_source, workspace, client_name, client_version, client_title, protocol_version, user_agent, ip, connected_at, last_seen_at, closed_at, sessions, conflicts:[{source, value, harness}], meta:{…}` (02 §1.4; rows written before schema v3 read their harness from the stored header value, else `unknown`) |
| GET | `/system/public-url` | S | `refresh` (bool: run the check now instead of returning the cached result, cached 60 s) | `{configured, url, local_url, host_trusted, outcome:'ok'|'elsewhere'|'login'|'unreachable'|'unset', detail, status_code, checked_at, insecure}` — the check of 08 §5.8 (`insecure`: `http:` on a non-loopback host) |
| PATCH | `/system/log-level` | S (`system:write`) | `{spec:'info,sessions=debug'}` | `{ok:true, effective}` |
| GET | `/system/events` | S | `since?`, `severity[]?` | `Page<SystemEvent>` (degradations; 10 §system_events) |
| GET | `/logs` | S (`logs:read`) | `dir` (`desc` default \| `asc`), `cursor`, `after_seq`, `level[]` (exact set), `module[]` (root prefix), `session_id`, `trace_id`, `request_id`, `q`, `since`, `until`, `limit` 1..1000 (default 200) | `Page<LogRecord>` + `latest_seq` from the ring buffer (5 000 records). `dir=desc`: newest matching records first, `next_cursor` pages to **older** records (`null` when none are left); `dir=asc`: oldest held first, the cursor pages to newer. A cursor is bound to the `dir` that minted it (other `dir` → 400 `VALIDATION_FAILED`). `after_seq`: only records with `seq > after_seq` (reconnect gap fill, echoed in `applied.filters`). `latest_seq` is the newest `seq` assigned (0 when empty). In `LogRecord`, `trace_id`, `span_id`, `request_id`, `session_id`, `principal`, `transport` and `err` are absent, never `null`; misfit values move to `fields.<key>`; `err` is always a serialized error |
| GET | `/logs/export` | S | same filters (no paging), `Accept: application/x-ndjson` | streamed, oldest first |
| GET | `/openapi.json` | P | — | OpenAPI 3.1 document |
| GET | `/docs` | P when admin, else 404 | — | reference UI |

### 4.8 Notifications and preferences

| Method | Path | Auth | Request | Response |
|---|---|---|---|---|
| GET | `/notifications` | S | `read` (`all|unread|read`), `type[]`, `category[]` (`type` and `category` are one facet: a row matches when its type or its category is selected; either alone filters as usual; the inbox's Reports chip is `category=reports`, D-45), `since`, `until`, `sort` (`updated_at` default \| `created_at`), cursor | `Page<Notification>` + `unread_count`. `Notification` = `notification_id, principal_id, type, title, body, session_id, session_slug, target, source_event_id, created_at, updated_at, count, read_at, dismissed_at, kind, category, severity, state, revision, thread` (the last six classify the row by the notification contract, §9; rows from before schema v5 read values derived from `type`); `session_slug` is `null` without a session; `count ≥ 1` is the number of folded occurrences; `updated_at` is the latest occurrence (= `created_at` when `count` is 1). `since`/`until` filter on the sort column and cursors are bound to it, so a growing group moves to the top. `unread_count` counts rows (a group of 12 errors counts 1) |
| POST | `/notifications/{notification_id}/read` | S | — | `{ok:true}` |
| GET | `/notifications/reports` | S (`notifications:read`) | `kind[]` (`digest.daily`, `digest.weekly`, `report.anomaly`), `channel` (a channel id: reports with a delivery to it; `in-app`: reports that reached no channel), `since`, `until` (on `created_at`), cursor, `limit`, `total` | `Page<ReportItem>` newest first — the in-app copies of reports (§9.7, D-45) whatever their inbox state: `ReportItem = {notification: Notification, report: {window: {since, until}, time_zone, late, skipped, manual} \| null, channels: [{channel_id, name, kind, status, reason}]}` (`channels`: the channels its channel copies were addressed to, from their delivery rows, with the latest status of each; a channel removed since, or delivery rows pruned after 30 days, leave it out) |
| GET | `/notifications/reports/{notification_id}` | S (`notifications:read`) | — | `{report: ReportItem, message: NotificationMessage}` (the in-app copy's current message, `full` level) | 404 `REPORT_NOT_FOUND` (unknown, pruned, or not an in-app report copy) |
| GET | `/notifications/report-settings` | S (`notifications:read`) | — | `{settings: ReportSettings, host_time_zone, reports: ChannelReports}` — `ReportSettings = {digest?: DigestRule, anomaly?: AnomalyRule, time_zone?: IANA}` (the in-app schedule, D-45; `{}` = off, the default); `reports` is the same view as a channel's (`next_at`, the watch's `next_check_at` and active checks) |
| PUT | `/notifications/report-settings` | S (`channels:write`) | `{settings: ReportSettings}` (validated like channel rules: a known zone, `day` only for weekly, `weekdays_only` only for daily) | the GET body. A changed schedule re-arms from now (no late digest from an edit) | 400 `VALIDATION_FAILED` |
| POST | `/notifications/read-all` | S | — | `{ok:true, updated:n}` |
| DELETE | `/notifications/{notification_id}` | S | — | `{ok:true}` (dismiss) |
| POST | `/notifications/dismiss-all` | S | — | `{ok:true, updated:n}` |
| GET | `/me/preferences` | S | — | `{preferences: Preferences, updated_at}`. Known keys: `notifications {toasts, types}`, `saved_views`, `page_defaults`, `sidebar`, `default_page_size`. The dashboard reads only `notifications.*` (toast preferences follow the operator across devices); sidebar state and page size are per-device (`localStorage`) or per-URL, and the theme is per-device |
| PUT | `/me/preferences` | S (`preferences:write`) | `{preferences}` (≤ 64 KiB, zod-validated known keys, unknown keys rejected) | `{ok:true, updated_at}` |
| GET | `/search` | S | `q` (≥ 2 chars), `limit` ≤ 20 | `{sessions:[{session_id, slug}], tools:[name], vault_handles:[handle], patterns:[pattern]}` — command-palette entity search |

### 4.8.1 Notification channels (D-33, D-37, D-38, D-39, D-41, D-42, D-43, D-44; §9.5, §9.6, §9.7)

`ChannelView` = `channel_id, name, kind, mode, source ('db'|'startup'), status ('active'|'paused'|'broken'), target (non-secret coordinates, per kind §9.5), target_hint (a short, lossy rendering for lists: "chat …3456", "ntfy.sh/bh-…", "discord webhook"), secret_refs ({param: ENV_NAME}), secrets ([{param, env, set}]: whether each named variable is set, never its value), rules (NotificationChannelRules), capabilities, ready (the adapter could be built), problem (why not: "BH_TG_TOKEN is not set"), failure_count, last_error, last_ok_at, last_failure_at, created_at, updated_at, stats {sent_24h, failed_24h, suppressed_24h, pending, last_delivery_at, last_status}, connection, reports` — `reports` is `{time_zone (the effective IANA zone: rules.time_zone or the host's), host_zone (whether it is the host's), digest: {every, at, day, next_at (the next scheduled time, epoch ms), last_until (the end of the last window handled, or null)} | null, anomaly: {next_check_at, active: [{check, since, value, threshold}]} | null}` (§9.7); `connection` is the state of the channel's press listener (§9.6: `{state: 'connecting'|'connected'|'reconnecting'|'offline', since, detail}`), `null` when the channel receives no presses (act buttons off, or a platform without them). No response ever carries a secret value; requests carry only environment variable names (`SecretEnvName`: not `BROWSERHIVE_*`), and a body that looks like it holds a secret value where a name belongs is a 400 `VALIDATION_FAILED` that never echoes it.

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/channels` | S (`channels:read`) | — | `{data: ChannelView[], now, host_time_zone}` (dashboard channels and startup channels, by name; `host_time_zone` is the zone a channel without `rules.time_zone` uses, §9.7) | — |
| POST | `/channels` | S (`channels:write`) | `ChannelInput {name, kind, mode?, target, secret_refs, rules?}` (kinds `telegram`, `discord` (mode `webhook` or `bot`), `ntfy`, `webhook`) | 201 `{channel: ChannelView}` | 400 `VALIDATION_FAILED` (a Telegram TTL above 47 h, an unknown target key, a missing required secret, a secret of the other Discord mode, act buttons on Discord webhook mode or on ntfy without a reply topic, an allow-list entry that is not a numeric user id, an allow-list on ntfy), 409 `CHANNEL_NAME_TAKEN`, 400 `CHANNEL_KIND_UNAVAILABLE` (the reserved platforms, until they ship) |
| GET | `/channels/{channel_id}` | S (`channels:read`) | — | `{channel: ChannelView}` | 404 `CHANNEL_NOT_FOUND` |
| PATCH | `/channels/{channel_id}` | S (`channels:write`) | partial `ChannelInput` (not `kind`). The allow-list is edited here, as `rules.allow_list` (a full rules object replaces the stored one); switching the Discord `mode` sends the other mode's `secret_refs` and `target` and keeps the rules | `{channel}` | 404, 409 `CHANNEL_READ_ONLY` (a startup channel: it is edited with its flag), 409 `CHANNEL_NAME_TAKEN` |
| DELETE | `/channels/{channel_id}` | S (`channels:write`) | — | `{ok:true}` (the channel's delivery log goes with it) | 404, 409 `CHANNEL_READ_ONLY` |
| POST | `/channels/{channel_id}/pause` | S (`channels:write`) | — | `{channel}` (pending jobs become `suppressed: channel_paused`; allowed on startup channels, and the pause survives restarts) | 404 |
| POST | `/channels/{channel_id}/resume` | S (`channels:write`) | — | `{channel}` (`active`, consecutive failures reset; also how a `broken` channel is retried) | 404 |
| POST | `/channels/{channel_id}/test` | S (`channels:write`) | — | `{ok, delivery: DeliveryRow, error?: {code, message}}` — sends a `test` notification (system · info) through the adapter now, outside the outbox queue, and records it in the delivery log; the message carries an "Open dashboard" link (the human `publicUrl` proof). Rate-limited 10/min | 404, 409 `CHANNEL_NOT_READY` (no adapter: a variable is unset) |
| POST | `/channels/{channel_id}/digest` | S (`channels:write`) | `{send: boolean}` (default `false`) | `{preview: ChannelPreview, window: {since, until}, empty: boolean, sent: boolean, ok: boolean, delivery: DeliveryRow \| null, error: {code, message} \| null}` — builds the channel's report for the period that ends now (a day, or a week for a weekly digest) from real data at the channel's content level and time zone; `send: false` only previews it (pure); `send: true` also sends it at once through the adapter, outside the queue, as a `manual` report (even when the period is empty; the schedule and its cursor are not touched) and records it in the delivery log. Rate-limited 12 calls a minute (a preview and a send count one each) | 404, 409 `CHANNEL_NOT_READY` (sending without an adapter) |
| POST | `/channels/preview` | S (`channels:read`) | `{channel_id}` or a draft `{kind, mode?, target?, secret_refs? (variable names only; anything else is ignored), rules?}`, plus `sample` (`attention`, `attention-resolved`, `vault-confirm`, `tool-errors`, `crash`, `degraded`, `test`, `digest`, `anomaly`; the two report samples use fixed sample figures, built like a real report at the channel's content level, time zone and schedule) | `ChannelPreview {kind, mode, sample, capabilities, message (as the channel receives it: content level, image rule, degrade), requests: [{method, path, body}] (the platform request(s) the renderer produces, with every secret replaced by its variable name), notes[]}` — **pure, sends nothing**; the dashboard's mocks draw from `requests` | 404 |
| GET | `/channels/deliveries` | S (`channels:read`) | filters `channel_id`, `notification_id`, `status[]`, `op[]`, `kind[]` (notification kind), cursor (`seq`), `limit` | `Page<DeliveryRow>` newest first — `seq, channel_id, channel_name, channel_kind, notification_id, notification_kind, notification_title, revision, op, status, reason, attempts, next_attempt_at, last_error, duration_ms, message_ref, created_at, updated_at, report` (`report` is the report's `{window: {since, until}, time_zone, late, skipped, manual}` for digests and anomaly alerts, else `null`) | — |
| GET | `/channels/deliveries/{seq}` | S (`channels:read`) | — | `{delivery: DeliveryRow, message: NotificationMessage | null}` — the notification's current message as this channel is shown it (content level and degrade applied: the redacted payload) | 404 `DELIVERY_NOT_FOUND` |
| GET | `/channels/env` | S (`channels:read`) | `names` (csv of `SecretEnvName`, ≤ 16) | `{vars: [{name, set}]}` — whether each variable is set and non-empty in the server's environment; never a value | 400 |
| POST | `/channels/telegram/connect` | S (`channels:write`) | `{token_env, thread?}` | `{connect_id, bot_username, link: 'https://t.me/<bot>?start=<code>', group_link: 'https://t.me/<bot>?startgroup=<code>', expires_at}` — checks the token with `getMe`, then long-polls `getUpdates` for 2 minutes waiting for `/start <code>` in a private chat or a group; one connect per token at a time (a new one cancels the old) | 400, 409 `CHANNEL_NOT_READY` (the variable is unset), 502 `CHANNEL_PLATFORM_ERROR` (Telegram refused the token) |
| GET | `/channels/telegram/connect/{connect_id}` | S (`channels:read`) | — | `{status:'waiting'|'connected'|'expired'|'failed', chat?:{id, title, type}, user?:{id, name}, error?}` — `user` becomes the first allow-list entry (§9.6). The wait shares the bot's update poller when the bot already serves a channel with act buttons (Telegram answers 409 to two concurrent `getUpdates`) | 404 |
| POST | `/channels/discord/bot` | S (`channels:write`) | `{token_env}` | `DiscordBotInfo {application_id, bot_id, bot_username, invite_url, guilds: [{id, name}]}` — checks the bot token (`GET /users/@me`, `/applications/@me`), builds the invite link with the minimal permissions (`52224`: View Channel, Send Messages, Embed Links, Attach Files; scope `bot`) and lists the servers the bot is in | 400, 409 `CHANNEL_NOT_READY` (unset variable), 502 `CHANNEL_PLATFORM_ERROR` |
| POST | `/channels/discord/channels` | S (`channels:write`) | `{token_env, guild_id}` | `{channels: [{id, name, type: 'text'|'announcement', category}]}` — the server's text and announcement channels, by position | 400, 409, 502 |
| POST | `/channels/discord/connect` | S (`channels:write`) | `{token_env, channel_id}` | `{connect_id, expires_at}` — the bot posts a message with a "This is me" button in the channel and waits up to 2 minutes (over the gateway) for the press that names the operator's Discord account; the message is deleted afterwards | 400, 409, 502 |
| GET | `/channels/discord/connect/{connect_id}` | S (`channels:read`) | — | `{status:'waiting'|'connected'|'expired'|'failed', user?:{id, name}, error?, expires_at}` — `user` becomes the first allow-list entry | 404 |
| GET | `/channels/actions` | S (`channels:read`) | filters `channel_id`, `notification_id`, `outcome[]`, cursor (`seq`), `limit` | `Page<ActionRow>` newest first — `seq, at, channel_id, channel_name, channel_kind, notification_id, notification_title, action_id, action_label, op, actor ('telegram:<id>', 'discord:<id>', 'ntfy:topic-b'), actor_name, outcome ('done'|'failed'|'not_allowed'|'used'|'expired'|'stale'|'wrong_channel'|'disabled'), detail` (the audit of act-button presses, §9.6; never a token) | — |

### 4.8.2 Session templates and site packs (spec 13)

The `/templates` routes (templates, sites, recording, re-login, probes, hosts, parked pages, checkpoints, versions, access tester) and the `/site-packs` routes (catalog with provenance and follow settings, diff, download, apply, reject, revert, pin, follow, approve-local, enable, check, reload, import, change history, strategies) plus `GET /site-packs/guard-hits` are specified in spec 13 §11.1 with their scopes (`templates:*`, `sitepacks:*`), bodies and errors. `/attention` (§4.4) also lists and resolves `security_intercept` requests (`kind: 'security_intercept'`, D-54); `GET /sessions/{id}/timeline` gains the kind `guard`. `GET /sessions` gains the facet `templates` and the sort key `template`, and `SessionSummary` gains `template?` and `sealed?` (above).

### 4.9 Client errors

| POST | `/client-errors` | S | `{message, stack?, route, user_agent, build}` (rate-limited 30/min) | 204 |

### 4.10 Resource naming and shape rules

Rules that shape the reference above; new routes MUST follow them.

| Rule | Applied as | Why |
|---|---|---|
| One port, one prefix | every admin route is under `/api/v1`, the WS at `/api/v1/ws`, the dashboard at `/` with History-API routing, the trace viewer at `/trace-viewer/*` | D-02; the dashboard and its API are same-origin |
| Explicit verbs for side effects | `POST /sessions/{id}/data-dir/reveal`, `/terminate`, `/archive`, `/unarchive`, `/blocklist/reload` | a `POST` to a noun is ambiguous in the OpenAPI document and the audit log |
| Detail plus sub-collections, never embedded arrays | `GET /sessions/{id}` returns `counts`; tool calls, pages, attention, vault access, blocked requests, screenshots and the merged `/timeline` are paginated sub-collections | detail responses stay small and every list gets cursors, filters and facets (§5) |
| One name per resource | navigation history is `pages` in REST and WS (the dashboard labels it "Websites"); vault folders are backend-neutral `groups` with `null` for ungrouped | topics are 1:1 with resources (D-10); backends other than Bitwarden have no folders (D-14) |
| Generic grants | `POST /auth/grants {route, resource_id}` issues the token for `trace.zip?grant=` and screenshot links | one mechanism for every link opened where a cookie cannot be sent |
| Bulk with per-item results | `/sessions/bulk`, `/attention/bulk`, `/vault/confirm/bulk` with `Idempotency-Key` | a partial failure must not hide the successes |
| Enumerated decisions | `decision: 'resolve'\|'reject'`, `'approve'\|'deny'` | a typo is a 400, never an accidental rejection |
| Backend-neutral unlock | `GET /vault` describes `unlock {required, mode, hint}`; `POST /vault/unlock` takes exactly the field the mode names (`{token}` or `{passphrase}`); `POST /vault/lock` | the dashboard renders one generic form for any backend (D-14) |
| Optimistic concurrency | `If-Match` on bindings and group policies, 409 `CONFLICT` with `details.current_version` | two operators editing one binding never silently overwrite each other (D-07) |
| Time windows | `since`/`until` epoch ms on every time-based list and aggregate | one grammar for every window (§5) |

---

## 5. Collection conventions

- Envelope for every list: `{ data: T[], page: { next_cursor: string|null, prev_cursor?: string|null, limit: number, total?: number }, facets?: Record<string, {value, count}[]>, applied: { filters: Record<string, unknown>, sort: { key, dir } }, meta: { now: number } }`.
- Cursors are keyset `(ts|created_at, id)` encoded as base64url JSON, opaque to clients, validated server-side (a cursor from another resource → 400). `total` is returned when `?total=true` (a separate COUNT with the same WHERE), otherwise omitted.
- `limit` default 50, max 500; each resource declares its filter spec and sort keys in contracts; unknown filter/sort keys → 400 `VALIDATION_FAILED` with the offending field, never silently dropped. Multi-value filters are repeated params (`?state=live&state=paused`) or comma lists; both parse.
- `since`/`until` are epoch ms; when both absent the resource's declared default window applies and is echoed in `applied`.
- Free-text `q` uses `LIKE` with `%`/`_` escaped.
- Weak ETags on all JSON GETs (hash of body); `304` on match.
- Bulk endpoints require `Idempotency-Key` (UUID, 24 h memory), replay returns the original result.
- Export endpoints negotiate on `Accept` and stream; rows capped per resource; `X-Truncated: true` when capped.

---

## 6. WebSocket protocol (D-10)

### 6.1 Handshake

`GET /api/v1/ws` with `Sec-WebSocket-Protocol: browserhive.v1`. The upgrade runs middlewares 1–9 (cookie or bearer; Origin gate). If authentication fails the server **completes the upgrade and immediately closes with 4401** so browsers see the code: an HTTP 401 on the upgrade request surfaces in the browser only as close code 1006, which a client cannot tell apart from a network failure and would retry forever. Missing/unknown subprotocol → close 4406. Password-change pending → close 4403.

### 6.2 Envelope

Text frames are JSON:

```ts
{ v: 1, kind: 'event'|'reply'|'error'|'stream', seq: number, ts: number, topic?: string, corr?: string, payload: unknown }
```

Binary frames carry screencast data (§6.5). Inbound frames > 16 KiB → error `PAYLOAD_TOO_LARGE`; 5 protocol violations → close 4400.

### 6.3 Client → server

| type | payload | reply |
|---|---|---|
| `subscribe` | `{topic, cursor?: number}` | `reply {topic, from, to, complete}`; `complete:false` means the cursor fell outside the buffer → client re-seeds from REST (`resync_required`) |
| `unsubscribe` | `{topic}` | `reply {ok}` |
| `command` | `{name, params}` with `corr` | `reply {result}` or `error` with the same `corr` |
| `ping` | — | `reply {pong, ts}`; slides the operator session |

Commands (`name` → params → scope): `screencast.start {session_id, max_width?, max_height?, quality?}` → `sessions:read` (`quality` is accepted and ignored: one stream serves every viewer of a session, so JPEG quality is `--screencastQuality`, §6.7); `screencast.stop {session_id}`; `screencast.set_size {session_id, max_width, max_height}`; `input {session_id, input: LiveInput}` → `sessions:takeover` (gated on an open attention request **per message**; refusal is `error INPUT_NOT_PERMITTED`, the socket stays up; every accepted input is audited as `operator_actions` rows with `action: 'input'`, coalesced per second per session and principal — `details: {inputs, mouse, key, touch, via: ['ws'|'rest'], window_ms}`, `occurred_at` = the window's first input, counts only, never keys, text or coordinates (takeover is how an operator types a password); REST `POST /sessions/{id}/input` shares the path, and shutdown flushes the open window); `session.set_viewport {session_id, width, height}` → `sessions:write` (not attention-gated, D-10); `logs.tail {level?, module?}` → `logs:read` (alias for subscribing `logs` with a filter; `level` is a **minimum** level and `module` a root prefix, whereas REST `level` is an exact set).

Ordering: `screencast.start`, `screencast.stop` and `screencast.set_size` from one connection are queued per session in arrival order before any await (`WsConnection.serial`), so a back-to-back `start → stop → start` (React StrictMode) always applies in that order; other commands, including `input`, are not queued. `screencast.start` replies `screencast.started {ordinal}` or fails with `SCREENCAST_FAILED {session_id, reason}` (retryable `backoff`), `SESSION_NOT_FOUND` or `SESSION_NOT_AVAILABLE`; `INTERNAL_ERROR` is not an expected outcome. `screencast.set_size` replies `ok` (same size = no-op) and is usually followed by a fresh frame. Unexpected command failures (non-`AppError` or `INTERNAL_ERROR`) are logged at `error` as `ws command failed` with `module: ws.hub`, `command`, `session_id`, `connection_id`, `ref` (equal to the `details.ref` the client received) and `err`; expected refusals log at `debug` as `ws command refused` with `code`.

`LiveInput`: `{type:'mouse', action, x, y, button?, clickCount?, deltaX?, deltaY?, modifiers?}` | `{type:'key', action, key?, code?, text?, windowsVirtualKeyCode?, modifiers?}` | `{type:'touch', action, points[]}` (mapped to `Input.dispatchTouchEvent`).

### 6.4 Server → client

- `hello {epoch, cursor, protocol:'browserhive.v1', server_version, now}` first frame after upgrade (a `reply`-kind frame without `corr`). `epoch` changes on every daemon start; a client holding a cursor from another epoch must re-seed.
- `event {topic, seq, payload}`; `reply {corr, ...}`; `error {corr?, code, title, details?}`.
- Feed guarantees: ordered by `seq`, at-least-once within the buffer, buffer bounded by count 10 000 / 8 MiB / 5 minutes (whichever first). Screencast: latest-wins, never buffered. The `logs` topic is live only: no replay or resume, droppable under backpressure, and its frame envelope `seq` is the feed head (use `record.seq`, the ring sequence); clients fill a reconnect gap with `GET /logs?dir=desc&after_seq=<max record.seq>`.
- Heartbeat: client pings every 20 s; server reaps sockets silent for 60 s (close 1001); server also sends `event {topic:'system', payload:{type:'tick'}}` every 30 s so proxies keep the socket open.
- Backpressure: feed sends check the raw socket's send status; if `bufferedAmount > 4 MiB` for 10 s the connection is closed with 1013 and a `system.degraded` is recorded; screencast frames are dropped while `bufferedAmount > 1 MiB`.
- Credentials are re-checked after the upgrade: an operator session on every command (§3.3: logout and revocation close its sockets at once), an API token by revocation (`auth.token_revoked` closes every socket it opened, at once) and by expiry (its `expires_at` closes the socket at the next command or the next sweep, every 15 s). Each closes with 4401.
- Close codes: 4401 unauthenticated/expired/revoked, 4403 password change required, 4400 protocol error, 4406 bad subprotocol, 1013 overloaded, 1001 going away/stale.

### 6.5 Screencast binary frame

`[0..3] magic "BHSC"`, `[4..7] session ordinal (u32, assigned in the `screencast.start` reply)`, `[8..11] seq u32`, `[12..13] width u16`, `[14..15] height u16`, then JPEG bytes. `width`/`height` are the page's device (CSS) size from the CDP metadata, not the JPEG pixel size (after `set_size 640×360` the JPEG is scaled but the header still says 1280×720); clients draw from the decoded bitmap size. Metadata (`device_width`, `device_height`, `page_scale`, `offset_top`) arrives once per size change as `event {topic:'screencast:<id>', payload:{type:'meta', ...}}`.

### 6.6 Topics and payloads

| Topic | Event types → payload |
|---|---|
| `sessions` | `session.opened` `{session: SessionSummary}`, `session.updated` `{session}` (state, url, lease or any live counter changed; coalesced 250 ms per session), `session.closed` `{session_id, closed_at, reason}`, `session.removed` `{session_id, action:'archived'|'unarchived'|'deleted', at}` |
| `session:<id>` | all of the above for that id plus `tool.called` `{row: ToolCallRow, has_detail}`, `page.visited` `{row: PageRow}`, `screenshot.captured` `{row}`, `vault.access` `{row}`, `blocklist.hit` `{row}`, `attention.*`, `vault.confirm.*`, `session.warning` `{code, message, details}` |
| `attention` | `attention.created` `{request: OperatorRequestRow}`, `attention.resolved` `{request}` |
| `vault.confirm` | `vault.confirm.created`, `vault.confirm.resolved` `{request}` (deny reason included for operators) |
| `vault.config` | `vault.binding.changed` `{handle, action}`, `vault.policy.changed`, `vault.lock_state` `{unlocked}` |
| `vault.access` | `vault.access` `{row}` fleet-wide (scope `vault:read`), so the unfiltered vault log updates live; also published on `session:<id>` |
| `pages` | `page.visited` `{row}` fleet-wide (scope `sessions:read`), so overview and websites views update live; also published on `session:<id>` |
| `blocklist` | `blocklist.hit` `{row}`, `blocklist.reloaded` `{patterns, skipped}` |
| `auth-states` | `auth_state.changed` `{owner, name, action:'saved'\|'deleted'}` (scope `sessions:read`); the dashboard refetches `GET /auth-states` |
| `system` | `system.degraded` `{event: SystemEvent}`, `system.recovered`, `tick`, `capacity` `{live, max, browsers}` (`browsers` from spec 13, D-56), `retention.completed` |
| `channels` | `channel.changed` `{channel: ChannelView}` (created, edited, paused, resumed, broken, or its stats moved), `channel.removed` `{channel_id}`, `delivery.updated` `{delivery: DeliveryRow}` (a job enqueued or its status changed; the live delivery log), `action.recorded` `{action: ActionRow}` (an act-button press was audited, §9.6) — scope `channels:read`; `channel.changed` also fires when a channel's press listener changes state |
| `templates` | spec 13 §11.3: `template.changed`, `template.removed`, `template.host`, `template.health`, `template.version` — scope `templates:read` |
| `site-packs` | spec 13 §11.3: `site_pack.changed`, `site_pack.pending`, `site_pack.status` — scope `sitepacks:read` |
| `notifications` | `notification.created` `{notification}` (first occurrence), `notification.updated` `{notification}` (the full row: a group grew — `count`, `title`, `body`, `updated_at`, `source_event_id`, `revision` changed — a lifecycle revision changed `state` and `revision` (`updated_at` unchanged), or it was read/dismissed; clients upsert by `notification_id` and re-position by `updated_at`) |
| `logs` | `log.record` `{record}` (droppable, live only) |
| `screencast:<id>` | `meta`, `started`, `stopped`, `failed {code}` |

Every event is produced by the app-level event bus (01 §5); the hub only maps bus events to topics.

### 6.7 Live view

`LiveView` (`interface/ws/live-view.ts`) keeps one CDP bridge per session, created lazily on the first `screencast.start`: `Page.startScreencast {format:'jpeg', quality, maxWidth, maxHeight, everyNthFrame:1}` where `maxWidth/maxHeight` are the **largest** requested by any viewer and `quality` defaults to 70 (`--screencastQuality`). Each `Page.screencastFrame` is acked and fanned out.

- **Serialisation.** Join, leave, resize, the grace stop, tab retarget and session close for one session run on one queue (`KeyedSerial`); `removeViewer` never rejects and `screencast.stop` awaits it.
- **Join.** A viewer is registered only after its start succeeds; a failed start removes it, tears the bridge down and throws `SCREENCAST_FAILED`; the next start opens a fresh bridge. On the wire the reply and `started` go out first, then `meta`, then a frame; meta is tracked per viewer, so every viewer gets `meta` before its first frame. A viewer joining a running stream gets `meta` and the last frame immediately, with no restart.
- **First frame.** After every (re)start (first join, `set_size`, a leave that shrinks the size, tab retarget) and whenever no frame exists yet, `captureFrame(quality)` (`Page.getLayoutMetrics` + `Page.captureScreenshot {format:'jpeg', quality}`, metadata from `cssVisualViewport`) pushes `meta` + a frame with a real header, so a static page is never blank. The capture is discarded if a real screencast frame arrived first and abandoned after `INITIAL_FRAME_TIMEOUT_MS` = 3 s; it runs outside the session queue.
- **Resize.** A size change on a running stream is `Page.stopScreencast` then `Page.startScreencast` (Chromium refuses a second start); the bridge records the new size only after success. A CDP failure becomes `SCREENCAST_FAILED`, tears the bridge down and sends every viewer of that stream `failed {code:'SCREENCAST_FAILED', message}`, after which the server has dropped them and clients send a fresh `screencast.start`.
- **Tab follow.** Each bridge records its `tabId` and subscribes to `TabRegistry.onActiveChange` (fires on `switch_tab`, `new_tab`, the active tab closing and the first tab). On a change it re-targets inside the session queue: tear down the old CDP session, open one on the active page, carry the viewers over (same ordinal, `seq` continues), restart at the same size, re-send `meta` and prime a frame. With no viewers it only tears down. Operator input goes to the active tab. If the last tab closes, the bridge stays on the dead page until the session closes.
- **Teardown.** The last viewer leaving stops the screencast and detaches after a 5 s grace (`SCREENCAST_GRACE_MS`, re-checked inside the queue). Bridges are torn down on session close. `LiveView` logs `screencast failed` at `warn` with the CDP error when it tears a stream down. After an accepted mouse input the humanize cursor tracker is resynced. If the session is `crashed`/`closed`, viewers receive `stopped {reason}`.

---

## 7. Data model (schema v8)

All tables in `browserhive.db` (D-24). Conventions: `TEXT` ids, epoch-ms `INTEGER` columns suffixed `_at`/`_ts`, durations `_ms`, sizes `_bytes`, booleans `INTEGER CHECK IN (0,1)`, enums `TEXT CHECK (col IN (...))` generated from `contracts/enums`, every `session_id` FK `ON DELETE CASCADE`. `WITHOUT ROWID` on tables with a TEXT primary key that are never scanned in insertion order.

```sql
-- infrastructure
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL, duration_ms INTEGER NOT NULL, app_version TEXT NOT NULL);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;   -- min_reader_version, instance_id, created_at

-- identity
CREATE TABLE principals (principal_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('operator','agent','service')), display TEXT NOT NULL, tenant_id TEXT, must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, disabled_at INTEGER) WITHOUT ROWID;
CREATE TABLE credentials (credential_id TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES principals(principal_id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('password','api_token')), public_prefix TEXT, secret_hash TEXT NOT NULL, display TEXT, scopes_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, expires_at INTEGER, last_used_at INTEGER, revoked_at INTEGER) WITHOUT ROWID;
CREATE INDEX idx_credentials_prefix ON credentials(public_prefix) WHERE revoked_at IS NULL;
CREATE INDEX idx_credentials_principal ON credentials(principal_id);
CREATE TABLE auth_sessions (auth_session_id TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES principals(principal_id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, user_agent TEXT, ip TEXT, revoked_at INTEGER) WITHOUT ROWID;
CREATE INDEX idx_auth_sessions_principal ON auth_sessions(principal_id) WHERE revoked_at IS NULL;
CREATE TABLE grants (grant_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, auth_session_id TEXT NOT NULL REFERENCES auth_sessions(auth_session_id) ON DELETE CASCADE, route TEXT NOT NULL, resource_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER) WITHOUT ROWID;
CREATE TABLE auth_events (seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, type TEXT NOT NULL CHECK (type IN ('login_success','login_failure','lockout','logout','password_changed','token_issued','token_revoked','grant_issued','session_revoked','unauthorized')), principal_id TEXT, ip TEXT, user_agent TEXT, details_json TEXT, occurred_at INTEGER NOT NULL);
CREATE INDEX idx_auth_events_time ON auth_events(occurred_at);

-- mcp client metadata (self-reported; read by access control only as the narrowing vault guard of D-48)
CREATE TABLE mcp_connections (connection_id TEXT PRIMARY KEY, principal_id TEXT, transport TEXT NOT NULL CHECK (transport IN ('http','stdio')), mcp_session_id TEXT, client_name TEXT, client_version TEXT, protocol_version TEXT, capabilities_json TEXT, agent_name TEXT, model TEXT, harness TEXT, ip TEXT, user_agent TEXT, connected_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, closed_at INTEGER) WITHOUT ROWID;
CREATE INDEX idx_mcp_connections_open ON mcp_connections(last_seen_at) WHERE closed_at IS NULL;
-- v3 (0003-harness-identity): the resolved identity (02 §1.4); `agent_name` stays and is written with `workspace`
ALTER TABLE mcp_connections ADD COLUMN client_title TEXT;
ALTER TABLE mcp_connections ADD COLUMN workspace TEXT;               -- backfilled from agent_name
ALTER TABLE mcp_connections ADD COLUMN harness_source TEXT;          -- env|header|injected_env|url|meta|client_info|user_agent|none (open vocabulary; backfilled 'header' where harness was set)
ALTER TABLE mcp_connections ADD COLUMN model_source TEXT;            -- header|env|meta (backfilled 'header' where model was set)
ALTER TABLE mcp_connections ADD COLUMN harness_conflicts_json TEXT;  -- [{source, value, harness}]
ALTER TABLE mcp_connections ADD COLUMN meta_json TEXT;               -- the capped meta bag
CREATE INDEX idx_mcp_connections_seen ON mcp_connections(last_seen_at, connection_id);
-- v7 (0007-vault-harnesses): the raw declared harness name of the latest resolution (02 §1.4, D-48); NULL when the harness was not declared
ALTER TABLE mcp_connections ADD COLUMN harness_declared TEXT;

-- sessions (state table)
CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY, slug TEXT NOT NULL, owner TEXT NOT NULL, tenant_id TEXT, connection_id TEXT REFERENCES mcp_connections(connection_id) ON DELETE SET NULL,
  engine TEXT NOT NULL DEFAULT 'chromium' CHECK (engine IN ('chromium')), channel TEXT NOT NULL CHECK (channel IN ('chromium','chrome','edge')),
  headless INTEGER NOT NULL CHECK (headless IN (0,1)), incognito INTEGER NOT NULL DEFAULT 0, persistence_mode TEXT NOT NULL CHECK (persistence_mode IN ('memory','persistent','storage-state')),
  disable_evaluate INTEGER NOT NULL DEFAULT 0, vault_enabled INTEGER NOT NULL DEFAULT 1,
  stealth INTEGER NOT NULL, fingerprint INTEGER NOT NULL, humanize INTEGER NOT NULL, identity_json TEXT, proxy_label TEXT,
  state TEXT NOT NULL CHECK (state IN ('reserved','launching','live','paused','draining','closed','crashed')),
  created_at INTEGER NOT NULL, launched_at INTEGER, last_activity_at INTEGER NOT NULL, lease_expires_at INTEGER NOT NULL, lease_paused_at INTEGER,
  closed_at INTEGER, closed_reason TEXT CHECK (closed_reason IN ('user','operator','lease_expired','crash','shutdown','interrupted','launch_failed')),
  archived_at INTEGER, last_url TEXT, launch_ms INTEGER, config_json TEXT NOT NULL
) WITHOUT ROWID;
-- v3: the launch harness, written once at creation; NULL (sessions created before v3) reads `unknown`
ALTER TABLE sessions ADD COLUMN harness TEXT;
CREATE INDEX idx_sessions_harness ON sessions(harness, created_at);
-- v4 (0004-session-browser): what the session's browser actually ran with (D-31), written once the browser has launched
-- (first by the `session.updated` that marks it live, in the `register` phase); a later launch of the same session overwrites it (latest launch wins).
-- NULL = not recorded (sessions created before v4, or whose browser never launched); never backfilled.
ALTER TABLE sessions ADD COLUMN sandboxed INTEGER CHECK (sandboxed IN (0,1));
ALTER TABLE sessions ADD COLUMN browser_version TEXT;                -- NULL also when the driver had no `Browser` object to ask
-- v7 (0007-vault-harnesses): the launch declared harness name, written once with `harness` (D-48); NULL = not declared, or created before v7 (never backfilled)
ALTER TABLE sessions ADD COLUMN harness_declared TEXT;
CREATE INDEX idx_sessions_open ON sessions(state) WHERE closed_at IS NULL;
CREATE INDEX idx_sessions_owner ON sessions(owner, created_at);
CREATE INDEX idx_sessions_created ON sessions(created_at, session_id);
CREATE INDEX idx_sessions_closed ON sessions(closed_at) WHERE closed_at IS NOT NULL;
CREATE INDEX idx_sessions_archived ON sessions(archived_at) WHERE archived_at IS NOT NULL;
CREATE INDEX idx_sessions_lease ON sessions(lease_expires_at) WHERE closed_at IS NULL;

-- ordered event log (feed replay, audit, export). Small payloads; typed tables hold the detail.
CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE, actor_kind TEXT NOT NULL CHECK (actor_kind IN ('agent','operator','system')), actor_id TEXT, occurred_at INTEGER NOT NULL, trace_id TEXT, payload_json TEXT NOT NULL);
CREATE INDEX idx_events_session ON events(session_id, seq);
CREATE INDEX idx_events_type_time ON events(type, occurred_at);
CREATE INDEX idx_events_time ON events(occurred_at);

-- typed fact tables
CREATE TABLE tool_calls (event_id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE, connection_id TEXT, tool TEXT NOT NULL, tab_id TEXT, args_json TEXT NOT NULL, ok INTEGER NOT NULL CHECK (ok IN (0,1)), error_code TEXT, error_message TEXT, result_text TEXT, result_size_bytes INTEGER NOT NULL, duration_ms INTEGER NOT NULL, ts INTEGER NOT NULL, trace_id TEXT, span_id TEXT, seq INTEGER NOT NULL) WITHOUT ROWID;
-- args_json: the arguments after the capture policy and redaction, at most 64 KiB of serialized JSON; larger ones are stored as
-- {"_truncated": true, "bytes": <full size>, "preview": "<prefix of the serialization>"} (D-47). result_text: at most 16 KiB (D-20).
CREATE INDEX idx_tool_calls_session_ts ON tool_calls(session_id, ts, event_id);
CREATE INDEX idx_tool_calls_ts ON tool_calls(ts, event_id);
CREATE INDEX idx_tool_calls_tool_ts ON tool_calls(tool, ts);
CREATE INDEX idx_tool_calls_error ON tool_calls(error_code, ts) WHERE error_code IS NOT NULL;
CREATE TABLE pages (event_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, tab_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT, domain TEXT NOT NULL, category TEXT NOT NULL CHECK (category IN ('public','ip','local','ftp','other')), ts INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX idx_pages_session_ts ON pages(session_id, ts, event_id);
CREATE INDEX idx_pages_ts ON pages(ts, event_id);
CREATE INDEX idx_pages_domain ON pages(domain, ts);
CREATE INDEX idx_pages_category_ts ON pages(category, ts);
CREATE TABLE screenshots (event_id TEXT PRIMARY KEY REFERENCES tool_calls(event_id) ON DELETE CASCADE, session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, path TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('tool','trace')), content_type TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, size_bytes INTEGER NOT NULL, ts INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX idx_screenshots_session ON screenshots(session_id, ts);
CREATE TABLE vault_access (event_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, tool_event_id TEXT, entry_name TEXT NOT NULL, handle TEXT, result TEXT NOT NULL CHECK (result IN ('success','origin_mismatch','auth_failed','blocked','denied')), reason TEXT, evaluate_enabled INTEGER NOT NULL, page_url TEXT NOT NULL, origin_check TEXT NOT NULL CHECK (origin_check IN ('pass','fail','skipped')), principal_id TEXT, details_json TEXT, ts INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX idx_vault_access_ts ON vault_access(ts, event_id);
CREATE INDEX idx_vault_access_session ON vault_access(session_id, ts);
CREATE INDEX idx_vault_access_entry ON vault_access(entry_name, ts);
CREATE TABLE blocked_requests (event_id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE, tool_event_id TEXT, url TEXT NOT NULL, domain TEXT, pattern TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('tool','request')), tool TEXT, ts INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX idx_blocked_ts ON blocked_requests(ts, event_id);
CREATE INDEX idx_blocked_session ON blocked_requests(session_id, ts);
CREATE INDEX idx_blocked_pattern ON blocked_requests(pattern, ts);
CREATE INDEX idx_blocked_domain ON blocked_requests(domain, ts);

-- operator requests (attention + vault confirm), state table
CREATE TABLE operator_requests (request_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('attention','vault_confirm')), session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE, owner TEXT NOT NULL, reason TEXT NOT NULL, mode TEXT CHECK (mode IN ('takeover','notify')), entry_name TEXT, tool TEXT, tool_event_id TEXT, page_url TEXT, options_json TEXT, idempotency_key TEXT, status TEXT NOT NULL CHECK (status IN ('pending','resolved','rejected','timeout','cancelled')), message TEXT, resolved_by TEXT, resolution_reason TEXT, created_at INTEGER NOT NULL, deadline_at INTEGER, resolved_at INTEGER) WITHOUT ROWID;
CREATE INDEX idx_operator_requests_open ON operator_requests(kind, created_at) WHERE status = 'pending';
CREATE INDEX idx_operator_requests_session ON operator_requests(session_id, created_at);
CREATE INDEX idx_operator_requests_history ON operator_requests(kind, created_at, request_id) WHERE status <> 'pending';
CREATE UNIQUE INDEX idx_operator_requests_idem ON operator_requests(session_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE operator_actions (seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, principal_id TEXT NOT NULL, action TEXT NOT NULL, resource_kind TEXT NOT NULL, resource_id TEXT, details_json TEXT, occurred_at INTEGER NOT NULL);   -- terminate, archive, delete, resolve, binding edits, blocklist reload, input bursts
CREATE INDEX idx_operator_actions_time ON operator_actions(occurred_at);

-- vault policy
CREATE TABLE vault_bindings (handle TEXT PRIMARY KEY, tenant_id TEXT, title TEXT NOT NULL, item_name TEXT NOT NULL, item_id TEXT NOT NULL DEFAULT '', group_id TEXT, allowed_origins_json TEXT NOT NULL DEFAULT '[]', authorized_principals_json TEXT NOT NULL DEFAULT '[]', authorized_session_slugs_json TEXT NOT NULL DEFAULT '[]', allow_all_sessions INTEGER NOT NULL DEFAULT 0, redact_username INTEGER NOT NULL DEFAULT 0, require_no_evaluate INTEGER NOT NULL DEFAULT 0, dashboard_confirm INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX idx_vault_bindings_group ON vault_bindings(group_id);
CREATE TABLE vault_group_policies (group_key TEXT PRIMARY KEY, group_id TEXT, tenant_id TEXT, access_mode TEXT NOT NULL CHECK (access_mode IN ('manual','allow_all','reject_all')), allow_all_sessions INTEGER NOT NULL DEFAULT 0, session_slug_globs_json TEXT NOT NULL DEFAULT '[]', authorized_principals_json TEXT NOT NULL DEFAULT '[]', dashboard_confirm INTEGER NOT NULL DEFAULT 0, require_no_evaluate INTEGER NOT NULL DEFAULT 0, redact_username INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;   -- group_key = group_id or '__ungrouped__'
-- v7 (0007-vault-harnesses): optional harness list (D-48): NULL = all harnesses, '[]' = none, else known slugs and exact, case-sensitive declared names
ALTER TABLE vault_bindings ADD COLUMN harnesses_json TEXT;
ALTER TABLE vault_group_policies ADD COLUMN harnesses_json TEXT;

-- notifications, preferences
CREATE TABLE notifications (notification_id TEXT PRIMARY KEY, principal_id TEXT, type TEXT NOT NULL CHECK (type IN ('attention','error','vault','lifecycle','system')), title TEXT NOT NULL, body TEXT, session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL, target TEXT, source_event_id TEXT, created_at INTEGER NOT NULL, read_at INTEGER, dismissed_at INTEGER) WITHOUT ROWID;
CREATE INDEX idx_notifications_inbox ON notifications(principal_id, created_at) WHERE dismissed_at IS NULL;
-- v2 (0002-notification-groups)
ALTER TABLE notifications ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;   -- backfilled from created_at
ALTER TABLE notifications ADD COLUMN count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1);
ALTER TABLE notifications ADD COLUMN group_key TEXT;                          -- e.g. tool-errors:<session_id|none>
CREATE INDEX idx_notifications_updated ON notifications(principal_id, updated_at) WHERE dismissed_at IS NULL;
CREATE INDEX idx_notifications_group ON notifications(group_key, updated_at) WHERE group_key IS NOT NULL AND read_at IS NULL AND dismissed_at IS NULL;
-- v5 (0005-notification-outbox): the notification contract (§9, D-32). Classification columns are nullable and have no CHECK on the open sets
-- (kind, category), so an older reader in the compatibility window can still insert rows; readers derive NULLs from `type` (§9).
ALTER TABLE notifications ADD COLUMN kind TEXT;                      -- NotificationKind (attention.requested, tool.errors, …); backfilled from type
ALTER TABLE notifications ADD COLUMN category TEXT;                  -- needs-you|problems|wrap-ups|reports|system; backfilled from kind
ALTER TABLE notifications ADD COLUMN severity TEXT CHECK (severity IN ('info','warn','error','critical'));
ALTER TABLE notifications ADD COLUMN state TEXT CHECK (state IN ('open','acted','resolved','expired','final'));   -- backfilled from the request / degradation it points at
ALTER TABLE notifications ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
ALTER TABLE notifications ADD COLUMN thread TEXT;                    -- attention:<request_id>, vault:<request_id>, tool-errors:<session_id|none>, session:<session_id>, system:<event_id>
ALTER TABLE notifications ADD COLUMN message_json TEXT;              -- the current NotificationMessage; NULL for rows from before v5 (never fabricated)
CREATE INDEX idx_notifications_thread ON notifications(thread, created_at) WHERE thread IS NOT NULL;
CREATE TABLE preferences (principal_id TEXT NOT NULL REFERENCES principals(principal_id) ON DELETE CASCADE, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (principal_id, key)) WITHOUT ROWID;

-- operations
CREATE TABLE system_events (seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, code TEXT NOT NULL, severity TEXT NOT NULL CHECK (severity IN ('info','warn','error')), message TEXT NOT NULL, details_json TEXT, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 1, resolved_at INTEGER);
CREATE INDEX idx_system_events_open ON system_events(code) WHERE resolved_at IS NULL;
CREATE TABLE artifact_outbox (outbox_id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('trace','screenshot','session_dir','backup')), path TEXT NOT NULL, session_id TEXT, enqueued_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT);
CREATE TABLE idempotency_keys (key TEXT PRIMARY KEY, principal_id TEXT NOT NULL, route TEXT NOT NULL, response_json TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID;

-- v5: notification channels and the delivery outbox (§9, D-33, D-34, D-35, D-39)
CREATE TABLE notification_channels (
  channel_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,                                   -- telegram|discord|ntfy|webhook|… (open set: NotificationChannelKind, no CHECK so a platform needs no rebuild)
  mode TEXT,                                            -- discord: webhook|bot (D-38); NULL elsewhere
  source TEXT NOT NULL DEFAULT 'db' CHECK (source IN ('db','startup')),     -- startup = projected from --notificationChannel at each start (D-39), read-only
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','broken')),
  target_json TEXT NOT NULL DEFAULT '{}',               -- non-secret coordinates (chat id, topic, server)
  secret_refs_json TEXT NOT NULL DEFAULT '{}',          -- environment variable NAMES only, never values (D-33)
  rules_json TEXT NOT NULL DEFAULT '{}',                -- NotificationChannelRules (categories, severity, sessions, quiet hours, content, TTL, …)
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),   -- consecutive failures (breaker)
  last_error TEXT, last_ok_at INTEGER, last_failure_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE notification_deliveries (                  -- the outbox and the delivery log in one table
  seq INTEGER PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES notification_channels(channel_id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL REFERENCES notifications(notification_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),     -- the revision that caused the job
  op TEXT NOT NULL CHECK (op IN ('send','edit','delete')),
  status TEXT NOT NULL CHECK (status IN ('pending','sending','sent','retrying','dead','suppressed','superseded')),
  reason TEXT,                                          -- suppressed/superseded/dead reason (filtered, quiet_hours, collapsed, too_old, …)
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER, last_error TEXT, duration_ms INTEGER,
  message_ref_json TEXT,                                -- the platform message the job produced or addressed
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_notification_deliveries_idem ON notification_deliveries(channel_id, notification_id, revision, op);
CREATE INDEX idx_notification_deliveries_due ON notification_deliveries(next_attempt_at, seq) WHERE status IN ('pending','retrying');
CREATE INDEX idx_notification_deliveries_sending ON notification_deliveries(updated_at) WHERE status = 'sending';
CREATE INDEX idx_notification_deliveries_channel ON notification_deliveries(channel_id, seq);
CREATE INDEX idx_notification_deliveries_notification ON notification_deliveries(notification_id, seq);
CREATE INDEX idx_notification_deliveries_updated ON notification_deliveries(updated_at);
CREATE TABLE notification_channel_messages (           -- the platform message each notification became on each channel: edits and TTL
  channel_id TEXT NOT NULL REFERENCES notification_channels(channel_id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL REFERENCES notifications(notification_id) ON DELETE CASCADE,
  thread TEXT NOT NULL,                                 -- the notification's thread (reply-to on platforms with replies)
  message_ref_json TEXT NOT NULL,                       -- opaque platform refs (message id, chat id, sequence id)
  last_revision INTEGER NOT NULL CHECK (last_revision >= 1),
  sent_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  expires_at INTEGER,                                   -- TTL deadline (D-35); NULL = never
  deleted_at INTEGER,
  PRIMARY KEY (channel_id, notification_id)
) WITHOUT ROWID;
CREATE INDEX idx_notification_channel_messages_expiry ON notification_channel_messages(expires_at) WHERE expires_at IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_notification_channel_messages_thread ON notification_channel_messages(channel_id, thread, sent_at);
-- v6: act buttons (§9.6, D-41, D-42)
CREATE TABLE notification_action_tokens (              -- one command token per act button per channel message; the token itself exists only in the platform message
  token_hash TEXT PRIMARY KEY,                          -- SHA-256 hex of the token (the part after `bh1:`)
  channel_id TEXT NOT NULL REFERENCES notification_channels(channel_id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL REFERENCES notifications(notification_id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,                              -- the contract action's id (`resolve`, `reject`, `approve`, `deny`)
  op TEXT NOT NULL,                                     -- NotificationCommandOp (open set, no CHECK)
  args_json TEXT NOT NULL,                              -- the command's args
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,                          -- created_at + 24 h
  used_at INTEGER                                       -- set once, atomically, by the press that claims it
) WITHOUT ROWID;
CREATE INDEX idx_notification_action_tokens_channel ON notification_action_tokens(channel_id);
CREATE INDEX idx_notification_action_tokens_notification ON notification_action_tokens(notification_id);
CREATE INDEX idx_notification_action_tokens_expiry ON notification_action_tokens(expires_at);
CREATE TABLE notification_actions (                    -- audit: every press of a known token (unknown tokens are only counted)
  seq INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  channel_id TEXT NOT NULL,                             -- no FK: the audit outlives the channel …
  channel_name TEXT NOT NULL,                           -- … and keeps its name and kind
  channel_kind TEXT NOT NULL,
  notification_id TEXT,                                 -- no FK: outlives the notification
  action_id TEXT NOT NULL, action_label TEXT, op TEXT NOT NULL, args_json TEXT NOT NULL,
  actor TEXT NOT NULL,                                  -- telegram:<user id> | discord:<user id> | ntfy:topic-b
  actor_name TEXT,                                      -- the platform's display name, when it gives one
  outcome TEXT NOT NULL CHECK (outcome IN ('done','failed','not_allowed','used','expired','stale','wrong_channel','disabled')),
  detail TEXT                                           -- the answer shown to the presser, or the failure (scrubbed, ≤ 500)
);
CREATE INDEX idx_notification_actions_at ON notification_actions(at);
CREATE INDEX idx_notification_actions_channel ON notification_actions(channel_id, seq);
CREATE INDEX idx_notification_actions_notification ON notification_actions(notification_id, seq) WHERE notification_id IS NOT NULL;
CREATE TABLE notification_cursors (                    -- where each press listener resumes (a Telegram update offset per bot, the last ntfy message id per channel) and each report schedule stands (§9.7)
  cursor_key TEXT PRIMARY KEY,                          -- telegram:<bot id> | ntfy:<channel_id> | digest:<channel_id> | anomaly:<channel_id> | digest:in-app | anomaly:in-app (the anomaly watches) | settings:in-app-reports (D-45); never a token or a topic name
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
-- created in v1 ahead of use: logs (written only by the optional `--logPersist` durable sink), resource_samples (no writer yet; pruned by retention)
-- reserved names, NOT created: proxies, profiles, security_rules, extensions — the migration of the feature that needs one creates it (and may pick another name)
CREATE TABLE logs (seq INTEGER PRIMARY KEY, ts INTEGER NOT NULL, level TEXT NOT NULL, module TEXT NOT NULL, msg TEXT NOT NULL, trace_id TEXT, span_id TEXT, request_id TEXT, session_id TEXT, principal TEXT, fields_json TEXT);
CREATE INDEX idx_logs_ts ON logs(ts); CREATE INDEX idx_logs_trace ON logs(trace_id) WHERE trace_id IS NOT NULL; CREATE INDEX idx_logs_session ON logs(session_id, ts) WHERE session_id IS NOT NULL;
CREATE TABLE resource_samples (ts INTEGER NOT NULL, session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE, cpu_pct REAL, rss_bytes INTEGER, host_free_bytes INTEGER, PRIMARY KEY (ts, session_id)) WITHOUT ROWID;
```

`meta.min_reader_version = 1`. Migration v1 (`0001-initial`) creates everything above except the v2 to v7 lines (v8 changes data only); migration v2 (`0002-notification-groups`, `compatible: true`, so the min reader stays 1) adds the notification grouping columns and indexes; migration v3 (`0003-harness-identity`, `compatible: true`) adds the identity columns and indexes, backfills `workspace` from `agent_name` and the two source columns where a value was set, and leaves `sessions.harness` NULL for existing sessions; migration v4 (`0004-session-browser`, `compatible: true`) adds `sessions.sandboxed` and `sessions.browser_version`, both NULL for existing sessions (no guess is backfilled: under `sandbox=auto` the answer depends on the browser and the host); migration v5 (`0005-notification-outbox`, `compatible: true`) adds the notification contract columns and the three outbox tables; migration v6 (`0006-notification-actions`, `compatible: true`) adds `notification_action_tokens`, `notification_actions` and `notification_cursors` (nothing to backfill); migration v7 (`0007-vault-harnesses`, `compatible: true`) adds `vault_bindings.harnesses_json`, `vault_group_policies.harnesses_json`, `mcp_connections.harness_declared` and `sessions.harness_declared`, all NULL for existing rows (every existing rule keeps meaning "all harnesses"; no declared name is guessed for an existing session; a pre-v7 binary ignores the lists, D-48). Migration v8 (`0008-operator-token-scopes`, `compatible: true`, data only) rewrites `credentials.scopes_json` to `'[]'` for operator API tokens that hold the full list of the release that issued them: the 0.2.x list (19 scopes), or the 0.1.x list (17, without `channels:*`) when the token was created before v3 was applied to the database (on 0.1.x that list was every scope; from 0.2.0 on it is a deliberate choice and stays). Agent tokens and every other list are untouched; an older binary also reads `[]` as the kind's full set (§3.5). v5 backfills every existing notification from facts only: `kind` from `type` (`attention` → `attention.requested`, `vault` → `vault.confirm`, `lifecycle` → `session.reaped`, `system` → `system.degraded`, `error` titled "Session crashed" → `session.crashed`, any other `error` → `tool.errors`), `category` and `severity` from `kind` (§9), `state` from the operator request or degradation the row points at (`source_event_id`; `open` while pending/unresolved, `resolved`, `expired` on timeout, `final` when cancelled or gone), `open` for tool-error groups and `final` for the rest, `thread` from the ids the row carries, `revision` 1; `message_json` stays NULL. The runner writes a backup before migrating. A dedicated CI test asserts fresh == migrated (D-04); fixtures `v1.db` to `v8.db` upgrade to head, and the golden is `schema-v8.json`. Schema v9 (`0009-templates`, `compatible: true`: `templates`, `template_sites`, `template_versions`, `template_probes`, the nullable `sessions.template_*`/`sealed` columns, and v8's rewrite to `[]` repeated for operator tokens holding the 0.2.x full list, so they gain the template scopes) and v10 (`0010-site-packs`, `compatible: false`: `site_pack_state`, `site_pack_changes`, `site_guard_hits`, and `operator_requests` rebuilt to admit `security_intercept` with a `template_id` column, raising `min_reader_version` to 10) are specified in spec 13 §2.5 and §9.9 and land with its PRs T1a and T3a.

### 7.1 Retention classes

| Class | Tables / artifacts | Rule (defaults) |
|---|---|---|
| telemetry | `events`, `tool_calls`, `pages`, `screenshots` (+ files), `resource_samples`, `logs` | `retentionDays` (7) and `retentionBytes` (1 GiB) over the DB + screenshot files; oldest first |
| audit | `vault_access`, `blocked_requests`, `auth_events`, `operator_actions`, `operator_requests` (terminal), `notification_actions` | `auditRetentionDays` (90); never byte-pruned |
| sessions | `sessions` rows | deleted only when all children are gone and `closed_at < now - retentionDays`; **archived sessions exempt** |
| artifacts | `trace.zip`, `sessions/<id>/`, downloads | follow their session; deletion via `artifact_outbox` (row delete and outbox insert in one transaction per batch of at most 1 000 rows, `RETENTION_BATCH_ROWS`, because bun:sqlite cannot bind 65 536 parameters in one statement; sweeper unlinks with retries; orphan scan weekly) |
| connections | `mcp_connections` (with its IP, `User-Agent` and meta bag) | closed rows with `closed_at < now - retentionDays` that no remaining `sessions` row references (a session keeps its client metadata as long as it lives, archived ones included); open rows never. A pruned row's tool calls are older than it, so they are pruned first; a session's own harness survives in `sessions.harness` |
| notifications | `notifications` | 30 d after `dismissed_at`/`read_at`, 90 d otherwise; reports (`category = 'reports'`: the in-app copies and the channel copies, D-45) 90 d after `created_at` whatever their read and dismissed state, so the Reports tab keeps its history (a pruned row takes its deliveries and channel messages with it) |
| notification deliveries | `notification_deliveries` (terminal rows: `sent`, `dead`, `suppressed`, `superseded`), `notification_channel_messages` (deleted, or without a TTL) | telemetry-like, own window: 30 d after `updated_at`; never byte-pruned; `pending`, `sending` and `retrying` jobs and messages with a pending TTL are never pruned |
| action tokens | `notification_action_tokens` | pruned one day after `expires_at` (used or not); a channel or notification delete takes its tokens |
| configuration | `notification_channels`, `notification_cursors`, `vault_bindings`, `vault_group_policies`, `preferences` | never pruned; `purge` lists them with the other tables (deleting the database loses configured channels and bindings); a channel's cursors (`ntfy:`, `digest:`, `anomaly:<channel_id>`) are removed with the channel (a dashboard delete, or a startup channel no longer declared) |
| backups | `backups/*.db` | keep last 5 |
| templates and site packs (spec 13 §11.10) | `templates`, `template_sites`, `site_pack_state` (configuration); `template_versions` (newest `templateVersionsKeep` + pinned + the newest fully signed-in version); `template_probes` (telemetry); `template_strategy_state` (the pack strategies' budgets and spacings, deleted with its template, D53); `site_pack_changes`, `site_guard_hits` (audit; `site_guard_hits.session_id` is set to `NULL` when its session is pruned); `templates/<id>/` (with its template) | as the class |

`retentionDays` must be ≥ 1 (`0` is rejected at config time, see 08 — "keep forever" is expressed by the per-class exemptions below and a large value). The sweep runs 2 minutes after start (`RETENTION_FIRST_DELAY_MS`, so a server restarted more often than every 6 h, such as a stdio server that lives as long as its client, still prunes, and startup itself does no sweep I/O) and then every 6 h (`retentionIntervalMs`), catches per-item failures, records a `system.degraded` on repeated failure, never throws, and never runs `VACUUM`: the DB is opened with `auto_vacuum=INCREMENTAL` and the sweep issues `PRAGMA incremental_vacuum(N)` in bounded chunks. `/system.retention` exposes the last run.

### 7.2 Ports (signatures abbreviated)

```ts
interface SessionRepository { insert(row); update(id, patch); get(id); list(query): Promise<Page<SessionListRow>>; facets(query) /* owners, channels, persistence modes, states, harnesses */; markClosed(id, at, reason); archive(id, at); unarchive(id); delete(id): Promise<{rows, paths}>; reconcileOpen(at, reason); }
interface ToolCallRepository { insert(row); get(eventId); listBySession(id, query); listAll(query /* hasSession? */); }
interface PageRepository { insert(row); list(query); facets(query): {categories}; recent(limit); topDomains(query); }
interface ScreenshotRepository { insert(row); get(eventId); listBySession(id, query); }
interface VaultAuditRepository { insert(row); list(query); countByResult(window): [{result, count}] /* [since, until) */; }
interface BlocklistAuditRepository { insert(row); list(query); stats(query); }
interface OperatorRequestRepository { insert(row); resolve(id, status, at, message, by, reason); open(kind?); get(id); listHistory(query); facets(query): {status, mode}; windowStats(kind, window): {created, resolved, rejected, timedOut, cancelled, pending, medianWaitMs} /* requests created in [since, until) */; }
interface EventLogRepository { append(event); replay(afterSeq, limit); }
interface PrincipalRepository / CredentialRepository / AuthSessionRepository / GrantRepository / AuthEventRepository
interface VaultBindingRepository { list(query); get(handle); upsert(binding, ifVersion?); remove(handle); exportAll(); importAll(doc, mode); }
interface VaultGroupPolicyRepository { list(); get(groupKey); upsert(policy, ifVersion?); }
interface NotificationRepository { …; list(query /* sort: updated_at|created_at; types ∪ categories */); listReports(query /* in-app report copies: kinds, channel id | 'in-app', since, until; newest first */); reportChannels(ids) /* per in-app copy: the channels of its channel copies, from their delivery rows */; findOpenGroup(principalId, groupKey); updateGroup(id, patch /* applies only while unread and undismissed; carries revision + message */); findLatestByThread(principalId, thread); revise(id, patch /* state, severity, revision, message; never title/body/updated_at */); }
interface NotificationChannelRepository { list(); get(id); getByName(name); upsert(row); remove(id); setStatus(id, status, at); recordSuccess(id, at); recordFailure(id, at, error): {failureCount}; }
interface NotificationDeliveryRepository { enqueue(rows) /* ignores duplicates of (channel, notification, revision, op) */; due(now, limit); claim(seq, at): boolean /* pending|retrying → sending */; finish(seq, patch); supersedeOlder(channelId, notificationId, revision, at); recoverSending(at): number; pendingByChannel(channelId, severity); list(query); get(seq); }
interface NotificationChannelMessageRepository { get(channelId, notificationId); upsert(row); firstInThread(channelId, thread); dueForDelete(now, limit) /* expired, not deleted, no delete job yet */; markDeleted(channelId, notificationId, at); }
interface NotificationActionTokenRepository { insert(rows); get(tokenHash); claim(tokenHash, at): boolean /* used_at NULL → at, once */; prune(before): number; }
interface NotificationActionRepository { insert(row): seq; list(query /* channelId, notificationId, outcomes, beforeSeq, limit; newest first */); get(seq); prune(before): number; }
interface NotificationCursorRepository { get(key); set(key, value, at); remove(key); }
interface PreferenceRepository / SystemEventRepository / IdempotencyRepository / ArtifactOutboxRepository
interface McpConnectionRepository { insert(row); update(id, patch); get(id); listOpen(); listRecent(limit) /* live first, with session counts */; closeAll(at); }
interface UnitOfWork { transaction<T>(fn: (repos: Repositories) => Promise<T>): Promise<T>; }
interface AnalyticsQueries { activity(query); toolMetrics(query); harnessMetrics(window); timeline(sessionId, query); summary(now, window); databaseSize(); windowCounts(window): {sessionsStarted, toolCalls, errors, blocked, attention, vaultAccess} /* one statement */; toolLatency(window): [{tool, calls, errors, p95Ms}] /* p95 computed in SQLite with a window function; one row per tool */; topErrors(window, limit): [{errorCode, tool, count, sessions}]; harnessesSeen(window): {rows: [{harness, declared, sessions, lastSeenAt}], principals} /* sessions by launch harness and declared name, plus open connections; D-48 */; }
interface MaintenanceService { migrate(); backup(): Promise<path>; retentionSweep(); incrementalVacuum(); inventory(): Promise<PurgeInventory>; integrityCheck(); }
```

Writes are enqueued (FIFO, one transaction per drain, statements prepared once); reads drain first. `dropped_writes_total` counts enqueue failures after close or on constraint violations (which are logged, never swallowed silently).

---

## 8. Static serving

- Hashed assets (`/assets/*`): `Cache-Control: public, max-age=31536000, immutable`, `ETag`, gzip/brotli pre-compressed variants served when accepted.
- `index.html`: templated per request (CSP nonce, `<meta name="browserhive-version">`), `Cache-Control: no-cache`, `ETag`.
- SPA fallback: any GET not matching a reserved prefix (`NON_SPA_PREFIXES` in the zod-free `@browserhive/contracts/paths`: `/api`, `/mcp`, `/health`, `/trace-viewer`) or an existing asset returns `index.html`, including paths with dots (route parameters such as URLs or domains may contain them, so a dot is never taken to mean "file").
- Installable-app files (D-59, 04 §18): `/manifest.webmanifest` (`application/manifest+json`), `/sw.js` and `/sw-precache.json`, `/offline.html` and `/icons/*` are ordinary bundle files, served by the same asset path, unauthenticated, `no-cache` (the offline page's hashed assets are under `/assets/`). No route or CSP change is involved; the only new header is the version marker of §2. Because they exist in the bundle they never fall back to `index.html`; a bundle without them (older builds) falls back as before, which a browser rejects as a worker script, harmlessly.
- Source maps are not shipped in the package (`dashboard` build emits none for production).
- Without `admin=true`:
  - `/` returns a small server-rendered status page (version, transport, MCP URL, how to enable the dashboard).
  - A **browser navigation** to any other non-reserved path returns the same page with status **404**. A navigation is a `GET`/`HEAD` with `Sec-Fetch-Mode: navigate`, or `Sec-Fetch-Dest: document`, or, when neither `Sec-Fetch-*` header is present, an `Accept` that lists `text/html` (the dashboard's service worker forwards navigations unchanged, so they keep `Sec-Fetch-Mode: navigate`; 04 §18.5.4). An installed app launched or reloaded on `/sessions` therefore explains itself instead of showing a JSON error (D-59).
  - Every other request to a dashboard path, including `/sw.js` and `/manifest.webmanifest`, gets the usual JSON 404. A browser that already has the worker keeps it, because the update fetch fails; the marker header on every response tells that worker it is still talking to BrowserHive.
  - The status page carries `<meta name="viewport">`, light and dark styles through `prefers-color-scheme` (inline `<style>`, allowed by the CSP's `style-src 'unsafe-inline'`), no script, and the sentence "The dashboard is turned off. Restart BrowserHive with `--admin` to use it."
- The daemon has no development mode for the dashboard: in a source checkout, hot reload comes from a Vite dev server in front of the daemon that proxies API paths to it (06 §2.1).
- Trace viewer: `patchright-core`'s `lib/vite/traceViewer` (Playwright's viewer, shipped unchanged by Patchright; D-65) located at startup; served under `/trace-viewer/` behind operator auth with the sandboxed CSP; `/trace-viewer/ping` answers `ok`. The viewer loads `trace.zip` through a grant token because its service worker cannot send the cookie.

---

## 9. Notifications (D-16, D-32, D-34)

Producer (`app/notifications`) subscribes to the bus and writes every row to **one shared operator inbox** (`principal_id` NULL): v1 has a single operator, the list, unread count and read/dismiss routes are not filtered by principal, and per-operator inboxes wait for multi-user (D-25). `NotificationService`'s `recipients` hook (default `[null]`) is the seam they plug into; composition does not set it. External channels are instance-wide: deliveries are enqueued once per produced notification, for the first recipient's row. Scheduled reports (§9.7) are the exception: each is produced for one channel and addressed to it alone.

### 9.1 Producer rules

| Bus event | Kind | Category · severity · state | In-app row |
|---|---|---|---|
| `attention.created` | `attention.requested` | needs-you · warn · open | type `attention`, title "Attention requested", body "{reason} · {mode} — agent blocked, lease frozen", target `/sessions/{id}?live=1` (`&takeover=1` for takeover) |
| `attention.resolved` | revision of the request's notification | state `resolved` (resolved, rejected), `expired` (timeout), `final` (cancelled) | row unchanged except the classification fields |
| `vault.confirm.created` | `vault.confirm` | needs-you · warn · open | type `vault`, "Vault fill awaiting confirm", target `/vault?tab=confirm` |
| `vault.confirm.resolved` | revision | state `resolved` (approved, denied), `expired`, `final` | as above |
| `session.closed` with a crash reason | `session.crashed` | problems · error · final | type `error`, "Session crashed", target `/sessions/{id}` |
| `session.closed` with `lease_expired` | `session.reaped` | problems · warn · final | type `lifecycle`, "Session reaped (lease expired)" |
| `tool.called` with `ok=false` | `tool.errors` | problems · warn · open | type `error`, **grouped per session** (below) |
| `system.degraded` (severity error) | `system.degraded` | system · error · open | type `system`, message, target `/system` |
| `system.recovered` | revision | state `resolved` | as above |
| site-pack write confirmations and pending pack updates (spec 13 §8.6, T3a/T4b) | `site_pack.write_confirm`, `site_pack.update_pending` | as listed in spec 13 §8.6 | as listed there |
| `notification.channel.changed` to `broken` (internal) | `channel.broken` | system · error · final | type `system`, "Notification channel {name} is failing", target `/system`; **in-app only** (§9.4) |
| the report scheduler, a channel's digest time (§9.7) | `digest.daily` / `digest.weekly` | reports · info · final | type `lifecycle`, "Daily digest · Tue 29 Sep", target `/overview?since=…&until=…`; stored read and dismissed; **addressed** to that channel |
| the report scheduler, a crossing of a channel's anomaly check (§9.7) | `report.anomaly` | reports · warn (error while `degraded` or `capacity` is active) · open, later `resolved` | type `system`, "Something looks off: …", target `/overview`; stored read and dismissed; **addressed** to that channel |
| `template.health` with a sign-in transition to `signed_out` / `challenged` (internal key, spec 13 §8.6, T2) | `template.signed_out` / `template.challenged` | needs-you · warn · open, `resolved` when every site of the identity provider is `signed_in` again | type `attention`, "<template>: <site> signed out", thread `template:<template_id>:<provider>`, target `/templates/<id>?site=<site>`; at most one open row per thread; act `template.relogin` (**Re-login on <machine>**, queues only, scope `templates:login`) |
| `template.relogin` ending `failed` or `timed_out` (T2) | `template.relogin_failed` | problems · warn · final | type `error`, thread `template:<template_id>:<provider>`, target the template page |
| `template.host` reaching `failed` (internal keys: names, previous state; T2) | `template.host_failed` | problems · error · open, `resolved` when the browser runs again | type `error`, thread `template-host:<template_id>`, target the template page |

Reserved kinds without a producer yet: `session.finished`, `vault.filled` (wrap-ups · info). `test` (system · info) is produced only by the test send. The kind → category map is fixed in `contracts/notifications`; severity is set per producer.

**Tool-error grouping** (`app/notifications/producers.ts`): group key `tool-errors:<session_id>`. A new failure grows the existing row of its group when that row is unread, not dismissed, its `updated_at` is < 5 min ago (`NOTIFICATION_GROUP_IDLE_MS`) and its `created_at` is < 60 min ago (`NOTIFICATION_GROUP_MAX_AGE_MS`): `count` +1, `title`, `body`, `updated_at` and `source_event_id` follow the latest occurrence, the revision grows by one, and `notification.updated` carries the full row. Otherwise a new row (`count` 1) is created with `notification.created`. Marking read or dismissing therefore starts a fresh group, and a failure run longer than an hour resurfaces hourly. Session-less failures: a caller mistake (an error code with `retryable: 'different_args'`, e.g. `INVALID_ARGUMENTS`, `SESSION_NOT_FOUND`) produces no notification; any other (e.g. `launch_session` → `BROWSER_NOT_INSTALLED`) is grouped under "No session · {n} tool errors" with `session_id`, `session_slug` and `target` null. Every row carries `session_slug` when it has a session.

Deliberately silent (no new notification): `session.opened`, `page.visited`, `session.removed`, a clean `session.closed`. `attention.resolved`, `vault.confirm.resolved` and `system.recovered` only revise an existing notification (found by its `thread`); rows from before schema v5 are revised in their classification fields only. A request settled while no subscriber listened (rejected by a shutdown, or by the orphan recovery of the startup reconcile) is caught up at start: after the reconcile, `reconcileRequests` revises every still-open attention or vault notification whose request is no longer pending, exactly as the live event would have. Rows are broadcast on the `notifications` topic; read/dismiss state is server-side and survives reloads.

### 9.2 The message contract

Every produced or revised notification also stores its current `NotificationMessage` (`message_json`, `@browserhive/contracts/notifications`, JSON Schema in `docs/reference/notification-message.schema.json`, D-32): `schema: 1`, `id` (= `notification_id`), `revision`, `thread`, `kind`, `category`, `severity`, `state`, `alert` (whether this revision should make noise: true for the first revision, false for lifecycle revisions and group growth), `at {created, updated}`, `title` (≤ 120), `summary` (≤ 240), `blocks` (text, heading, fields, quote, list, table, image, code, divider, footer, chart; inline text, bold, italic, code, dashboard-path link, time), `actions` (≤ 5: `act` with a `command {op, args}` and an `open` fallback, or `open` with a dashboard `path`; act ops `attention.resolve`, `vault.confirm.resolve`, `session.extend_lease`, `session.close`), `entities` (`session_id`, `session_slug`, `harness`, `owner`, `tool`, `error_code`, `domain`, `request_id`), `privacy {level, has_image}` and, on reports only, the optional `report {window: {since, until}, time_zone, late, skipped, manual}` (§9.7). A `chart` block is `{label, values (1–48 non-negative numbers), start, step_ms, unit}`: bars over equal steps from `start` (a digest's tool calls per hour). Field names are snake_case like every wire shape (D-05).

- Producers are pure (`buildMessage(draft, …)`); every copied string passes the `Redactor` and URLs pass `sanitizeUrl` before it becomes part of the message. The in-app title and body are the message's `title` and `summary` at creation; lifecycle revisions change the message only.
- Act buttons exist only while `state = open`, and a lifecycle revision out of `open` carries no actions at all: the buttons disappear with a silent edit. A one-shot fact (`final` from its first revision, e.g. a crash) keeps its open links.
- Links are paths (`/sessions/{id}?live=1`); a `LinkBuilder` port turns them into absolute URLs for external channels (`publicUrl`, D-37). The in-app channel needs none.
- `restrictContent(message, level)` derives the lower content levels per channel: `titles` keeps title, summary, `fields` and `footer` blocks and the actions; `counts` keeps only a fixed per-kind title (with the group count), the session slug and the actions. A message already at the target level is returned unchanged: reports are built at their channel's level by their producer (§9.7), with the tables and charts that level allows.
- `degrade(message, capabilities)` adapts a message to a renderer (D-32): among other steps, a `chart` becomes a text line where `charts` is false (`label: ▁▂▅▇█▃ · peak 412`); both are pure and tested table-driven.

Rows whose classification columns are NULL (written by an older reader in the compatibility window) are read with values derived from `type` as migration v5 backfills them, except `state`, which reads `open` for tool-error groups and `final` otherwise (`classifyLegacy`).

### 9.3 Channels and the registry

`NotificationChannel` (`ports/notification-channel.ts`) is the platform seam: `id`, `name`, `kind`, `capabilities` (rich blocks, tables, charts, images, act buttons, open links, edit, delete, replies, delete window, max title/text length, max buttons; `charts` is true only for the generic webhook, every other renderer receives charts as text), `send(delivery) → {ref}`, `edit(ref, delivery) → {ref}`, `delete(ref)`, and optionally `presses` (a press listener, §9.6). A delivery is the restricted, degraded message plus the `LinkBuilder`, where the platform supports replies the ref of the first message of the thread, and, where act buttons are on, `actTokens` (action id → `bh1:<token>`, minted by the outbox just before the call). The capabilities of a channel depend on its setup (mode, target, secret names, rules): `actButtons` is true only where presses can arrive and `rules.act_buttons` is on (§9.6). A platform failure is a `ChannelSendError` (`retryable`, `retryAfterMs`, `code`: `rate_limited`, `unavailable`, `timeout`, `auth`, `rejected`, `message_gone`, `too_old`). The in-app channel (`kind: in-app`) implements the same port and is delivered **inline after the commit**: the row is the delivery, so it has no outbox rows.

`ChannelRegistry` (`app/notifications/channel-registry.ts`) holds the configured channels (`notification_channels`) and builds an adapter for each through factories registered per kind by composition (`telegram`, `discord`, `ntfy` and `webhook` since N1, §9.5). A channel whose adapter cannot be built (no factory for its kind, or a secret variable that is unset) keeps its row, reports why as `problem` in the API, and its jobs are suppressed with reason `no_adapter`. At start it projects the startup channels (`--notificationChannel`, 08 §5.7, D-39) into rows with `source = 'startup'`: configuration columns rewritten, status and failure counters kept, rows no longer declared removed; a name that a `source = 'db'` channel already uses stops startup with `CONFIG_INVALID` (exit 64). Channel rows store environment variable names only (D-33).

### 9.4 The outbox (D-34)

- **Enqueue.** In the same transaction as the notification insert, growth or revision, `planDeliveries` writes one `notification_deliveries` row per external channel: `pending` with `op = send` for the first revision and `edit` for later ones, or `suppressed` with its reason when the channel's rules filter it (`channel_paused` for a paused or broken channel, `filtered` for category, minimum severity, session glob or harness rules, `quiet_hours` outside the channel's hours unless `critical`, `edit_unsupported` for a silent revision on a platform that cannot edit; an alerting revision there becomes a new `send`). `channel.broken` is never enqueued for an external channel: the degradation loop is cut by kind. With no external channel nothing is written. An **addressed** notification (a report, §9.7) is planned only for its channel, and only `channel_paused`, `no_adapter` and `edit_unsupported` apply to it; its producer may also plan it `suppressed: empty` (an empty digest).
- **Worker** (`app/notifications/outbox.ts`, injected clock, interval scheduler and jitter; like `RetentionScheduler`). It runs only while at least one external channel exists: a tick every second plus a kick after each enqueue. Each tick claims due jobs (`pending`/`retrying` with `next_attempt_at <= now`, oldest first) one at a time: `claim` moves a job to `sending` and counts the attempt; the adapter call runs outside any transaction; the result is written in one transaction (delivery row, channel message, channel counters).
- **Coalescing and supersede.** A job renders the notification's current message. When the channel message's `last_revision` already covers the job's revision the job is `superseded`; claiming a job supersedes older pending jobs of the same notification and channel. An edit is deferred (not an attempt) until 3 s after the message's last update.
- **Send, edit, delete.** `send` stores the ref in `notification_channel_messages` with `last_revision` and `expires_at` (from the channel's TTL for the category; never by default, D-35) and sets `expires_at = now` on a resolved notification when "delete when resolved" is on. `edit` addresses the stored ref; `message_gone` turns an alerting revision into a new `send` and marks the rest `superseded`. `delete` jobs are enqueued by the TTL sweep for expired, undeleted messages; a platform that cannot delete gives `suppressed: delete_unsupported`; `too_old` ends `dead` with reason `could_not_delete: too_old`; a delete more than a minute past its deadline is logged as late.
- **Retries.** Retryable failures back off exponentially (1 s · 2ⁿ, capped at 15 min) with ±20 % jitter, or wait the platform's `retry_after`; a job is `dead` after 8 attempts or when 24 h old, and at once (`expired`) when the next attempt would come after its 24 h lifetime (a `Retry-After` of days or years). Non-retryable failures (`auth`, `rejected`) are `dead` at once.
- **Crash recovery.** At start every `sending` job returns to `retrying` due now. A `send` interrupted after the platform accepted it can therefore duplicate one message (at least once).
- **Breaker.** A success resets the channel's consecutive `failure_count` and sets `last_ok_at`; a failure increments it and records `last_error`. At 5 the channel becomes `broken`, its pending jobs are `suppressed: channel_paused`, `notification.channel.changed` is published and the `channel.broken` in-app notification is produced. No `system.degraded` is ever raised for a channel. Resuming a channel through the channel API sets it `active` and resets the count.
- **Backlog collapse.** When more than 20 `info` sends are pending for one channel, the newest is sent with a "you missed N" footer and the others are `superseded: collapsed`.
- **Telemetry.** `browserhive.notifications.deliveries{channel_kind,status}` counts each finished job; each platform call is a `notification.deliver` span (10 §6, §7).
### 9.5 Platforms (Telegram, Discord webhook and bot, ntfy, generic webhook)

Adapters live in `core/src/infra/notifications/` (the only code that calls a platform; `fetch` only there). Each is a **pure renderer** (`NotificationMessage` + links + capabilities → the platform request) plus a **transport** (the call, the error classification of §9.3 and the returned ref). Composition registers one factory per kind; the renderers are also registered for `POST /channels/preview`, so a preview is byte-for-byte the request a send makes. Shared: one HTTP helper (timeout 10 s, `Retry-After`/`retry_after` → `rate_limited` with `retryAfterMs`, 5xx/network → `unavailable`/`timeout`, 401/403 → `auth`, 404 on an edit or delete → `message_gone`, other 4xx → `rejected`; every URL and error text passes the `Redactor`, so a token in a URL path never reaches a log or `last_error`).

| | Telegram (bot) | Discord (webhook or bot mode) | ntfy | Generic webhook |
|---|---|---|---|---|
| Channel config | target `{chat_id, thread_id?, chat_title?, bot_username?}`; secret `token` | webhook mode: secret `webhook` (the webhook URL); bot mode: secret `token` (the bot token), target `{channel_id, guild_id?, channel_name?, guild_name?}` | target `{server (default https://ntfy.sh), topic?, reply_topic?}`; secrets `token?`, `topic?` (a topic from a variable), `reply_topic?`, `reply_token?` | target `{url?}`; secrets `url?` (a URL from a variable), `secret?` (HMAC key) |
| Message | a Rich Message (D-40): `sendRichMessage` with `rich_message {html, skip_entity_detection: true}` — the title as `<h3>`, the summary as `<p>`, fields as a compact table, tables as a bordered table, quotes as `<blockquote expandable>`, code as `<pre><code>`, the footer as `<footer>`, times as `<tg-time>`; with an image, multipart with `<img src="tg://photo?id=shot">` and `media: [{id: 'shot', media: {type: 'photo', media: 'attach://shot'}}]`. **Fallback** when Telegram rejects the rich call: the classic `sendMessage` with `parse_mode: HTML` (only `<`, `>`, `&` escaped; tables as lines), ≤ 4096 characters, or `sendPhoto` with the text as the caption, ≤ 1024 | webhook mode `POST <webhook>?wait=true&with_components=true`, bot mode `POST /channels/{channel_id}/messages` (`Authorization: Bot …`): one embed (title, description, fields inline, colour by severity, footer, timestamp) and action rows of buttons; with an image `multipart` `payload_json` + `files[0]`, shown as the embed image `attachment://…` | `POST /` JSON `{topic, title, message, priority, tags, click, actions, markdown:false}`; with an image `PUT /<topic>` with the JPEG as the body and the fields as query parameters | `POST <url>` with the envelope `{schema, event:'notification', delivered_at, channel:{id,name}, links:{open}, message}` (the contract itself) |
| Links and act buttons | inline keyboard (2 per row): URL buttons, and callback buttons `callback_data = bh1:<token>` with `style` success/danger/primary; an edit sends an empty keyboard to remove them | link buttons (style 5); bot mode adds interactive buttons (`custom_id = bh1:<token>`, style primary/danger/secondary) | `view` actions and `click`; with a reply topic, act buttons as `http` actions (`POST <server>/<reply topic>`, body `bh1:<token>`, `clear: true`); 3 actions at most, act buttons first | `links` map of absolute URLs; with act buttons on, the `act` actions of the contract unchanged (no tokens) |
| Edit | `editMessageText` with `rich_message` (the photo re-used by the `file_id` the send returned) and the keyboard; a message sent classic keeps `editMessageText` / `editMessageCaption` | `PATCH …/messages/{id}` (webhook: `?with_components=true`) keeping the attachment (`attachments: [{id}]`) | re-publish with the same `sequence_id` (`X-Sequence-ID`) | re-POST with the higher `revision` (consumers keep the highest) |
| Delete | `deleteMessage`, only < 48 h after sending (`deleteWindowMs` 48 h; the setup caps TTLs at 47 h; "message can't be deleted" → `too_old`) | `DELETE …/messages/{id}` (webhook URL, or the bot API) | `DELETE /<topic>/<sequence_id>` | n/a (`delete: false`) |
| Severity | a leading emoji (ℹ️ ⚠️ 🔴 🚨) and bold title; edits are silent (`disable_notification` on silent sends) | embed colour (info blue, warn amber, error red, critical magenta) | `priority` 3/4/4/5 (edits 2, silent) and `tags` (`information_source`, `warning`, `rotating_light`, `sos`) | as-is |
| Replies | the wrap-up of a thread replies to its first message (`reply_parameters`, `allow_sending_without_reply`) | no | no | no |
| Signature | — | — | — | `X-BrowserHive-Signature: sha256=<hex HMAC-SHA256 of the raw body>` and `X-BrowserHive-Timestamp` when a secret is set |

- **Act buttons** (§9.6). The renderers draw an act button only when the channel's capabilities say `actButtons`; the transports take the tokens from `delivery.actTokens`, and the preview passes placeholders (`bh1:preview-<action>`), so the "What's the difference?" panel draws both Discord modes from the same renderer. A Telegram `callback_data` is at most 64 bytes; `bh1:` plus the 11-character token is 15.
- **Links without `publicUrl`.** The link builder is local (`http://127.0.0.1:9876/…`). Telegram and Discord refuse or cannot open such URLs on a phone, so their renderers then put the links in the text under an "Open on this computer" line instead of buttons; ntfy keeps its `view` actions labelled "Open on this computer"; the webhook sends them in `links` with `local: true`.
- **Screenshots (D-36).** Three triggers, each a producer asking for an image: an attention request (every reason, CAPTCHA included: a CAPTCHA hand-off is an attention request whose reason says so, and there is no separate detector), a vault confirmation (captured when the request is created, which is before the fill sequence starts: the fill waits for the approval; never while the session's secret window is open) and a session crash (the session's last stored screenshot, when one exists). The capture happens only when at least one active channel has `images[category]` on at content level `full`, and never when `recordToolResults=none`. It is a JPEG (quality 70, at the viewport's CSS size) of the session's active page, masked (`mask` over `input`, `textarea`, `select` and `[contenteditable]`) when any such channel sets `mask_images`, and unmasked when any does not; the message then carries one `image` block per variant and the outbox keeps, per channel, only the variant that channel may see (the masked one for `mask_images`; otherwise the unmasked one, or the masked one when that is all there is) or none when `images[category]` is off or the level is below `full`. A crash image is never masked (it is a stored frame), so a masking channel gets no crash image. Images are files in `<dataDir>/notifications/images/` (0600, named by an opaque ref), read by the adapters through an injected reader, and pruned after 7 days (the first prune runs 2 minutes after start, then every 6 hours, so a server that never runs 6 hours at a time still prunes); they are never served over the API. An ntfy server that refuses uploads (a self-hosted one without an attachment cache) gets the text alone.
- **The generic webhook** posts the contract (D-32) so users build their own consumers. Its URL is operator-supplied: `file:`, `data:` and every scheme but `http(s)` are refused when the channel is saved; a redirect is not followed when it changes scheme or host (`rejected: redirect`); a private or loopback target (Home Assistant, Gotify on the LAN) is allowed with a warning in the channel's `problem` field (SSRF note: the daemon makes the request from inside the network).
- **Rate limits.** Telegram answers 429 with `parameters.retry_after` (seconds), Discord with `retry_after` (float seconds) and `Retry-After`, ntfy with `Retry-After`; all become `rate_limited` with `retryAfterMs`. Edit spacing stays 3 s for every platform (§9.4).

### 9.6 Act buttons (D-41, D-42)

Act buttons let the operator answer from the chat. They are **off by default** per channel (`rules.act_buttons`); with them on, the channel's capabilities keep the message's `act` actions instead of degrading them to links:

| Platform | Presses arrive through | Presser | Allow-list default | Answer to the presser |
|---|---|---|---|---|
| Telegram | `getUpdates` long polling (`allowed_updates: ['message', 'callback_query', 'my_chat_member']`, 25 s wait), one poller per bot token shared by its channels and by the setup's `/start` wait; the next offset is stored in `notification_cursors` (`telegram:<bot id>`) after each batch, so a restart neither loses nor repeats a press; Telegram keeps undelivered updates 24 h | `callback_query.from.id` | the person who sent `/start` in the setup | `answerCallbackQuery` with a short text (an alert for a refusal) |
| Discord (bot mode) | the gateway: `INTERACTION_CREATE` of type 3 (message component), one connection per bot token (D-38) | `member.user.id` or `user.id` | the person who pressed "This is me" in the setup | an ephemeral reply (`type 4`, flags 64) when the command finishes in 2 s, else a deferred ephemeral reply (`type 5`) edited when it does (`PATCH /webhooks/{application_id}/{token}/messages/@original`) |
| ntfy (reply topic) | a streaming subscription `GET <server>/<reply topic>/json?since=<last id>` (a `reply_token`, or the channel's `token`, as the bearer), reconnecting with backoff; the last message id is stored in `notification_cursors` (`ntfy:<channel_id>`) | none (`ntfy:topic-b`) | no allow-list | none (the resolution replaces the notification) |
| Generic webhook | the consumer calls the REST API itself | its token's principal | — | — |

- **Minting.** When the outbox delivers a message with `act` actions to a channel whose adapter receives presses, it first writes one `notification_action_tokens` row per act action (fresh tokens for every call that draws buttons: only hashes are stored, so a token cannot be re-used), then passes `actTokens` to the adapter. A token is 11 URL-safe random characters, stored as its SHA-256; the button carries `bh1:<token>`; it expires after 24 h.
- **A press** (`NotificationActionService.press`) checks, in order: the token is known (otherwise the presser is told the button is no longer valid; nothing is stored); it belongs to the channel whose listener received it and the press came from that channel's chat or channel (`wrong_channel`); act buttons are on and the channel is `active` (`disabled`); it is unused (`used`) and unexpired (`expired`); the notification's state is `open` (`stale`); the presser is on `rules.allow_list` (`not_allowed`: the presser alone is told they are not allowed yet, where the admin adds them — Notifications → Channels → the channel → Answer from the chat — and their own id). It then claims the token (`used_at`, atomically; a lost race is `used`) and runs the command with the actor `telegram:<id>`, `discord:<id>` or `ntfy:topic-b`: `attention.resolve` → `AttentionService.resolve/reject(request_id, actor)` (scope `attention:resolve`), `vault.confirm.resolve` → `VaultService.resolveConfirm(request_id, approve|deny, actor)` (`vault:confirm`); `session.extend_lease` and `session.close` have no producer and no executor and are refused (`failed`). A request settled meanwhile (`ATTENTION_NOT_OPEN`, `CONFIRM_NOT_OPEN`, `NOT_FOUND`) is `stale`; any other error is `failed` with the scrubbed message.
- **Audit.** One `notification_actions` row per press of a known token, published as `action.recorded` on the `channels` topic and counted in `browserhive.notifications.actions{channel_kind,outcome}` (10 §7). The command's own effects (the request's `resolved_by`, the operator request history, the revision) are the normal ones.
- **The message.** The settled request produces its revision (§9.1) — the summary names the actor ("Resolved on Telegram by 123456789 after 42 s") — and the outbox edits the message silently: no buttons, the outcome, and the image kept.
- **Listeners.** `NotificationActionListeners` follows the registry: a channel with act buttons on and an adapter that receives presses is listened to; removing, pausing or turning act buttons off stops it (a shared poller or gateway connection closes 5 s after its last channel). Listener states (`connecting`, `connected`, `reconnecting`, `offline` with a reason such as "the token was refused" or "another program is polling this bot") are shown as `ChannelView.connection` and re-published with `channel.changed`. Transient failures back off 1 s → 30 s (Discord: → 60 s, resuming the gateway session where Discord allows it); a refused token is `offline` and retried every 5 minutes; a Telegram bot polled by another program or with a webhook set (409) is `offline` with that reason and retried every 30 s.
- **Secrets.** Bot tokens pass the `SecretRegistry`; gateway frames, update payloads and callback data are never logged; a token appears only in the platform message and, hashed, in the database.

### 9.7 Reports: digests and anomaly alerts (D-43, D-44, D-45)

A channel schedules reports in its rules: `digest {every: 'day'|'week', at: 'HH:MM', day?: 'mon'…'sun' (weekly; default `fri`), weekdays_only?: boolean (daily; default `false`)}` (the dashboard and the startup flag default a daily digest to 09:00 and a weekly one to Friday 17:00) and `anomaly {error_rate?, min_calls?, attention_minutes?, blocked_spike?, blocked_min?, capacity?, degraded?}` (each check's number, or `null`/`false` to switch it off; absent = the default), in the channel's `time_zone` (IANA; absent = the host's zone, read at each evaluation). `ReportScheduler` (`app/notifications/report-scheduler.ts`, injected clock, interval scheduler and host-zone reader, like `RetentionScheduler`) ticks every 60 s **only while at least one channel or the in-app settings schedule a report** and follows registry reloads and settings changes; the report producers (`reports.ts`) are pure and table-driven; the facts come from `ReportFacts` (`report-facts.ts`) over `AnalyticsQueries` and the repositories (§7.2), never raw SQL in the app layer.

- **Occurrences.** `schedule.ts` computes the scheduled instants of a rule in its zone: each local day (weekly: each local `day`; weekdays only: each local Monday to Friday) at `at`. With weekdays only, Monday's window starts at Friday's occurrence, so the weekend is in Monday's digest. A local time skipped by a DST change is shifted by the gap (02:30 on a spring-forward night fires at 03:30); a repeated one fires once, at its first occurrence. The window of an occurrence is `[previous occurrence, occurrence)` (23 or 25 hours across a change), starting no earlier than the end of the channel's last window.
- **Cursor.** `notification_cursors['digest:<channel_id>'] = {spec, last, until}`: the rule it belongs to (`scheduleKey`: `day[-weekdays]` or `week:<day>`, the time and the zone), the last handled occurrence (or when the rule was armed) and the end of the last window. The in-app schedule (D-45) has the same cursor under `digest:in-app`. A tick handles the occurrences in `(last, now]`: none → nothing; otherwise the newest is produced and the older ones are skipped (`skipped: n`). It is late when produced more than `LATE_AFTER_MS` (5 min) after its time. The notification, its delivery row and the new cursor are written in one transaction, so a window is produced exactly once across crashes and restarts. A new channel, a changed rule (`spec` differs) or a missing cursor arms at `now` and produces nothing; the next occurrence after it is the first report.
- **Digest facts** for `[since, until)` and the period before it: sessions started (`windowCounts`) and live now; tool calls, errors and the error rate (and the previous period's rate); attention requests created, resolved, rejected, timed out and still pending, with the median wait of answered ones (`windowStats`); vault accesses by result (`countByResult`); blocked requests with the top pattern and domain (`BlocklistAuditRepository.stats`); the slowest tool (the highest p95 among tools with at least 5 calls, `toolLatency`) against its p95 in the previous period; the top errors (`topErrors`, 3); open degradations (`SystemEventRepository.open`, severity warn and error); calls per harness (`harnessMetrics`); tool calls per hour (per 12 hours for a weekly digest) for the chart (`activity`).
- **Empty.** A period with no session started, no tool call, no attention request, no vault access, no blocked request and no open degradation is empty: the notification is written with its delivery row `suppressed: empty` and nothing is sent.
- **Digest message** (`digest.daily` / `digest.weekly`, reports · info · final, thread `digest:<channel_id>:<until>`), built at the channel's content level (the in-app copy at `full`):

| Part | `counts` | `titles` (default) | `full` |
|---|---|---|---|
| title | "Daily digest · Tue 29 Sep" / "Weekly digest · 22–29 Sep" (dates in the channel's zone) | same | same |
| summary | "12 sessions (2 live) · 3 412 tool calls · 68 errors (2.0 %)" | same | same |
| fields | sessions; tool calls with the error rate and its change; attention (created · resolved with the median wait · timed out · waiting); vault fills (total · failed); blocked requests (total) | + vault results by name, the top blocked pattern, the slowest tool (name, p95, previous p95) | + the most blocked domain |
| chart | "Tool calls per hour" | same | same |
| tables | — | top errors (error code · tool · count · sessions); harnesses (harness · sessions · tool calls · errors), both only when non-empty | same |
| degradations | "N open problems" | each open degradation's code and since when | + its message |
| footer | the window ("28 Sep 09:00 → 29 Sep 09:00 · Europe/Berlin"); when late, "Sent late: BrowserHive was not running at 09:00."; when windows were skipped, "N earlier digests were skipped while BrowserHive was off." | same | same |
| action | open "Open Overview" → `/overview?since=<since>&until=<until>` | same | same |

  `alert` is false when the scheduled time is inside the channel's quiet hours (a silent send). The message carries `report {window, time_zone, late, skipped, manual}`.
- **Anomaly checks.** `notification_cursors['anomaly:<channel_id>'] = {last, active: {check: {since, value, threshold}}, notification_id}`. At the first tick after each top of the hour (UTC-aligned), and once at start when a check is due, the facts of the trailing hour are computed once (tool calls and errors, blocked requests and the 24 hours before, pending attention requests with their wait, live sessions and `maxSessions`, unresolved error-severity system events) and each channel's checks are evaluated with `evaluateAnomalies(facts, thresholds, previous)` (the table of D-44). A channel in its quiet hours is skipped without moving `last`, so the first tick after them checks. Outcomes: a **crossing** (a check became active) → a new `report.anomaly` notification (alert, open, thread `anomaly:<channel_id>`; the previous open one is revised `final` silently) listing every active check, new ones first, with value, threshold and since when; a change without a crossing → a silent revision of the open alert; every check cleared → a silent revision to `resolved` ("Back to normal since 15:00 · it lasted 2h 05m"); no change → nothing. The cursor is written in the notification's transaction.
- **In-app copies (D-45).** With each channel digest (and each digest of the in-app schedule) the same transaction looks up the period's in-app copy by thread (`report:digest:<scheduleKey>:<since>:<until>`) and inserts it when missing: built from the same facts at `full`, in the schedule's zone, `late`/`skipped`/`manual` as produced, `target` `/notifications/reports/<id>`, `read_at = created_at` (a digest never counts as unread), `dismissed_at` null; the channel copy's `source_event_id` names it. An empty digest writes no in-app copy. A new in-app copy is announced with `notification.created` on the `notifications` topic after the commit (the dashboard never toasts a digest). A manual digest that is sent has its own copy (`report:digest:now:<zone>:<since>:<until>`); a preview writes nothing.
- **Anomaly watches (D-45).** `notification_cursors['anomaly:in-app'] = {watches: {<key>: {last, active, notification_id}}}`, one watch per distinct effective thresholds (`anomalyThresholds` serialised) among the channels with `rules.anomaly` and, when the in-app switch is on, its rule. Each watch is checked at its hourly slot before the channels, with the same facts, `evaluateAnomalies` and outcomes as a channel, but without quiet hours and at `full`, in the in-app settings' zone (else the host's); its alerts are unread `system` rows (they count toward the badge; the dashboard toasts them per the toast preferences) with thread `report:anomaly:<watch hash>:<started at>` and target the report page; revisions publish `notification.updated`. A channel alert written in the same pass (or later in the episode) names the watch's open alert in `source_event_id`. A watch no longer wanted is dropped from the cursor and its open alert revised `final` silently ("No longer checked.").
- **"Send a digest now"** (`POST /channels/{id}/digest`): the same producer for the period ending now, `manual: true`, never late and never suppressed as empty; sent through the adapter outside the queue like the test send (a delivery row with reason `manual`), without touching the cursor.
- **Deleting a channel** removes its cursors (its watch goes at the next check when no other schedule shares its thresholds). A paused or broken channel's due report is produced and logged `suppressed: channel_paused`; its cursor moves on, so a resume sends nothing stale.
- **Cost.** With no channel and no in-app setting scheduling a report no timer runs. A digest is a dozen indexed queries once a day per channel; the anomaly facts are gathered once per hour for all channels.

## 10. Design notes

- `POST /sessions/{id}/input` exists so takeover can be scripted without a WebSocket client; it shares the attention gate and audit path with the WS `input` command.
- Operator requests are exposed as two resource views (`/attention`, `/vault/confirm`) over one table. A combined `/operator-requests` endpoint was considered and rejected: it would be a third view of the same rows with no consumer.
- `mcp_connections` records what the transport, `initialize` and each call reveal (headers, URL, `_meta`, `User-Agent`, `clientInfo`, protocol version, capabilities, the stdio environment; see 02 §1.4). An explicit client-metadata tool is not added, because the tool catalog is a stable contract (D-12) and self-reported identity is observability only (D-30). Per-harness counts are their own endpoint (`/metrics/harnesses`) rather than an `/activity` grouping, because a session's harness and a call's harness come from different tables.
- The session cookie uses `Path=/` because the dashboard and the API share the origin root.
