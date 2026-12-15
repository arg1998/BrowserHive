---
title: "CLI arguments and configuration"
spec: "08"
status: Normative
scope: How BrowserHive is configured through environment variables, `browserhive.config.json` and command-line arguments; the order of acceptance; the complete key table; the command surface of the `browserhive` binary; help and startup output.
audience: Contributors working on the config resolver and the CLI; operators looking for exact semantics.
related:
  - 00-decisions.md
  - 02-mcp-and-tools.md
  - 10-error-handling-and-telemetry.md
  - 12-usage.md
---

# 08 — CLI Arguments and Configuration

> **Conventions.** The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be interpreted as described in
> RFC 2119 when they appear in uppercase. `D-NN` identifiers refer to entries in the
> [decision log](00-decisions.md). Terminology follows the [specification index](README.md#conventions).

Governing decisions: D-06 (ladder and naming), D-02 (single port), D-08 (telemetry knobs), D-18 (`init`/`doctor`), D-19 (toolchain), D-24 (data dir), D-26 (browser choice), D-27 (sandbox), D-28 (`init` writes the config file), D-29 (references in config-file values), D-30 (identity environment variables), D-37 (`publicUrl`), D-39 (startup notification channels).

---

## 1. The ladder

Four sources, lowest to highest precedence. **Rightmost wins.**

```
defaults  <  environment (BROWSERHIVE_*)  <  browserhive.config.json  <  CLI arguments
```

Rules:

- A key is *supplied* by a source when the source provides a non-empty value for it. An empty string in env or JSON is a **usage error**, not "unset": treating empty as unset would hide typos such as `BROWSERHIVE_PORT=` in a service file.
- The winning source is recorded per key as its **provenance**: `default`, `env`, `file`, `cli`, or `derived`. `derived` marks a default computed from another key (`trace` from `admin`, `fingerprint` from `stealth`, `maxSessions` from available RAM, `dataDir` from the OS). The derivation source is recorded as `derivedFrom`.
- When a key is supplied by two or more sources, exactly one line is logged at `info` during the `resolve-config` phase, after the schema has accepted the final value:

```
config: maxSessions=8 (cli) shadows config-file=4, env=2
config: logLevel=debug (config-file) shadows env=info
config: authTokens=<redacted> (cli) shadows env=<redacted>
config: otelEndpoint=http://collector.internal:4318 (config-file via $OTLP_HOST) shadows env=http://127.0.0.1:4318
config: otelHeaders=<redacted> (config-file via $OTLP_TOKEN) shadows env(otel)=<redacted>
```

Format: `config: <key>=<winningValue> (<winningSource>[ via <refs>]) shadows <source>=<value>[ via <refs>][, <source>=<value>[ via <refs>]]`, listing the shadowed sources from highest to lowest precedence. Values of keys flagged `secret` render as `<redacted>` on both sides. Values are rendered in the canonical form the parser accepted (`2h`, not `7200000`). `<refs>` names the environment variables that references in a config-file value resolved (§3.1), in source order and without repeats, as `$A, $B`; a reference that used its `:-` default reads `$A (default)`. Only config-file values carry references.

- Shadow lines are emitted once, at startup, to the log stream (stderr under stdio). They are also available afterwards via `browserhive config show` and `GET /api/v1/system/config` with the same provenance model.
- There is no fifth source. Per-session overrides supplied by an agent in `launch_session` (persistence mode, headless, stealth flags…) are tool arguments, not configuration; they are documented in `02-mcp-and-tools.md` and never appear in the config schema.

## 2. Naming and the mechanical mapping

Every key has exactly one canonical camelCase name. The three external spellings are derived mechanically and never hand-written:

| Canonical key | Environment variable | CLI flag | JSON key |
|---|---|---|---|
| `maxSessions` | `BROWSERHIVE_MAX_SESSIONS` | `--maxSessions` | `"maxSessions"` |
| `otelEndpoint` | `BROWSERHIVE_OTEL_ENDPOINT` | `--otelEndpoint` | `"otelEndpoint"` |
| `allowInsecureBind` | `BROWSERHIVE_ALLOW_INSECURE_BIND` | `--allowInsecureBind` | `"allowInsecureBind"` |

Derivation: env = `BROWSERHIVE_` + camelCase split on case boundaries, joined with `_`, upper-cased. CLI = `--` + canonical key. JSON = canonical key. Acronyms are treated as words (`otelEndpoint`, not `OTelEndpoint`), so the mapping stays reversible.

CLI flags are matched **case-sensitively**. `--max-sessions` and `--maxsessions` are unsupported spellings: they fail fast (§4) with a hint naming `--maxSessions` (§5.5).

### 2.1 Value grammars

One parser per grammar, defined once in `contracts/config/parsers.ts`, shared by all three sources.

| Grammar | Accepted forms | Notes |
|---|---|---|
| boolean | `true`, `false`, `1`, `0`, `yes`, `no` (case-insensitive) | CLI: `--admin` means `true`; `--admin=false` sets false; `--noAdmin` sets false. `--admin false` (space-separated) is **not** accepted for booleans, so `browserhive --admin serve` can never swallow a positional. |
| duration | `<int>` + unit `ms` \| `s` \| `m` \| `h` \| `d`; bare integer = **milliseconds** | Applies to every duration key, including `minAttentionWait`: one grammar everywhere means a bare number never has a key-specific unit. `0` is allowed where documented. |
| bytes | `<int>` + unit `B` \| `KiB` \| `MiB` \| `GiB` \| `KB` \| `MB` \| `GB`; bare integer = bytes | Binary units are powers of 1024, decimal units powers of 1000. |
| integer | decimal, optional leading `-` | Range checked per key. |
| port | integer 1–65535 | `0` is accepted only by the programmatic API (ephemeral port for tests). |
| host | IPv4 literal, IPv6 literal (with or without brackets), or hostname per RFC 1123 | Validated with `node:net.isIP` and a hostname regex; `127.evil.example` is a hostname, not loopback. One shared `isLoopbackHost` (`localhost`, `127.0.0.0/8`, `::1`, `[::1]`). |
| enum | exact member, case-sensitive | Error lists the members. |
| path | any string; relative paths resolve against **cwd** for CLI and env, and against **the config file's directory** for JSON | Resolved absolute path is what the provenance shows. |
| list | env/CLI: comma-separated, whitespace trimmed, empty items rejected; JSON: array of strings | |
| map | env/CLI: `k=v,k2=v2` (first `=` splits); JSON: object of strings | Used by `otelHeaders`. |
| url | absolute `http:`/`https:` URL | |
| string | as-is | Secrets are strings with `secret: true`. |

Every parser produces a **canonical value** (`number` of ms, `number` of bytes, resolved path) and keeps the original text for provenance rendering. In the config file, a string may contain references (`{env:NAME}`, §3.1) that are expanded before these grammars apply.

### 2.2 Identity environment variables (not configuration)

Three `BROWSERHIVE_*` names are **not** config keys: `BROWSERHIVE_HARNESS`, `BROWSERHIVE_MODEL` and `BROWSERHIVE_WORKSPACE`. They describe the one client of a stdio process (the harness that spawned it, the model it says it runs, a workspace label; 02 §1.4, D-30), not the server, so they have no canonical key, no CLI flag, no JSON key, no default and no provenance, and they appear in no config schema, `--help` key list, `config show`, `GET /system/config` or `docs/reference/configuration.md`. The names follow §2's mechanical shape so they read like the rest of the family in an MCP client's `env` block.

- The env collector skips exactly these names (`IDENTITY_ENV_VARS` in `contracts/config/registry.ts`); every other unknown `BROWSERHIVE_*` name is still a usage error.
- A misspelling is still caught: the "did you mean" candidates of an unknown env name include the identity names (`BROWSERHIVE_HARNES` → `Did you mean 'BROWSERHIVE_HARNESS'?`).
- An empty value means "not declared" (it is not a usage error, because it is not configuration).
- The stdio listener reads them from the process environment (the programmatic API's `env` option when given). Under `transport=http` they have no effect; when one is set, the HTTP listener logs one `info` line saying that HTTP clients declare identity with the `X-BH-*` headers.
- They are distinct from `BHDEV_*` (dev tooling, never read by the daemon) and from the harness-injected `CLAUDECODE` and `GEMINI_CLI`, which the stdio listener also reads (02 §1.4).

## 3. The config file

- File name: `browserhive.config.json`. Format: **plain JSON** (no comments, no trailing commas). JSONC was considered and rejected: it would need a second parser and the generated JSON Schema is the editor-assistance mechanism instead.
- Discovery order, first hit wins: `--config <path>` (or `BROWSERHIVE_CONFIG`) → `./browserhive.config.json` (cwd) → `<data-dir>/browserhive.config.json`. When `--config` is given and the file does not exist, that is a usage error (exit 64). When the discovered candidates do not exist, the file layer is simply absent.
- `dataDir` is needed to find the third candidate. It is therefore resolved in a **pre-pass** from defaults, env, and CLI only; a `dataDir` inside a config file discovered via cwd or `--config` is honored, but a config file found *in* the data dir may not change `dataDir` (usage error: `config: dataDir cannot be set from a config file located in the data dir`).
- The file may contain `"$schema": "./browserhive.schema.json"`; `$schema` is the only key outside the schema that is tolerated. `browserhive config schema` prints the JSON Schema (generated from the zod schema with `z.toJSONSchema`), and the docs site hosts a versioned copy.
- Unknown keys fail fast (§4). Keys are checked with the same "did you mean" matcher as CLI flags.
- String values may reference environment variables (`"authTokens": "ci:{env:CI_TOKEN}"`, §3.1), so a checked-in file need not contain secrets.
- Secrets in the file (`authTokens`) are accepted but `doctor` warns when the file mode is broader than `0600`, unless the file's `authTokens` value takes every token from a reference (§3.1).

Example:

```json
{
  "$schema": "./browserhive.schema.json",
  "transport": "http",
  "host": "127.0.0.1",
  "port": 9876,
  "admin": true,
  "auth": "token",
  "persistence": "persistent",
  "maxSessions": 6,
  "sessionLease": "2h",
  "attentionTimeout": "6h",
  "minAttentionWait": "30m",
  "stealth": "standard",
  "humanize": true,
  "vault": "bitwarden",
  "blocklist": "./blocklist.txt",
  "blocklistWatch": true,
  "retentionDays": 14,
  "retentionBytes": "2GiB",
  "logLevel": "info,sessions=debug",
  "logFormat": "auto",
  "otel": true,
  "otelEndpoint": "http://127.0.0.1:4318",
  "otelServiceName": "browserhive-lab"
}
```

### 3.1 References in config-file values

A string in the config file may reference environment variables (D-29). References are expanded before the key's parser runs, so for that value the file speaks the environment spelling of the key: `"maxSessions": "{env:MAX_SESSIONS}"` with `MAX_SESSIONS=8` is the string `"8"`, parsed exactly like `BROWSERHIVE_MAX_SESSIONS=8`, and `"authTokens": "{env:BH_TOKENS}"` with a comma-separated value becomes a list.

```json
{
  "otelEndpoint": "http://{env:OTLP_HOST:-127.0.0.1}:4318",
  "otelHeaders": { "Authorization": "Bearer {env:OTLP_TOKEN}" },
  "authTokens": ["ci-runner:{env:CI_TOKEN}"],
  "maxSessions": "{env:MAX_SESSIONS:-4}"
}
```

Grammar:

```abnf
ref         = "{" "env" ":" varname [ ":-" default ] "}"   ; "env" is the only scheme
varname     = ( ALPHA / "_" ) *( ALPHA / DIGIT / "_" )
default     = *( %x20-7A / %x7C / %x7E )    ; printable ASCII except "{" and "}"; may be empty
escaped-ref = "{{" word ":" text "}}"       ; yields "{" word ":" text "}"
word        = ALPHA *( ALPHA / DIGIT )
text        = *( any character except "{" and "}" )
```

| Form | Meaning |
|---|---|
| `{env:NAME}` | The value of `NAME`. Unset, or set and empty: usage error (§4). |
| `{env:NAME:-text}` | The value of `NAME`, or `text` when `NAME` is unset or empty. `text` may be empty and is literal. |
| `{{word:text}}` | The literal text `{word:text}`, for any `word`. `${{env:X}}` is the literal `${env:X}`. |

Rules:

- **Where.** Only in string values of the config file: a whole value, part of a longer string (`"http://{env:HOST}:4318"`), an array element (each element on its own; a reference never splits into several elements) or an object value (`otelHeaders` values, the object form of `logLevel`). Never in key names. Numbers, booleans and `null` have no text: write `"port": "{env:PORT}"`, which the port grammar accepts like every other grammar.
- **Not elsewhere.** `BROWSERHIVE_*` and `OTEL_*` values, flags and programmatic options are not expanded; the shell or service manager already did that. A `{env:…}` in one of them is kept as it is and produces one warning per variable, flag or option: `BROWSERHIVE_OTEL_ENDPOINT contains '{env:OTLP_HOST}'; references are expanded only in browserhive.config.json.` (on a secret key the reference is shown by name only, `{env:OTLP_TOKEN}`).
- **One pass.** The string is scanned once, left to right; expanded text is never scanned again (`FOO='{env:BAR}'` gives the literal text `{env:BAR}`), and neither the scheme nor the name can be computed. All references read the same environment snapshot. On Windows a variable name matches case-insensitively, as it does in the OS (`{env:Path}` reads `PATH`); elsewhere names are case-sensitive.
- **What starts a reference.** `{env:` always starts one, and it must be well formed: `{env:}`, `{env:1X}`, `{env:A-B}`, an unterminated `{env:A` and a nested `{env:A:-{env:B}}` are errors. A `{word:text}` with any other `word` (letters and digits, starting with a letter) is an unknown scheme and an error, including `{ENV:X}`, `{Env:X}` and `{file:/run/secrets/x}`. `${env:…}` is an error that suggests `{env:…}`; any other `${word:…}` is another tool's syntax and stays literal. Every other brace is literal: `{trace_id}`, `{}`, `{a:b`, `a}b`, `{0:C}`, `{ env:X }`.
- **After expansion** the value is parsed, validated and guarded exactly as before: a reference producing `2 hours` fails the duration grammar, one producing `0.0.0.0` for `host` meets the insecure-bind guard, and the key is still supplied by `file` for the ladder, the cross-field rules and the explicit-key set. A relative path produced by a reference resolves against the config file's directory, like any path in the file. A value that is empty after expansion is a usage error with its own message (§4).
- **Provenance.** A value that contained references records them as `refs`, in source order: `{ scheme: "env", ref: "<NAME>", from: "value" | "default", at?: "<position>" }`, where `at` locates the reference inside an array or object value (`[0]`, `Authorization`, `modules.sessions`). The winning value also records `template`, the value as written (the string itself; an array or object as compact JSON), except on secret keys. Shadow lines (§1), `config show`, `config show --json`, `GET /api/v1/system/config`, the dashboard and `doctor` name the variables.
- **Secrets.** On a key flagged `secret`, neither the value nor the file's text around a reference is ever shown: no `template`, and problem messages name the variables only. The variable names are always shown. When a reference's *name* contains one of the credential words of spec 10 §9 (`token`, `secret`, `password`, `apikey`, …, case-insensitive), the key is treated as secret for that run: its value and shadowed values render `<redacted>`, it has no `template`, `GET /api/v1/system/config` marks it `secret: true`, problem messages redact its value, and the values those references produced are registered with the `SecretRegistry` (the values of secret keys are registered through their extractors, 10 §9).
- **Not supported:** optional references, `:?`, `:+`, `-` without `:`, nested references, transforms, schemes other than `env`. `{cmd:…}` is refused permanently (D-29). Problem messages name the key and the file, not the line.

## 4. Fail-fast rules

All configuration failures are detected before any port is bound, any browser is launched, or the database is opened. The process prints one message to stderr and exits.

| Situation | Exit | Message shape |
|---|---|---|
| Unknown CLI flag | 64 | `browserhive: unknown flag '--maxSession'. Did you mean '--maxSessions'? Run 'browserhive --help'.` (unsupported spellings such as `--max-sessions` get the same shape, §5.5) |
| Unknown `BROWSERHIVE_*` env var (other than the identity names of §2.2) | 64 | `browserhive: unknown environment variable 'BROWSERHIVE_MAX_SESSION'. Did you mean 'BROWSERHIVE_MAX_SESSIONS'?` (candidates include the identity names: `'BROWSERHIVE_HARNES'. Did you mean 'BROWSERHIVE_HARNESS'?`) |
| Unknown key in config file | 64 | `browserhive: unknown key 'maxSession' in /path/browserhive.config.json. Did you mean 'maxSessions'?` |
| Reserved key set (§5.4) | 64 | `browserhive: 'proxy' is reserved for a future release and cannot be set.` |
| Removed key set to a value that no longer exists (§5.10) | 64 | `browserhive: 'stealthDriver' in /path/browserhive.config.json: the Playwright driver was removed in 0.3.0; every session runs on Patchright. Remove 'stealthDriver'. For a browser without BrowserHive's stealth patches, set stealth to off.` (a removed key set to a value that is now the only behaviour is a warning, not a failure) |
| Invalid value | 64 | `browserhive: invalid value for --sessionLease: '2 hours'. Expected a duration like '2h', '30m', '90s', '500ms', or an integer of milliseconds.` |
| Empty value | 64 | `browserhive: BROWSERHIVE_PORT is set but empty. Unset it or provide a value.` |
| Reference to an unset variable (§3.1) | 64 | `browserhive: 'otelHeaders' in /path/browserhive.config.json references {env:OTLP_TOKEN}, but OTLP_TOKEN is not set. Set it, or write a default as {env:OTLP_TOKEN:-<value>}.` |
| Reference to an empty variable | 64 | `browserhive: 'otelHeaders' in /path/browserhive.config.json references {env:OTLP_TOKEN}, but OTLP_TOKEN is set and empty. Set it to a value, or write a default as {env:OTLP_TOKEN:-<value>}.` |
| Value empty after expansion | 64 | `browserhive: 'otelServiceName' in /path/browserhive.config.json is empty after resolving {env:SERVICE:-}. Unset it or provide a value.` |
| Invalid value produced by a reference | 64 | `browserhive: invalid value for 'otelEndpoint' in /path/browserhive.config.json: 'collector:4318' (interpolated from {env:OTLP_URL}). Expected an absolute http: or https: URL like 'http://127.0.0.1:4318'.` — on a secret key, or one whose reference name looks credential-bearing, the value reads `<redacted>` |
| Malformed reference | 64 | `browserhive: 'port' in /path/browserhive.config.json: '{env:}' is not a valid reference. Expected {env:NAME} or {env:NAME:-default}, where NAME matches [A-Za-z_][A-Za-z0-9_]* and the default contains no braces.` — on a secret key: `'authTokens' in /path/browserhive.config.json contains a reference that is not valid. Expected …` |
| Unknown reference scheme | 64 | `browserhive: 'authTokens' in /path/browserhive.config.json: unknown reference scheme in '{file:/run/secrets/tok}'. Supported references: {env:NAME}, {env:NAME:-default}. To keep the text literal, write '{{file:/run/secrets/tok}}'.` — `{ENV:X}` adds `Did you mean '{env:X}'?` after the first sentence; on a secret key only the scheme is named (`unknown reference scheme 'file'`) and the escape reads `double its braces: {{…}}` |
| `${env:…}` | 64 | `browserhive: 'otelEndpoint' in /path/browserhive.config.json: '${env:OTLP_HOST}' looks like a reference with an extra '$'. Did you mean '{env:OTLP_HOST}'?` |
| Cross-field violation | 64 | one of the exact texts below |
| Policy refusal (security guard) | 3 | `browserhive: [INSECURE_BIND_REFUSED] Refusing to bind 0.0.0.0 without authentication. Set auth=token, or set allowInsecureBind=true to accept the risk.` |
| `sandbox=on` and the configured browser cannot sandbox (boot preflight, §5.6) | 3 | `browserhive: [SANDBOX_UNAVAILABLE] The sandbox is required (--sandbox on) but the configured browser cannot run sandboxed.` followed by the guidance block |
| Config file unreadable / invalid JSON | 64 | `browserhive: cannot read /path/browserhive.config.json: <reason>` |
| Missing subcommand argument | 64 | `browserhive: 'db restore' requires a file argument.` |

"Did you mean" uses Damerau-Levenshtein distance ≤ 2 (or a case-insensitive exact match) over the key registry. Every unknown item is reported (all of them, not just the first) before exiting. Reference problems are collected the same way: a file with four bad references prints four lines, one per reference (a string stops being scanned at its first malformed reference). The resolver's failure code for a reference problem is `CONFIG_REF_UNRESOLVED` (the value-empty-after-expansion case is `CONFIG_EMPTY_VALUE`; an invalid expanded value is `CONFIG_INVALID`).

### 4.1 Cross-field validations (all in one `superRefine`)

Exact message texts; the key names in messages use the canonical camelCase form.

1. `minAttentionWait must be less than attentionTimeout (got minAttentionWait=45m, attentionTimeout=30m). Set minAttentionWait=0 to disable the floor.` — enforced only when `minAttentionWait > 0`.
2. `humanize=true requires stealth to be 'standard' or 'max' (got stealth=off).`
3. `fingerprint=true requires stealth to be 'standard' or 'max' (got stealth=off).` — only when `fingerprint` was supplied explicitly; the derived default never triggers it.
4. `captcha=attention requires admin=true and transport=http, because CAPTCHA hand-off needs the dashboard.` — only when `captcha` was supplied explicitly (the default `attention` degrades silently to "no captcha handling" without admin, so a plain `browserhive` start never fails on a knob the operator did not touch).
5. `admin=true requires transport=http. The dashboard is not available under stdio.` — reported as the `ADMIN_REQUIRES_HTTP` policy refusal: exit 3 with the code prefix, because it is a documented error code.
6. `auth=token requires transport=http. Under stdio every caller is the local principal.` — rejected rather than half-applied, since there is no bearer to check on a stdio pipe.
7. `otelEndpoint, otelProtocol, otelHeaders, otelServiceName and otelSampleRatio require otel=true.` — reported once, naming the keys that were actually set.
8. `trustedProxies requires a non-loopback host; on a loopback bind X-Forwarded-For is never trusted.`
9. `screenshotTrace=true requires trace=true.`
10. `blocklistWatch=true requires blocklist to be set.`
11. Non-loopback `host` without `auth=token` and without `allowInsecureBind` → `INSECURE_BIND_REFUSED` (exit 3, text above). With `allowInsecureBind=true` the server starts and the banner carries a red warning.

## 5. The key table

Columns: key · type / grammar · default · validation · consumer · boot/runtime. Env, CLI and JSON names are mechanical (§2) and omitted. **Boot** keys require a restart; **runtime** keys may be changed through `PATCH /api/v1/system/config` (the runtime-adjustable keys are `logLevel`, `logFormat` colour and `otelTraceUrlTemplate`; everything else is boot).

### 5.1 Server and transport

| Key | Type | Default | Validation / notes | Consumer | Mode |
|---|---|---|---|---|---|
| `config` | path | — | Config file path; CLI/env only (a config file cannot point at another). | resolver | boot |
| `transport` | enum `http` \| `stdio` | `http` | | composition | boot |
| `host` | host | `127.0.0.1` | validated address; loopback check drives the bind guard | Bun.serve | boot |
| `port` | port | `9876` | | Bun.serve | boot |
| `auth` | enum `off` \| `token` | `off` | `token` ⇒ bearer required on `/mcp`, ownership enforced | auth chain, dispatcher | boot |
| `authTokens` | list of `name:token` · **secret** | `[]` | env-preferred; each token ≥ 32 chars; merged with stored tokens, never persisted; rendered `<redacted>` | token provider | boot |
| `allowInsecureBind` | boolean | `false` | acknowledges a non-loopback bind without auth | bind guard | boot |
| `trustedProxies` | list of CIDR/IP | `[]` | `X-Forwarded-For` honored only from these peers | http middleware | boot |
| `allowedHosts` | list of host names / IP literals (no port) | `[]` | extra names the `Host` check accepts besides loopback and `host` (03 §2); ports are ignored, so one entry covers a proxy on 443 and a port mapping alike; also valid on a loopback bind (a same-machine proxy that preserves `Host`) | host guard, `/mcp` | boot |
| `publicUrl` | url | — | where the operator made the dashboard reachable (a reverse proxy, Cloudflare, Caddy, nginx or a Tailscale name, §5.8, D-37): absolute `http:`/`https:`, no query or fragment, a trailing `/` is dropped; its host joins the `Host` allow-list and its origin the origin guard; notification links are `publicUrl + path`; a warning (not an error) when it is `http:` on a non-loopback host | link builder, host guard, origin guard, `doctor` | boot |
| `admin` | boolean | `false` | enables dashboard, REST, WS, trace viewer; requires http | composition | boot |
| `dataDir` | path | OS default (D-24) | absolute after resolution; created 0700 | DataDir | boot |
| `shutdownTimeout` | duration | `20s` | total budget for graceful stop (listeners 2 s → sessions → storage) | composition | boot |
| `sessionCloseTimeout` | duration | `10s` | per-session close/trace-finalize cap | session service | boot |

### 5.2 Sessions and browsers

| Key | Type | Default | Validation / notes | Consumer | Mode |
|---|---|---|---|---|---|
| `persistence` | enum `memory` \| `persistent` \| `storage-state` | `memory` | default mode; per-session `persistence_mode` overrides | session service | boot |
| `defaultHeadless` | boolean | `true` | per-session `headless` overrides | session service | boot |
| `defaultChannel` | enum `chromium` \| `chrome` \| `edge` | `chromium` | per-session `channel` overrides | session service | boot |
| `sandbox` | enum `auto` \| `on` \| `off` | `auto` | Chromium's sandbox (§5.6, D-27): `auto` sandboxes each browser where it can and falls back where it cannot, warned once per executable; `on` requires it: the boot preflight refuses to start (`SANDBOX_UNAVAILABLE`, exit 3) and a session whose browser cannot sandbox fails with the same code, `retryable: never`; `off` never uses it (the behaviour before the key existed). An agent's `launch_options.chromiumSandbox: true` makes the sandbox required for that session | sandbox policy | boot |
| `maxSessions` | integer ≥ 1 \| `unbounded` | derived: `min(floor(ramGiB / 1.5), 20)`, min 1, where `ramGiB` is host RAM capped by the smallest cgroup memory limit on the process's cgroup and its ancestors (v2 `memory.max`, v1 `memory.limit_in_bytes`; Linux only) — a container or a systemd `MemoryMax=` slice would otherwise admit sessions for memory it can never get | provenance `derived` (`derivedFrom: hostMemory`); `unbounded` accepted, discouraged in `doctor` | admission policy | boot |
| `sessionLease` | duration ≥ `1m` | `2h` | sliding inactivity lease | lease | boot |
| `attentionTimeout` | duration ≥ `1m` | `6h` | server cap on `request_attention` | operator-request broker | boot |
| `minAttentionWait` | duration | `30m` | `0` disables the floor; must be `< attentionTimeout`; injected into the tool description | attention tool | boot |
| `allowEvaluate` | boolean | `true` | enforced: `false` makes `evaluate` return `EVALUATE_DISABLED` for every session | dispatcher policy | boot |
| `stealth` | enum `off` \| `standard` \| `max` | `standard` | `max` ⇒ `fingerprint` default true | launcher | boot |
| `fingerprint` | boolean | derived from `stealth` (`true` iff `max`) | explicit true requires stealth ≠ off | launcher | boot |
| `humanize` | boolean | `false` | requires stealth ≠ off | interaction tools, vault typer | boot |
| `captcha` | enum `attention` \| `off` | `attention` | `solver` is a reserved member (§5.4) that fails fast until a solver exists; `attention` stays the default so the dashboard tile and `server_status` field keep one meaning | runtime info | boot |
| `blocklist` | path | — | file read at startup; unreadable ⇒ fatal (`BLOCKLIST_LOAD_FAILED`, exit 3) | blocklist service | boot |
| `blocklistWatch` | boolean | `false` | debounced file watcher + `POST /api/v1/blocklist/reload` (D-22) | blocklist service | boot |
| `vault` | enum `off` \| `bitwarden` | `off` | `local`, `onepassword`, `http` reserved (§5.4) | vault subsystem | boot |

### 5.3 Observability, recording, retention

| Key | Type | Default | Validation / notes | Consumer | Mode |
|---|---|---|---|---|---|
| `logLevel` | level spec | `info` | `error` \| `warn` \| `info` \| `debug` \| `trace`, optionally followed by `,module=level` pairs (`info,sessions=debug,http=warn`); module names come from the logger registry, unknown module ⇒ usage error | logger | **runtime** |
| `logFormat` | enum `auto` \| `json` \| `pretty` | `auto` | `auto` = pretty when the log stream is a TTY and transport ≠ stdio, else json; the one knob for the renderer | logger | runtime (colour only) |
| `color` | enum `auto` \| `always` \| `never` | `auto` | `auto` honors `NO_COLOR`, `FORCE_COLOR`, `TERM=dumb`, TTY | logger, CLI output | boot |
| `trace` | boolean | derived from `admin` | Playwright trace per session | session service | boot |
| `screenshotTrace` | boolean | `false` | JPEG after each tool call; requires `trace` | recorder | boot |
| `screencastQuality` | integer 1–100 | `60` | JPEG quality of the live view | live view | boot |
| `recordToolResults` | enum `full` \| `shape` \| `none` | `full` | D-20; `shape` stores key names and sizes, `none` stores sizes only | recorder | boot |
| `retentionDays` | integer ≥ 1 | `7` | `0` is rejected: zero reads as "keep forever" to some operators and as "delete immediately" to others, so "keep longer" is expressed as a large number. Audit-class rows have their own retention (03) | retention | boot |
| `retentionBytes` | bytes ≥ `64MiB` | `1GiB` | | retention | boot |
| `backupsKeep` | integer ≥ 1 | `5` | pre-migration backups to retain (D-04); the server applies it to the backup its boot migration takes and to every backup it writes (the newest pre-upgrade backup below each reader floor is always kept). The `db` commands resolve only `dataDir`, `config` and `color` (they never fail on an unrelated key), so `db backup` and `db migrate` prune to the default 5 | migration runner, maintenance | boot |
| `otel` | boolean | `false` | installs the OTel SDK, exporters and context manager | telemetry | boot |
| `otelEndpoint` | url | `http://127.0.0.1:4318` | OTLP/HTTP base; `/v1/traces`, `/v1/metrics`, `/v1/logs` appended | telemetry | boot |
| `otelProtocol` | enum `http/protobuf` \| `http/json` | `http/protobuf` | | telemetry | boot |
| `otelHeaders` | map · **secret** | `{}` | e.g. `Authorization=Bearer …`; redacted in provenance | telemetry | boot |
| `otelServiceName` | string | `browserhive` | `service.name` resource attribute | telemetry | boot |
| `otelSampleRatio` | number 0–1 | `1` | parent-based ratio sampler | telemetry | boot |
| `otelTraceUrlTemplate` | string | none | dashboard deep-link template for a trace, e.g. `https://grafana.local/explore?traceId={trace_id}`; `{trace_id}` is substituted; only used by the dashboard | telemetry | runtime |

Standard `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_SERVICE_NAME`, `OTEL_TRACES_SAMPLER_ARG` are read as a **sub-source below `BROWSERHIVE_*` env** (provenance `env(otel)`), so an operator with a standard collector setup only needs `--otel`. They never enable telemetry by themselves.

### 5.4 Reserved keys (rejected if set)

These names are registered so that typos and premature use fail fast with the reserved-key message. They have no behavior: `proxy`, `proxies`, `proxyRotation`, `notifications`, `notificationChannels` (channels are configured in the dashboard, or with the flag-only `--notificationChannel` of §5.7), `otelMetricsInterval`, `captchaSolver`, `extensions`, `profiles`, `resourceBudget`, `tenant`. Reserved enum members: `vault=local|onepassword|http`, `captcha=solver`, `persistence=blueprint`, `transport=ws`.

### 5.5 Unsupported spellings

Only the mechanical names of §2 are accepted. Some other spellings are common enough in operator habits and other tools that the resolver recognises them and answers with a targeted hint instead of a generic "unknown" (exit 64, all problems reported together). The alias table is `KEY_ALIASES` in `packages/contracts/src/config/registry.ts`; matching is in `core/src/app/config/suggest.ts`.

| Spelling | Answer |
|---|---|
| kebab-case or snake_case flags and file keys (`--max-sessions`, `--dry-run`, `max_sessions`) | converted to camelCase and, when that matches a key or command flag case-insensitively, `Did you mean '--maxSessions'?` |
| `--pretty-logs`, `--log-pretty`, `BROWSERHIVE_LOG_PRETTY` | `Did you mean '--logFormat'?` (or the env / JSON spelling for that source) |
| `BROWSERHIVE_DISABLE_PATCHRIGHT` | `Did you mean 'BROWSERHIVE_STEALTH'?` (Patchright is the only driver, D-65; the equivalent of "no BrowserHive stealth" is `--stealth off`) |
| `--no-sandbox`, `BROWSERHIVE_NO_SANDBOX` (Chrome's own flag) | `Did you mean '--sandbox'?` (the equivalent is `--sandbox off`) |
| `--admin-bind`, `--admin-port`, `BROWSERHIVE_ADMIN_BIND`, `BROWSERHIVE_ADMIN_PORT` | no equivalent key; the hint states that the dashboard shares `--host` and `--port` (D-02) |
| anything else | Damerau-Levenshtein suggestions per §4 |

Because `serve`, `config validate` and `doctor` all run the same resolver, they report these identically. `NODE_ENV` is not read: the log renderer is chosen only by `logFormat`.

### 5.6 The sandbox (`sandbox`)

The driver (Patchright, D-65) launches Chromium with `--no-sandbox` unless told otherwise; `sandbox` decides (D-27, spec 11 §4.1).

| Value | Behaviour |
|---|---|
| `auto` (default) | Each browser executable is tried with the sandbox on its first real launch. If that launch fails and the same browser then starts without it, the verdict "cannot sandbox here" is cached for the process lifetime and sessions on that browser run unsandboxed, with one `warn` log `sandbox fell back` (fields `channel`, `executable`, `reason`). A launch never fails because of the sandbox. As root the sandbox is not attempted (Chrome refuses it). |
| `on` | A guarantee kept at startup. During `build-domain`, before any listener opens, the configured `defaultChannel` browser is launched once, headless, with the sandbox forced on (about 0.3 s when it fails). If it cannot sandbox (or is not installed), every other installed browser is probed, and the server refuses to start with `SANDBOX_UNAVAILABLE`, exit code 3, printing on stderr: the first line (which stands alone, for harnesses that show only that), then the browser, Chrome's own reason, the OS cause, and the ways out for this OS and these browsers, working ones first (a browser that was checked to sandbox, an AppArmor profile via `doctor --printApparmorProfile`, running as a normal user, the `sysctl` to change, installing Chrome, `--sandbox auto`, `--sandbox off`). A later `launch_session` for a browser that cannot sandbox fails with the same code, `retryable: never`, naming the channels that work; the verdict is cached, so repeats fail in milliseconds. |
| `off` | Never sandboxed: the behaviour before the key existed. |

An agent's `launch_options.chromiumSandbox: true` makes the sandbox required for that session in every mode; `chromiumSandbox: false` is refused (spec 11 §4).

### 5.7 Startup notification channels (`--notificationChannel`)

A repeatable flag that declares a notification channel for this run (D-39, 03 §9.3). It is **flag-only**: unlike `cliOnly` keys such as `config`, it has no environment variable and no config-file key (`BROWSERHIVE_NOTIFICATION_CHANNEL` and a `notificationChannel` file key are unknown-key usage errors whose hint names the flag). `notifications` and `notificationChannels` stay reserved (§5.4). It is a boot key and never appears in `config show` values beyond the channel names.

```
--notificationChannel "<kind>:<param>=<value>,<param>=<value>…"      (repeat the flag for several channels)
--notificationChannel "telegram:name=phone,token=env:BH_TG_TOKEN,chat=123456"
--notificationChannel "discord:name=team,webhook=env:BH_DISCORD_WEBHOOK,categories=needs-you+problems"
--notificationChannel "ntfy:name=pager,server=https://ntfy.example.net,topic=bh-alerts,token=env:BH_NTFY_TOKEN,min=error"
--notificationChannel "webhook:name=ops,url=https://hooks.example.net/bh,secret=env:BH_HOOK_SECRET"
--notificationChannel "telegram:name=phone,token=env:BH_TG_TOKEN,chat=123456,actButtons=true,allow=123456"
--notificationChannel "discord:name=ops-bot,mode=bot,token=env:BH_DISCORD_BOT_TOKEN,channel=112233445566778899,actButtons=true,allow=998877665544332211"
--notificationChannel "ntfy:name=pager,topic=env:BH_NTFY_TOPIC,reply=env:BH_NTFY_REPLY,actButtons=true"
--notificationChannel "telegram:name=morning,token=env:BH_TG_TOKEN,chat=123456,categories=reports,digest=daily@08:30,tz=Europe/Berlin,anomaly=on"
--notificationChannel "ntfy:name=weekly,topic=env:BH_NTFY_TOPIC,categories=reports,digest=weekly,anomaly=on,anomaly.errorRate=10,anomaly.blocked=off"
```

- **Grammar.** `kind` is a `NotificationChannelKind` with a startup adapter (`telegram`, `discord`, `ntfy`, `webhook` in the first release). Parameters are `name=value` pairs separated by `,`; a list value joins its items with `+`; a value cannot contain `,` (percent-encode it as `%2C`; `%` itself is `%25`). `name` is required, `[a-z0-9][a-z0-9-]{0,31}`, and unique across all startup channels. A parameter given twice is a usage error.
- **Parameters per kind** (target parameters are stored in `target_json`, secret parameters as variable names in `secret_refs_json`):

| Kind | Required | Optional | Secret (always `env:NAME`) |
|---|---|---|---|
| `telegram` | `token`, `chat` (a chat id: `123456`, `-100…` for groups and channels) | `thread` (a forum topic id) | `token` |
| `discord` | `webhook` (mode `webhook`, the default); `token` and `channel` (a channel id) with `mode=bot` | `mode` (`webhook` or `bot`, D-38), `guild` (a server id, bot mode) | `webhook`, `token` |
| `ntfy` | `topic` (a literal topic, or `env:NAME`) | `server` (absolute `http(s)` URL, default `https://ntfy.sh`), `token`, `reply` (the reply topic for act buttons, D-42: literal or `env:NAME`), `replyToken` | `token`, `replyToken`, and `topic`/`reply` when written `env:NAME` |
| `webhook` | `url` (absolute `http(s)` URL, or `env:NAME`) | `secret` (the HMAC key) | `secret`, and `url` when written `env:NAME` |

- **Secrets are environment variable names.** Every secret-bearing parameter (`token`, `webhook`, `secret`, `password`, and a Discord bot `token`) takes `env:NAME`, where `NAME` matches `[A-Za-z_][A-Za-z0-9_]*` and does not start with `BROWSERHIVE_`. An inline value is a usage error, exit 64, and the message never echoes the value: `browserhive: --notificationChannel 'phone': token must name an environment variable (token=env:NAME), never contain the secret: other users of this machine can read process arguments.` A referenced variable that is unset or empty is a usage error naming the variable. An ntfy `topic` on a public server acts as a credential too; a literal topic is accepted with a `warn` recommending `topic=env:NAME`.
- **Rules.** Optional parameters mirror the channel rules of the dashboard: `categories` (`needs-you+problems+wrap-ups+reports+system`), `min` (`info|warn|error|critical`), `sessions` (slug globs), `harness` (harness slugs), `content` (`counts|titles|full`, default `titles`), `quiet` (`HH:MM-HH:MM`), `tz` (the channel's IANA time zone for its quiet hours and reports, D-43; default the host's; an unknown zone is a usage error), `digest` (D-43: `daily@HH:MM`, `daily:weekdays@HH:MM` (Monday to Friday; Monday's digest covers the weekend), `weekly:<mon|tue|wed|thu|fri|sat|sun>@HH:MM`; the day and the time may be left out: `daily` is 09:00 every day, `weekly` is Friday 17:00, `weekly:mon` is Monday 17:00, `weekly@08:00` is Friday 08:00; default none), `anomaly` (`on|off`, default `off`: the hourly anomaly alert, D-44) with its thresholds `anomaly.errorRate` (percent, 1–100, or `off`; default 20), `anomaly.minCalls` (default 20), `anomaly.attention` (minutes, or `off`; default 30), `anomaly.blocked` (the spike factor, ≥ 1.5, or `off`; default 3), `anomaly.blockedMin` (default 50), `anomaly.capacity` and `anomaly.degraded` (`on|off`, default `on`) — an `anomaly.*` parameter without `anomaly=on` is a usage error, `ttl.<category>` (a duration; default never, D-35; a Telegram TTL above `47h` is a usage error because Telegram lets a bot delete its messages for 48 hours only), `deleteWhenResolved` (`true|false` for every category, or a `+` list of categories; default `false`), `images` (`+` list of categories whose notifications carry a screenshot, D-36; default none), `maskImages` (`true|false`, default `false`), `actButtons` (`true|false`, default `false`: answer from the chat, D-41; a usage error on Discord webhook mode and on ntfy without `reply`) and `allow` (the Telegram or Discord user ids allowed to press them, joined with `+`; numeric; not accepted for ntfy, which has no user identity). A startup channel has no setup flow, so its allow-list is exactly `allow`; a press by anyone else is refused with a message naming the presser's id. Unknown parameters are usage errors with a "did you mean". Every problem of every flag is reported together, like the other usage errors.
- **Where it is accepted.** `serve` (the default command) and `doctor` (which checks the channels without starting them). The programmatic API takes the same strings as `notificationChannels: string[]` (§9); a programmatic caller passes secrets through `env` as well.
- **Read-only.** A startup channel is projected into `notification_channels` with `source = 'startup'` at each start; the dashboard and API show it with a "from startup" badge and refuse to edit or delete it; pausing and resuming are allowed, and a pause survives restarts like the breaker state. A startup channel whose `name` a dashboard channel already uses stops startup with `CONFIG_INVALID` (exit 64): `browserhive: [CONFIG_INVALID] notification channel 'phone' is defined by --notificationChannel and in the dashboard. Rename one of them.`

### 5.8 The public address (`publicUrl`)

`publicUrl` is where the operator made the dashboard reachable from elsewhere: a reverse proxy with their own domain, a Cloudflare tunnel, Caddy, nginx or a Tailscale name (D-37). BrowserHive provides none of that and opens no port for it.

- **Validation.** An absolute `http:` or `https:` URL without query, fragment or credentials; a trailing `/` is dropped, a path prefix is kept (`https://example.net/bh`). A usage error otherwise (exit 64, the url grammar message). `http:` on a host that is not loopback starts with one `warn` log line (`publicUrl is plain http`) and a `doctor` warning, because links then travel and open without TLS.
- **Links.** Every open link of a notification is `publicUrl + path` (`https://bh.example.net/sessions/…?live=1`). Without `publicUrl` links point at the local listener (`http://127.0.0.1:9876/…`) and are labelled "Open on this computer" (03 §9.5). Links never carry a token; opening one still requires a login.
- **Trust.** The `publicUrl` host is added to the `Host` allow-list (as if it were in `allowedHosts`) and its origin is accepted by the origin guard (03 §2), so one key makes a reverse proxy work, including one that rewrites `Host` to the upstream address.
- **The check.** Every start mints a random `instance_id` that `GET /health` reports. `doctor`, the System page and `GET /api/v1/system/public-url` fetch `<publicUrl>/health` (5 s timeout, redirects not followed) and compare it: `ok` (points to this BrowserHive), `elsewhere` (another BrowserHive answered, or a server that is not BrowserHive), `login` (reachable, but a login or an access proxy answered, for example Cloudflare Access: it cannot be confirmed from here), `unreachable` (no answer from this machine, or a proxy in front answering 502, 503 or 504 because it cannot reach BrowserHive; with no answer at all it may still work from outside, for example behind a router without hairpin NAT), or `unset`. Only `elsewhere` is a `doctor` failure; `login` and `unreachable` are warnings. The dashboard's test message carries an "Open dashboard" link, which is the human proof from the phone.

### 5.9 Session templates and site packs (spec 13)

All boot keys; they arrive with the PRs of spec 13 §17 (T1a for `templates`, `templateHostIdleTimeout`, `templateMaxPagesPerHost`, `templateRecycleAfter` and `templateDrainTimeout`; T1b for `templateKey`, `templateKeyPrevious`, `templateCheckpointInterval`, `templateVersionsKeep` and `templateRecycleRss`; T2 for `templateHealthInterval`; T3a for `sitePacks` and `sitePacksDir`; T4b for the remaining `sitePacks*` keys). Spec 13 §11.6 points here; this table is authoritative.

| Key | Type | Default | Validation / notes | Consumer | Mode |
|---|---|---|---|---|---|
| `templates` | boolean | `true` | `false`: `list_templates` answers `TOOL_NOT_AVAILABLE`, `launch_session.template` answers `TEMPLATE_NOT_FOUND`, no host starts | template service | boot |
| `templateKey` | string · **secret** | — | base64 of exactly 32 bytes (else `CONFIG_INVALID`); from the environment (`BROWSERHIVE_TEMPLATE_KEY`) or an `{env:…}` reference; given as a flag it works but logs a warning (process arguments are readable by other users); absent ⇒ `<data-dir>/admin/template.key` (0600 in a 0700 `admin/`, created exclusively and only while no encrypted template file exists; never re-created, spec 13 §2.4) | template state store | boot |
| `templateKeyPrevious` | string · **secret** | — | base64 of exactly 32 bytes; read-only key for files not yet re-encrypted by `browserhive templates rekey` (spec 13 §2.4) | template state store | boot |
| `templateHostIdleTimeout` | duration | `1h` | `0` = never stop an idle template host | host supervisor | boot |
| `templateMaxPagesPerHost` | integer 2–200 | `40` | agent pages per host (parked and maintenance pages excluded); each session may hold at most `max(2, floor(value / cap))` (spec 13 §6.3) | admission | boot |
| `templateHealthInterval` | duration `30m`–`7d` | `6h` | default probe interval for new templates | health scheduler | boot |
| `templateCheckpointInterval` | duration ≥ `1m` | `15m` | how often the rolling checkpoint is rewritten; versions are written at milestones only (spec 13 §3.9) | host supervisor | boot |
| `templateVersionsKeep` | integer 1–100 | `10` | pinned versions and the newest fully signed-in version are kept in addition | template state store | boot |
| `templateRecycleAfter` | duration ≥ `1h` | `24h` | host age that triggers a drain and restart | host supervisor | boot |
| `templateRecycleRss` | bytes ≥ `512MiB` | `3GiB` | host resident memory that first trims the largest session, then drains and restarts the host (spec 13 §3.2); sampled without OTel | host supervisor | boot |
| `templateDrainTimeout` | duration `1m`–`2h` | `15m` | | host supervisor | boot |
| `sitePacks` | boolean | `true` | `false`: no site-pack data is used and no update check runs | site-pack registry | boot |
| `sitePacksUpdateCheck` | boolean | `true` | the automatic, anonymous check of D-55, which downloads only the signed index every 24 h (pack files only when an operator downloads them); `false` for air-gapped or opted-out hosts | registry client | boot |
| `sitePacksAutoUpdate` | boolean | `false` | `true`: tightening and neutral registry updates of followed packs are downloaded and applied without approval; loosening and restrictive changes, domain changes, bundled versions and local files still wait | site-pack registry | boot |
| `sitePacksUrl` | url | `https://browserhive.ai/registry/v1/` | `https:` only; a mirror must serve the same signed files | registry client | boot |
| `sitePacksDir` | path | `<data-dir>/site-packs/local` | signed layouts (verified and queued like an import) and unsigned single-pack files, which need no signature but apply only after an operator approves their content once per SHA-256, then win over every other source (spec 13 §10.5) | site-pack registry | boot |

### 5.10 Removed keys

A key that a release removes is not dropped from the resolver at once. It moves to `REMOVED_CONFIG_KEYS` in `packages/contracts/src/config/registry.ts` for one release, with the release that removed it, the release from which it becomes an ordinary unknown key, and the values that are now the only behaviour. The resolver recognises it in every source (flag, `BROWSERHIVE_*` variable, config file, `createServer` options) and answers by value:

- **A value that asks for behaviour that no longer exists** is a usage error (`CONFIG_INVALID`, exit 64), reported with every other problem. The operator stated an intent the server can no longer honour; running something else silently would break it.
- **A value that names what now always happens** is a warning; the value is ignored and startup continues. Failing an upgrade over a no-op would be churn. The warning is logged at boot and shown in the banner, and printed by `config validate`, `config show` and `doctor`.
- A removed key is not in `--help`, `config show`, `config schema` or the generated reference. After its grace release the name is an unknown key (§4) like any other.

| Key | Removed in | Unknown from | Accepted with a warning | Anything else |
|---|---|---|---|---|
| `stealthDriver` (`--stealthDriver`, `BROWSERHIVE_STEALTH_DRIVER`) | 0.3.0 (D-65) | 0.4.0 | `auto`, `patchright` | usage error |

The messages name the place the value came from: `'stealthDriver' in /path/browserhive.config.json`, `--stealthDriver`, `BROWSERHIVE_STEALTH_DRIVER` or `options.stealthDriver`.

- Error: `browserhive: 'stealthDriver' in /path/browserhive.config.json: the Playwright driver was removed in 0.3.0; every session runs on Patchright. Remove 'stealthDriver'. For a browser without BrowserHive's stealth patches, set stealth to off.` (flag form `browserhive: --stealthDriver: the Playwright driver was removed …`, env form `browserhive: BROWSERHIVE_STEALTH_DRIVER: …`, option form `options.stealthDriver: …`).
- Warning: `'stealthDriver' in /path/browserhive.config.json is deprecated and ignored: Patchright is the only browser driver since 0.3.0. Remove it; from 0.4.0 it is an unknown key.` (same forms for the other sources).

## 6. How the schema drives everything

One zod object in `packages/contracts/src/config/schema.ts` is the sole definition:

```ts
export const serverConfigSchema = z.object({
  maxSessions: key(zMaxSessions, {
    default: derived('hostMemory'),
    group: 'sessions',
    describe: 'Maximum concurrent browser sessions. Derived from available RAM when unset.',
  }),
  otelHeaders: key(zMap, { default: {}, group: 'telemetry', secret: true, describe: '…' }),
  // …
}).superRefine(crossFieldRules);
```

`key(schema, meta)` attaches metadata via zod's `.meta()`: `group` (help section), `secret`, `restartRequired`, `reserved`, `derivedFrom`, `examples`. The env/CLI/JSON names are **not** stored; they are derived by `namesFor(key)` and asserted unique by a test.

Parsers (`contracts/config/parsers.ts`): `zBool`, `zDuration`, `zBytes`, `zPort`, `zHost`, `zPath`, `zList`, `zMap`, `zUrl`, `zLevelSpec`, `zMaxSessions`. Each is a zod schema that accepts a string **or** the canonical typed value (JSON may supply numbers/booleans/arrays directly) and outputs the canonical value. Each carries a human-readable grammar string used in error messages.

Resolver (`core/src/app/config/resolve.ts`, pure, injected `env`, `argv`, `cwd`, `fs`, `hostMemory`):

1. **Collect** raw layers: `defaults` (from schema), `env` (all `BROWSERHIVE_*` except the identity names of §2.2, plus the OTEL sub-source), `file` (discovered per §3), `cli` (parsed argv). Each layer is `Map<canonicalKey, { raw, source, location }>`.
2. **Normalize keys**: env and CLI spellings are converted to canonical keys through the registry; anything not in the registry is collected as unknown (with suggestions) and reported together.
2.5. **Expand references** in the file layer only (§3.1): every string leaf of each file value is scanned once against the injected `env`; problems are collected like any other; the entry keeps its `refs` and, when the key is not secret, its `template`. The empty-value rule for the file runs after this step. Env, CLI, `OTEL_*` and programmatic values are only checked for reference-shaped text, which becomes a warning. A user without a config file runs none of this.
3. **Parse per source** with the key's parser; failures are collected with source and location (`--sessionLease`, `BROWSERHIVE_SESSION_LEASE`, `file:/path#sessionLease`).
4. **Merge with provenance**: walk keys; the highest-precedence supplied value wins; every lower supplied value is recorded as shadowed, with its `refs`. Unsupplied keys take `default` or `derived(...)` (computed after the merge, in dependency order: `stealth → fingerprint`, `admin → trace`, `hostMemory → maxSessions`, `platform → dataDir`).
5. **Validate**: `serverConfigSchema.parse(merged)` including `superRefine`; then the policy guards (`INSECURE_BIND_REFUSED`, `ADMIN_REQUIRES_HTTP`, `BLOCKLIST_LOAD_FAILED` after reading the file).
6. **Freeze**: return `Readonly<ResolvedConfig>` (deep-frozen) plus `Provenance` (per-key source, shadowed list, raw text) and `Diagnostics` (shadow lines to log).

Test plan for the resolver (see `09-testing.md`): a table-driven suite where each row is `{ env, file, argv } → expected value + provenance + shadow lines | expected error text`; property test that env/CLI/JSON spellings round-trip through `namesFor`; a test that every key with a default has a consumer (a static list of consumers is asserted against the registry so a key that is parsed but never read cannot ship); a docs-gate test that every key appears in `docs/configuration.md` (generated) and in `--help`.

Generation from the schema: `--help` (§7.2), `browserhive config schema` (JSON Schema draft 2020-12 with `description`, `default`, `enum`, `x-browserhive-env`, `x-browserhive-cli`), `docs/configuration.md` tables (`scripts/gen-docs.ts`, committed and diffed in CI), and the `GET /api/v1/system/config` response schema (OpenAPI component `ServerConfigView` = schema with secrets replaced by `{ redacted: true }`). Which keys are redacted is decided per run: the keys flagged `secret`, plus any key whose value came through a reference with a credential-looking name (§3.1).

In the generated JSON Schema, every enum (the top-level enum keys and the enums inside the object form of `logLevel`) is widened to `anyOf: [<the enum>, { "$ref": "#/$defs/configRef" }]`, where `$defs.configRef` is a string containing an `{env:NAME}` or `{env:NAME:-default}` reference, so an editor accepts `"stealth": "{env:STEALTH}"` while `"stealth": "banana"` still fails. Every other key already accepts a string.

## 7. The command surface

```
browserhive [serve] [flags]            start the server (default command)
browserhive init [flags]               install browsers, choose the default one, create the data dir
browserhive doctor [flags]             diagnose the host and configuration
browserhive purge [flags]              delete local state (inventory, then confirmation)
browserhive config show|schema|validate
browserhive db status|backup|restore <file>|migrate
browserhive admin reset-password
browserhive admin tokens list|create <principal>|revoke <principal>
browserhive channels list | test <name> | preview <name> [--sample <kind>]
browserhive templates list|show|create|finish|seed|login|probe|versions|save|restore|host|disable|enable|rm|rekey   (spec 13 §11.5)
browserhive sitepacks list|show|check|download|diff|apply|reject|revert|pin|unpin|follow|approve-local|enable|disable|import|export|reload|verify   (spec 13 §11.5)
browserhive saved-logins list | rm <name> [--owner <subject>]
browserhive version | --version | -v
browserhive --help | -h                 (also per command)
```

**The `bh` shorthand.** The package installs a second command, `bh`, as another `bin` entry pointing at the same `dist/bin.js`, so `bh doctor` is `browserhive doctor`: same arguments, output and exit codes. `browserhive` stays the documented name: help text, error hints, the banner, next-step lines and the docs show `browserhive`, so scripts, CI and copied commands work on machines where `bh` is something else. `bh` is mentioned only as the shorthand (the global help's USAGE, the install guide, the READMEs). A user's own `bh` (a script earlier on `PATH`, a shell alias or function) can win over ours; `doctor` warns about the first case (§7.1).

Positional rules: the first argument is the command if it is a known command word; otherwise `serve` is assumed and everything is flags. Commands accept only their own flags; a server flag on `purge` is a usage error, so a destructive command never silently ignores an argument the operator thought applied. `--help` wins over everything including errors; `--version` wins over everything except `--help`. `--` ends flag parsing.

### 7.1 Commands

**`serve`** — resolves config, runs the composition root (`01-overall-architecture.md` §6), prints the banner (§8), waits for a signal. All keys in §5 apply.

**`init`** — the one-time setup that replaces any `postinstall` (D-18). Steps, each idempotent and reported with ✓/✗ (– for "not present"): create the data dir (0700) and subdirectories; run `patchright install chromium` (the only driver, D-65; required; respecting `PLAYWRIGHT_BROWSERS_PATH`, which Patchright reads under the same name); report the browsers (D-26): one line per channel (the bundled Chromium "always kept", the installed Chrome and Edge with version and path, or "not installed") and a `sandbox` line with each installed browser's verdict under the current `sandbox` setting (probed with one headless launch each, skipped as root); choose the default browser (below); open/create the database and apply migrations; write `browserhive.schema.json` next to a discovered config file if `--writeSchema`; print next steps (`browserhive`, `browserhive --admin`, docs link). Flags: `--browsers chromium` (only member today; `chrome`/`edge` are branded channels installed by the OS), `--force` (re-download), `--channel <chromium|chrome|edge>` (make it the default and save it), `--installChrome` (run Google's installer through `patchright install chrome`; needs administrator rights), `--yes` (save without asking), `--dataDir`, `--config`. Network is required only for the downloads; a missing browser at first `launch_session` later produces `BROWSER_NOT_INSTALLED` naming the install command.

*Choosing the default browser.* On a terminal (stdin is a TTY, `CI` is unset, not in a container) and without `--channel`, `init` prints a menu of the installed channels plus, when Chrome is missing and Google ships a build for the platform, "Install Google Chrome (needs administrator rights)". Each entry lists pros and cons computed from what was detected (sandbox verdicts, the version the bundled build reports against the installed Chrome, how far an installed browser is ahead of the tested build, managed policies, Edge's stealth incoherence), never fixed prose. The current value is marked `← current` and is the default answer: pressing Enter changes nothing and writes nothing. Chrome is labelled "recommended for stealth" but never pre-selected. A different choice asks `Save defaultChannel=<channel> to <path>? [Y/n]` and merges the one key into the config file in use (other keys, their order and `$schema` kept) or, with none, creates `<data-dir>/browserhive.config.json` with mode 0600 (D-28). Without a terminal nothing is asked: `--channel` without `--yes` fails the step and writes nothing; a channel that is not installed fails without changing anything (no silent switch); `--installChrome` installs without changing the default unless `--channel chrome` is also given. When an env var or flag still overrides the saved value, `init` says so. When the config file's `defaultChannel` is a reference (§3.1), `init` does not rewrite it (that would silently drop the reference): it names the variable to set and changes nothing.

**`doctor`** — prints a table and exits 0 (all ✓), 1 (any ✗), or 2 (warnings only). Checks: Bun version ≥ 1.4; the `bh` shorthand (§7: the first `bh` on `PATH`, looked up like the shells do — on Windows each `PATH` directory is searched for `bh` with the `PATHEXT` extensions and `.ps1`, and every match in the first directory that has one is checked; ✓ when it is BrowserHive's, meaning it resolves (symlinks followed) to a `browserhive/dist/bin.js`, or is a shim that names one: npm's and pnpm's `.cmd`, `.ps1` and shell shims, Bun's `.exe` through the `.bunx` file next to it; ! naming the path when it is not, since `bh` then runs that program; ✓ `not on PATH` when there is none; a lookup error is ✓ `could not check`, never ✗. A shell alias or function is not visible to a child process and is not detected); Chromium present for Patchright (row `chromium (patchright)`: the package version and its Chromium path; row `cors preflights`: ok when that version is in `VERIFIED_DRIVER_VERSIONS`, else a warning that routed browsers refuse cross-origin requests that need a preflight, D-66; ✗ when the package or its Chromium is missing, naming `browserhive init`); Google Chrome and Microsoft Edge (version and path, or "not installed", which is fine); the configured `defaultChannel` installed (✗ when it is not, naming the install command); version drift (! when the installed browser in use is more than one major version ahead of the tested Chromium); managed policies (✗ when a policy such as `RemoteDebuggingAllowed=false` blocks automation of the configured channel, ! for another channel); the sandbox per installed browser, probed with one headless launch (✓ sandboxes; under `auto` ✓ with "falls back to no sandbox" and the reason, since sessions still launch; under `on` ✗ for the configured channel and ! for others; under `off` ✓ with the verdict as information); running as root or in a container (! only under `sandbox=on`); in text mode, when the configured browser cannot sandbox, the same guidance block as the `sandbox=on` refusal is printed under the table; data dir exists, owner-only permissions, free disk (when the configuration cannot be resolved, these and the database checks use the `--dataDir` or `BROWSERHIVE_DATA_DIR` given, read without the config file, and only otherwise the OS default); config file found and valid (runs the full resolver and prints shadow lines; the detail adds `· N from references` when config-file values used references (§3.1)); one `reference` warning per reference that fell back to its `:-` default (`otelEndpoint: OTLP_HOST is not set (or empty), so the config file's default is used`), never showing the default's text; port free on the resolved host; `bw` CLI on PATH when `vault=bitwarden`; unrecognised data files in the data dir (check `unrecognised data files`, warning: "unrecognised data file 'events.db' found; BrowserHive does not read or migrate it"); database opens, `user_version`, `min_reader_version`, pending migrations, last backup; reserved subjects (check `reserved subjects`, spec 03 §3.5: ! naming every active agent token whose subject is reserved, by subject, credential id and prefix, with the revoke command, and every `authTokens` item whose name is reserved, never its token; read-only, nothing is revoked; ✓ `could not check` when the database cannot be read); OTLP endpoint reachable when `otel=true` (HEAD request, 2 s timeout, warning only); `maxSessions` vs available RAM sanity; `publicUrl` (§5.8: skipped when unset; ✓ `ok`, ! `login`/`unreachable`/plain `http` on a public host, ✗ `elsewhere`; `doctor` starts no server, so it compares the answer's `instance_id` with the one the local listener `http://<host>:<port>/health` reports when a server is running, and otherwise only reports whether a BrowserHive answered); notification channels (each `--notificationChannel` parses, and every environment variable named by a startup or dashboard channel is set: ✗ naming the channel and the variable, never a value; dashboard channels are read from the database without migrating it); `authTokens` supplied via a config file with mode broader than 0600 (warning), unless every token in the file's `authTokens` value is a reference (`"ci:{env:CI_TOKEN}"`, `"{env:BH_TOKENS}"`), in which case the file holds no secret and the check is ✓ naming the variables (`authTokens in <path> come from $CI_TOKEN; the file holds no token`); a reference with a non-empty default counts as a token written in the file. `--json` emits the same as an array of `{ check, status, detail }`. `--printApparmorProfile` prints an AppArmor profile for the configured channel's browser (shaped like Ubuntu's own `/etc/apparmor.d/chrome`: `flags=(unconfined)` plus `userns`) and exits; it never installs anything. `--print-apparmor-profile` is an unsupported spelling (§2). With session templates and site packs, `doctor` adds the checks of spec 13 §11.9 (`templates data`, `template key`, `template display`, `template browsers`, `template proxies`, `site packs`).

**`purge`** — resolves only `dataDir` (so a broken config file can never prevent starting over); prints an inventory (row counts per table via a read-only, non-migrating connection; directory sizes; absolute paths; total); default targets are the database (+ WAL/SHM) and `sessions/`; `--all` adds auth states, uploads, backups and admin credentials; the vault policy tables live in the database and are dropped with it, so the inventory states that vault bindings are lost; requires typing `YES`; `--all` asks a second `YES`; `--dryRun` prints and exits 0; `--yes` skips prompts; without a TTY and without `--yes` it refuses (exit 1); warns when open sessions exist in the DB. `--dry-run` is an unsupported spelling answered with a hint naming `--dryRun` (§5.5). `--all` also covers `templates/` and `site-packs/` (spec 13 §11.10); purging the database alone while template directories exist warns that they will be orphaned.

**`config show`** — prints the effective configuration as a table: key, value (secrets `<redacted>`), source, shadowed sources. A value that came through references reads `config-file via $OTLP_HOST` in the SOURCE column (`$A (default)` when the default was used), and a shadowed config-file value reads `config-file=<value> via $A`. `--json` prints `{ key: { value, source, derivedFrom?, location?, refs?, template?, shadowed: [{ source, value, location, refs? }], restartRequired } }`, with `null` for unset values, `{ "redacted": true }` for redacted ones, and `refs`/`template` as in §3.1 (never a `template` on a redacted key). `config schema` prints the JSON Schema. `config validate [--config path]` runs the resolver and exits 64 on error, printing exactly what `serve` would.

**`db status`** — `user_version`, `min_reader_version`, `application_id`, pending migrations, size, page count, last backup, integrity check (`PRAGMA quick_check`). `db backup [--out path]` runs `VACUUM INTO`. `db restore <file>` refuses while a server holds the lock, verifies `application_id`, backs up the current file first, replaces it. `db migrate [--dryRun]` applies pending migrations (normally done by `serve`; useful in CI and before a version downgrade to inspect).

**`admin tokens list | create <principal> | revoke <principal>`** — manages agent bearer tokens for `auth=token` (D-09). Tokens are stored hashed, so `create` is the only time the plaintext is shown; `list` shows principal, public prefix, created/last-used timestamps; `revoke` is immediate. Works against the database directly (refuses while the server is running, lock file) or via the REST API when a server is up (`--url`, cookie/bearer). Output is a table, `--json` for scripts.

**`channels list | test <name> | preview <name> [--sample <kind>]`** — notification channels (03 §9.5). `list` prints name, platform (with the Discord mode: `discord (bot)`), status (with "from startup" for startup channels), where it sends (`target_hint`), whether its secret variables are set, the answer state when act buttons are on (`answers: connected`, `reconnecting`, `offline (<reason>)`), a line under the table per channel with reports (`daily digest 09:00 → next Wed 30 Sep 09:00 Europe/Berlin · anomaly alerts on`, or `something looks off: error rate` while checks are active), the last delivery and the 24 h counts. `test <name>` sends a real test message through the channel and exits 0 when the platform accepted it, 1 otherwise (printing the classified error). `preview <name>` renders a sample notification exactly as the channel would send it and sends nothing; `--sample` is one of `attention` (default), `attention-resolved`, `vault-confirm`, `tool-errors`, `crash`, `degraded`, `test`, `digest`, `anomaly` (the report samples follow the channel's schedule, zone and content level); text mode prints the platform request (method, path without secrets, body), `--json` the whole `ChannelPreview`. All three talk to a running server over the REST API: `--url` (default `http://127.0.0.1:<port>` from the resolved configuration) with `--token` (an operator bearer with `channels:read`/`channels:write`) or `--cookie`; without a reachable server they fail with exit 1 and say so. `--json` everywhere.

**`templates …` and `sitepacks …`** — session templates and site packs (spec 13 §11.5): every subcommand talks to a running server over the REST API with `--url`, `--token` or `--cookie` like `channels`, except the offline `sitepacks verify` and `templates rekey` (local, with the server stopped); flags follow §1's camelCase (`--displayName`, `--maxConcurrent`, `--proxyUsername`, `--noLogin`, `--fromState`); `templates create` and `templates login` open windows on the machine running the server; exit 0 success, 1 failure, 2 completed with attention needed (a site not signed in, updates pending), 64 usage; `--json` everywhere.

**`saved-logins list | rm <name> [--owner <subject>]`** — saved logins of every principal (03 §4.6.1). `list` prints name, kind (`cookies & storage` / `full profile`), owner, size, when saved and the source session id (`(deleted)` once its record is gone). `rm <name>` deletes one with `DELETE /auth-states/{owner}/{name}`; without `--owner` it looks the name up and deletes the one principal's login of that name, and exits 1 naming the owners when several principals use it. Like `channels`, they talk to a running server (`--url`, `--token` with `sessions:read`/`sessions:write`, or `--cookie`). `--json` everywhere.

**`admin reset-password`** — generates a new seed password, marks `must_change_password`, prints it once, refuses while the server is running (lock file), writes `admin/credentials.txt` (0600).

**`version`** — `browserhive 0.1.0 (bun 1.4.2, sqlite 3.53.2, patchright 1.63.0|not installed)`; `--json` for machines.

### 7.2 Help text

Generated from the schema and the command registry; never hand-written. Layout (width-aware, wraps at the terminal width, min 60, max 120):

```
browserhive 0.1.0 — local-first stealth browser MCP server

USAGE
  browserhive [serve] [flags]
  browserhive <command> [flags]
  bh is installed as a shorthand: bh <command> is browserhive <command>.

COMMANDS
  serve      Start the MCP server (default)
  init       Install browsers and prepare the data directory
  doctor     Check the host, browsers, and configuration
  purge      Delete local state after an inventory and confirmation
  config     Show, validate, or export the configuration schema
  db         Inspect, back up, restore, or migrate the database
  admin      Administrative actions (reset-password, tokens)
  channels   List, test and preview notification channels
  templates  Create, sign in, check and manage session templates
  sitepacks  List, review, approve and import site packs
  saved-logins  List and delete agents' saved logins
  version    Print version information

FLAGS — server
  --transport <http|stdio>     Transport to serve.                 default: http     env: BROWSERHIVE_TRANSPORT
  --host <address>             Bind address.                       default: 127.0.0.1
  --port <1-65535>             Bind port.                          default: 9876
  --admin                      Enable the dashboard (http only).   default: false
  ...
FLAGS — sessions
  --maxSessions <n|unbounded>  Concurrent session cap.             default: derived from available RAM
  ...
FLAGS — telemetry
  --otel                       Export traces, metrics, logs via OTLP.  default: false
  ...

Precedence: defaults < environment < browserhive.config.json < flags (rightmost wins).
References: a config-file value may contain {env:NAME} or {env:NAME:-default}.
Docs: https://browserhive.ai/docs/configuration
```

Colour (picocolors): command and flag names bold, types dim, defaults cyan, env names dim, section headers underlined. Colour is suppressed by `color=never`, `NO_COLOR`, or a non-TTY stdout. `--help` always writes to stdout even under `--transport stdio` (help never starts a transport).

### 7.3 Exit codes

| Code | Meaning |
|---|---|
| 0 | success; clean shutdown after a signal |
| 1 | fatal runtime error (boot phase failure after config, unhandled corruption, `purge` failure, `doctor` failure) |
| 2 | `doctor` warnings only |
| 3 | policy refusal at startup (`INSECURE_BIND_REFUSED`, `ADMIN_REQUIRES_HTTP`, `BLOCKLIST_LOAD_FAILED`, `PORT_IN_USE`, `DB_NEWER_THAN_BINARY`, `SANDBOX_UNAVAILABLE`) — printed as `[CODE] message`; `SANDBOX_UNAVAILABLE` adds its guidance lines instead of the hint |
| 64 | usage error (unknown flag/key, invalid value, cross-field violation, missing argument) |
| 130 | terminated by a second SIGINT before graceful shutdown completed |

### 7.4 Output discipline

- Under `transport=stdio`, **stdout carries only MCP frames**. Banners, shadow lines, logs and warnings go to stderr. A global guard replaces `console.*` with the logger (stderr) for the whole process so a dependency can never corrupt the stream.
- Under `transport=http`, human output (banner, pretty logs) goes to stdout when it is a TTY; JSON logs go to stderr so `browserhive 2> logs.jsonl` works while the banner stays readable on the terminal.
- Commands other than `serve` write their primary output to stdout and diagnostics to stderr, so `browserhive config show --json | jq` works.

## 8. Startup output

Printed once the `ready` phase is reached (never before the listener is bound):

```
 BrowserHive 0.1.0  ·  bun 1.4.2  ·  patchright 1.63.0
 MCP        http://127.0.0.1:9876/mcp            (auth: token)
 Dashboard  http://127.0.0.1:9876/               (admin)
 Data dir   /home/me/.local/share/browserhive     (db v7, 12 MiB, 3 backups)
 Config     env:2  file:/home/me/browserhive.config.json:9  cli:1
 Sessions   cap 8 (derived from 12 GiB RAM) · lease 2h · persistence memory
 Stealth    standard · patchright · humanize on · fingerprint off
 Telemetry  otel → http://127.0.0.1:4318 (http/protobuf)
 Vault      bitwarden (locked)

 config: maxSessions=8 (cli) shadows config-file=4
 admin:  first-run password: Kq7…  (also in /home/me/.local/share/browserhive/admin/credentials.txt)
 agent:  bearer token for principal agent-1: mT4…  (saved to the database; shown once)
 Press Ctrl-C to stop.
```

Rules: colour per `color`; the seed password and seeded agent token are printed exactly once (first run) and never logged; the non-loopback warning is a red block; when `transport=stdio` the banner is two lines on stderr. Log line format and levels are specified in `10-error-handling-and-telemetry.md`.

## 9. Programmatic API

`createServer(options: CreateServerOptions)` in `browserhive` accepts the **typed** camelCase keys of the schema directly (`{ port: 9876, admin: true, sessionLease: '2h' | 7_200_000 }`), never strings that are re-parsed. The options object is one source with provenance `cli` (it plays the role of flags); `env` (default `process.env`, `{}` isolates), `configFile: false | string` (default: discovery per §3), `output: { stdout, stderr }` sinks, `logger` (external sink adapter), `hostMemory` (for tests), `notificationChannels` (the `--notificationChannel` strings of §5.7) and `testing` are the only extra fields. `testing` is internal (`@internal`, its type exported only from the `browserhive/testing` entry point) and exists for BrowserHive's own suites: `hostResolverRules` and `ignoreCertificateErrorsSpkiList` (Chromium switches added to the hosts and exclusive sessions that server launches, so HTTPS fixture sites can use `*.test` names) and `sitePacksTrustRoot` (a test registry key); none of them is reachable from the CLI, the environment or a config file (spec 13 §10.2, §14). The seam is an explicit developer opt-in (D-63): unless the process environment sets `BHDEV_TESTING=1` (the `env` option does not count), importing `browserhive/testing` throws and `createServer({ testing })` throws `ConfigError` `CONFIG_INVALID` at `options.testing`. `createServer` resolves and validates eagerly (throws `ConfigError` with the same messages as the CLI), then returns `{ config, provenance, url, listen(), stop(deadline?) }`.

## 10. Scenario examples

| Scenario | Command |
|---|---|
| S1 just run it | `browserhive` |
| S1 stdio fallback | `browserhive --transport stdio` |
| S2 persistent sessions, two agents | `browserhive --persistence persistent --maxSessions 2` |
| S3 watch the agents | `browserhive --admin` |
| S4 vault-backed login | `bw login && export BW_SESSION="$(bw unlock --raw)" && browserhive --admin --vault bitwarden` (or start without `BW_SESSION` and paste the token on the Vault page) |
| S5 replay yesterday | `browserhive --admin` then Sessions → Open trace |
| S6 keep agents off sites | `browserhive --admin --blocklist ./blocklist.txt --blocklistWatch` |
| S7 start over | `browserhive purge` (`--all` to also drop saved logins and credentials) |
| LAN exposure | `browserhive --host 0.0.0.0 --auth token --admin` |
| Telemetry | `browserhive --admin --otel --otelEndpoint http://collector:4318` |
| Phone notifications | `BH_TG_TOKEN=… browserhive --admin --publicUrl https://bh.example.net --notificationChannel "telegram:name=phone,token=env:BH_TG_TOKEN,chat=123456"` (or add the channel in the dashboard) |
| Env-only deployment | see below |

```sh
# .env for a service manager (systemd EnvironmentFile, docker --env-file)
BROWSERHIVE_TRANSPORT=http
BROWSERHIVE_HOST=0.0.0.0
BROWSERHIVE_PORT=9876
BROWSERHIVE_AUTH=token
BROWSERHIVE_AUTH_TOKENS=ci-runner:REPLACE_WITH_32_PLUS_CHARS
BROWSERHIVE_ADMIN=true
BROWSERHIVE_DATA_DIR=/var/lib/browserhive
BROWSERHIVE_LOG_FORMAT=json
BROWSERHIVE_OTEL=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
```

## Design notes

- `minAttentionWait` uses the shared duration grammar, so a bare number is milliseconds like every other duration (D-06: every value typed). Operators who mean minutes write `30m`, which is also the default.
- Per-module verbosity is part of the `logLevel` level-spec grammar (`info,sessions=debug`, with a `trace` level below `debug`) rather than a separate key, so there is one knob for verbosity and it is runtime-adjustable as a whole (10 §4.1).
- A config file found in the data dir may not set `dataDir` (§3): otherwise the file could relocate the directory it was discovered in, making discovery non-deterministic.
- `admin tokens list|create|revoke` (§7.1) is the CLI surface for bearer tokens (D-09), and `otelTraceUrlTemplate` (§5.3) is the dashboard's link into an APM (D-08).
