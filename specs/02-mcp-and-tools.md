---
title: "MCP server and tools"
spec: "02"
status: Normative
scope: The MCP server (identity, transports, authentication, client metadata), the declarative tool layer and its dispatcher, the stable catalog of 46 tools, the attention, auth-state and humanize models as agents see them, contract goldens, and the programmatic API.
audience: Contributors implementing or changing the MCP layer and tools; authors of MCP clients and agents; reviewers of tool-contract changes.
related:
  - 00-decisions.md
  - 01-overall-architecture.md
  - 03-admin-backend.md
  - 10-error-handling-and-telemetry.md
  - 11-stealth.md
---

# 02 — MCP API Surface, Tool Definitions and Contracts

> **Conventions.** The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be interpreted as described in
> RFC 2119 when they appear in uppercase. `D-NN` identifiers refer to entries in the
> [decision log](00-decisions.md). Terminology follows the [specification index](README.md#conventions).

Scope: the MCP server (transports, auth, capabilities), the declarative tool layer and dispatcher, and the **catalog of 46 tools** (the 43 of 0.1.0 plus `get_text`, `delete_saved_auth` and `list_templates` (spec 13 §5.1), 0.3.0; existing tools frozen, new tools additive under D-12). Decisions: D-02 (single port, official SDK), D-05 (contracts, snake_case wire), D-07 (error registry), D-08 (telemetry), D-09 (principals), D-12 (stable tool contract), D-15 (operator requests).

The stability contract of this spec: **an agent that works against a release of BrowserHive MUST keep working, unchanged, against every later release with the same major version.** Names, parameter names, defaults, enums, result shapes and error codes are contract; changes are additive (D-12).

---

## 1. MCP server

### 1.1 Identity and capabilities

- `serverInfo`: `{ name: 'browserhive', version: <generated version.ts> }`. `name` is overridable only through the programmatic API (`createServer({ name })`) for embedders.
- Capabilities advertised: `tools: { listChanged: true }` (the list can change when a pack is enabled at runtime; today it only differs by configuration at boot), `logging: {}` (server → client `notifications/message`, level-gated per client, off by default), `completions` not advertised, `resources`/`prompts` **not** advertised (BrowserHive has none; adding them later is additive).
- `instructions`: a short server-level instruction string: what BrowserHive is, that `launch_session` must precede page tools, that `request_attention` blocks, and the min-attention-wait floor when configured; with the `templates` pack enabled, one sentence on `list_templates` (spec 13 §5.1).
- Protocol: whatever the pinned `@modelcontextprotocol/sdk` negotiates (2025-06-18 at the time of writing). The SDK is pinned exactly; upgrades are deliberate PRs with the tool goldens re-checked.

### 1.2 Transports

**Streamable HTTP (default, `transport=http`).** `WebStandardStreamableHTTPServerTransport` from the SDK (or `@hono/mcp`'s `StreamableHTTPTransport`, which wraps it) mounted in the Hono app at `/mcp` (`POST` requests, `GET` standalone SSE stream, `DELETE` session end). Options:

| Option | Value | Why |
|---|---|---|
| `sessionIdGenerator` | `() => 'm-' + nanoid(16)` | stateful sessions so a client can hold a standalone SSE stream and resume |
| `onsessioninitialized(id)` | creates the `mcp_connections` row with the identity resolved from `initialize` (§1.4) | client identity, the System page's MCP connections |
| `onsessionclosed(id)` | marks the record closed; cancels open attention requests owned by that MCP session **only if** the principal has no other live MCP session (agents reconnect) | see §5 |
| `enableDnsRebindingProtection` | **off**; `handleMcpRequest` applies the dashboard's Host policy instead (`isHostAllowed`, 03 §2: loopback names and the bound host on any port, `allowedHosts`, and IP literals under a wildcard bind), answering a foreign Host with 403 `Invalid Host header` | the SDK's check matches `host:port` exactly, which rejected every request behind a port mapping or SSH tunnel while the dashboard kept working |
| `allowedOrigins` | empty (non-browser clients); browser-origin MCP clients are out of scope | |
| `keepAliveMs` | 25 000 | under the common 30 s idle proxies cut |
| `enableJsonResponse` | `false` (SSE responses) | progress notifications for `request_attention` and `type_text` need a stream |
| `eventStore` | in-memory ring per stream, bounded (256 events / 1 MiB), for `Last-Event-ID` resumption | reconnect during a long `request_attention` |
| `maxRequestBodySize` | 4 MiB (`MCP_MAX_REQUEST_BODY_BYTES`, the SDK default, set explicitly); the `initialize` body `handleMcpRequest` reads itself gets the same bound. Over it → HTTP `413`, JSON-RPC `-32000`; a batch over 100 messages → HTTP `400` (SDK) | `/mcp` bypasses the REST body limit (03 §2); D-46 |

Bun's per-connection idle timeout (default 10 s) is lifted for every authenticated `/mcp` request (`disableIdleTimeout`, 03 §2): the 25 s keep-alive and progress heartbeats are slower than 10 s, so without it Bun would cut the SSE stream of a blocked `request_attention` / confirm-gated `vault_fill` / `get_attention_result`, the SDK client would give up after its resumption attempts, and the result would never be delivered. Covered by `packages/browserhive/test/integration/attention-http.test.ts` (a 40 s wait, then a REST resolve).

One `McpServer` instance and one transport are created **per MCP session** (the SDK binds exactly one transport to a server instance) and kept in a map keyed by session id; the tool registry, dispatcher and services behind them are shared. The Hono route looks up or creates the pair from the `mcp-session-id` header.

**stdio (`transport=stdio`).** `StdioServerTransport`. No HTTP listener at all. stdout is the protocol stream; every log line, banner and warning goes to stderr unconditionally. Attention tools return `ATTENTION_REQUIRES_HTTP`; vault works except `dashboard_confirm` entries (auto-deny). One principal, `local`.

Never both in one process (D-02).

### 1.3 Authentication on `/mcp`

The MCP route runs the same `AuthenticationProvider` chain as the admin API (D-09), restricted to the `bearer-token` provider:

- `auth=off` (default; loopback only): no header required; principal is `{ subject: 'local', kind: 'agent' }`.
- `auth=token`: `Authorization: Bearer <token>` required on **every** request (initialize included). Missing or unknown token → HTTP `401` with `WWW-Authenticate: Bearer realm="browserhive"` and a problem+json body; the SDK never sees the request. A valid token yields `{ subject: <token principal>, kind: 'agent', scopes: ['mcp:*'] }` passed to the transport as `authInfo`; the dispatcher reads it from `extra.authInfo`.
- Tokens: stored hashed (SHA-256 with a public 8-char prefix for lookup, constant-time compare on the hash) in `credentials` (kind `api_token`), seeded on first start for principal `agent-1` (32 random bytes, base64url), printed once. `BROWSERHIVE_AUTH_TOKENS=name:token,…` merges ephemeral tokens (never persisted). Revocation/expiry via `browserhive admin tokens` and the dashboard (System page).
- Non-loopback `host` without `auth=token` is refused at config time unless `allowInsecureBind=true`.

### 1.4 Principals, MCP sessions and client identity

Ownership is keyed on the **principal**, never on `Mcp-Session-Id`: a reconnecting client (new MCP session, same token) keeps its browser sessions. Under `auth=off` everything is owned by `local`.

Each MCP session (each stdio process) gets a row in `mcp_connections` (DDL in 03 §7). Identity is **self-reported observability** (D-30): recorded and shown faithfully, never used for any decision except the narrowing harness lists of vault rules (D-48, §3.13), which only remove access and are not a security boundary, and described once on every surface as "reported by the client or by your configuration; BrowserHive can't verify it".

**Signals.** What each transport can see:

| Signal | HTTP | stdio |
|---|---|---|
| `initialize`: `clientInfo.name`, `.version`, `.title`, `capabilities`, `protocolVersion`, `_meta` | yes | yes |
| Per request: headers, URL (`extra.requestInfo`) | yes, every request | — |
| Per call: `params._meta` of `tools/call` | yes | yes |
| `User-Agent`, remote IP (the client IP of 03 §2, honouring `trustedProxies`) | yes | — |
| Process environment | — | `BROWSERHIVE_HARNESS`, `BROWSERHIVE_MODEL`, `BROWSERHIVE_WORKSPACE`; `CLAUDECODE`, `GEMINI_CLI` |

Headers (case-insensitive; a blank value counts as absent): `X-BH-Agent-Harness` (alias `X-BH-Harness`), `X-BH-Agent-Model` (alias `X-BH-Model`), `X-BH-Workspace`, and `X-BH-Meta-<Name>` for the meta bag. `_meta` keys: `ai.browserhive/harness`, `ai.browserhive/model`, `ai.browserhive/workspace`, and any other `ai.browserhive/<name>` for the meta bag; the `browserhive.ai/` prefix is read as an alias (never `browserhive.ai/traceId` or `browserhive.ai/error`, which keep their meanings). URL: `?harness=<name>` on the `/mcp` endpoint (query only; there is no path form). The identity environment variables are read by the stdio listener, not by the config resolver (08 §2.2).

**Resolution, per request.** Every tool call resolves the identity from the connection's signals (`initialize`, the environment, the `initialize` request's headers and URL) overlaid with its own (its request's headers and URL, its `_meta`), and the connection row is updated when the result changes: `mcp_connections` is a cache of the latest resolution, so the design keeps working when a stateless MCP revision removes `initialize` (D-30). Harness, highest source first; the winner's source is `harness_source`:

1. `env` — `BROWSERHIVE_HARNESS` (stdio) · `header` — `X-BH-Agent-Harness` / `X-BH-Harness` (HTTP);
2. `injected_env` — set by the harness itself in the environment of stdio servers it spawns: `CLAUDECODE` → `claude-code`, `GEMINI_CLI` → `gemini-cli` (a non-empty value other than `0`/`false`);
3. `url` — `?harness=`;
4. `meta` — `_meta['ai.browserhive/harness']` of the call, then of `initialize`;
5. `client_info` — `clientInfo.name` through the alias table;
6. `user_agent` — `User-Agent` through the alias table;
7. `none` — `unknown`.

`capabilities` and `protocolVersion` are recorded and shown, not used to infer a harness (no verified ambiguity needs a tie-breaker; a fingerprint would be a guess). Normalisation (`normalizeHarness`, `contracts/harness`): declared values (steps 1, 3, 4) map through the slug, label and alias tables case- and punctuation-insensitively (`Claude Code`, `claude_code` → `claude-code`); an unrecognised declared value is kept as a sanitised slug (lower-case, runs of other characters become `-`, at most 32 characters). `clientInfo.name` and `User-Agent` map only through their alias tables; an unrecognised `clientInfo.name` is kept as a sanitised slug, while generic SDK defaults (`mcp`, `mcp-client`, `example-client`, `test-client`, `client`, `cli`, `rmcp`, `acp`) and an unrecognised `User-Agent` give no signal. Signals of lower rank that name a *different* harness are **conflicts**: stored on the connection (`[{source, value, harness}]`), logged once per connection at `info` (`harness signals disagree`, naming the winner and what it shadowed), never a refusal.

Model (declared only; MCP has no way to learn the model): `header` (`X-BH-Agent-Model`/`X-BH-Model`) or `env` (`BROWSERHIVE_MODEL`), then `meta` (`ai.browserhive/model`, call then `initialize`); recorded with `model_source`; absent is `null`, shown as "not reported". Workspace: `X-BH-Workspace` / `BROWSERHIVE_WORKSPACE`, then `meta` (`ai.browserhive/workspace`); stored in `workspace` and, for compatibility, in `agent_name`.

**Meta bag.** `X-BH-Meta-<Name>` headers (the name lower-cased, as HTTP delivers it) and other `ai.browserhive/*` `_meta` keys, call over `initialize` over headers. Values are strings (numbers and booleans are stringified; other types are dropped). Caps: 16 keys, key ≤ 64 characters, value ≤ 256 bytes (UTF-8), 4 KiB in total over keys and values; entries past a cap are dropped and the connection logs one `info` line (`meta bag capped`, with the dropped count). Stored verbatim in `meta_json`; shown only as a key/value table; never faceted, filtered, used as a metric attribute or consulted by any code path.

**Vocabulary.** `contracts/harness` holds the slug list with display labels, the alias tables and `normalizeHarness()`, `harnessLabel()` and `metricHarness()`. Slugs: `claude-code`, `claude-desktop`, `codex`, `cursor`, `cursor-cli`, `opencode`, `gemini-cli`, `vscode`, `copilot-cli`, `cline`, `roo-code`, `kilo-code`, `windsurf`, `continue`, `zed`, `goose`, `lm-studio`, `jetbrains`, `junie`, `n8n`, `raycast`, `crush`, `amp`, `kiro`, `amazon-q`, `warp`, `qwen-code`, `factory-droid`, `augment`, `antigravity`, `grok-cli`, `kimi-code`, `chatgpt`, `letta-code`, `cherry-studio`, `librechat`, `jan`, `mcp-inspector`, `other`, `unknown` (each with its evidence, verified live or from source, in `docs/guide/mcp-clients.md`). Since D-48 the table also feeds the harness lists of vault rules, so an alias is added only on evidence of the exact name a harness sends, prefixes stay specific (`dev.warp.`, `qwen-cli-mcp-client`, `grok-shell-`, `kiro`), and a new injected variable is added only when the harness sets it for the MCP servers it spawns (never a terminal marker that leaks to nested processes). On the wire `harness` is a string, never an enum: unrecognised slugs are valid values and display as themselves.

**Where it lands.** The row stores the resolved harness, its source and conflicts, model and its source, workspace, `clientInfo` (name, version, title), protocol version, capabilities, `User-Agent`, IP and the meta bag. Since schema v7 the row also stores the **declared name** (`harness_declared`): the raw value of the winning signal when its source is a declared one (steps 1, 3 and 4), trimmed and capped at 200 characters, `NULL` otherwise. A browser session records `connection_id`, its **launch harness** (`sessions.harness`, written once at creation) and its launch declared name (`sessions.harness_declared`, written with it; the only identity a vault rule reads, D-48) and carries the connection's identity as `SessionSummary.client` (03 §4.2). The resolved harness of each call rides on the dispatcher's observation (`ToolObservation.harness`) and on the `tool.called` feed row, and becomes the `browserhive.harness` span attribute (10 §6). Per-call `_meta` also contributes tracing: a W3C `traceparent` (or a bare 32-hex id under `browserhive.ai/traceId` or `traceId`) is adopted as the parent of the tool span (D-08).

## 2. Tool definitions

### 2.1 `ToolDefinition<I, O>`

Every tool is one exported constant in `core/src/interface/mcp/tools/<pack>/<tool>.ts` built with a helper that types the handler from the zod schemas:

```ts
interface ToolDefinition<I extends z.ZodObject | undefined, O extends z.ZodType> {
  name: ToolName;                       // frozen union from contracts
  title: string;                        // human title (annotation)
  description: string | ((runtime: RuntimeFacts) => string); // request_attention is dynamic
  input?: I;                            // omitted ⇒ registered without a schema (3 argument-less tools, §3)
  output: O;                            // → outputSchema + structuredContent (additive)
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  capability: 'read' | 'mutate' | 'navigate' | 'credential' | 'attention' | 'lifecycle';
  requires?: { transport?: 'http'; vault?: true };             // TOOL_NOT_AVAILABLE / ATTENTION_REQUIRES_HTTP / VAULT_NOT_CONFIGURED (see §2.4)
  policies: ToolPolicy[];               // e.g. sessionOwnership, urlBlocklist('url'), evaluateAllowed, sandboxPath('save_path')
  telemetry: { captureArgs: 'full' | 'shape' | 'none'; captureResult: 'full' | 'size' | 'none' };
  errors: ErrorCode[];                  // documented codes; the dispatcher may add INTERNAL_ERROR
  since: string;                        // semver of first appearance ('0.1.0' for the first 43, '0.3.0' for get_text, delete_saved_auth and list_templates)
  handler: (ctx: ToolCallContext, args: z.infer<I>) => Promise<ToolResult<z.infer<O>>>;
}
```

`ToolResult` is either `{ kind: 'json', value }` (serialized with `JSON.stringify(value ?? null)` as one `text` block, plus `structuredContent` for object outputs; bare-array outputs such as `list_tabs` are text only, because MCP `structuredContent` must be an object) or `{ kind: 'content', content: ContentBlock[] , structured?: object }` (only `screenshot`). Schemas come from `@browserhive/contracts/tools`; the MCP `inputSchema` is produced by the SDK's zod-4 path. Constraint: every input is a flat `z.object` (or `looseObject`) — **never a union at the top level** — because strict clients reject `oneOf`/`anyOf` roots.

`ToolPack` = `{ id, tools: ToolDefinition[], requires?: { transport?, vault?, admin? } }`. Packs: `lifecycle`, `introspection`, `navigation`, `tabs`, `interaction`, `inspection`, `waits`, `dialogs`, `state`, `files`, `authStates`, `attention`, `vault`, `templates` (spec 13; `TOOL_NOT_AVAILABLE` when `templates=false`). The registry is the single list; `ALL_TOOL_NAMES` is derived from it and pinned by the wiring test and the golden (§8). No other hand-maintained name list may exist (the recorder asks the definition for `capability === 'navigate'` instead of a `NAVIGATION_TOOLS` array).

### 2.2 `ToolCallContext`

```ts
interface ToolCallContext {
  principal: RequestPrincipal;         // from authInfo or LOCAL
  connectionId: string | null;         // MCP session's connection record
  client: SessionClientInfo | null;     // the identity resolved for this call (§1.4)
  request: RequestContext;             // trace_id, span_id, request_id (AsyncLocalStorage, D-08)
  eventId: string;                     // 'e-<ulid>', minted before the handler; used by screenshot archival
  reportProgress: (p: { progress: number; total?: number; message?: string }) => Promise<void>;
  signal: AbortSignal;                 // aborted on notifications/cancelled or transport close
  log: (level, msg, fields?) => void;  // child logger bound to tool/session/event ids
  services: { sessions; attention; vault; authStates; blocklist; runtime };
}
```

`eventId` is passed explicitly as a field of the context, so a handler never needs to reach into SDK internals to correlate its artefacts with the observation.

### 2.3 Dispatcher pipeline

One function wraps every tool; nothing registers with the SDK directly.

```
resolve(name)             → TOOL_NOT_AVAILABLE if the pack is disabled by configuration
mint eventId, open span "mcp.tool <name>" (parent from _meta traceparent)
bound(args)               → INVALID_ARGUMENTS  when the arguments hold more than 100,000 array elements and object members (any depth), counted before validation (D-46)
parse(args)               → INVALID_ARGUMENTS  (zod issues in details; text = "[INVALID_ARGUMENTS] <first issue path>: <message>")
authorize(principal)      → ownership via sessions.get(session_id, principal) for every tool that names a session
policies                  → URL_SCHEME_NOT_ALLOWED, URL_BLOCKED, EVALUATE_DISABLED, PATH_NOT_ALLOWED, UNSAFE_LAUNCH_ARG … (thrown before touching the browser)
execute(handler)          → ToolResult
map error                 → AppError (registry code) — unknown errors become INTERNAL_ERROR with a private cause
classify outcome          → soft failures for tools that *return* failure (vault_fill status≠success, attention rejected/timeout/cancelled, navigate HTTP 4xx/5xx) get a synthetic audit code (fixed set: ORIGIN_MISMATCH, VAULT_FILL_AUTH_FAILED, VAULT_FILL_BLOCKED, VAULT_LIST_DENIED, ATTENTION_REJECTED, ATTENTION_TIMEOUT, ATTENTION_CANCELLED, HTTP_<n>)
shape response            → text block(s) + structuredContent; redaction scrub on both
observe                   → exactly one ToolInvocation to the recorder, in `finally`
```

Invariants:
- **Every terminal outcome emits exactly one observation**, including `TOOL_NOT_AVAILABLE`, `INVALID_ARGUMENTS` and authorization failures, so the audit trail shows calls that never reached a handler. Observation carries `{ eventId, tool, sessionId, tabId, args (per capture policy, key-redacted), ok, errorCode, errorMessage (redacted), resultText (capped 16 KiB, redacted), resultSize, durationMs, ts, principal, connectionId, harness, traceId }` (`harness`: the slug resolved for this call, §1.4). The recorder redacts `args` again (10 §9) and then stores at most 64 KiB of them; larger arguments become the marker `{_truncated: true, bytes, preview}`, for rejected calls too (D-47).
- The observer can never alter the result (errors inside `observe` are logged, never rethrown).
- `sessions.get(id, principal)` is the only ownership check; it also resets the sliding lease and stamps `last_tool_at`. `SESSION_ACCESS_DENIED` carries the byte-identical message of `SESSION_NOT_FOUND`, so a foreign session is indistinguishable from an unknown one.
- Redaction (`vault.redaction.scrub(sessionId, text)` + key-based `redactKeys`) is applied to the text block and to `structuredContent` (walked as strings) before the response leaves the dispatcher. Image blocks are not scrubbed (documented).

### 2.4 Error shaping

User-visible errors are returned as an MCP tool result with `isError: true`, one `text` block `"[CODE] message"` (the text format agents parse, stable under D-12), and the structured error `{ code, message, retryable, hint?, details? }` from the registry in `_meta['browserhive.ai/error']` (D-07). The structured error is **not** placed in `structuredContent`: the SDK client validates any `structuredContent` against the tool's `outputSchema`, error results included, so it would turn every tool error into a client-side protocol exception. Successful results carry `structuredContent`. Protocol-level JSON-RPC errors are used only for unknown tool names and malformed requests (SDK behavior).

## 3. Frozen tool catalog

Conventions: `Timeout` = `int ≥ 0, default 30000` ms (`0` = no timeout); `TabId` = optional string, omitted ⇒ active tab, unknown ⇒ `TAB_NOT_FOUND` (omitted with no open tab ⇒ `TAB_NOT_FOUND` with `tab_id: '<active>'`, whose message adds "The session has no open tab; open one with new_tab.", and `session_info.current_url` is `null` while the session has no tab: workload test B2, 2026-11-17); `Selector` = non-empty string; `WaitUntil` = `load|domcontentloaded|networkidle|commit`. "Session errors" = `SESSION_NOT_FOUND`, `SESSION_DEAD`, `SESSION_ACCESS_DENIED` (only under `auth=token`). "Page errors" = `PAGE_CLOSED` (the tab closed under the call) and `BROWSER_CRASHED` (the browser is gone, or a target closed with no tab resolved), from the driver-error classifier (spec 10 §1.5): every tool whose driver calls on a tab are classified can return both, and `launch_session`, `get_cookies`, `set_cookies` and `set_extra_http_headers` (context calls, no tab) can return `BROWSER_CRASHED`. The rows below leave them out; the contracts' `errors` arrays (`PAGE_ERRORS`) and the generated tool reference list them. Annotation columns: **RO** readOnlyHint, **D** destructiveHint, **I** idempotentHint, **OW** openWorldHint. All results are JSON text (+ `structuredContent`) unless stated.

### 3.1 Lifecycle

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `launch_session` | `slug: string` (regex `^[a-z][a-z0-9-]{1,31}$`, message `slug must match /^[a-z][a-z0-9-]{1,31}$/`) · `channel: enum(chromium,chrome,edge)` default **server `defaultChannel`** · `incognito: boolean=false` (adds `--incognito` for chrome/edge only) · `headless: boolean` default **server `defaultHeadless`** · `persistence_mode?: enum(memory,persistent,storage-state)` (omit ⇒ server `persistence`) · `restore_profile?: string` (needs `persistent`) · `launch_options?: looseObject{ args?: string[], executablePath?: string, …passthrough }` · `context_options?: looseObject{}` (string `storageState` = saved auth name) · `disable_evaluate: boolean=false` · `vault_enabled: boolean=true` · `stealth?: boolean` · `fingerprint?: boolean` · `humanize?: boolean` (omit ⇒ server defaults; fingerprint/humanize collapse to false when stealth is off) · `template?: string` (a session template's name; the session starts signed in to its sites; agent-facing wording and option rules in spec 13 §5.2–§5.3; implementation in spec 13 §3) | `SessionMetadata`: `{ session_id, slug, channel, incognito, headless, persistence_mode, current_url: string\|null, created_at, owner, lease_expires_at, lease_paused_at: number\|null, disable_evaluate, vault_enabled, stealth, fingerprint, humanize, identity: AppliedIdentity\|null }` (+ additive `proxy_label: string\|null` (D-13); the JSON text also carries `driver: 'patchright'\|null` (always `'patchright'` once launched, D-65; before 0.3.0 it could be `'playwright'`), which is outside `outputSchema` and therefore not in `structuredContent`; + additive `template: {name, sites: [{site, status}]}` for template sessions only, spec 13 §5.2) | `INVALID_SLUG`, `UNKNOWN_CHANNEL`, `SESSION_LIMIT_REACHED`, `SESSION_ALREADY_EXISTS`, `UNSAFE_LAUNCH_ARG`, `INVALID_PERSISTENCE_CONFIG`, `AUTH_STATE_NOT_FOUND`, `BROWSER_NOT_INSTALLED` (typed; names the install command: `browserhive init` for `chromium`, `browserhive init --installChrome` for `chrome`; the requested channel is never swapped for another, D-18, D-26), `TEMPLATE_NOT_FOUND`, `TEMPLATE_BUSY`, `TEMPLATE_NEEDS_LOGIN`, `TEMPLATE_UNAVAILABLE`, `TEMPLATE_DISABLED` (template launches, spec 13 §12), `SANDBOX_UNAVAILABLE` (`retryable: never`: the sandbox was required, by `sandbox=on` or by `launch_options.chromiumSandbox: true`, and this browser cannot run with it on this host; the message ends with what to do, `details.alternatives` lists the channels checked to sandbox here, D-27) | no/no/no/yes |
| `close_session` | `session_id: string` | `{ session_id, closed: boolean }` — unknown id ⇒ `closed: false`, never throws | none (ownership: a foreign id also answers `closed: false`, indistinguishable from unknown) | no/yes/yes/no |
| `list_sessions` | *(none; registered without a schema, see below)* | `SessionMetadata[]` — **only the caller's sessions** under `auth=token` | none | yes/no/yes/no |

`list_sessions`, `server_status` and `list_saved_auths` take no arguments and are registered without an input schema. The SDK then advertises the minimal `{ "type": "object", "properties": {} }` and passes no arguments to the handler, so a call with no `arguments`, an empty object or stray keys all succeed. Clients that omit `arguments` for argument-less tools are common, and the advertised entry is the simplest schema every client accepts. The advertised entry is pinned by the tool goldens (§8).

### 3.2 Introspection

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `server_status` | *(none)* | `{ uptime_ms, version, transport: 'stdio'\|'http', sessions: { count, limit: number\|null }, vault: { enabled, backend: string\|null, evaluate_warning: boolean }, persistence_mode }`. `limit` is the effective cap (derived from host RAM by default, D-21), `null` only when `maxSessions=unbounded`; from spec 13, `count` is the number of browser slots in use (exclusive sessions + running template hosts), what `limit` bounds, so it never reveals template sessions (D-56, D-51) | none | yes/no/yes/no |
| `session_info` | `session_id` | `{ session_id, config: { slug, channel, headless, incognito, persistence_mode, disable_evaluate, vault_enabled, stealth, fingerprint, humanize, owner }, page_count, current_url, created_at, last_tool_at, lease_expires_at, navigation_count }` (+ additive `template` for template sessions, spec 13 §5.2) | session errors | yes/no/yes/no |

### 3.3 Navigation

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `navigate` | `session_id` · `url: string` (web schemes only, see below) · `wait_until: WaitUntil='load'` · `timeout: Timeout` · `tab_id?` | `{ session_id, url: page.url(), status: number\|null, download? }`; `navigation_count++`; HTTP 400–599 status is a **soft failure** (`HTTP_<n>` audit code, not an error). **A URL that answers with a download** (`Content-Disposition: attachment`; Playwright rejects the `goto` with `Download is starting`) is captured through `download_file`'s code path: the `download` listener is armed before the `goto`, the file lands in the managed downloads dir, and the call succeeds with the tab's unchanged URL, `status: null` and additive `download: { saved_to, suggested_name, size }` (the `download_file` field names); no visit is recorded and `navigation_count` is unchanged. The save is bounded by what is left of `timeout` (`0` = no limit); a failed or unfinished transfer is cancelled and answers `DOWNLOAD_FAILED`. Not an error, because the agent asked for that URL and holds no selector `download_file` could click. Before T2b, Patchright's client-side document route buffered document responses in stealth sessions, so a broken transfer could be saved truncated; BrowserHive now turns that route off on every context (D-65, D40), and a transfer that breaks or outlives `timeout` is `DOWNLOAD_FAILED` at every stealth level | session, `URL_SCHEME_NOT_ALLOWED` and then `URL_BLOCKED` (both before the browser is touched), `TAB_NOT_FOUND`, `NAVIGATION_TIMEOUT`, `NAVIGATION_FAILED`, `DOWNLOAD_FAILED` | no/no/no/yes |
| `go_back` | `session_id` · `wait_until='load'` · `timeout` · `tab_id?` | `{ session_id, url }`; count++ | session, `TAB_NOT_FOUND`, `NAVIGATION_TIMEOUT`, `NAVIGATION_FAILED` | no/no/no/yes |
| `go_forward` | same | same | same | no/no/no/yes |
| `reload` | same | same | same | no/no/yes/yes |
| `wait_for_url` | `session_id` · `url: string \| { pattern: string (min 1), flags?: string }` (object ⇒ `new RegExp`) · `timeout` · `tab_id?` | `{ session_id, url }` (no count bump) | session, `TAB_NOT_FOUND`, `WAIT_TIMEOUT` | yes/no/yes/no |

`url` as `string | object` is a property-level union (allowed); the root stays an object. A `pattern` or `flags` that `RegExp` refuses answers `INVALID_ARGUMENTS` on `url.pattern` / `url.flags` before the page is touched (it was `INTERNAL_ERROR` before 2026-12).

**URL schemes** (`navigate`, `new_tab`; spec 13 T0d, D-57). The `urlScheme(url)` policy runs after `sessionOwnership` and before `urlBlocklist`. It parses the URL with WHATWG `URL` (which strips tabs, newlines and surrounding whitespace, so `java\tscript:` is `javascript:`) and compares the scheme lowercased. Allowed: `http:`, `https:`, exactly `about:blank`, and `data:` (every session is exclusive; virtual sessions of spec 13 will refuse it). Anything else answers `URL_SCHEME_NOT_ALLOWED` (`400`, `different_args`, details `{ scheme }`) before the browser is touched: `file:`, `chrome:`, `chrome-untrusted:`, `chrome-extension:`, `devtools:`, `view-source:`, `javascript:`, `blob:`, `filesystem:`, `mailto:`, `about:version`, app schemes, scheme-less input such as `localhost:3000` (scheme `localhost`) and input that does not parse at all (`example.com`; `scheme: ''` and the message "This URL is not an absolute URL, so it cannot be opened here. …"). The handler then navigates to the normalized `href`, never the raw string. `go_back`, `go_forward` and `reload` need no check: history only holds what was allowed or what a site opened. A backstop covers navigations no tool requested: a `framenavigated` listener on every page of every session (the first page, `new_tab` pages and site-opened popups) closes a page whose **main frame** commits a URL outside `http:`, `https:`, `about:blank`/`about:srcdoc`, `blob:`, `chrome-error:` and `data:`, removes its tab and logs `non-web scheme page closed` with the session id and scheme. Site-initiated `blob:` and `data:` documents and downloads are unaffected.

### 3.4 Tabs

Tab ids `t-<nanoid6 [0-9a-z]>`, stable, never reused; site-opened pages auto-register; first page is active; closing the active tab promotes the most recently added survivor. A page the non-web scheme backstop closes (§3.3) loses its tab the same way.

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `new_tab` | `session_id` · `url?: string` (web schemes only, §3.3) · `wait_until='load'` · `timeout: int≥0=30000` | `{ session_id, tab_id, url, download? }`; count++ only when `url` given and it loaded a page; awaits per-page stealth override before navigating; a refused `url` opens no tab; a `url` that answers with a download is captured as `navigate` does (additive `download`, the tab stays open) | session, `URL_SCHEME_NOT_ALLOWED`, `URL_BLOCKED`, `NAVIGATION_*`, `DOWNLOAD_FAILED` | no/no/no/yes |
| `close_tab` | `session_id` · `tab_id: string` (required) | `{ session_id, tab_id, closed: true }` | session, `TAB_NOT_FOUND` | no/yes/yes/no |
| `switch_tab` | `session_id` · `tab_id` | `{ session_id, tab_id, url }` | session, `TAB_NOT_FOUND` | no/no/yes/no |
| `list_tabs` | `session_id` | **bare array** `[{ tab_id, url, title (''\ on failure), active }]` insertion order | session | yes/no/yes/no |

### 3.5 Interaction

A `selector` Playwright cannot parse, an unknown `press_key` key name and a `screenshot` `clip` the driver refuses answer `INVALID_ARGUMENTS` on that argument (spec 10 §1.5), never `INTERNAL_ERROR`. Playwright actionability/timeout failures (`TimeoutError` or messages matching `element is (not visible|not stable|not enabled|not attached|outside of the viewport)|intercepts pointer events`) map to `ELEMENT_NOT_ACTIONABLE` (message: selector + first line of detail ≤160 chars) **in these tools only**. With `session.humanize` (or a site pack forcing it), `click`, `hover`, `type_text`, `fill` (text-like fields only: `input` of type `''`/`text`/`search`/`email`/`url`/`tel`/`password`/`number`, `textarea`, contenteditable; native for a line break into an `<input>` and a non-number or untrimmed value into `type=number`, where typing would differ from `fill`), `press_key` (held key) and `scroll` (every mode, by wheel) take the humanized path; `select_option` and `drag_and_drop` get an approach only (wheel into view and a pointer path onto the element; the select popup and the drag mechanics stay native); `upload_file` is native (§7, D-89).

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `click` | `session_id` · `selector` · `button: enum(left,right,middle)='left'` · `click_count: int 1..3=1` · `modifiers?: enum(Alt,Control,ControlOrMeta,Meta,Shift)[]` · `position?: { x: number, y: number }` · `timeout` · `tab_id?` | `{ session_id, selector, ok: true }` | session, `TAB_NOT_FOUND`, `ELEMENT_NOT_ACTIONABLE` | no/no/no/yes |
| `type_text` | `session_id` · `selector` · `text: string` · `delay: number≥0=0` · `timeout` · `tab_id?` — humanized: timeout raised to `max(timeout, estimateTypingMs(text)+5000)` unless 0; progress notifications during long types | `{ session_id, selector, ok: true }` | same | no/no/no/yes |
| `fill` | `session_id` · `selector` · `value: string` · `timeout` · `tab_id?` — humanized (text-like fields): a humanized click, `ControlOrMeta+A` when the field holds text, then the value typed (an empty value: `Backspace`); timeout raised as for `type_text`; a page that reformats keys (an input mask) sees typed keys | `{ session_id, selector, ok: true }` | same | no/no/yes/yes |
| `press_key` | `session_id` · `key: string (min 1)` · `selector?` · `timeout` · `tab_id?` — without selector: `keyboard.press` (no timeout, not wrapped); humanized: the key is held `KEY_HOLD_MS` (§7) | `{ session_id, key, ok: true }` | session, `TAB_NOT_FOUND`, `ELEMENT_NOT_ACTIONABLE` (selector form) | no/no/no/yes |
| `hover` | `session_id` · `selector` · `timeout` · `tab_id?` | `{ session_id, selector, ok: true }` | as click | no/no/yes/yes |
| `select_option` | `session_id` · `selector` · `values: string[] (min 1, msg 'values must include at least one option')` · `timeout` · `tab_id?` | `{ session_id, selector, selected: string[] }` | as click | no/no/yes/yes |
| `scroll` | `session_id` · `mode: enum(by,to,selector)` (required) · `dx: number=0` · `dy: number=0` · `x?: number` · `y?: number` · `selector?` · `behavior: enum(auto,smooth)='auto'` · `timeout` · `tab_id?` — **flat object + `superRefine`**: `to` requires `x`,`y` (`mode="to" requires x and y`); `selector` requires `selector` (`mode="selector" requires selector`) | `{ session_id, x, y, target?, element? }`: the post-scroll offset of what scrolled. *As built 2026-11-17 (workload test B4):* `by` and `to` scroll the document, or, when it cannot scroll on the requested axes (for `to`, the axes whose target differs from the document's current offset, so sideways overflow never captures a vertical move: review #88 L2) (`overflow: hidden`/`clip` on the viewport, or no overflow), the nearest scrollable ancestor of the element at the viewport's centre, else the scrollable element with the largest visible area; `target` is `window` (`scrollX/scrollY`) or `element` (`scrollLeft/scrollTop`, `element` a short `tag#id.class`). A `smooth` scroll is reported where it settles (≤ 1 s). Humanized (every mode): the wheel turns in fixed notches (§7) after the pointer moves (humanized path) to the container's visible centre, or for the document to a point no inner scroller or link covers; `to` wheels by the difference to the target, `selector` wheels the element into view (falling back to `scrollIntoViewIfNeeded` for what the wheel cannot reach), past 60 notches or 0.6 of the timeout the rest moves natively, `behavior` is ignored, and the reported offset is read once the scroll has landed (two animation frames, ≤ 600 ms, then two equal reads 34 ms apart, ≤ ~270 ms). One in-page script picks, scrolls and reads (`interaction/scroll.ts`); it marks nothing in the page | session, `TAB_NOT_FOUND`, `ELEMENT_NOT_ACTIONABLE` (selector mode) | no/no/no/yes |
| `drag_and_drop` | `session_id` · `source_selector` · `target_selector` · `timeout` · `tab_id?` | `{ session_id, ok: true }` | as click (selector reported `` `${source} → ${target}` ``) | no/no/no/yes |

### 3.6 Inspection

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `screenshot` | `session_id` · `full_page: boolean=false` · `clip?: { x, y, width, height }` · `omit_background: boolean=false` · `save_path?: string` (relative ⇒ `<data-dir>/sessions/<id>/`; absolute must resolve under the session dir or `<data-dir>/uploads/` after realpath) · `tab_id?` | **content blocks**: `[{ type:'image', data: base64, mimeType:'image/png' }, …(save_path ? [{ type:'text', text: JSON.stringify({ saved_to }) }] : [])]`; `structuredContent: { saved_to?, width, height, bytes }` (additive; `width`/`height` are the PNG's own pixel size, read from its `IHDR`, so a `clip`, a `full_page` and a template page without a fixed viewport report their real size: workload test B3, which saw `0`). Same bytes archived at `<data-dir>/sessions/<id>/screenshots/<event_id>.png`; `screenshot.captured` is published after `tool.called` because the `screenshots` row references the `tool_calls` row | session, `TAB_NOT_FOUND`, `PATH_NOT_ALLOWED` | yes/no/yes/no |
| `snapshot` | `session_id` · `tab_id?` · `selector?` · `max_chars: int 1..200000 = 60000` · `offset: int≥0 = 0` — without `selector`: `page.locator('body').ariaSnapshot()`; with it: `locator(selector).first().ariaSnapshot()` after a match count | `{ session_id, url, tree: string, total_chars, truncated, next_offset }` (ARIA snapshot YAML, paged) | session, `TAB_NOT_FOUND`, `ELEMENT_NOT_FOUND`, `INVALID_ARGUMENTS` (unparseable selector), `WAIT_TIMEOUT` | yes/no/yes/no |
| `get_content` | `session_id` · `tab_id?` · `selector?` · `max_chars: int 1..200000 = 60000` · `offset: int≥0 = 0` — without `selector`: `page.content()`; with it: the first match's `outerHTML`, read like `get_text` | `{ session_id, url, html, total_chars, truncated, next_offset }`. Without `selector` it tolerates a navigation in flight (`contentWhenSettled`): Playwright blocks a read until the pending document commits and then refuses it (`content: Unable to retrieve content because the page is navigating…`); the read is bounded by a fixed 5 s, and on the refusal it waits for `domcontentloaded` and reads once more within another 5 s. Still navigating answers `WAIT_TIMEOUT` with `what: 'the page to finish navigating'`. `snapshot` (`ariaSnapshot()`) and `title()` do not fail mid-navigation | as `snapshot` | yes/no/yes/no |
| `get_text` | `session_id` · `tab_id?` · `selector?` · `max_chars: int 1..200000 = 20000` · `offset: int≥0 = 0` | `{ session_id, url, text, total_chars, truncated, next_offset }` — readable text (§3.6.2) | as `snapshot` | yes/no/yes/no |
| `evaluate` | `session_id` · `expression: string (min 1)` · `tab_id?` — IIFE auto-wrap decided by a parse (`acorn`, `ecmaVersion: 'latest'`, script, top-level `await` allowed), never by scanning characters: the expression is wrapped as `(<fn>)()` if and only if it is exactly one arrow or function expression (async and parenthesised forms included; an anonymous `function () {}` is parsed as an expression, and a lone function declaration counts too). Anything else, including an already-invoked IIFE, any other expression, several statements and input that does not parse, runs as written, so a syntax error comes back as the page's own `SyntaxError` (neither Playwright nor Patchright calls a function-valued string, so the wrap is needed); evaluation always runs in the page's main world via `evaluateMainWorld`, which passes Patchright's `{ isolatedContext: false }` options bag (Patchright 1.66) when the host reports `isolatedEvaluate` (every Chromium host does, D-65; 11 §2.1) | `{ session_id, result: unknown }` | `EVALUATE_DISABLED` (per-session `disable_evaluate` **or** server `allowEvaluate=false`), session, `TAB_NOT_FOUND`, `SCRIPT_ERROR` (page-side throw or rejection, including a failed in-page `fetch`; `details.message` is the first line of the page error, redacted) | no/no/no/yes |

#### 3.6.1 Paging (`get_content`, `get_text`, `snapshot`)

One convention for the three reading tools: `max_chars` and `offset` in; `total_chars`, `truncated` and `next_offset` out.

- Lengths and offsets are UTF-16 code units (JavaScript string length). A page never splits a surrogate pair: an end that would fall inside one moves back by one (or forward when the page would otherwise be empty), and an `offset` inside one moves back to the pair's start.
- `truncated` is true when text follows the page; `next_offset` is then where it starts, else `null`. An `offset` at or past the end answers an empty page with `next_offset: null`. Reading from 0 along `next_offset` reassembles the text exactly, as long as the page does not change between calls (every call reads the page afresh).
- Defaults: `get_text` 20,000, `get_content` and `snapshot` 60,000; the bound is 200,000 for all three (about 50k tokens, more than any MCP client shows in one result). **`get_content`'s default cap is a deliberate change of default in 0.3.0** (a D-12 exception taken for #60): before it, a 600–700 KB page came back whole and overflowed MCP clients. Small pages are unchanged apart from the three added keys.
- Redaction (§2.3) runs on the whole text **before** it is cut, so a credential that would straddle a page boundary is still scrubbed, and the offsets index the text the agent receives. In a sealed template session the sealed redaction (spec 13 §5.4: every cookie value of the template's browser and storage value of its sites that could be a secret becomes `[sealed]`) runs there too, after the vault's, so a sealed value cut at a page boundary never reaches the agent in two halves. The dispatcher's scrub of the result then finds nothing more.
- `selector` (all three) reads the first match. No match is `ELEMENT_NOT_FOUND` (`{ selector, count: 0 }`); a selector Playwright cannot parse is `INVALID_ARGUMENTS` on `selector`, not `INTERNAL_ERROR`.

#### 3.6.2 `get_text`

BrowserHive's own reader, not agent code: it runs under `disable_evaluate` and `allowEvaluate=false` (the evaluate gate is for agent-written script). It runs where page scripts can neither observe nor alter it:

- **Patchright** (`capabilities.isolatedEvaluate`): `locator.evaluate`, isolated by default, with the driver's own element.
- **Stock Playwright (Chromium)**: a CDP isolated world on the main frame (`Page.createIsolatedWorld` by a fixed name, so Chromium reuses it per document; `Runtime.evaluate` with a timeout). The selector is first counted by Playwright (utility world); the reader then resolves it with `querySelectorAll`. When that differs from Playwright's match (Playwright-only syntax such as `text=` or `>>`, or matches inside shadow roots), the read falls back to `locator.evaluate` in the **main** world for that call. Default-root reads and plain CSS selectors never use the main world.
- A navigation that destroys the context mid-read is retried once after `domcontentloaded` (≤ 5 s); a second loss is `WAIT_TIMEOUT` ("the page to finish navigating").

The text is a walk over the flat tree (open shadow roots, slots), not `innerText`:

- Root without `selector`: the first `<main>` / `[role=main]` that is not `display: none`; else the page's only `<article>`; else `<body>` without `nav`, `aside`, `[role=navigation|complementary|banner|contentinfo]` and the `header`/`footer` that are not inside `article`, `aside`, `main`, `nav` or `section`. With `selector`, the first match, read whole (no chrome stripping, and the root itself is read even when hidden).
- Skipped: `script`, `style`, `noscript`, `template`, `svg`, `head` content, iframes and embedded objects, `canvas`, media, and form controls (`input`, `textarea`, `select`, `datalist`: field values are never read), and every `display: none` subtree (the `hidden` attribute included) **except** a `role=tabpanel`, so inactive tab panels are read. Collapsed `<details>` content is read (it has no box but is not `display: none`), as is `hidden="until-found"` content.
- Kept as written: text whose computed `white-space` preserves it (`pre*`, `break-spaces`), so `<pre>`/`<code>` blocks keep line breaks and indentation. Elsewhere white space collapses to one space and inline elements (`code`, `a`, `b`, …) stay inline.
- Line breaks: a block box ends and starts a line; `p`, `h1`–`h6`, `pre`, `blockquote`, `ul`, `ol`, `dl`, `table`, `figure` and `hr` get a blank line around them; `<br>` is a line break; table cells are separated by a tab. Leading and trailing blank lines are trimmed.

**Spec 13 follow-up.** Sealed template sessions must apply their redaction to `get_text` as well as `get_content` and `snapshot` (recorded for the templates program; this spec is not where sealing is defined).

#### 3.6.3 `snapshot` and inline code (Playwright 1.63)

Investigated for #60, where a docs page seemed to lose inline `<code>`. On Chromium with Playwright 1.63, inline `<code>` is **kept**: it appears as a `code:` node inside its paragraph, list item, cell, heading or link (Sphinx `<code><span class="pre">…</span></code>` included). What the ARIA snapshot does not hold, by design of the accessibility tree: the content of collapsed `<details>` (only the `group` and its summary), hidden tab panels, `aria-hidden` and `display: none` content, and the line structure of `<pre>` blocks (a `pre` has no role, so its text collapses into one line, and syntax-highlighting spans flatten). Phrasing elements without a role (`kbd`, `samp`, `var`, `span`) merge into the surrounding text. No change was made to `snapshot`; its description points to `get_text` for these cases, and the integration suite pins the `code:` node and the missing `<pre>` line breaks so a Playwright upgrade that changes either is noticed.

### 3.7 Waits

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `wait_for_selector` | `session_id` · `selector` · `state: enum(attached,detached,visible,hidden)='visible'` · `timeout` · `tab_id?` | `{ session_id, selector, state }` | session, `TAB_NOT_FOUND`, `WAIT_TIMEOUT` | yes/no/yes/no |
| `wait_for_load_state` | `session_id` · `state: enum(load,domcontentloaded,networkidle)='load'` · `timeout` · `tab_id?` | `{ session_id, state }` | same | yes/no/yes/no |

### 3.8 Dialogs

One-shot `page.once('dialog')`, auto-disarmed after 60 000 ms (`unref` timer).

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `accept_next_dialog` | `session_id` · `prompt_text?: string` · `tab_id?` | `{ session_id, armed: true }` | session, `TAB_NOT_FOUND` | no/no/yes/no |
| `dismiss_next_dialog` | `session_id` · `tab_id?` | `{ session_id, armed: true }` | same | no/no/yes/no |

### 3.9 Cookies and state

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `get_cookies` | `session_id` · `urls?: string[]` · `include_values: boolean = true` | `{ cookies: Cookie[] }` (**no `session_id`**; full values returned to the agent, but never persisted — D-20). `include_values: false` sets every `value` to `''` and changes nothing else: the same shape sealed template sessions return. In a sealed template session every `value` is `""` and the additive `sealed: true` is set whatever `include_values` says (D-51, spec 13 §5.4): the sealing is decided first, so `include_values: true` cannot reveal a value | session | yes/no/yes/no |
| `set_cookies` | `session_id` · `cookies: looseObject{ name: string, value: string, …}[]` (min 1, msg 'cookies must include at least one entry') | `{ added: number }` (**no `session_id`**) | session, `INVALID_ARGUMENTS` (Playwright cookie validation mapped to the field), `SESSION_SEALED` (sealed template session, D-51) | no/no/yes/no |
| `set_viewport` | `session_id` · `width: int>0` · `height: int>0` · `tab_id?` — clamped to the asserted display when a fingerprint is active; invalidates the humanize cursor | `{ session_id, width, height, clamped?: true }` (`clamped` key only when true) | session, `TAB_NOT_FOUND` | no/no/yes/no |
| `set_extra_http_headers` | `session_id` · `headers: Record<string,string>` — replaces previous extras; on stealth/fingerprint sessions identity-owned headers (`user-agent`, `accept-language`, `sec-ch-ua*`) are **refused, not thrown** | `{ session_id, applied: number, rejected: string[] }` | session | no/no/yes/no |

### 3.10 Files

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `upload_file` | `session_id` · `selector` · `paths: string[]` (each min 1; min 1 item, msg 'paths must include at least one file'; each must resolve under `<data-dir>/uploads/`) · `timeout` · `tab_id?` | `{ session_id, selector, ok: true }` | session, `TAB_NOT_FOUND`, `PATH_NOT_ALLOWED`, `UPLOAD_FAILED` | no/no/yes/no |
| `download_file` | `session_id` · `trigger_selector` · `timeout` · `tab_id?` · `save_as?: string` (basename only) — download listener armed **before** the click | `{ session_id, saved_to, suggested_name, size }` | session, `TAB_NOT_FOUND`, `DOWNLOAD_FAILED` (incl. click failure: the click is awaited before the download event, so a trigger that matches nothing reports `could not click "<selector>": …`, not the download wait) | no/no/no/yes |

### 3.11 Auth states

Names: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, no `..`; violation ⇒ `PATH_NOT_ALLOWED`.

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `save_storage_state` | `session_id` · `name` | `{ name, path, size }` (0600 file, manifest written) | session, `PATH_NOT_ALLOWED`, `SESSION_SEALED` (sealed template session, D-51) | no/no/yes/no |
| `save_full_profile` | `session_id` · `name` — persistent sessions only; zips `userdata` (regular files only, regenerable caches excluded, streamed); writes identity seed sidecar when a fingerprint exists | `{ name, path, size }` | session, `INVALID_PERSISTENCE_CONFIG` ('save_full_profile is only valid for a session in persistent mode'), `PATH_NOT_ALLOWED` | no/no/yes/no |
| `list_saved_auths` | *(none)* | `[{ name, kind: 'storage'\|'profile', saved_at, size }]` newest first — scoped to the caller's principal under `auth=token` (manifests record `owner`) | none | yes/no/yes/no |
| `delete_saved_auth` (0.3.0) | `name` | `{ name, deleted: true }`; deletes the caller's snapshot of that name, either kind, with its identity seed; sessions already restored from it keep running | `AUTH_STATE_NOT_FOUND` (missing or another principal's name, same text: `No saved auth snapshot named '<name>'. …`, `details.kind` omitted), `PATH_NOT_ALLOWED` | no/yes/yes/no |

### 3.12 Attention (HTTP only)

Both tools stay registered under stdio and throw `ATTENTION_REQUIRES_HTTP` first (before session lookup).

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `request_attention` | `session_id` · `reason: string (min 1)` · `mode: enum(takeover,notify)='takeover'` (described: both modes block; takeover lets the operator drive; notify is view-only) · `options?: unknown` (persisted as given for the operator) · `max_wait_seconds?: int≥0` — **description is dynamic**: with floor > 0 it includes `The operator requires a minimum wait of ${n}s — a smaller max_wait_seconds is automatically raised to it, so give a human enough time. Set max_wait_seconds to 0 to wait indefinitely (up to the server limit), which is best when a human may be away.`; with floor 0 only the second sentence | `{ status: 'resolved'\|'rejected'\|'timeout'\|'cancelled', message?, resolved_by?, resolved_at: number\|null, request_id: 'a-<nanoid12>' }` — `message`/`resolved_by` **omitted** when absent | `ATTENTION_REQUIRES_HTTP`, session errors | no/no/no/no |
| `get_attention_result` | `request_id: string` | same outcome shape; settled ⇒ immediate; pending ⇒ blocks with heartbeats; unknown ⇒ `{ status:'rejected', message: "Unknown attention request '<id>'." }` (no throw). Requests owned by another principal answer exactly like unknown | `ATTENTION_REQUIRES_HTTP` | yes/no/yes/no |

### 3.13 Vault

Both raise `VAULT_NOT_CONFIGURED` before session lookup when no backend is configured; both work under stdio (only `dashboard_confirm` entries auto-deny there).

**Fill gates, in this fixed order** (the first failing gate names the reason; exactly one `vault_access` row per fill, D-14):

1. the session's `vault_enabled` → `blocked` / `vault_disabled`;
2. the handle resolves to a manual binding (not in a `reject_all` group) or to exactly one `allow_all` item with a usable origin → else `blocked` / `not_authorized`;
   - 2a. the caller **principal** is in the rule's `authorized_principals` (empty = any) → else `not_authorized`;
   - 2b. the session **slug** matches `allow_all_sessions` or a slug glob → else `not_authorized`;
   - 2c. the session's **harness** passes every harness list that applies (D-48): the binding's own `harnesses` (manual bindings) and the `harnesses` of the policy of the entry's group, whatever its access mode. No list = all harnesses; an empty list = none. A known slug (`HARNESS_SLUGS`, with `unknown` and `other`) matches the session's launch slug (`sessions.harness`, `unknown` when absent); any other entry matches the session's launch declared name (`sessions.harness_declared`) exactly and case-sensitively. The per-call identity is never read. → else `not_authorized`. The agent's result is byte-identical to 2a/2b (same status, `reason`, shape, and no extra work before returning); only the audit row records `harness_not_allowed` with `details {harness, harness_declared, rule: 'binding'|'group'}`. It narrows; it is not a security boundary;
3. `require_no_evaluate` while evaluate is permitted → `blocked` / `evaluate_required_off`;
4. origin re-check of the live page URL → `origin_mismatch`;
   - 4a. **password field wait**: up to the field timeout (`FIELD_ENTRY_TIMEOUT_MS`, 30 s, the same ceiling the fill itself uses), the broker waits for `password_selector` to be visible (`VaultPage.waitForSelector`, a locator `waitFor({state: 'visible'})`), so a form rendered after `load` still fills. A field that never shows answers `auth_failed` / `fill_failed`, the result a missing field got from the fill timeout before this gate existed, with an audit row `{phase: 'pre_fetch', field: 'password', detail}`; nothing is fetched. A page without `waitForSelector` skips the wait and 4b decides. The pre-fill re-checks never wait;
   - 4b. **fill targets** (spec 13 T0e, D-58): `password_selector` matches exactly one HTML `<input>` whose `type` property is `password`, visible (non-empty box, not `visibility: hidden`), not `:disabled` and not `readonly`; `username_selector` matches exactly one `<input>` whose type is not `password`, `hidden`, `file`, `checkbox`, `radio`, `submit`, `button`, `image` or `reset`. The page's current URL (`page.url()`, read again here) must pass the entry's allowed origins, and every matched element must live in a document whose URL passes them too: the URL of the element's owner frame as the browser tracks it, so the frame's URL for an element a frame-crossing selector such as `iframe >> internal:control=enter-frame >> input` reaches and the page's URL otherwise. A page or an element elsewhere answers `origin_mismatch` / `origin_mismatch` with an audit row `{result: 'origin_mismatch', problem: 'off_origin', field: 'page'|'username'|'password', field_origin}`, where `field_origin` is the origin (scheme, host, port; only the scheme for `about:` and `data:` URLs, never a path or query) of the page or the element's document; the row's `page_url` stays the URL gate 4 read. Because the check repeats before each value (step 6), a page that navigated to another origin after gate 4 (during the field wait, the confirm or the fetch) receives nothing. A username selector that matches nothing passes here, because whether the entry has a username is not known before the fetch. Each selector is resolved **once** per check into element handles (`page.$$`); the facts are read through those handles (`ElementHandle.evaluate` for the element, `ElementHandle.ownerFrame().url()` for its document, read last). A page that cannot be inspected (no `$$`, an evaluation error, a document that navigated or detached mid-check) **fails closed** → `blocked` / `password_target_invalid`. The audit row's `details` carry `phase: 'pre_fetch'`, `field: 'username'|'password'|'page'` and `problem` (`no_match`, `multiple_matches`, `not_password_input`, `not_text_input`, `hidden`, `disabled`, `readonly`, `unverifiable`, `off_origin`). The handles of the pre-fetch check are released; nothing is fetched;
5. `dashboard_confirm` → held for the operator (D-15) → `dashboard_denied` / `confirm_timeout`;
6. credential fetch, redaction armed before typing, form-action defence, typing with the trace chunk paused (D-13), optional submit. With the chunk paused and immediately before each value is typed, gate 4b runs again (`phase: 'pre_fill'`): before the username both selectors, with a username that matches nothing now refused; before the password the password selector. **The check and the typing use the same pinned element**: each value is typed into the element handle that the check right before it accepted (`ElementHandle.fill`), never into a new resolution of the selector, so a navigation or a re-render that starts after the check cannot redirect the value. A pinned element whose document navigated or detached rejects, and the fill answers `auth_failed` / `fill_failed` (audit `detail` carries the scrubbed driver error) with nothing typed anywhere else; every pinned handle is released when the typing ends. A refusal after the username was typed clears the username through its pinned element (a username whose document is gone has nothing to clear). Humanized vault typing (§7, D-89) goes through the same pinned element: the typer receives a page whose `fill` writes only to that element and no `keyboard`/`focus`, so it falls back to filling it. Keystroke typing through `page.keyboard` stays off for vault values because the keyboard follows focus into whatever document is current; enabling it needs handle-bound focus and a stop on `framenavigated` (follow-up). The form-action defence fails open (an uninspectable page passes) because it guards against the origin-vetted page rewiring its own form; gate 4b fails closed because it guards against the agent's selector, where passing would type the secret into an element the agent chose.

In a session template's virtual session every fill returns `blocked` / `not_authorized` (audit reason `template_session`) and `vault_list_available` returns no entries with a note (spec 13 §5.5, D-51); vault auto-relogin into a template host runs these gates as the principal `template:<template_id>` (spec 13 §8.4).

`vault_list_available` lists exactly the entries for which gates 2 to 2c pass (manual bindings first, then `allow_all` items, deduplicated by handle); an entry refused by any of them is left out without a note, so a harness refusal is indistinguishable from a principal or slug one.

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `vault_list_available` | `session_id` · `url?: string` (described: pass the domain of the login page, e.g. "github.com"; honesty probe) | `{ entries: [{ entry_name, allowed_origins: string[], redact_username, require_no_evaluate }], scope: 'unscoped'\|'page'\|'no_page'\|'rejected', scoped_to: string\|null, mismatch?: { declared, actual }, note? }` — never `dashboard_confirm` nor authorized slugs | `VAULT_NOT_CONFIGURED`, session errors | yes/no/yes/no |
| `vault_fill` | `session_id` · `entry_name (min 1)` · `username_selector (min 1)` · `password_selector (min 1)` · `submit_selector?` · `after_submit_wait_ms?: int≥0` · `clear_after_fill?: boolean` (default false) · `tab_id?` | `{ status: 'success'\|'origin_mismatch'\|'auth_failed'\|'blocked', redacted: true, reason? }` — failures are **returned**, never thrown (reasons: `vault_disabled`, `not_authorized`, `evaluate_required_off`, `origin_mismatch`, `password_target_invalid`, `dashboard_denied`, `form_action_mismatch`, `fill_failed`, `submit_failed`, `entry_not_found`, `backend_error`, `confirm_timeout` (D-15)) | `VAULT_NOT_CONFIGURED`, `VAULT_LOCKED`, session errors | no/no/no/yes |

### 3.14 Registration order (pinned)

`launch_session, close_session, list_sessions, server_status, session_info, navigate, go_back, go_forward, reload, wait_for_url, new_tab, close_tab, switch_tab, list_tabs, click, type_text, fill, press_key, hover, select_option, scroll, drag_and_drop, screenshot, snapshot, get_content, get_text, evaluate, wait_for_selector, wait_for_load_state, accept_next_dialog, dismiss_next_dialog, get_cookies, set_cookies, set_viewport, set_extra_http_headers, upload_file, download_file, save_storage_state, save_full_profile, list_saved_auths, delete_saved_auth, request_attention, get_attention_result, vault_list_available, vault_fill, list_templates` — 46 names, checked by the stdio handshake test against `tools/list`. A new tool is registered with its pack (`get_text` follows `get_content`, `delete_saved_auth` follows `list_saved_auths`, `list_templates` is the last); existing tools keep their relative order.

### 3.15 Templates

| Tool | Input | Output | Errors | RO/D/I/OW |
|---|---|---|---|---|
| `list_templates` | `{}` (strict empty object) | `{ templates: [{ name, display_name, description, sites: [{ site, title, status, checked_at }], availability: 'available'\|'busy'\|'needs_login'\|'unavailable', sealed }] }` — only the templates the caller may launch, and no count of other principals' sessions (spec 13 §5.1, §6.1) | `TOOL_NOT_AVAILABLE` (`templates=false`) | yes/no/yes/no |

A template session is driven with the other tools as usual; how each behaves there (sealing, per-page headers, windows, guards) is the table of spec 13 §5.5.

## 4. Behavioral guarantees

Rules the dispatcher and tools enforce on top of the shapes in §3. They are part of the contract (D-12) and each has a test.

| Guarantee | Behavior | How it surfaces |
|---|---|---|
| Ownership on every tool | the dispatcher applies ownership to every tool that names a session or request, including `close_session`, `list_sessions`, `list_saved_auths`, `delete_saved_auth`, `get_attention_result` | foreign session ⇒ `closed:false` / not listed / "unknown request" — never an existence oracle |
| `allowEvaluate=false` is enforced | `evaluate` throws `EVALUATE_DISABLED` when server `allowEvaluate=false` or session `disable_evaluate` | same code and message for both causes |
| Server defaults are advertised | `launch_session` schema defaults are computed from `defaultHeadless` / `defaultChannel` at registration | visible in `tools/list` defaults |
| Every call is observed | `INVALID_ARGUMENTS` and other pre-handler failures are observed like any failure | dashboard timeline row, `tool_calls.error_code` |
| Client-gone detection | `signal` aborts on `notifications/cancelled` or transport close ⇒ `broker.cancel(requestId)`; heartbeats every 25 s (`progress` = elapsed ms, `total` = timeout ms) | attention `status: 'cancelled'`, lease resumed |
| No internals in error text | Playwright errors are mapped to registry codes with a public message; the private cause goes to logs only | `[NAVIGATION_TIMEOUT] …` etc. |
| One slug message | schema regex message and `InvalidSlug` message are one text: `Invalid slug '<slug>'. Slugs must match /^[a-z][a-z0-9-]{1,31}$/` | same text from every path |
| Cookie validation is typed | `set_cookies` maps Playwright validation failures to `INVALID_ARGUMENTS` with the field | |
| Template sessions are sealed | unless the operator unseals the template: cookie values hidden and redacted from text results, `evaluate` off, cookie writes, state exports and vault fills refused (D-51, spec 13 §5.4); sealing does not stop an agent from acting as the account | `get_cookies` `sealed: true`, `[sealed]`, `EVALUATE_DISABLED`, `SESSION_SEALED` |
| Only web URLs are opened | `navigate` and `new_tab` accept `http:`, `https:`, `about:blank` and (outside template sessions) `data:`; `file:`, `chrome:`, `javascript:`, `view-source:` and every other scheme are refused before the browser is touched (D-57) | `URL_SCHEME_NOT_ALLOWED` |
| Template access never leaks | an unauthorized or unknown template answers `TEMPLATE_NOT_FOUND` with one message and is absent from `list_templates` (D-52) | same text for both causes |

## 5. Attention model (agent view)

- `request_attention` **blocks** until resolved/rejected by an operator, times out, or is cancelled. Effective wait: `max_wait_seconds` `undefined`/`0` ⇒ server cap (`attentionTimeout`, default 6h); positive ⇒ `max(value, minAttentionWait)` seconds (floor default 30 min; `0` disables the floor), never above the cap.
- While open, the session lease is frozen; operator input on the live view is permitted only during this window. The freeze holds while **any** operator request of the session is open (attention requests, vault confirms, security intercepts): the last one to settle resumes the lease, so settling one of two open requests never restarts the countdown under the other (before 2026-12 the first settlement resumed it).
- Heartbeats: `notifications/progress` every 25 s. Cancellation: `signal` abort ⇒ `cancelled` with message `Client cancelled the attention request.`
- Session close/crash/reap/shutdown ⇒ `rejected` with the per-reason messages (`session_closed`, `session_dead`, `lease_expired`, `server_shutdown`, `interrupted`). Restart ⇒ pending rows become `rejected` ("Attention request was lost when the server restarted.").
- `get_attention_result` re-attaches by id (same principal), returns immediately when settled.
- Timeout message: `Attention request timed out; the operator was not available to respond.`
- Implemented by the `OperatorRequestBroker` with `kind: 'attention'` (D-15).

## 6. Auth states (agent view)

Names are scoped per principal (spec 13 T0a): the `local` principal's files are under `<data-dir>/auth-states/`, every other principal's under `<data-dir>/auth-states/p/<first 16 hex chars of SHA-256(subject)>/` (directories 0700). Files per snapshot: `<name>.storage.json` (Playwright storageState with `indexedDB: true`: cookies, localStorage and IndexedDB — many sites keep their auth tokens in IndexedDB), `<name>.profile.zip` (managed userdata, regular files only, zlib deflate level 6; regenerable caches excluded, see below), `<name>.meta.json` (`{ name, kind, saved_at, source_session_id, size, owner }`), `<name>.identity.json` (`{ seed }` only). All 0600. Restore: storage via `launch_session({ context_options: { storageState: '<name>' } })` in `memory`/`storage-state` modes (string + `persistent` ⇒ `INVALID_PERSISTENCE_CONFIG`); profile via `launch_session({ persistence_mode:'persistent', restore_profile:'<name>' })` which unzips into the new session's `userdata` and reloads the identity seed. A name is one snapshot per principal: saving either kind replaces the caller's other-kind payload and identity seed of that name, and never touches another principal's files. A restore requires the caller's manifest of that name with `kind` equal to the requested kind. Missing name, another principal's name, or the other kind ⇒ `AUTH_STATE_NOT_FOUND` (the same text in every case, so it reveals nothing) (`No saved ${'full-profile'|'storage-state'} snapshot named '<name>'. Use list_saved_auths to see what is available.`).

Full-profile zips are streamed, so a large profile never blocks the event loop or sits in memory (#58). Save reads each file in 128 KiB slices, deflates it with native zlib (not fflate's streaming deflate, which corrupts sparse input in 0.8.3) inside fflate's `Zip` container, yields to the event loop between slices, and writes to `<name>.profile.zip.<random>.tmp` (0600), which is fsynced and renamed over the target; a failure removes the temp file and leaves an existing snapshot untouched. A snapshot never misses login data; regenerable caches are excluded by design: the directories `Cache`, `Code Cache`, `GPUCache`, `ShaderCache`, `GrShaderCache`, `GraphiteDawnCache`, `DawnCache`, `DawnWebGPUCache`, `DawnGraphiteCache`, `component_crx_cache`, `Service Worker/CacheStorage` and `Service Worker/ScriptCache`, at any depth (`PROFILE_CACHE_DIRS`). Cookies, Local Storage, IndexedDB, Session Storage, `Login Data`, `Preferences` and the service-worker registrations stay. The live-profile read rules are unchanged: a file that vanished after the listing and a held lock marker (`LOCK`, `lockfile`) are left out, a locked data file is `PROFILE_FILE_LOCKED`. Restore reads the central directory (so archives written by 0.2.2's in-memory `zipSync` restore too), checks every entry with the zip-slip guard before writing any file, then streams each member through zlib inflate into the new `userdata` (files 0600) and checks its size and CRC. No size cap; the zip32 format limit (4 GiB per archive or file) fails the save instead of writing a corrupt archive.

Session templates are not auth states: they never appear in `list_saved_auths` (D-49).

## 7. Humanize (as tools see it)

Enabled per session (`humanize: true`, requires stealth) or forced on a site's pages by a site pack (spec 13 §9.4). Affects `click`, `hover`, `type_text`, `fill`, `press_key`, `scroll`, the approach of `select_option`/`drag_and_drop`, `vault_fill` typing (which today falls back to a fill of the pinned element, §3.13 step 6), and idle reading between calls (below, D-89). Seeded `mulberry32(FNV-1a(sessionId))` per session (idle reading draws from its own stream, seed `sessionId + ':idle'`); the vault typer uses system randomness. No per-call tuning is exposed and there is no switch for idle reading alone (`humanize: false` turns all of it off).

Constants (pinned by tests):
- path `overshootThreshold 500, overshootRadius 120, spread 2..200, fittsIntercept 100, fittsSlope 120, targetWidth 100, steps 10..60, timingJitter 0.12, maxDurationMs 2000`;
- typing `medianIntervalMs 130, sigma 0.38, wordPauseMs 90, sentencePauseMs 260, typoRate 0.03, typoNoticeMs 120..380, intervalBounds 25..900`; key hold `KEY_HOLD_MS` log-normal (85, 0.3) clamped [40, 180] ms (assumed), taken out of the next key's delay so press-to-press timing stays the planned interval (`delay = max(5, interval − hold)`; a hold never exceeds the next interval − 5 ms nor goes under 40 ms), sent as Playwright's `delay` (down, wait, up);
- policy `MAX_HUMANIZED_CHARS 400, BUDGET_FRACTION 0.6, POINTER_ESTIMATE_MS 1200, estimateTypingMs = round(min(len,400)×130×1.2)`; click dwell 45–120 ms, inter-click 60–110 ms, `PRE_PRESS_SETTLE` log-normal (110, 0.5) clamped [40, 350] ms between arriving on the target and pressing; before every humanized press (`click`, the focus click of `type_text` and `fill`) and at the start point of a humanized drag, the element's box is read again (moved more than `MOVED_PX` 1 since the point was planned: the point follows it with the same offset and the check repeats, one of the 3 attempts) and the point is hit-tested in the isolated world of the element's frame (`elementFromPoint` must be the target or inside it); a covered point steps the pointer just off the covering element (a hover menu stays open while the pointer is on it), waits `COVER_CLEAR_MS` 250, and moves to a point of the target that hits it; after `PRESS_ATTEMPTS` 3 checks (or a check that cannot run) the call runs natively (Playwright then reports `intercepts pointer events` as `ELEMENT_NOT_ACTIONABLE`): a humanized press never lands on another element; `click` `position` is only retried at that point;
- wheel: one notch is `NOTCH_PX` of the host platform (Linux 120 measured; Windows 100 and macOS 40 sourced from Chromium, D-89), the last notch carries the exact remainder; flicks of 1–5 notches, notch interval log-normal (45, 0.35) [20, 110] ms, flick pause (240, 0.4) [120, 450] ms, over 15 notches 16–35 ms (a spinning wheel), at most `MAX_WHEEL_NOTCHES` 60 (the rest native);
- wheel approach (`click`, `hover`, `type_text`, `fill`, `scroll(selector)`, the approach of `select_option`/`drag_and_drop`): after Playwright's `waitFor(visible)`, a box not inside the viewport with an 8 px margin (a taller box: its top) is wheeled so its centre lands at a uniform 0.30–0.60 of the viewport height, with the pointer first moved over the nearest scroller that clips it (else the document), at a point on no interactive element; the box is read again after the page rendered two animation frames (`FRAME_SETTLE`, ≤ 600 ms) and once two reads 34 ms apart agree; at most 3 rounds, then `scrollIntoViewIfNeeded` for the rest; a drag then starts from the approached point with 8–20 steps. The approach (the wait for the element to show, the wheel, the reads, the fallback) fits in a budget (`click`, `hover`, `type_text`, `fill`, `select_option`, `drag_and_drop`: 0.3 of the timeout; `scroll(selector)`: 0.6), a page call past it gets at most `APPROACH_GRACE_MS` 1000; an element that never shows fails the approach at the budget and the native call then reports it with the full timeout (worst case 1.3 or 1.6 × the timeout, not twice it as before 2026-12).

Fallback rules: no bounding box or over budget ⇒ native call (so Playwright reports the real actionability error); text beyond 400 chars typed natively; budget below `25 × chars × 0.25` ms ⇒ native; a `fill` target that is not text-like, or whose click cannot land ⇒ native `fill`. `humanize/NOTICE.md` carries the ghost-cursor MIT attribution for the path algorithm.

**Idle reading between calls (D-89).** While no tool call of a humanized session runs, BrowserHive keeps reading the session's active page: after `IDLE_START_MS` log-normal (1500, 0.5) [400, 5000] it runs "glances" separated by silent rests (`GLANCE_REST_MS` (1800, 0.7) [300, 9000]) for `IDLE_ACTIVE_CAP_MS` (45000, 0.4) [20000, 120000] per gap between calls, then sends nothing until the next call. A glance on a calm page is a read-line (0.55: 2–5 hops of 40–160 px along a line of plain text, pauses (220, 0.5) [120, 600] ms), a drift (0.25) or a re-read (0.20: the wheel goes up 1–3 notches, never more than 3 above where idle found the page, and comes back with chance 0.6 after `REREAD_PAUSE_MS` (1400, 0.5) [500, 4000]; only at an offset ≥ 400 px; never below where idle found it). Unaimed paths use `IDLE_PATH` (no overshoot, spread 2..60, Fitts 250 + 150/bit, steps 6..30, ≤ 1500 ms). On a page that is not calm (a visible expanded element, menu, listbox, tooltip or dialog, or an editable element focused) or after `hover`, only micro-moves (2–6 moves of 1–6 px inside the element under the pointer): a hovered menu stays open. A reading selection is built but **off** (`IDLE_SELECTION_ENABLED = false`, D-89: its press is a real click with measured side effects; pending an owner decision). When on: exclusive headless sessions only, an episode may (`SELECTION_EPISODE_CHANCE` 0.25, then `SELECTION_GLANCE_CHANCE` 0.35 per glance; at most once per episode and once per `SELECTION_MIN_GAP_MS` 180 s) make one selection: after `SELECTION_SETTLE_MS` 120–420 ms on the press point, a press on plain text inside one `<p>`/`<li>` (re-checked in the page right before the press: nothing focused, nothing selected, a calm page, a text cursor, no interactive, titled, editable, draggable or widget ancestor), a drag of 50–320 px along the line, a release after 60–210 ms. Agents see:
- nothing to configure, no new arguments or results;
- idle never presses anything (the selection is off), never types, never changes focus;
- before every page tool (all tools except `session_info`, `list_tabs`, `get_cookies`, `list_saved_auths`, `vault_list_available`, `get_attention_result`) idle stops and puts back what it changed: the scroll offset of the main scroller (by wheel, ±`RESTORE_TOLERANCE_PX` 2) and a reading selection (cleared from the isolated world, no click); bounded by `IDLE_RESTORE_MAX_MS` 1500; a call waits for the idle step in flight (≤ 1 s), then the restore (≤ 1.5 s plus its last driver call, ≤ 1 s), so it may start up to about 3.5 s later at worst (about 0.2 s measured); only the scroller idle moved is wheeled back (a modal that took over scrolling is left alone); the pointer is not put back;
- after `hover` the pointer stays on the hovered element.
Idle never runs when humanize is off for the page, the session is not `live` (paused by an attention request or a vault confirmation, draining, closed), a site hold is open, the page is closed or not the active tab, another session of the same template host is in a call or glancing (one hand per browser), the page's window was restored by the operator or a sign-in window is open on the template's browser (D-77), or the page is not visible, not focused or still loading. An operator's live-view input stops it at once and nothing is put back. Every idle driver call is capped at `IDLE_CALL_TIMEOUT_MS` 1000; a slower one ends the episode. Idle runs in Patchright's isolated world for its reads and never touches the lease (an abandoned session still expires).

## 8. Contract goldens

- `packages/contracts/test/goldens/tools/<name>.json`: for each tool `{ name, title, description (static part), inputSchema (JSON Schema as sent on the wire), outputSchema, annotations, since }`. `bun run test:goldens` compares the live registry to the files; a diff fails CI. Bless with `UPDATE_GOLDENS=1 bun run test:goldens` and include the diff in the PR with a changeset (`minor` for additive, `major` for anything else).
- `stdio-handshake.test.ts` spawns the built CLI with `--transport stdio`, runs `initialize → tools/list → tools/call list_sessions`, asserts the 46 names and that nothing but JSON-RPC reaches stdout.
- The dynamic part of `request_attention`'s description is tested separately against floor values 0 and 1800.

## 9. Programmatic API (`browserhive` package)

```ts
import { createServer, type BrowserHiveServer, type CreateServerOptions } from 'browserhive';
const server = await createServer({ transport: 'http', host: '127.0.0.1', port: 9876, admin: true, auth: 'token', vault: 'bitwarden', stealth: 'standard', sessionLease: '2h', /* every config key, typed, camelCase (D-06) */ env: {}, output: (line) => {}, logger?: LoggerSink });
await server.listen();   // idempotent; resolves when phase `ready` is reached
server.url;              // 'http://127.0.0.1:9876'
server.config;           // deep-frozen effective config with provenance
await server.stop({ deadlineMs?: 20_000 }); // idempotent; unwinds even after a failed listen()
```

`CreateServerOptions` is `z.input<typeof serverConfigSchema>` plus `env`, `output`, `logger`, `name`. There is no string round-trip: options are validated by the same schema as the CLI. Exports also include `ALL_TOOL_NAMES`, `toolDefinitions` (read-only), `ERROR_CODES`, the `AppError` class, and every wire type re-exported from `@browserhive/contracts`. `.d.ts` files are shipped; `export *` is not used.

## Design notes

- Typed codes (`NAVIGATION_TIMEOUT`, `WAIT_TIMEOUT`, `DOWNLOAD_FAILED`, `UPLOAD_FAILED`, `SCRIPT_ERROR`, `NAVIGATION_FAILED`) are used instead of `INTERNAL_ERROR` for failures an agent can act on. `INTERNAL_ERROR` is never a documented code of any tool, so introducing a typed code for a failure mode is additive. Interaction tools report actionability failures as `ELEMENT_NOT_ACTIONABLE` only.
- `launch_session` gains keys and error codes only additively (`proxy_label`, `driver`, `BROWSER_NOT_INSTALLED`, `SANDBOX_UNAVAILABLE`; D-13, D-18, D-27). Its input schema and `SessionMetadata` output did not change for the sandbox: the verdict is on the HTTP `SessionSummary` (03 §4.2) and `/system`, not in the tool output; the per-session record of it (D-31) is likewise admin-only, and `list_sessions` is unchanged.
- D-65 (0.3.0) changes no schema: `launch_session`'s description no longer says the session owns "its own Playwright driver" (it owns "its own browser"; agent-facing texts never name the driver), and the JSON-text `driver` narrows to `'patchright'`, an output narrowing that readers already handle.
- `launch_options.ignoreDefaultArgs`: only `--enable-automation` may be dropped; `true` and any other entry are refused (`UNSAFE_LAUNCH_ARG`, spec 11 §4).
- `launch_options.chromiumSandbox`: `false` is refused (`UNSAFE_LAUNCH_ARG`, spec 11 §4); `true` is accepted in every `sandbox` mode because it only strengthens the posture, and makes the sandbox a requirement for that session (a host that cannot give it answers `SANDBOX_UNAVAILABLE`, never `INTERNAL_ERROR`).
- `launch_session` gains `template` and the `TEMPLATE_*` codes additively, and `list_templates` arrives in a new pack (D-12, D-49); a template session reports `persistence_mode: 'memory'` so no enum changes (spec 13 §5.5).
- `list_saved_auths` lists the caller's directory and also checks the `owner` field in `.meta.json`; a flat-layout manifest without it (for example one written by hand) is treated as owned by `local`. A flat-layout manifest whose `owner` is not `local` (written before 0.2.3, when all principals shared one directory) is moved into its owner's directory on the first store access after start: payloads and seed first, the manifest last, so an interrupted move is finished on the next access without losing a file. If the owner already has that name (a downgraded release saved it flat), the newer copy by `saved_at` is kept. A name that one principal had already overwritten before the upgrade cannot be told apart afterwards: it moves to whoever saved it last.
- Saved logins are never expired automatically: silently dropping a login is worse than keeping it. The operator sees every principal's (`GET /auth-states`, the dashboard's Saved logins page, `browserhive saved-logins`) with when each was saved, and deletes them there (`DELETE /auth-states/{owner}/{name}`, audited) or the agent deletes its own with `delete_saved_auth`.
- `instructions` on the server and `title` on tools are additive; the golden generator normalizes key order so an SDK reordering does not produce a false diff.
- `resolved_by` of an attention outcome names who answered: the operator principal from the dashboard or the API, or, when the operator answered with an act button in a chat (03 §9.6, D-41), the platform alone (`telegram`, `discord`, `ntfy`): the operator's views and the audit keep the full actor (`telegram:<user id>`), but the agent is untrusted (D-09) and never learns the operator's chat identity. There is no tool that sends a notification, and none will be added to the core catalog: notifications derive only from facts BrowserHive observed (D-32). Scheduled digests and anomaly alerts (D-43, D-44) are computed from the recorded facts on the operator's schedule; no tool can trigger or suppress one. `request_attention` is the agent's way to reach a human, and it already produces the `attention.requested` notification (03 §9) that external channels deliver.
