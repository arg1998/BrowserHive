---
title: "Testing"
spec: "09"
status: Normative
scope: How the frontend, the MCP surface, the backend and the smaller units are tested; runners, layout, required suites, test doubles, determinism rules, goldens, coverage and the CI mapping.
audience: Contributors writing or reviewing tests; maintainers operating CI.
related:
  - 00-decisions.md
  - 02-mcp-and-tools.md
  - 05-coding-standards.md
  - 06-ci-cd-local-dev.md
---

# 09 — Testing

> **Conventions.** The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be interpreted as described in
> RFC 2119 when they appear in uppercase. `D-NN` identifiers refer to entries in the
> [decision log](00-decisions.md). Terminology follows the [specification index](README.md#conventions).

Governing decisions: D-17 (runners), D-12 (stable tool contract), D-04 (migrations), D-20 (redaction property), D-18 (package gate).

Website simulations (fake social networks, fake CAPTCHA pages) are not part of the test suite; §9 defines the fixture-server pattern they would plug into.

---

## 1. Pyramid and runners

| Layer | Runner | Runtime | Where | Budget |
|---|---|---|---|---|
| Contract goldens | `bun test` | Bun | `packages/contracts/test/` | seconds |
| Unit (core, cli, contracts) | `bun test` | Bun | colocated `*.test.ts` | < 60 s total, no browser, no network, no real clock |
| Dashboard unit + component | `bun test` + `happy-dom` + `@testing-library/react` + `axe-core` | Bun | `packages/dashboard/src/**/*.test.tsx` | < 60 s |
| Integration (real Chromium) | `bun test` with `--preload test/integration/setup.ts`, tag `integration` | Bun | `packages/core/test/integration/`, `packages/browserhive/test/integration/` | minutes |
| Dashboard end-to-end | Playwright Test | Node (Playwright runner) driving a built dashboard served by a real `browserhive` | `packages/dashboard/test/e2e/` | minutes |
| Package gate | scripts | Bun + npm | `scripts/smoke-installed.ts` | minute |

`bun test` is the only runner for anything that touches `bun:sqlite`, `Bun.serve`, or `Bun.password` (D-01, D-17). Vitest is not used. Playwright Test is the one Node-hosted runner and it never imports BrowserHive code; it talks to a running server over HTTP.

Root scripts: `bun run test` (contracts + core + cli + dashboard unit), `bun run test:integration`, `bun run test:e2e`, `bun run test:goldens` (subset of `test`, runs first), `bun run test:all`.

## 2. Layout

```
packages/<pkg>/
  src/**/x.ts
  src/**/x.test.ts                colocated unit tests (same directory as the unit)
  test/
    goldens/                      committed JSON snapshots (contracts only)
    fixtures/                     fixture data, fixture DBs per schema version (core)
    integration/                  real-Chromium suites (core, browserhive)
    e2e/                          Playwright (dashboard)
    helpers/                      doubles and builders shared inside the package
    setup.ts                      bun test preload for the package
bunfig.toml                       [test] preload, coverage, timeout
```

Tests import their own package through `src/` relative paths and other packages only through the package entry (`@browserhive/contracts`), enforced by dependency-cruiser (`01-overall-architecture.md` §4).

## 3. Required suites

Each item is a suite that must exist; the name in parentheses is the file. "Invariant" lines are assertions that may not be weakened without a decision-log change.

### 3.1 Contracts (goldens)

Committed under `packages/contracts/test/goldens/` and regenerated only through the golden protocol (§7):

- `tools.json` — for each of the 46 tools: name, title, description, annotations, input JSON Schema, output JSON Schema (from `z.toJSONSchema`). **Invariant:** the existing names and their registration order are fixed (D-12; a new tool is added with its pack and never moves an existing tool relative to the others, as `get_text` and `delete_saved_auth` were in 0.3.0, and `list_templates` is the last), because MCP clients list tools in that order and agent prompts refer to tools by name; every input schema has top-level `type: "object"`; `scroll` stays a flat object with no `oneOf`/`anyOf` at the top level.
- `openapi.json` — the generated OpenAPI 3.1 document for `/api/v1`. **Invariant:** every route has a problem+json error response; every collection route uses the shared `Page<T>` envelope.
- `ws-protocol.json` — JSON Schema of the envelope, every client command, every server message, every feed payload.
- `config-schema.json` — the config JSON Schema. **Invariant:** every key has `description` and `x-browserhive-env`; reserved keys are listed with `x-browserhive-reserved: true`; every property accepts a string holding an `{env:NAME}` reference, and every enum still rejects a string that is neither a member nor a reference.
- `errors.json` — the error registry (code, status, category, retryable, title). **Invariant:** every tool-surface code an agent can branch on is present with its category and public message text intact (`contracts/test/errors.registry.test.ts` pins the set and the texts; 10 §1.1); new codes are additive.
- Name-mapping test: for every config key, `namesFor(key)` yields unique env/CLI/JSON names, and the mapping round-trips.

### 3.2 Core unit

Domain and application (no I/O, fakes only):

- Session state machine (`domain/session/state.test.ts`): every legal transition; every illegal transition throws a typed error; `crashed` from `live` and from `launching`; `draining` cannot re-enter `live`.
- Lease (`domain/session/lease.test.ts`): sliding reset, pause banks remaining time, resume restores it, expiry while paused is impossible, injected clock only.
- Creation pipeline (`app/sessions/create-pipeline.test.ts`): phases run in declared order; a veto in phase N runs the compensators of phases < N in reverse exactly once; a thrown error in `launch` leaves no reservation, no profile dir, no registry entry; per-phase timings are reported; `AbortSignal` cancels between phases.
- Admission (`domain/session/admission.test.ts`): derived cap from injected host memory; `unbounded`; typed retryable `SESSION_LIMIT_REACHED`.
- Tool dispatcher (`interface/mcp/dispatcher.test.ts`). **Invariants:** exactly one observation per terminal outcome, including argument-validation failures (`INVALID_ARGUMENTS`) and authorization denials; the observer can never alter or replace a tool's result (a throwing observer is logged, the result still returns); ownership is enforced for every tool that names a session, including `close_session`, `list_sessions` (filtered to the caller), `list_saved_auths`, `get_attention_result`; the `[CODE] message` text and the structured error in `_meta['browserhive.ai/error']` agree (10 §2.1); `evaluate` returns `EVALUATE_DISABLED` when `allowEvaluate=false` or the session has `disable_evaluate`.
- Harness identity (D-30): `contracts/test/harness.test.ts` is table-driven over the slug/label/alias tables (every known `clientInfo.name` and `User-Agent` pattern, generic SDK names → `unknown`, declared spellings `Claude Code`/`claude_code` → `claude-code`, sanitising of unrecognised values, `metricHarness` folding, the meta-bag caps at 16 keys / 256 B / 4 KiB with the dropped count); `interface/mcp/identity.test.ts` covers the resolution ladder row by row (each source beating every lower one, `browserhive.ai/` read as an alias, per-call `_meta` over `initialize`, per-request headers over the `initialize` request's), conflicts recorded and logged once per connection, the connection row updated only when the resolution changes, and model/workspace sources. The HTTP transport test drives a real SDK client with headers, `?harness=`, `_meta` and `User-Agent`; the stdio listener test covers `BROWSERHIVE_HARNESS` and `CLAUDECODE`; the config suite pins that the identity names are skipped and that `BROWSERHIVE_HARNES` suggests `BROWSERHIVE_HARNESS`. **Invariant:** no identity value changes a tool's result or an authorization decision (the dispatcher suite runs the same call with and without identity signals and compares the shaped results).
- Tool contract execution (`interface/mcp/tools/*.test.ts`): every tool executed at least once against `FakeSessionView` with defaults applied through the real zod schema (not raw args); result shape asserted against the output schema. A checklist test enumerates the catalogue and fails if any tool lacks an execution test, so a tool whose schema compiles but whose handler never ran cannot ship.
- Redaction property (`app/observability/redaction.property.test.ts`): generate secrets and payloads (fast-check); after arming, a marker secret never appears in: logger sinks, event rows, WS frames, MCP results, OTLP export payloads, error messages. **Invariant:** zero leaks over 1 000 cases; runs in the fast suite with 1 000 cases, nightly with 100 000.
- Config resolver (`app/config/resolve.test.ts`): table-driven ladder cases (env < file < cli), shadow lines exact text, secrets redacted in shadow lines, derived provenance (`trace`, `fingerprint`, `maxSessions`, `dataDir`), every fail-fast message in `08-cli-arguments-and-config.md` §4 reproduced exactly, "did you mean" suggestions and the unsupported spellings of 08 §5.5, reserved keys rejected, empty env rejected, relative path resolution against cwd vs config-file dir, the data-dir-config rule, OTEL sub-source precedence, and config-file references (08 §3.1): the scanner table in `contracts/test/config.refs.test.ts` (whole, embedded, several per string, defaults with unset/empty/set, the escape, `{trace_id}` and other literal braces, malformed names, unknown and mis-cased schemes, `${env:…}`, no rescanning), the tree walk in `app/config/interpolate.test.ts` (array elements, object values, nested objects, keys never expanded, `at` paths), ladder rows with references (file beats env, shadowed by cli, secret key, default used, exact shadow-line text), every reference message of 08 §4 verbatim, several bad references reported together, and the warning for reference-shaped text in env, `OTEL_*`, flags and options. **Invariant** (`interface/http/serializers/config-refs.redaction.test.ts`): a sentinel routed through a reference into a secret key, and into a key whose reference name is credential-looking, appears in no shadow line, `config show` row, `configView`, `configKeysToWire` output or problem message.
- Migration runner (`infra/persistence/migrations/runner.test.ts`, file-backed temp DB): fresh DB ends at `SCHEMA_VERSION`; each fixture DB `packages/core/test/persistence/fixtures/v<N>.db` upgrades to head (`test/persistence/fixtures.test.ts`; one fixture per schema version, written by `generate-fixture.ts`) and its pragma-normalised fingerprint equals a fresh install; backup file is created before any DDL and retained per `backupsKeep`; a migration that throws mid-way leaves `user_version` unchanged and no partial schema (crash/rollback); a DB with `user_version > SCHEMA_VERSION` and `min_reader_version <= SCHEMA_VERSION` opens (compat window); with `min_reader_version > SCHEMA_VERSION` it refuses with `DB_NEWER_THAN_BINARY` naming the backup; `application_id` mismatch refuses; a second opener (`purge` inventory) never deadlocks; `db.exec` is used (a test asserts that a multi-statement migration executes all statements).
- Schema snapshot (`test/persistence/schema-fingerprint.test.ts`): pragma-normalised schema of a fresh DB equals the committed golden `test/persistence/fixtures/schema-v<N>.json`; adding a migration without updating the golden fails.
- Notification outbox schema (D-32, D-34): `test/persistence/notification-outbox-migration.test.ts` upgrades `v4.db` to v5 and asserts the backfill (kind, category, severity, state from the operator request, thread, `message_json` NULL), that NULL classification columns written by an older reader read as the derived values, and the CHECKs and the delivery idempotency key; `conformance-notifications.test.ts` runs one suite over the SQLite repositories and their in-memory doubles (channels, deliveries, channel messages, thread lookup, revise).
- Session browser record (D-31): `test/persistence/session-browser-migration.test.ts` upgrades `v3.db` to v4 and asserts every existing session keeps `sandboxed` and `browser_version` NULL and serves no `browser` (list and detail), that the columns round-trip through insert and update, and that the CHECK refuses a value other than 0/1; `app/sessions/metadata.test.ts` pins the write path (a reserved session's record and patch carry nothing, a launched one carries the handle's facts, a detached one keeps them, a later launch overwrites them, a launch without a readable version records a NULL version with its verdict) and the summary fallback (live handle first, then the recorded launch); `interface/http/serializers/serializers.test.ts` pins the stored row and the live overlay (a recorded row serves `browser`, a NULL row omits it, the live value wins); the dashboard tests cover the four Sandbox states (sandboxed, not sandboxed, not launched, not recorded).
- Repository conformance (`infra/persistence/repositories.conformance.test.ts`): one suite parameterized over adapters; runs against the SQLite adapter on `:memory:` today and is the acceptance suite for any future adapter. Covers every repository method, keyset pagination stability under concurrent inserts, `ON DELETE CASCADE` for every `session_id` FK, `INSERT` idempotency on primary keys, transaction rollback via `UnitOfWork`.
- Retention (`app/observability/retention.test.ts`): every table has a retention class asserted over the table list; terminal `notification_deliveries` and settled `notification_channel_messages` older than 30 d are pruned while pending jobs and pending TTLs are kept; `notification_channels` is never pruned; `purge` inventories a database from an older schema without failing on tables it does not have; age prune; byte cap converges without `VACUUM` in a loop; artifact deletion via the outbox; `pending_attention`/operator-request rows are pruned once terminal; failures are counted and surfaced, never thrown out of the timer.
- Error registry (`kernel/errors/*.test.ts`): every code projects to MCP, problem+json, and WS frames; `docs/errors.md` generation is deterministic; `INTERNAL_ERROR` never carries host paths in the public message.
- Logger (`infra/logging/*.test.ts`): JSON and pretty renderers with fixed clock and width; field priority order; redaction of key names and registered secrets; `child()` bindings; per-module level spec; ring buffer size and eviction; stdio guard routes `console.*` to stderr.
- Request context / telemetry (`infra/telemetry/*.test.ts`): spans nest under `AsyncLocalStorage`; log records carry `trace_id`/`span_id`; the no-op provider adds no fields when `otel=false`. Metrics guard (`browserhive/test/composition/metrics-guard.test.ts`): the metric tables of spec 10 §7 and `docs/guide/telemetry.md` and the instrument catalogue must list the same instruments with the same type, unit and attributes, and every instrument must reach a real OTLP/HTTP receiver when its source is driven (bus events, the realtime hub's totals, the write queue's dropped writes, the browser-memory sampler over a real process tree, the event-loop monitor, and the notification outbox, act buttons and report scheduler as the composition root builds them), with only documented attribute keys; a metric that is documented or defined but never recorded fails it.
- WS hub (`interface/ws/hub.test.ts`, fake socket): envelope shape; `subscribe` with a cursor replays buffered events in order; buffer bounds by count, bytes, and age; overflow yields `resync_required`; screencast is latest-wins per connection and drops frames when the fake socket reports backpressure while feed events are never dropped; auth invalidation closes 4401; five protocol violations close 4400; stale reap 1001.
- HTTP routes (`interface/http/routes/*.test.ts`): the real Hono app with an in-process `:memory:` database and in-memory browser driver, no port; every route has at least one success test and one validation-failure test (400 problem+json with field errors); an auth matrix test iterates all routes × {no cookie → 401, must-change-password → 403 except the allowed three, valid → 2xx/4xx}; response bodies parsed with the contracts schema; response goldens for list routes with a seeded fixture dataset and fixed clock/ids (deep equality).
- Auth (`app/auth/*.test.ts`): provider chain order; present-but-invalid never falls through; password sessions idle/absolute expiry; token hashing and constant-time lookup; grants single-use and revoked with the parent; `Authorizer.can` table; login rate limit and lockout; password change revokes other sessions.
- Vault broker (`domain/vault/broker.test.ts`): the gate suite (every gate, every reason, exactly one audit row per fill, no substring of a secret in any result), principal+slug authorization, and the trace pause/resume hook around the fill (asserted through a fake tracing port).
- Vault harness rules (D-48): `domain/vault/harness-rule.test.ts` is table-driven over the matcher (no list = all, an empty list = none, known slugs including `unknown` and `other`, custom names matched exactly with case differences failing, a custom name that normalises to a known slug, a session with no declared name, i.e. created before schema v7, matching only `unknown` or known slugs) and over binding + group combinations (both lists must allow, whatever the group's access mode). `broker.test.ts` adds: the gate order principal → slug → harness; exactly one audit row per refused fill with `reason: harness_not_allowed` and `details {harness, harness_declared, rule}`; the agent-facing result of a harness refusal deep-equal to a principal and a slug refusal; `vault_list_available` leaving out entries the session's harness cannot use; and a sentinel that serialises every agent-facing result and listing of the suite and asserts none contains `harness`. `interface/mcp/tools/vault.test.ts` launches with one declared harness and fills while the calls declare another: the launch identity decides. Contracts: the `harnesses` field (≤ 32 entries, 1–64 characters, no control characters, `null` clears) and the export round trip. Persistence: `vault-harnesses-migration.test.ts` (v6 → v7: the four columns NULL, the minimum reader unchanged, the columns round-trip), fixture `v7.db`, golden `schema-v7.json`. Dashboard: `HarnessRuleField.test.tsx` (chips, All, custom names, the four warnings, keyboard, axe) and the two editors' form mappings. The tester agrees with the broker: `HARNESS_GATE_CASES` (`domain/vault/test-support.ts`) is one table of binding list, group list, principal, slug, harness and declared name; `broker.test.ts` runs every case through `fill` and `app/vault/vault-admin.test.ts` through the tester, each asserting the same verdict, reason and rule, and the tester names the unchecked bindings when no harness is given. `TesterPanel.test.tsx` covers the harness inputs, the harness gate in the chain, the not-checked callout and axe.
- Origin check (`domain/vault/origin.property.test.ts`): a 10 000-pair property test in the nightly suite; a 500-pair version in the fast suite.
- Glob, blocklist, URL classification, deny-list (`kernel/*.test.ts`, `domain/policies/*.test.ts`): table-driven cases covering every documented grammar rule and example in 11 §4–§5; blocklist reload replaces rules atomically.
- Browser detection (`infra/browsers/browser-detection.test.ts`): per-OS fake filesystems, `--version` output and registries (Linux `/etc/opt/*/policies/managed/*.json`, macOS managed preferences through `plutil`, Windows `reg query` for HKLM and HKCU, the Windows version-named directory); a path the driver names but that is gone counts as not installed; nothing is run for a missing browser; a test pins that the driver's internal `registry.findExecutable` (in `patchright-core`) still resolves the bundled browser, so a Patchright bump that moves it fails loudly (D-26).
- Sandbox facts (`infra/browsers/sandbox.test.ts`): the Ubuntu, root and Docker launch failures are recognised and other failures are not; Chrome's own sentence is extracted, never guessed; host conditions per OS (the AppArmor sysctl, `unprivileged_userns_clone`, `max_user_namespaces`, root, container markers) with fake files; profile coverage; the printed AppArmor profile; the two-launch probe (`works` / `unavailable` only when the unsandboxed launch works / `broken` / `not-installed`).
- Sandbox guidance (`infra/browsers/sandbox-guidance.test.ts`): per-OS fixtures, including the exact refusal block for Ubuntu 24.04 with Chrome installed; no working browser (Chrome install and AppArmor offered); root in Docker (root/container advice, never AppArmor); `unprivileged_userns_clone=0`; macOS/Windows (report request, no Linux advice); a covered path; a branded browser without a profile; the agent-facing short form.
- Sandbox policy (`infra/browsers/sandbox-policy.test.ts`): the fallback matrix at launch time with fake attempts: `off` never sandboxes; `auto` falls back once and warns once, keeps a working browser sandboxed, serialises concurrent first launches, keeps verdicts per executable, blames an unrecognised failure only because the browser starts without the sandbox, surfaces a browser broken either way, passes typed errors through, never attempts the sandbox as root; `on` and an agent's `chromiumSandbox: true` fail typed and then fail fast from the cache; a required sandbox with an unrecognised failure is confirmed by a proof launch that is disposed. `playwright-browser-driver.test.ts`: a sandbox launch failure is `SANDBOX_UNAVAILABLE` with `retryable: never` (it was `INTERNAL_ERROR`/`backoff`; the test was run on the old code first).
- Humanize (`infra/browsers/humanize/*.test.ts`): seeded RNG schedules with injected `sleep`; budget fallbacks to native; typo model and key holds; wheel notches; vault typer fallback; the idle glance planner and the idle state machine on `FakeClock` (start delay, hold and restore, shared holds, abort, cap, eligibility, bounded calls, one hand per host, the guarded selection); `interface/mcp/idle-hook.test.ts` for where the dispatcher holds idle.
- Operator requests (`domain/operator-requests/*.test.ts`): attention and vault-confirm share the broker; timeout, cancel on heartbeat rejection, session-close settlement per reason, orphan recovery at startup, lease pause/resume, idempotent ids, bounded queue.
- Notifications (`app/notifications/*.test.ts`): producer rules from the bus; persistence; read/dismiss; WS topic emission. The message contract (D-32): producers table-driven event → `NotificationMessage` (kind, category, severity, state, thread, blocks, actions, entities) validated against the contract schema; lifecycle revisions (attention and vault confirm resolved/rejected/timeout/cancelled, degradation recovered, tool-error group growth = new revision with `alert: false`); `restrictContent` per level; `degrade()` table-driven (tables → lists, images dropped or linked, `act` → `open`, button cap, truncation with the "Open in BrowserHive" footer, act buttons dropped outside `open`). The outbox (`outbox.test.ts`, fake clock, manual intervals, fixed jitter, a scripted fake channel): enqueue in the same transaction as the notification; zero channels → no rows, no timer; send → channel message with `last_revision`; retry with backoff and `retry_after`; dead after 8 attempts and after 24 h; non-retryable → dead; coalescing and supersede; the 3 s edit spacing; `message_gone` → re-send or supersede; breaker at 5 consecutive failures with the `channel.broken` notification delivered in-app only and **no degradation reported** (the loop test); backlog collapse; crash recovery of `sending`; the TTL sweep enqueues deletes, `delete_unsupported`, `too_old`, late deletes; routing rules (category, severity, session globs, harness, quiet hours across DST). The registry: startup projection, removal of undeclared startup rows, name clash → `CONFIG_INVALID`. **Invariant** (`redaction.property.test.ts`, seeded generator, 1 000 cases): a sentinel secret registered in the `SecretRegistry` and routed through every producer input never appears in `message_json`, the in-app row or payload, or any delivery row.
- Notification channels (N1, 03 §9.5): the renderers (`infra/notifications/<kind>-render.test.ts`) against **golden files** per platform × sample kind × revision (`packages/core/test/goldens/notifications/<kind>/<sample>.json`, regenerated only with `UPDATE_GOLDENS=1`); escaping and length property tests (Telegram HTML never contains an unescaped `<`, `>` or `&` from message text, never exceeds 4096 characters, or 1024 as a caption; Discord embed limits; ntfy header-safe values); the startup-flag parser (`--notificationChannel`) table-driven with the exact exit-64 texts, including the inline-secret refusal that never echoes the value; the channel service (CRUD, read-only startup channels, `SecretEnvName` refusals, Telegram TTL cap, pause/resume, test send, preview is pure); the per-channel image rule (the masked/unmasked variant kept, the image dropped when `images[category]` is off or the level is below `full`); the `publicUrl` link builder and the host/origin trust; the `publicUrl` check outcomes against a `Bun.serve` fake (`ok`, `elsewhere`, `login` for a 302 or 401/403 or an HTML page, `unreachable`). **Adapters against fakes** (`packages/core/test/integration/notifications/*.test.ts`, no secrets): `Bun.serve` fakes of the Telegram Bot API, the Discord webhook API and ntfy (`packages/core/test/helpers/fake-platforms.ts`) script 429 with `retry_after`, 5xx, timeouts, "message to edit not found" and "message can't be deleted"; the full path event → outbox → send → edit (resolution) → TTL delete runs through each. The redaction sentinel suite renders through every adapter and asserts the sentinel is absent from every request path and body, the preview, the delivery log and the webhook body.
- Act buttons and Rich Messages (N2, 03 §9.6, D-40..D-42): command tokens table-driven on a fake clock (mint and re-use across edits, 24 h expiry, single use including a concurrent double press, wrong channel, wrong chat, act buttons off or channel paused, stale notification, presser not on the allow-list naming their id, unknown token not audited, the executors' `ATTENTION_NOT_OPEN`/`CONFIRM_NOT_OPEN` → `stale`, `session.extend_lease` refused), the audit rows and `action.recorded`, and the actor in the revised summary; the allow-list and act-button checks shared by the API and the flag parser; the Telegram Rich Message renderer against goldens (`telegram-rich/<sample>.json`, with image, table, act buttons) and the classic fallback goldens, the fallback on a rejected rich call (sticky after a 404) and classic edits of classic refs; the ntfy renderer's `http` actions (three at most, act first) and the reply-topic placeholder; the Discord bot renderer and transport. **Against fakes**: the Telegram poller (`getUpdates` offsets persisted and resumed after a restart with presses made while stopped, a press processed once when an update is re-delivered, `answerCallbackQuery` texts, 409 → offline, the setup's `/start` wait sharing the poller); a fake Discord gateway speaking Hello/Identify/Ready/heartbeat/ACK/Resume/Reconnect/Invalid Session and `INTERACTION_CREATE`, asserting a resume after a dropped socket, a zombie connection detected by a missing ACK, and the 3-second answer (an immediate ephemeral reply, or a deferred reply edited later for a slow command); the Discord bot REST (send, edit keeping the attachment, delete, guild and channel listing, the "This is me" claim); the full path event → outbox → send with tokens → press → attention resolved with `resolved_by` → silent edit without buttons, per platform. **Real ntfy** (`ntfy-live.test.ts`): the reply-topic round trip (publish to topic A with `http` actions, a phone-style POST to topic B, BrowserHive resolves the request and replaces topic A), and catch-up with `since=` after a restart. The sentinel suite covers the press audit and asserts no token reaches a log line, a delivery row or the preview.
- Reports (N3, 03 §9.7, D-43, D-44): `schedule.test.ts` on fixed instants — occurrences in a zone across spring-forward (a skipped 02:30 fires at 03:30) and fall-back (a repeated 02:30 fires once), weekly days, windows of 23/24/25 hours, the host zone versus a channel zone, the next run; `report-scheduler.test.ts` on a fake clock with manual intervals and in-memory repositories — on-time digests, a restart after downtime producing the newest missed window once, marked late, with the skipped count, the cap, no double send across two ticks or a crash between ticks (cursor and notification in one transaction), a rule change re-arming without a late send, empty periods stored `suppressed: empty`, silent sends inside quiet hours, anomaly crossings with hysteresis (fire, stay, clear, re-fire), a silent revision when one of several checks clears, `resolved` when all clear, no check during quiet hours, zero timers without a schedule, cursors removed with the channel; `reports.test.ts` table-driven producers over fixture facts at each content level (what `counts`, `titles` and `full` carry; no name at `counts`), the anomaly table of D-44; the analytics additions (`windowCounts`, `toolLatency` p95 equal to `toolMetrics`, `topErrors`) on SQLite and the repository additions (`windowStats`, `countByResult`) in the SQLite + in-memory conformance suites; renderer goldens for the `digest`, `digest-weekly`, `digest-late` and `anomaly` samples on every platform (the chart as text bars, tables native on Telegram and as lists elsewhere); the sentinel suite routes a secret through every copied digest string (error codes, patterns, domains, degradation messages); against fakes and the real ntfy container, a digest and an anomaly alert travel the full path; the startup flag's `digest`, `tz` and `anomaly.*` parameters (the Friday 17:00 weekly default, `daily:weekdays`). In-app reports (D-45): one in-app copy for two channels on the same period and two for two zones, the channel copies linked by `source_event_id`, an in-app-only schedule producing digests with zero channels, the weekly default and weekdays only (a DST week included; Monday's window spans the weekend), watches shared by channels with the same thresholds and dropped when unwanted, digests stored read and anomaly alerts unread (`unread_count`), `GET /notifications/reports` filters (kind, channel, `in-app`, period) and the category facet on SQLite and in memory, report retention; dashboard: the toast plan (a digest never toasts, an anomaly alert follows the `system` preference), the Reports chip, the Reports tab and the report page (component tests with axe, the natively rendered blocks), the in-app settings form, and a Playwright path Inbox → Reports chip → report page → Open Overview.
- Real ntfy (`packages/core/test/integration/notifications/ntfy-live.test.ts`): runs only when `BHDEV_NTFY_URL` points at a real ntfy server (CI starts `binwiederhier/ntfy` as a service container in the `ntfy` job); publishes, reads back with `GET /<topic>/json?poll=1`, uploads an attachment, replaces by sequence id and deletes.
- Session templates and site packs (spec 13 §14, §17; each suite lands with its PR): the **page-attribution property suite** on a fake host model (seeded generator, 1 000 cases in the fast suite, 100 000 nightly; **invariant:** no page is ever attributed to two sessions, an attribution never changes, a parked page is in no `TabRegistry`, a page whose opener is or was a session's belongs to that session, and the window a page appears in never decides); template admission order and codes; the launch-option conflict table; the template access rule over D-48's harness cases (`HARNESS_GATE_CASES` reused); the version envelope (tampered tag, header, AAD and key id refused); checkpoint carry-forward, structure hashing, version reasons and retention; sealing redaction; the clipboard-chord refusal; the host supervisor's state machine on a fake clock; the probe classifier; the health scheduler; the new notification kinds through the contract and the redaction sentinel; the site-pack schema and refinements, the **malicious-pack corpus** (every abuse row of spec 13 §9.10 refused or inert), the default-deny tighten/restrictive/loosen classifier per field, each strategy on a fake clock; the registry client's verification steps and rollback floors; migrations `v8.db → v9` (including the operator-token rewrite) and `v9.db → v10` (the `operator_requests` rebuild preserves every row) with fixtures `v9.db`, `v10.db` and goldens `schema-v9.json`, `schema-v10.json`; `packages/core/test/site-packs/registry.test.ts` over `registry/packs/*.json`.
- The prerequisite fixes of spec 13 §17, shipped in 0.2.3 for every session: the **URL-scheme invariant** (T0d, #65; spec 13 §14: every non-web scheme, `javascript:` with embedded tabs and a scheme-less URL refused by `navigate` and `new_tab` before the browser is touched; `domain/policies/url-scheme.test.ts`, `app/sessions/scheme-guard.test.ts`, integration `url-schemes.test.ts`; `data:` is allowed in every session until spec 13's T1a refuses it in template sessions); the **vault-target invariant** (T0e, #63: a fill never writes the password into anything but exactly one password input; `domain/vault/fill-target.test.ts`, integration `vault.test.ts`); per-principal auth-state names (T0a, #64; `app/auth-states/store.test.ts`, integration `auth-states.test.ts`); reserved principal subjects (T0f, #67; `token-ops.test.ts`, `packages/browserhive/test/composition/reserved-subjects.test.ts`).
- Event bus (`app/events/bus.test.ts`): every domain event has a versioned name and a zod payload in contracts; consumers are isolated (a throwing consumer does not stop others).

### 3.3 CLI unit (`packages/browserhive/src/cli/*.test.ts`)

- `planCli(argv, env, fs)` pure: help > version > unknown flags (64) > command > stray flags (64) > config (64) > policy guards (3) > run.
- `--help` output snapshot per command (golden text, width 100, colour off).
- `purge`: inventory rendering with a fixture data dir; `YES` prompt; second `YES` for `--all`; `--dryRun` writes nothing; no TTY without `--yes` refuses.
- `doctor`: each check with injected probes; exit 0/1/2; `--json` shape; the browser rows (a missing configured channel fails, version drift warns only for the channel in use, blocking policies fail for the configured channel), the sandbox verdict judged per mode, root/container, the guidance block (working browser first, AppArmor next), `--printApparmorProfile` for installed and missing browsers.
- `init`: idempotent re-run reports "already installed"; failure of the browser download is reported and exits 1 with the exact command to retry; the detection report; no prompt without a terminal, in CI or in a container; Enter keeps the current browser and writes nothing; a pick asks to save and creates the data-dir config file (0600) or merges into the existing one (other keys, order and `$schema` kept); `--channel` without `--yes` and without a terminal fails and writes nothing; a missing channel changes nothing; `--installChrome` runs `playwright install chrome` and names the retry on failure; an overriding env var is pointed out; the menu's pros and cons are computed from the probes.
- Composition sandbox preflight (`test/composition/sandbox.test.ts`, fake probes): `sandbox=on` refuses with `SANDBOX_UNAVAILABLE`, the guidance lists a browser that was checked to work first, only the failing browser's alternatives are probed, and the data dir is released; a working browser boots after one probe; a missing configured browser refuses with the install command; `auto`/`off` probe nothing at boot.
- `config show/validate/schema`: provenance table (`config-file via $VAR`, a secret key's reference named but its value never printed); JSON output validated against the schema, including `refs` and `template`; a config file with a reference on every key validates against the published JSON Schema.
- `db status/backup/restore/migrate`: against a temp file DB.
- `channels list/test/preview`: against a fake REST server (the `admin tokens` remote pattern): table and `--json` output, exit 1 on a failed test send, `--sample` validation.
- `doctor` notification checks: a startup channel whose variable is unset fails naming the variable; the `publicUrl` outcomes map to ✓/!/✗.
- Composition root: phase failure in `open-listeners` unwinds storage and closes the DB; `stop()` after failed `listen()` is a no-op; signal handling (first = graceful, second = 130); `createServer` typed options resolve with provenance `cli`.

### 3.4 Integration (real Chromium)

One suite per user-visible guarantee, plus the single-port smoke. All use `PlaywrightBrowserDriver` and the fixture HTTP server (§9); single worker; 60 s timeouts.

- `isolation.test.ts` — cookies, localStorage, sessionStorage, IndexedDB, service workers never leak between sessions. **Invariant:** BrowserHive's reason to exist; runs on every PR on all three OSes.
- `humanize-idle.test.ts` — humanize through the MCP stack on the `/humanize` fixture (D-89): the event stream the page sees during idle (moves, no press/key/focus/selection, notched wheels only upwards, no scroll without a wheel), the offset back to ±2 px before the next tool, the hover and focused-field guards, no idle with humanize or stealth off or while paused, operator abort without restore, the wheel approach, typed `fill` with key holds, `press_key` holds, the approach of `select_option`/`drag_and_drop`, and the reading selection forced on through the test seam. Idle waits scaled ×0.1; `BHDEV_MEASURE=1` prints the measured rates.
- `stealth.test.ts` — Phase 0 (UA, `webdriver=false`, brands, deviceMemory, `window.chrome`, plugins, first-request UA on a new tab) and Phase 1 (display chain, languages, Accept-Language weighting, timezone, native-getter masking, humanized pointer/typing observable by the page), exactly the probes listed in `11-stealth.md` §9.
- `tool-surface.test.ts`, `core-tools.test.ts` — every tool driven through the real dispatcher over a fake transport against real pages; screenshot image block; sandbox violations; dialogs; downloads; uploads.
- `driver-messages.test.ts` — the driver message contract on Patchright (the only driver, D-65), run with stealth off and on: a page-side throw, a rejected in-page `fetch`, a syntax error, a `goto` timeout, a read mid-navigation, a navigation that becomes a download, a broken and a stalled download, an upload to a non-file input; each asserts the code the agent gets, and the raw driver message is fed to the classifier, so a reworded message fails here.
- `auth-states.test.ts`, `persistence.test.ts`, `incognito.test.ts`, `lifecycle.test.ts` — saved auth states and profiles restore, persistent profiles survive a restart, incognito sessions leave nothing behind, and the lifecycle tools behave as specified in `02-mcp-and-tools.md`.
- `performance.test.ts` — 10 parallel sessions launch and close; skip with `BROWSERHIVE_SKIP_LOAD_TEST=1`.
- `observability.test.ts` — tool calls project into rows, screenshots archived by event id, trace.zip finalized, `trace_id` present on rows.
- `vault.test.ts` — Bitwarden adapter with a fake `bw` executable on PATH; fill against the fixture form; credential absent from trace.zip (unzip and grep every part of the merged trace).
- `single-port.test.ts` (`packages/browserhive/test/integration/`) — spawn `bun src/bin.ts --admin --auth token` on an ephemeral port with a temp data dir: MCP `initialize` → `tools/list` equals the catalog golden → `tools/call list_sessions`; `GET /health` is `ready`; `GET /api/v1/openapi.json` parses; WS handshake without a cookie closes 4401, with a login cookie receives `ready`; SIGTERM exits 0 within `shutdownTimeout`.
- `sandbox-stealth.test.ts` (`packages/browserhive/test/integration/`) — through BrowserHive (`createServer` → MCP → `launch_session` → `navigate` → `evaluate`) for every installed channel: `sandbox=auto` never fails a launch, `off` stays unsandboxed, every launched session passes the page-visible stealth checks (no `HeadlessChrome`, `Google Chrome` exactly once, `webdriver === false`, `window.chrome`, 5 plugins, `pdfViewerEnabled`, H.264/AAC, `fullVersionList` equal to the engine's real version), sandboxed and unsandboxed sessions report identical signals, and a required sandbox either works or fails as `SANDBOX_UNAVAILABLE`, `retryable: never`. Channels not installed skip with the reason printed; the bundled Chromium is never skipped. Sandbox state is read from the browser processes' command lines. The weekly `real-chrome` job runs the whole suite with `BHDEV_TEST_CHANNEL=chrome` (sessions on the installed Chrome, 06 §6.1).
- `templates-live.test.ts`, `template-attribution.test.ts`, `template-sealing.test.ts`, `template-versions.test.ts`, `template-health.test.ts`, `site-pack-guards.test.ts`, `site-pack-strategies.test.ts` (spec 13 §17; headed under `xvfb-run -a` on Linux CI, headless templates on macOS and Windows; fixture sites served over HTTPS as `*.test` through the internal testing seam, spec 13 §14) — three agents on one template each see only their own windows and pages, created without taking focus; popups, `target=_blank` and popups whose opener closed land in the opener's session; operator tabs and service-worker windows are parked; closing a session leaves the host and its siblings; a host crash fails every session of the template; sealing hides a sentinel cookie (also embedded in the page), localStorage and IndexedDB value from every agent-facing result and `tool_calls` row; invisible captcha badges raise nothing; probes classify the fixture sites; `GET`, form-`POST` and `fetch` logouts are blocked and a confirmed write is held until approved. **Invariant:** `template-attribution.test.ts` runs on every PR on all three OSes, like `isolation.test.ts`.
- `registry-client.test.ts` (spec 13 §17, T4b) — against a `Bun.serve` fake registry: the automatic check fetches only the signed index; Download & review, Apply and Revert; follow settings; valid updates, refused expired, rolled-back, fast-forwarded, mis-signed, swapped and oversized files, `304` handling, and no request at all with `sitePacksUpdateCheck=false`.
- `stdio-handshake.test.ts` — spawn with `--transport stdio`; stdout carries only JSON-RPC frames (a test injects a `console.log` in a hook and asserts it lands on stderr).
- **`dashboard-offline.test.ts`** (`packages/browserhive/test/integration/`; D-59, 04 §18). It needs the built dashboard: a missing `packages/dashboard/dist/sw.js` fails the test with "run `bun run build` first", never a skip (§8). The daemon runs in-process with `bootServer` (as in `single-port.test.ts`) on a free port `P` ≠ 9876 with a temp data dir, so it can be stopped and restarted on the same port on every OS. A rebind retries `EADDRINUSE` for up to 5 s. Playwright Chromium runs in a normal context with service workers allowed. A test-local recorder stores the headers of every request the daemon receives. Steps:
  1. **Worker installs.** Open `/login`, then wait until `navigator.serviceWorker.controller` is set and the `bh-offline-*` cache holds every path in `sw-precache.json`.
  2. **Navigation headers.** Navigate to `/sessions` from the controlled page. The recorder saw the navigation with `Sec-Fetch-Mode: navigate`: the worker forwards it unchanged. (Chromium sends `Sec-Fetch-Dest: empty`, not `document`, for a worker's `fetch(event.request)`, measured with Playwright's Chromium 1243; the mode is what 03 §8's navigation check needs.) The daemon's `/assets/` answers are held 250 ms during this step, and the step ends only once the signed-out dashboard settled: `/login` shows "Sign in" and the network is idle. `goto` resolves at `load` while the router still fetches the lazy chunks of `/sessions`; a chunk that fails because step 3 stopped the daemon makes TanStack Router reload the page once (`lazyRouteComponent`), and that page-initiated reload aborted step 3's navigation with `net::ERR_ABORTED` (the CI flake of 2026-12).
  3. **Not running.** Stop the server and wait until the port refuses. Navigate to `/sessions`: the offline page's `h1` reads "BrowserHive isn't running", the start command shows `--port P`, the URL is still `/sessions`, and no request to a reserved prefix was answered by the worker.
  4. **Starting.** Boot again with `BootOverrides` holding the `ready` phase for 4 s. The page shows "BrowserHive is starting", then reloads itself into `/login` within 20 s of `ready`.
  5. **Not responding.** Replace the daemon with a TCP server that accepts and never answers, then reload. The offline page is fully rendered right after the 10 s navigation timeout (its assets come from the cache) and first shows "Checking BrowserHive at …". Within a further 5 s + 3 s it reads "BrowserHive isn't responding".
  6. **Proxy.** Replace it with an HTTP server answering every request `502 text/html` with no marker, then reload: "BrowserHive is unreachable behind …".
  7. **Status page.** Boot the daemon **without** `--admin` and navigate to `/sessions` through the worker: the status page, HTTP 404, `text/html`.
  8. **Banner.** Boot with `--admin`, sign in through REST with the first-run password from the data dir's `admin/credentials.txt`, complete the forced password change through REST (otherwise every page redirects to `/change-password`, which has no shell), sign in with the new password, and open `/overview`. Stop the server: `DaemonUnreachableBanner` appears within 30 s and its dialog lists `browserhive doctor`. Restart: the banner disappears within 15 s, and the page was not reloaded (a `window` marker survives).
  9. **Retire.** Replace the daemon with an HTTP server answering `/` with `200 text/html` and no marker, then navigate: that page shows. Afterwards `navigator.serviceWorker.getRegistrations()` is empty and no `bh-offline-*` cache remains.

  Single worker; 150 s timeout.

### 3.5 Dashboard

- Unit: status registry (every state maps to a tone and label; no string tones); URL-state rules (reset to page 1 on filter change, omit defaults, comma lists, 3-way sort cycle) via the router's `validateSearch`; `JsonView` renders agent-controlled strings as text nodes (regression for the innerHTML surface); `RelativeTime` server-anchored; notification producers; WS bridge patches the Query cache from fat events and invalidates on thin ones; resync on `connecting → connected`.
- Component (RTL + happy-dom + axe): `DataTable` (sort gating, `aria-sort`, selection with indeterminate, card-collapse under `sm`, pager clamps and never unmounts), `FilterBar`, `ConfirmDialog` (focus trap, return, Escape), `CommandPalette` (combobox/listbox roles, scrollIntoView), toast region (`role=status`, pause on hover), theme provider (system/light/dark, no FOUC bootstrap), auth machine (`error`/`offline`, 401 interceptor). Every component test runs `axe` with zero violations.
- End-to-end (Playwright, against `bun run build` + `browserhive --admin --vault bitwarden` with the fake `bw`): login with the seed password → forced change → sessions list with URL filters (paste URL reproduces state) → session detail → start live view → agent calls `request_attention` (driven through the MCP endpoint from the test) → takeover input accepted, `input_rejected` shown when no attention is open → resolve → vault confirm approve with visible rollback on a forced failure → blocklist page shows a hit → notifications persist across reload → logout closes the socket. Responsive screenshot suite at 390, 768, 1280, 1920 for every route (visual goldens with a tolerance, updated through §7). Clipboard fallback on an insecure non-localhost origin (Playwright with `http://127.0.0.2`).
- **Installable app and offline page (D-59, 04 §18).**
  - **Unit, dashboard (`bun test`):**
    - `routeRequest`: every row of 04 §18.5.4, including prefix boundaries (`/api` vs `/apix`, `/health` vs `/healthz`), non-`GET`, cross-origin, `navigate` vs other modes, `/sw.js` and the manifest routed `pass`, and a direct `/offline.html` visit routed `navigate`.
    - `decideNavigation`: every row, marker present or absent × 200, 302 opaque redirect, 404, 500, 502, 503, 504, 530 × HTML and non-HTML; rejection; timeout.
    - The worker's event handlers in a fake-global harness (in-memory `CacheStorage`, scripted `fetch`, fake timers):
      - `install` stores only `ok`, non-redirected, `basic`, marked responses, and rejects on any failure;
      - `activate` deletes only stale `bh-offline-*` caches;
      - the navigation `fetch` is called with the original `Request` object and **no** init;
      - the timer is cleared when the race settles;
      - an `asset` is served cache-first with `ignoreVary`;
      - `retire()` runs under `waitUntil`, deletes the caches and unregisters;
      - `Response.error()` when `offline.html` is missing.
    - The kill-switch worker: unregisters and deletes its caches, with no fetch listener.
    - `classifyProbe`:
      - every row of 04 §18.6.1, including `navigator.onLine === false`, a marked `421` (`refused`), a marked plain-text `503` (`starting`) and an unmarked `530` (`proxy-unreachable`);
      - `isDaemonAnswer`: true only for marked responses;
      - a BrowserHive body without `instance_id`;
      - a 200 non-BrowserHive JSON, a 502 HTML and a 404 HTML;
      - recognises every `HealthResponse` fixture of the contracts goldens.
    - `daemonHelp`:
      - port rules: default, other, empty by scheme;
      - loopback (`localhost`, `127.0.0.5`, `[::1]`) vs remote: no `--port` and no port-holder lines for remote;
      - `bunx browserhive@<v>` with and without `lastSeen`;
      - the OS order.
    - The poll schedule (1, 2, 3, 3 … s), the hidden pause, `location.replace('/')` on `/offline.html`, and the loop guard (3 reloads in 60 s, an unreadable `sessionStorage`).
    - `installSupport`, with a UA fixture per row of 04 §18.8.2:
      - Chrome, Edge, Brave, Opera and Vivaldi on Windows, macOS and Linux;
      - Chrome Android;
      - Firefox on Windows, Linux, macOS and Android;
      - Safari on macOS;
      - iPhone Safari and Chrome on iOS;
      - iPad (Mac UA with `maxTouchPoints` 5);
      - an unknown UA;
      - plus `standalone` (each display mode), `insecure` and `prompt` precedence.
    - The prompt store: adopts `window.__bhInstallPrompt`; `prompt()` used once; `appinstalled` clears the event and emits `installed`.
    - The manifest: exactly the members of 04 §18.2; every icon file exists with its declared PNG size; the colours equal `THEME_COLORS.light`; the shortcut URLs are route-table paths.
    - `index.html` carries the manifest link, the apple-touch-icon link and the `beforeinstallprompt` capture.
    - `PROXIED_PATHS` equals `NON_SPA_PREFIXES`.
    - `resolveTheme` (moved) behaves as before.
    - The new `DOCS_PAGES` anchors exist (existing links test).
  - **Unit, root** (`test/dashboard/daemon-help.test.ts`): every help command word is in `COMMAND_NAMES`, and `admin`/`port` are config keys.
  - **Component (RTL + axe):**
    - `PrincipalMenu` shows Install app for every kind but `standalone`, and the palette action follows the same rule.
    - `InstallAppDialog`: one render per dialog kind.
    - `prompt` calls the event's `prompt()` and opens no dialog.
    - `InstallToastBridge` toasts on `installed`.
    - `DaemonReachabilityProvider` is the only `/health` caller: `HealthPill` and the banner both read it, only outage-cadence probes count toward the banner, and the existing `HealthPill.test.tsx` cases still pass through the harness.
    - The socket store's connect timeout: an attempt with no `hello` within 10 s closes and counts toward `offline`.
    - The reachability watcher on its own (`lib/daemon-help/watcher.test.ts`, manual timers): the former `watchRestHealth` cases (idle stays healthy, failures, 4xx, mutations, realtime writes, rechecks until a daemon answer, the initial cache state), the cadence, the gap reset and every hide condition.
    - `DaemonUnreachableBanner`:
      - appears only after 3 consecutive failed probes;
      - a gap over 15 s resets the count;
      - it hides `AuthRetryBanner`;
      - it clears on the first BrowserHive answer;
      - its announcement goes to the persistent status region.
    - The offline page in happy-dom, per state: copy buttons, Forget this address, focus order.
  - **Core:**
    - `X-BrowserHive-Version` on every response kind: SPA, asset, `/health`, API JSON, a thrown `AppError`, 404, the status page.
    - With `admin=false`: the status page with 404 for a navigation detected by `Sec-Fetch-Mode: navigate`, by `Sec-Fetch-Dest: document`, and by `Accept: text/html` alone; JSON 404 for `Sec-Fetch-Mode: same-origin` with `Sec-Fetch-Dest: empty`, and for `/sw.js`; `/` unchanged.
    - With `admin=true`: `/sw.js` and `/manifest.webmanifest` are served from the bundle with their MIME types and `no-cache`, not as `index.html`.
  - **E2E** (`pwa.e2e.ts`, a dedicated `pwa` Playwright project with `serviceWorkers: 'allow'` and `testMatch: pwa.e2e.ts`; the `desktop` and `phone` projects set `serviceWorkers: 'block'` and `testIgnore` it, so the worker never touches existing journeys):
    - In a **persistent context with `channel: 'chromium'`** (the only mode where installability is reported faithfully: the default headless shell returns `[]` for anything, and an ordinary context reports `in-incognito`):
      - CDP `Page.getAppManifest` reports no `errors`, and `Page.getInstallabilityErrors` returns `[]`;
      - a negative control page without a manifest reports `no-manifest` (an HTML page fulfilled by `page.route` under a reserved prefix, `/api/no-manifest-control`: once the worker controls the origin, an SPA path is fetched by the worker and gets `index.html`, manifest included);
      - after a click, `beforeinstallprompt` arrives, and Install app calls `prompt()` (Playwright then dismisses it with Escape).
    - In an ordinary context: the worker activates and controls the page; with no prompt available, Install app opens the instructions dialog, which passes axe.

### 3.6 Package gate (`scripts/`)

- `publint` and `@arethetypeswrong/cli --pack` on the built `browserhive` package.
- `smoke-installed.ts`: `npm pack` → clean directory → `bun install <tarball>` → `browserhive --version` → stdio handshake (`initialize`, `tools/list` equals the catalog golden, `list_sessions`) → `import { createServer } from 'browserhive'` and `listen()`/`stop()` on port 0.
- Tarball content assertions: contains `dist/`, `README.md`, `LICENSE`, dashboard assets; excludes `src/`, `test/`, `.tsbuildinfo`, sourcemaps.
- Installable-app assertions (D-59, `scripts/installable-app-check.ts`, also runnable alone on a directory) on `dist/dashboard`: `manifest.webmanifest`, `sw.js`, `sw-precache.json`, `offline.html` and the six icons exist; every `sw-precache.json` path exists, and its `version` appears in `sw.js`; every `url(…)` in the precached CSS other than a `data:` URI is itself precached; the precache totals ≤ 300 KB; `sw.js` contains no `import`, `importScripts` or `zod`; `icons.stamp.json` is **not** in the bundle.
- `release-dry-run` = build + gate, run on tags and on demand.

## 4. Test doubles

All doubles live in `test/helpers/` of their package and implement a **port**, never a concrete class.

| Double | Implements | Notes |
|---|---|---|
| `FakeBrowserDriver` | `BrowserDriver` | records `LaunchSpec`s; returns `FakeSessionView`; can be told to fail at launch, to crash later, or to hang (for deadline tests) |
| `FakeSessionView` over `FakeBrowserHost` | `SessionView`, `BrowserHost` | capabilities configurable; emits `disconnected`; tracing port records start/stop/pause/resume calls; pages go through the real attribution dispatcher |
| `FakePage` | the Playwright `Page` subset the tools use | scripted URLs, titles, dialogs, downloads, element actionability outcomes; every method records calls |
| `FakeTransport` | MCP transport seam | drives the real `McpServer` + dispatcher in-process (`client.callTool`) rather than calling handlers directly, so schema defaults and validation are always exercised |
| In-memory repositories | every repository port | `Map`-backed; used by app-layer tests; the conformance suite (§3.2) keeps them honest against the SQLite adapter |
| `FakeClock`, `FakeIdGenerator` | `Clock`, `IdGenerator` ports | deterministic `now()`, `advance()`, sequential ids for goldens |
| `FakeSocket` | the WS transport seam | scripted `send()` results (`-1` backpressure), `bufferedAmount`, close codes |
| `FakeVaultBackend` | `VaultBackend` | in-memory entries with configurable `capabilities`; every call recorded |
| `fake-bw` | executable on PATH | a Bun script emulating `bw status/list/get/sync` for integration and e2e; `BW_SESSION` equal to `FAKE_BW_TOKEN` means unlocked (there is no `unlock`, because BrowserHive never runs it) |
| `FakeOtlpCollector` | HTTP server | accepts OTLP/HTTP, stores payloads for assertions |
| `FakeChannel` | `NotificationChannel` | scripted results per call (`ok`, a `ChannelSendError`); records send/edit/delete |
| Fake platforms (`fake-platforms.ts`) | the Telegram Bot API (including `sendRichMessage`, `getUpdates` with scripted callback queries and `answerCallbackQuery`), the Discord webhook and bot REST APIs, a Discord gateway subset over `Bun.serve` WebSockets, and ntfy over `Bun.serve` | record every request (method, path, headers, JSON or multipart body), script failures per route (429 with retry-after, 500, a hang, "message not found"), and answer with realistic bodies (message ids, sequence ids) |

## 5. Determinism rules

- No real timers in unit tests: `Clock` is injected everywhere; `bun test` fake timers (`mock.timers` or an injected scheduler) drive sweeps and heartbeats.
- Seeded RNG for humanize and fingerprint tests; the seed is part of the test name.
- Fixed ids (`FakeIdGenerator`) and a fixed clock for every golden and every response snapshot.
- No `sleep(n)` waits; wait on promises, events, or fake-timer advancement. Integration tests may poll with a bounded deadline.
- Temp directories through one helper (`withTempDir(async dir => …)`) that always removes the directory; no fixed `/tmp` paths; each test gets its own data dir.
- Ports: `0` (ephemeral) everywhere; the port is read back from the server handle.
- Environment: tests never read `process.env` implicitly; the resolver and all subsystems receive an injected env.
- Console output during tests is captured and asserted empty unless the test is about output.

## 6. Coverage

`bun test --coverage` (c8/istanbul output) on the unit suites of contracts, core, cli, and dashboard. A **ratchet** stores the last accepted line/branch percentages in `coverage.ratchet.json`; CI fails if coverage drops more than 0.5 points below the ratchet; the ratchet is raised by a script when coverage improves. There is no 100 % gate. Integration and e2e are excluded from the ratchet.

## 7. Golden protocol

- Goldens are committed JSON (or text for help/CLI output, PNG for visual e2e) and compared with deep equality (visual: pixel tolerance 0.1 %).
- Regeneration only via `UPDATE_GOLDENS=1 bun test …`; the diff appears in the PR, and the PR description must state why the contract changed. A CI check rejects a golden change whose PR body lacks a `Contract change:` line.
- A golden for a frozen contract (tool names, error codes) additionally requires a decision-log update; the test names the decision it guards (`D-12`).

## 8. CI mapping

| Suite | Per PR | Nightly / on tag |
|---|---|---|
| lint, typecheck (all projects incl. dashboard), depcruise | ✓ | ✓ |
| contract goldens, unit (core, cli, contracts, dashboard) | ✓ (ubuntu) | ✓ |
| integration (real Chromium) | ✓ isolation + tool-surface + single-port on ubuntu; full suite on ubuntu/macos/windows | full suite, all OSes |
| dashboard e2e | ✓ smoke subset (login → sessions → detail) on ubuntu | full incl. responsive goldens |
| property tests | ✓ small case counts | large case counts |
| package gate | ✓ | ✓ + release dry-run |
| real ntfy (`ntfy` job, service container `binwiederhier/ntfy`, not a required check) | ✓ when library code changed | ✓ |
| live notification platforms (`notify-live.yml`: real Telegram (a Rich Message with an image and act buttons, edited to drop them), a Discord webhook, a Discord bot (when `DISCORD_BOT_TOKEN`/`DISCORD_CHANNEL_ID` exist: send with buttons, gateway Ready, edit, delete) and ntfy.sh (including a reply-topic round trip); send, read back where the platform allows, edit, delete) | only PRs labelled `live-notify`, never from forks; the `notify-live` environment holds the secrets of dedicated test accounts and runs without approval, so the weekly run is unattended | weekly and on dispatch; each platform skips with a note when its secrets are absent; a `rate_limited` answer is waited out and retried (up to 3 times), as the outbox would, so only real drift fails; a failure opens or updates a drift issue |
| coverage ratchet | ✓ | ✓ |

Browsers (Patchright's Chromium, in Playwright's `ms-playwright` cache layout) are cached with a key derived from the resolved `patchright-core` version. Suites that ran once per driver until 0.3.0 run on Patchright only (D-65); where a suite iterated the drivers it now iterates the template stealth levels `off` and `standard`, so the stealth-off path keeps its coverage. Windows runs use `--disable-dev-shm-usage`-equivalent flags only where the launcher already sets them; nothing is skipped silently: a suite that cannot run (no Chromium) fails with a clear reason instead of `skip`.

## 9. Fixture HTTP server

`test/helpers/fixture-server.ts` starts a `Bun.serve` on `127.0.0.1:0` serving deterministic pages, all defined as TypeScript templates so no assets are read from disk:

- `/form` — username/password form with a configurable `action` (same-origin, cross-origin, `javascript:`), used by vault and interaction tests.
- `/redirect?to=` — 302 chains, used by blocklist request-layer tests.
- `/dialog?kind=alert|confirm|prompt` — fires on load.
- `/download` — `Content-Disposition: attachment` with a known body.
- `/popup` — `window.open` to another fixture path.
- `/probe` — stealth probe page in the main world (the Phase 0/1 assertions read from it).
- `/slow?ms=` — delayed responses for timeout tests.
- `/sw.js` — no-op service worker for isolation tests.

Website simulations (full fake sites for CAPTCHA, SSO, or job boards) would be added as additional routes or as a separate `test/simulations/` package using the same helper; they are not part of the suite today.

## 10. Flake and regression policy

- A test that fails twice in a week on `main` without a code change is quarantined (`test.todo` with a linked issue) within one day and fixed or deleted within two weeks; quarantined tests are listed by a CI step so they cannot be forgotten.
- Retries are disabled in unit suites; Playwright e2e allows one retry and reports the retry as a warning.
- Every bug fix ships a regression test whose name contains the issue id (`fixes #123: retention survives pending attention rows`).
- Failure modes that are easy to reintroduce each have a named regression test in the suite that owns the behavior: retention pruning a row that other rows still reference by foreign key, a server that keeps running against a newer database it cannot write to and silently records nothing, `allowEvaluate=false` not actually disabling `evaluate`, an optimistic vault-confirm update left stranded when the request fails, and a WebSocket client that never notices its connection has died.

## Design notes

- Dashboard component tests run under `bun test` + happy-dom rather than a browser-mode runner; Playwright e2e covers real-browser behavior. If a component needs layout measurement (resizable panes, container queries), it is tested in e2e, not in happy-dom.
- The repository conformance suite is written against the ports so that a Postgres adapter, if it ever exists, has its acceptance test ready at no extra cost.
- Visual goldens for the responsive suite are stored under `packages/dashboard/test/e2e/__screenshots__/` and are large; Git LFS is not used; it SHOULD be introduced if the directory exceeds ~20 MB.
