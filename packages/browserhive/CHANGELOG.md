# browserhive

## 0.4.0

### Minor Changes

- [#137](https://github.com/arg1998/BrowserHive/pull/137) [`bbfcce7`](https://github.com/arg1998/BrowserHive/commit/bbfcce7e90d11cc23b8875e8837da3138738d634) Thanks [@arg1998](https://github.com/arg1998)! - Humanize now drives the browser more like a person (D-89). While an agent thinks between two calls, a humanized session keeps reading the page: the pointer follows lines of text, drifts and rests, and the wheel now and then scrolls up a little to re-read and comes back; before the agent's next call the scroll offset and any reading selection are put back. Off-screen targets are wheeled into view instead of jumping there, `scroll` uses the wheel in every mode with notches the size of a real wheel's, `fill` types into text fields, keys are held down for a human length of time, presses wait a moment on the target, and `select_option` and `drag_and_drop` move the pointer onto the element first. Agents see no new options.

### Patch Changes

- [#127](https://github.com/arg1998/BrowserHive/pull/127) [`7bcd987`](https://github.com/arg1998/BrowserHive/commit/7bcd987b34c7983132761f1682892e985fab4714) Thanks [@arg1998](https://github.com/arg1998)! - A session's lease stays paused until its last open operator request settles. With two requests open on one session (an attention request beside a vault confirm or a site check), settling the first one resumed the lease and showed the session as live again, so the lease could expire and the session be closed while the operator was still working on the other request.

- [#114](https://github.com/arg1998/BrowserHive/pull/114) [`0a3983d`](https://github.com/arg1998/BrowserHive/commit/0a3983d9d41c99a39a9cf3f0e880ad5a0b7febba) Thanks [@arg1998](https://github.com/arg1998)! - `backupsKeep` above 5 now takes effect. The server pruned the backups folder to 5 files whenever it migrated the database at startup, before applying `backupsKeep`, so older backups beyond the fifth were deleted on every upgrade whatever the setting. The pre-migration backup and every backup the server writes now keep `backupsKeep` files.

- [#117](https://github.com/arg1998/BrowserHive/pull/117) [`457e37b`](https://github.com/arg1998/BrowserHive/commit/457e37b089346e9135f4a380b2f605dfca226a4a) Thanks [@arg1998](https://github.com/arg1998)! - The admin API stops reading a request body as soon as it passes the route's size limit. A body sent without `Content-Length` (chunked) used to be read whole, up to Bun's 128 MiB request cap, before the 413 `PAYLOAD_TOO_LARGE`; on `/auth/login`, which needs no credential and allows 64 KiB, each such request could make the server hold over 100 MiB (measured: 100 MB upload, about 150 MB more memory). It now answers 413 after the first bytes over the limit.

- [#139](https://github.com/arg1998/BrowserHive/pull/139) [`cd1db31`](https://github.com/arg1998/BrowserHive/commit/cd1db314ac02767f68cc6483110ecbe5f8d4d3cb) Thanks [@arg1998](https://github.com/arg1998)! - Notification channels: the dashboard, `GET /channels` and `browserhive channels list` show a channel's last error, last failure and last success as soon as a delivery records them (they stayed empty until the next restart, so a broken channel never said why).

- [#131](https://github.com/arg1998/BrowserHive/pull/131) [`944c01c`](https://github.com/arg1998/BrowserHive/commit/944c01cc68b0d479ab2cf2d16c1e032f043f7840) Thanks [@arg1998](https://github.com/arg1998)! - Dashboard: the Vault log page no longer highlights both Vault and Vault log in the sidebar; a page lights only its own, most specific item.

- [#125](https://github.com/arg1998/BrowserHive/pull/125) [`9269530`](https://github.com/arg1998/BrowserHive/commit/92695303c61a7b5df493d725f68dcfc968ba1855) Thanks [@arg1998](https://github.com/arg1998)! - Dashboard: the Sessions header's "N live" now counts sessions waiting on an attention request, matching the Live view and the Overview's Live sessions tile; it showed "1 live" while three sessions were open.

- [#129](https://github.com/arg1998/BrowserHive/pull/129) [`7e66b9e`](https://github.com/arg1998/BrowserHive/commit/7e66b9e9d85e2aa64d172a125e115ac3f945eb57) Thanks [@arg1998](https://github.com/arg1998)! - Dashboard: at tablet widths (768–1279 px) no page scrolls sideways any more. The Saved logins table hid its delete button off the right edge at 1024 px and widened the page; its Source session column now appears from 1280 px, and every table keeps its scrolled-off cells inside its own frame. The notification channel wizard stacks its platform cards in one column when its panel is narrow, so their facts no longer wrap onto two lines.

- [#138](https://github.com/arg1998/BrowserHive/pull/138) [`6f2164d`](https://github.com/arg1998/BrowserHive/commit/6f2164d6cc96120cd7b655a574813b30dd9a69a8) Thanks [@arg1998](https://github.com/arg1998)! - `browserhive db restore <file>` no longer deletes the database when the file named is the database in use (or a link to it): the file is staged before the current one is removed.

- [#126](https://github.com/arg1998/BrowserHive/pull/126) [`9c889f2`](https://github.com/arg1998/BrowserHive/commit/9c889f2bf44cc36e68191cf774c9a3f63746c99e) Thanks [@arg1998](https://github.com/arg1998)! - Dependency updates within their current major versions: `hono` 4.13.16, `@hono/zod-openapi` 1.6.4, `kysely` 0.29.9, `tldts` 7.6.8, `nanoid` 6.0.2, `fflate` 0.8.4, `acorn` 8.19.2, `@scalar/hono-api-reference` 0.12.31 and `@opentelemetry/semantic-conventions` 1.45.0; the dashboard is built with React 19.3.1, Tailwind CSS 4.3.5 and `react-hook-form` 7.93.0. The lockfile now resolves `cross-spawn` 7.1.1 and `ws` 8.23.0, which fix published advisories (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f, GHSA-37g9-w4hg-h9qr). A fresh install of BrowserHive already gets the fixed versions; an existing install picks them up with a reinstall.

- [#116](https://github.com/arg1998/BrowserHive/pull/116) [`0ab459a`](https://github.com/arg1998/BrowserHive/commit/0ab459aa48aad60f9b6c0b8ceb7a32c2c8a43453) Thanks [@arg1998](https://github.com/arg1998)! - `browserhive doctor` checks the data directory you gave it (`--dataDir` or `BROWSERHIVE_DATA_DIR`) even when the configuration cannot be resolved. Before, a broken `--config` file (an unset `{env:…}` reference, invalid JSON) made it inspect the OS default data directory instead, reporting another installation's database, channels and disk.

- [#135](https://github.com/arg1998/BrowserHive/pull/135) [`da0527f`](https://github.com/arg1998/BrowserHive/commit/da0527fb979d48433a4a31f8ae114141bc7f3b52) Thanks [@arg1998](https://github.com/arg1998)! - `download_file` reports why the click failed when its `trigger_selector` cannot be clicked: `DOWNLOAD_FAILED` with `could not click "<selector>": click: Timeout 30000ms exceeded.` instead of `waitForEvent: Timeout … waiting for event "download"`. Both waits shared the timeout and the download wait usually ran out first (8 of 10 calls measured), which hid that the selector matched nothing. The error code is unchanged.
  
  The tool reference now lists `PAGE_CLOSED` and `BROWSER_CRASHED` for the tools that can return them: every tool that acts on a tab through the browser (navigation, interaction, inspection, waits, `new_tab`, `switch_tab`, `set_viewport`, `upload_file`), and `BROWSER_CRASHED` for `launch_session`, `get_cookies`, `set_cookies` and `set_extra_http_headers`. Documentation only: what the tools return is unchanged.

- [#123](https://github.com/arg1998/BrowserHive/pull/123) [`b895a7f`](https://github.com/arg1998/BrowserHive/commit/b895a7fe1c2f75f70a2e2bbede178270ea2b4118) Thanks [@arg1998](https://github.com/arg1998)! - `go_back` and `go_forward` with `timeout: 0` wait without a limit, as every other tool does. Before, they answered `NAVIGATION_TIMEOUT` ("did not finish within 0 ms") as soon as the page took longer than a moment to load.

- [#145](https://github.com/arg1998/BrowserHive/pull/145) [`aa4b605`](https://github.com/arg1998/BrowserHive/commit/aa4b605c66254e4baaf18e08384ef4dbed01fb72) Thanks [@arg1998](https://github.com/arg1998)! - Humanized clicks after a wheel scroll no longer miss their target on slow-rendering hosts (macOS): positions are read after the page has rendered the scroll, the press check follows a target that moved, and an element that never shows no longer waits the call's timeout twice.

- [#130](https://github.com/arg1998/BrowserHive/pull/130) [`cae53ae`](https://github.com/arg1998/BrowserHive/commit/cae53ae21923b5e743295941a15ac15c1c6cd298) Thanks [@arg1998](https://github.com/arg1998)! - Arguments the browser refuses are `INVALID_ARGUMENTS` naming the argument, not `INTERNAL_ERROR`: a selector that does not parse in `click`, `type_text`, `fill`, `press_key`, `hover`, `select_option`, `scroll`, `drag_and_drop` (`source_selector` or `target_selector`), `wait_for_selector` and `upload_file`, an unknown `press_key` key name, and a `screenshot` `clip` that is empty or outside the page. The reading tools already answered this way for selectors.

- [#141](https://github.com/arg1998/BrowserHive/pull/141) [`7099fd1`](https://github.com/arg1998/BrowserHive/commit/7099fd1c9a60c49e0f1bead648c48b12ea5f6107) Thanks [@arg1998](https://github.com/arg1998)! - Notification screenshots older than 7 days are pruned 2 minutes after start and then every 6 hours; the first prune used to wait 6 hours, so a server restarted more often (a stdio server, a laptop) never deleted them.

- [#140](https://github.com/arg1998/BrowserHive/pull/140) [`8a9e55c`](https://github.com/arg1998/BrowserHive/commit/8a9e55c249412e6d5d28df9a957c573a42dd9921) Thanks [@arg1998](https://github.com/arg1998)! - Notification deliveries: a platform `Retry-After` longer than a delivery's 24-hour lifetime now ends the delivery as `dead` (`expired`) at once instead of leaving it `retrying` for years.

- [#142](https://github.com/arg1998/BrowserHive/pull/142) [`a73ecad`](https://github.com/arg1998/BrowserHive/commit/a73ecad7d13ff5ffb094e2785bccdbb51f57e16d) Thanks [@arg1998](https://github.com/arg1998)! - `/attention/{id}/resolve` and `/attention/bulk` settle only attention requests and security intercepts, and `/vault/confirm/{id}/resolve` and `/vault/confirm/bulk` only vault confirmations; an id of another kind answers 404, so an operator token scoped to one cannot decide the other.

- [#115](https://github.com/arg1998/BrowserHive/pull/115) [`b27e55c`](https://github.com/arg1998/BrowserHive/commit/b27e55c57b855f93d2606f3d14913141f3d4d815) Thanks [@arg1998](https://github.com/arg1998)! - An OpenTelemetry signal that keeps failing to export stays on the System page's degradations when another signal recovers. Before, the first signal to export again (for example traces after a collector restart) resolved every `OTEL_EXPORT_FAILED` row, including the one of a signal still failing (logs refused by a collector without a logs pipeline), and that failure was never reported again.

- [#132](https://github.com/arg1998/BrowserHive/pull/132) [`ce29c83`](https://github.com/arg1998/BrowserHive/commit/ce29c83b656d5982d7a9907fb78918d239833742) Thanks [@arg1998](https://github.com/arg1998)! - The bundled browser is now Chromium 160 (Chrome for Testing 160.0.8195.19, from Patchright 1.66.0; it was Chromium 153 from Patchright 1.63.0). Run `browserhive init` after upgrading to download it; the previous build is no longer used.
  
  - Patchright 1.66 no longer passes `--disable-background-timer-throttling`, `--disable-backgrounding-occluded-windows` and `--disable-renderer-backgrounding` to the browser. BrowserHive now passes them itself on every launch, so background tabs, minimized windows and template browsers keep running at full speed as before (without them every template browser failed to start).
  - Patchright 1.66 keeps Chromium's `MediaRouter` and `ThirdPartyStoragePartitioning` features on, as in a regular Chrome; stealth sessions, which repeat Patchright's `--disable-features` list, now do the same.
  - Patchright 1.66 lets a new popup or out-of-process frame start before the context's init scripts are registered, so a `window.open('')` popup that its opener used in the same task would have missed the "Deny clipboard writes" protection and the stealth identity scripts. BrowserHive registers them before such a target starts (D-88), so popups stay covered as before; in addition the clipboard protection also reaches a sandboxed frame that loads after it was turned on in a running template browser, without a restart. After it is turned off, frames from other sites in an open tab stop refusing once the tab reloads.
  - Real CORS preflights in routed sessions (D-66) are verified on Patchright 1.66.
  - Driver changes visible to agents: `snapshot` marks required form controls with `[required]` and leaves out text the browser does not render; `set_cookies` with a `url` scopes a cookie to the URL's directory without its trailing slash (`/api` for `https://example.com/api/login`), and `get_cookies` with `urls` follows RFC 6265 path and host matching; clicks and fills wait for an element to stop being `inert`.

- [#119](https://github.com/arg1998/BrowserHive/pull/119) [`a1c249d`](https://github.com/arg1998/BrowserHive/commit/a1c249d20e04c61c253340e6605999a1b7f5ae45) Thanks [@arg1998](https://github.com/arg1998)! - Site pack registry: a signed `keys.json` or `index.json` whose `expires`, `issued_at` or online-key
  `not_after` is not a real date (for example month 13) is now refused as malformed. Before, such a
  date could not be compared, so the file was treated as never expiring.

- [#118](https://github.com/arg1998/BrowserHive/pull/118) [`9ea53de`](https://github.com/arg1998/BrowserHive/commit/9ea53de79a863df0b31e75fb38462d0aed1ba868) Thanks [@arg1998](https://github.com/arg1998)! - Retention now runs its first pass two minutes after the server starts, then every 6 hours. The first pass used to wait a full 6 hours, so a server restarted more often than that (a stdio server lives only as long as its MCP client; a laptop that stops it every evening) never pruned anything: `retentionDays` and `retentionBytes` had no effect and the database kept growing.

- [#112](https://github.com/arg1998/BrowserHive/pull/112) [`18d51e0`](https://github.com/arg1998/BrowserHive/commit/18d51e0ba4460c449ca680cfa22284bc8491eb22) Thanks [@arg1998](https://github.com/arg1998)! - Retention no longer fails when more than about 16 000 screenshots or empty sessions expire in one pass (a first pass after a long stop, or a lowered `retentionDays`). The step used to fail on every pass while the tool-call cleanup removed the screenshot rows, so their image files were never deleted. Screenshots and sessions are now moved to the deletion queue in batches of 1 000.

- [#110](https://github.com/arg1998/BrowserHive/pull/110) [`baaf2f8`](https://github.com/arg1998/BrowserHive/commit/baaf2f8a1d17f0767f300fa5ddf839e53022d3f9) Thanks [@arg1998](https://github.com/arg1998)! - Session templates: a launch that was still starting no longer counted twice toward the template's
  `max_concurrent`, so a second agent launching while the first was opening the browser is no longer
  refused with `TEMPLATE_BUSY` below the cap.

- [#110](https://github.com/arg1998/BrowserHive/pull/110) [`baaf2f8`](https://github.com/arg1998/BrowserHive/commit/baaf2f8a1d17f0767f300fa5ddf839e53022d3f9) Thanks [@arg1998](https://github.com/arg1998)! - Session templates: **Restart browser** (and `host/start`, `host/restart`) on a template whose
  browser crashed now starts it at once. Before, it answered `TEMPLATE_UNAVAILABLE` until the
  restart backoff (up to almost 7 minutes) ran out, although the dashboard offers the action.

- [#111](https://github.com/arg1998/BrowserHive/pull/111) [`673638e`](https://github.com/arg1998/BrowserHive/commit/673638e88193b782e429ff4f0bf6ecb6120a0f15) Thanks [@arg1998](https://github.com/arg1998)! - Tools report the right error when a page navigates or closes under a call.
  
  - `evaluate` whose page navigates while it runs answers `SCRIPT_ERROR` ("Execution context was destroyed, most likely because of a navigation"), not `BROWSER_CRASHED`, which told agents to abandon a healthy session.
  - A tool call whose tab closes under it (a popup closing itself, a tab closed by another call) answers `PAGE_CLOSED` with that tab's id, not `BROWSER_CRASHED`, also when the call named no `tab_id`.
  - `navigate` and `new_tab` keep a navigation failure's own code: a navigation the page interrupts with one of its own is `NAVIGATION_FAILED` (`interrupted by another navigation`), and only a failed download save is `DOWNLOAD_FAILED`. Before, every navigation failure BrowserHive did not recognize came back as `DOWNLOAD_FAILED`.
  - `wait_for_url` with a `pattern` or `flags` that is not a valid regular expression answers `INVALID_ARGUMENTS` on that field instead of `INTERNAL_ERROR`.

- [#143](https://github.com/arg1998/BrowserHive/pull/143) [`157d44c`](https://github.com/arg1998/BrowserHive/commit/157d44cee1facac2a9a5ebc709d39d322f90265e) Thanks [@arg1998](https://github.com/arg1998)! - vault_fill types a credential only into fields on the entry's allowed origins. Right before each value it checks again that the page and the field's document are on an allowed origin, and it types into the exact element that check accepted instead of looking the selector up again. A page that moved to another origin after the origin check, or a selector that reaches into a frame on another origin, now answers `origin_mismatch` and receives nothing; a navigation that starts between that check and the typing answers `auth_failed` / `fill_failed` and the value is not typed into the new page. The audit row of an origin refusal names the origin where the page or field was (`field_origin`).

- [#113](https://github.com/arg1998/BrowserHive/pull/113) [`fee38ea`](https://github.com/arg1998/BrowserHive/commit/fee38eacaae8795ba5524b641276ad63538b528b) Thanks [@arg1998](https://github.com/arg1998)! - Revoking an API token now closes the dashboard WebSocket connections it opened (close code 4401), and a connection whose token expires is closed at its next message. Before, a socket opened with a token kept receiving live events and could still send commands (screencast, input, `logs.tail`) after the token was revoked or expired, although every REST and `/mcp` request with it was refused.

## 0.3.0

### Minor Changes

- [#62](https://github.com/arg1998/BrowserHive/pull/62) [`8e9facf`](https://github.com/arg1998/BrowserHive/commit/8e9facf231c0a9fb3c72d7324ae3735e4e81e099) Thanks [@arg1998](https://github.com/arg1998)! - Install the dashboard as an app, with a help page when BrowserHive isn't running.

  - **Install app** in the dashboard's account menu and command palette installs the dashboard as its own app window, with an icon in your launcher, dock or taskbar and shortcuts to Sessions, Attentions and Logs. Chrome, Edge and other Chromium browsers show their own install dialog; elsewhere the dashboard shows the steps for your browser, or says plainly when the browser can't install apps (Firefox on Linux and macOS) and what to use instead. Browsers install only from a secure address: `127.0.0.1`, `localhost` or `https`.
  - **When BrowserHive isn't running**, the installed app (and any browser that opened the dashboard before) shows a help page instead of the browser's "can't connect" error. It tells apart a stopped daemon, one that doesn't answer, one that is starting, a proxy whose upstream is down, an address BrowserHive refuses, an offline device and another program on the port; shows copyable commands for your OS (`browserhive --admin`, `browserhive doctor`, `browserhive config show`, what holds the port); and opens the dashboard by itself once BrowserHive is ready. **Forget this address** removes the help page for that address.
  - **If BrowserHive stops while the dashboard is open**, a banner under the top bar says so after about 15–20 seconds, with **What to do** opening the same help. It clears without a reload when BrowserHive is back.
  - Every daemon response now carries an `X-BrowserHive-Version` header. Without `--admin`, a browser navigation to any dashboard path shows the status page (HTTP 404 off `/`) instead of a JSON error, so an installed app explains itself.
  - The page's small service worker stores only the help page's own public files (no API data, no operator data) and never touches `/api`, `/mcp`, `/health` or `/trace-viewer`. It removes itself when another program answers on the address.

- [#68](https://github.com/arg1998/BrowserHive/pull/68) [`a3b3090`](https://github.com/arg1998/BrowserHive/commit/a3b3090f37e2eaab9e6181fa90aa4bea3041fbaa) Thanks [@arg1998](https://github.com/arg1998)! - Reading pages fits in an agent's context now ([#60](https://github.com/arg1998/BrowserHive/issues/60)).

  - **New `get_text` tool.** Returns the readable text of a page, or of the first element matching `selector`, as plain text with line breaks. Without a selector it reads `<main>`, else the page's only `<article>`, else `<body>` without its navigation, header, footer and sidebars. Code in `<pre>` keeps its line breaks, collapsed `<details>` and inactive tab panels are included, and script, style and hidden elements are left out. It is BrowserHive's own reader rather than page script, so it works in sessions launched with `disable_evaluate: true` and on servers started with `--allowEvaluate false`, and it runs in an isolated world that page scripts cannot see or tamper with. It returns at most 20,000 characters per call.
  - **`get_content`, `get_text` and `snapshot` share one paging convention.** They accept `max_chars` (up to 200,000) and `offset`, and return `total_chars`, `truncated` and `next_offset`. When `truncated` is true, call again with `offset` set to `next_offset` until it is `null`. All three also accept `selector` to read one element (`ELEMENT_NOT_FOUND` when nothing matches).
  - **Behaviour change: `get_content` now returns at most 60,000 characters by default.** A larger document comes back in pages instead of one result that could overflow the MCP client. Agents that need the rest page with `offset`, raise `max_chars`, or narrow the read with `selector`. Pages under 60,000 characters come back whole as before, with three extra keys. `snapshot` pages the same way at 60,000.
  - **`get_cookies` accepts `include_values: false`.** Every cookie then comes back with an empty `value`, so an agent can check which cookies are set (for example whether it is signed in) without receiving their values.

- [#70](https://github.com/arg1998/BrowserHive/pull/70) [`9fb99ed`](https://github.com/arg1998/BrowserHive/commit/9fb99ed42d62f5a869ceb420137713d5741d6cd5) Thanks [@arg1998](https://github.com/arg1998)! - Saved logins can now be deleted.

  - **For agents:** a new MCP tool, `delete_saved_auth {name}`, deletes one of the caller's own saved logins of either kind, together with its identity seed. A name the caller has not saved answers `AUTH_STATE_NOT_FOUND`, whether it does not exist or belongs to another principal. The catalog gains this one tool; existing tools are unchanged.
  - **Dashboard:** a new **Saved logins** page, in the sidebar next to Vault, lists every principal's saved logins with these columns:
    - kind (Cookies & storage, or Full profile);
    - owner;
    - size;
    - when it was saved;
    - the session it came from, linked while that session still exists.

    Deleting one asks first, naming the login and its owner. The page updates live.

  - **REST:** `GET /api/v1/auth-states` (`sessions:read`) lists them. `DELETE /api/v1/auth-states/{owner}/{name}` (`sessions:write`) deletes one, writes an operator audit row, and answers 404 when it does not exist. The WebSocket gains an `auth-states` topic.
  - **CLI:** `browserhive saved-logins list` and `browserhive saved-logins rm <name> [--owner <subject>]` work against a running server, like `channels`.

  Sessions already restored from a deleted login keep running. BrowserHive still never expires saved logins by itself. Fixes [#57](https://github.com/arg1998/BrowserHive/issues/57).

- [#105](https://github.com/arg1998/BrowserHive/pull/105) [`214d2a9`](https://github.com/arg1998/BrowserHive/commit/214d2a98327185ca42c1c938fd7a3716930c485e) Thanks [@arg1998](https://github.com/arg1998)! - BrowserHive 0.3.0 adds session templates and site packs: you sign in to a site once, and agents start their sessions already signed in, without ever seeing your password or cookies.

  **Before you upgrade, read the [upgrading guide](https://browserhive.ai/docs/guide/upgrading/).** The database upgrade is one-way, and a few defaults changed (listed under "Breaking and one-way changes" below).

  ### Session templates

  A template is a browser you sign in to once, kept running for your agents. See [Session templates](https://browserhive.ai/docs/guide/templates/).

  - **One shared, signed-in browser.** You create a template, pick its sites and sign in to them in a real browser window (in the dashboard's wizard or with `browserhive templates create`). BrowserHive keeps that browser, and each agent session gets its own windows in it. The browser keeps a single, stable identity (fingerprint, locale, time zone, proxy).
  - **Agents launch sessions from templates.** The new `list_templates` tool shows the templates an agent may use and whether each site is signed in. `launch_session` with `template` starts a session in it. Who may use a template is your choice: every agent, chosen principals or harnesses. The template's Access tab lists the agents it turned away.
  - **Sealed by default.** In a template session, agents see cookies without their values, cannot set cookies, export the sign-in or run `evaluate`, and BrowserHive replaces secret-looking values in what pages return to them with `[sealed]`. Traces, full-profile saves and the vault are off in template sessions. You can unseal single capabilities per template, for chosen principals.
  - **Health and re-login.** BrowserHive checks every site on a schedule, before launches if you want, and when you ask (**Check now**). When a site signs out, you get a notification. You can sign in again in a window, from your phone through an attention request, or let BrowserHive fill a [vault](https://browserhive.ai/docs/guide/vault/) login for you (auto-relogin, for one-page sign-in forms). Over the REST API, `POST /api/v1/templates/{id}/relogin` with `queue: true` queues a re-login window as the notification's button does.
  - **Versions and backups.** The signed-in state is kept as an encrypted rolling checkpoint and numbered versions. You can restore one, seed a template from a saved storage state, and rotate the template key.
  - **Template browsers start with no window.** A template's browser starts without opening a window or taking your focus. Windows appear only for an agent's session or when you sign in. Closing the browser's last window stops it cleanly.
  - **Built for servers too.** A template can run headed on a desktop, on Xvfb (with VNC to sign in), or headless.

  ### Site packs

  A site pack tells BrowserHive how a particular site works. Packs are data only: no code from a pack ever runs. See [Site packs](https://browserhive.ai/docs/guide/site-packs/).

  - **Bundled packs** for Google, LinkedIn, Reddit, Facebook, Instagram, X, GitHub, Indeed, Glassdoor and Microsoft accounts. Each pack says how to check that the site is signed in, where its sign-in page is, and which pages a human must handle.
  - **Guards.** Agents are blocked from signing the account out, from account, security and credential pages, and from OAuth consent screens. A write can be held for your confirmation instead.
  - **Challenges.** When a site shows a CAPTCHA or a security check in an agent's session, BrowserHive pauses the session's tools on that site and opens a Site check on the Attentions page, where you take over the window. Re-login never starts on a security check.
  - **Strategies.** A pack can choose from behaviours built into BrowserHive, such as pacing writes, ramping up a new template, active hours, human dwell time, humanized input, keeping the sign-in fresh or a minimum stealth level. A pack only chooses among them and sets their parameters within fixed bounds.
  - **Every version needs your approval.** Adding a site to a template approves the version shown. Every later version waits as a pending update, with a field-by-field difference classified as tightening, loosening or neutral, until you apply it (and you can revert it).
  - **Local packs.** Write your own pack file in `sitePacksDir`. It applies only after you approve that exact content.
  - **The Site packs page** in the dashboard and `browserhive sitepacks` list every pack, where it came from, its pending updates and its guard decisions.

  ### The signed site-pack registry

  New pack versions are published at `https://browserhive.ai/registry/v1/`, signed with keys whose public half is built into this release.

  - **Update check on by default.** Once a day, BrowserHive downloads four small public files (no cookie, no version, no identifier) to learn about new pack versions. Set `sitePacksUpdateCheck` to `false` to stop every request. See [What the update check sends](https://browserhive.ai/docs/guide/security/#what-the-update-check-sends).
  - **Updates are off by default.** Nothing new is downloaded or applied by itself. **Download & review** fetches one version and shows what it changes; **Apply** puts it in force. With `sitePacksAutoUpdate` turned on, BrowserHive applies only tightening and neutral versions of packs you follow, and never one that loosens a pack.
  - **Offline hosts.** `browserhive sitepacks export` and `import` move signed registry versions to a machine without internet access.

  ### Changes in every session
  - **Patchright is the only browser driver.** Every session, at every stealth level, runs on Patchright, and the `stealthDriver` setting is gone (see below).
  - **Headed windows start minimized.** A headed session's windows open minimized and stay out of your way. Use `--headedWindows normal` (or `headedWindows: "normal"`) for ordinary background windows. See [Minimized windows](https://browserhive.ai/docs/guide/stealth/#minimized-windows).
  - **Stealth sessions keep sandboxed frames in their page's process,** so the stealth identity also reaches sandboxed iframes.
  - **CORS preflights are honoured with request interception.** With a blocklist (and in every template browser), the browser now sends each CORS preflight to the site and honours its answer, as a normal browser does.
  - **`go_back` and `go_forward` no longer hang on a page restored from the back/forward cache.** They return once the history step commits and then wait for `wait_until` as before, so a restored page with a cross-site frame answers in milliseconds instead of running to the timeout.
  - **Launch arguments are checked in every spelling Chromium accepts** (`-no-sandbox`, `/User-Data-Dir=…`, any letter case), and `ignoreDefaultArgs` may only drop `--enable-automation`.
  - **New operator token scopes** `templates:read`, `templates:write`, `templates:login`, `sitepacks:read` and `sitepacks:write`. Operator tokens issued with every scope of 0.2.x keep full access.

  ### Breaking and one-way changes
  - **The database upgrade is one-way.** 0.3.0 moves the database to schema v13. One step, v10, cannot be read by older releases: 0.2.3 and earlier refuse to start on the upgraded database (`DB_NEWER_THAN_BINARY`). BrowserHive writes a backup before migrating and keeps it. To go back to 0.2.3, follow [the downgrade steps](https://browserhive.ai/docs/guide/upgrading/#site-packs-schema-v10-cannot-be-downgraded): stop BrowserHive, copy the `browserhive-v8-<timestamp>.db` backup out of the data directory, move `browserhive.db*` aside, install 0.2.3, run `browserhive db restore <the copy> --yes`, then start it. Everything recorded since the upgrade is lost.
  - **`get_content` returns at most 60,000 characters per call by default,** in every session, and longer HTML comes in pages: call again with `offset` set to `next_offset` (see the page-reading notes: `max_chars` up to 200,000, `selector`, and the new `get_text`). In a template session the `[sealed]` redaction runs on the whole page before it is cut, so a sealed value never arrives split across two pages, and `get_cookies` keeps cookie values empty even with `include_values: true`.
  - **The `stealthDriver` setting is removed.** `stealthDriver: playwright` (or `BROWSERHIVE_STEALTH_DRIVER=playwright`) now stops startup with exit code 64 and a message to remove it; `auto` and `patchright` start with a warning. Run `browserhive init` again if you never installed Patchright's Chromium.
  - **`--stealth off` runs on Patchright too,** so `navigator.webdriver` is `false` there. Page console messages and uncaught page errors are no longer reported (a trace's console tab stays empty), and Chromium's popup blocker is on in every session (a popup opens only from a user gesture; agent clicks count).
  - **`/api/v1/system`:** `runtime.playwright` is a deprecated alias of `runtime.patchright`, and `stealth.driver` is always `patchright`. `browserhive version` and `doctor` list Patchright only.
  - **Headed windows are minimized by default** (see above): `--headedWindows normal` restores the old windows.
  - **BrowserHive answers only the loopback names `localhost`, `127.0.0.1` and `::1`.** Requests to `*.localhost`, other `127.x` addresses or IPv4-mapped forms are refused. Use one of the three names.

  The full list of changes, with what each page of the dashboard and each command does, is in the [documentation](https://browserhive.ai/docs/).

### Patch Changes

- [#95](https://github.com/arg1998/BrowserHive/pull/95) [`01b08ad`](https://github.com/arg1998/BrowserHive/commit/01b08ad934efecf8d895b87ff5a550604ae1411e) Thanks [@arg1998](https://github.com/arg1998)! - Launch arguments are now checked in every spelling Chromium accepts. `launch_options.args` entries on the deny-list are refused with `UNSAFE_LAUNCH_ARG` whether they start with `--`, `-` or `/` and in any letter case (`-no-sandbox`, `/User-Data-Dir=…`), and a bare `--` is refused too. Raw proxy arguments are recognised in the same spellings.

  `launch_options.ignoreDefaultArgs` may now only drop `--enable-automation`. `true` and any other entry are refused with `UNSAFE_LAUNCH_ARG`, because Playwright's default arguments carry the managed profile directory, the debugging pipe, the proxy settings and the sandbox switch.

- [#105](https://github.com/arg1998/BrowserHive/pull/105) [`214d2a9`](https://github.com/arg1998/BrowserHive/commit/214d2a98327185ca42c1c938fd7a3716930c485e) Thanks [@arg1998](https://github.com/arg1998)! - Live view: typing during a takeover works on every OS.

  - Clicking the page in the live view now also turns on **Capture keyboard**, so you can click a field and type right away. **Shift+Esc** or the switch gives the keyboard back to the dashboard.
  - Enter now submits forms and breaks lines, and on macOS Backspace, Delete, arrow-key selection and shortcuts like ⌘A, ⌘Z, ⌘C and ⌘V now edit text in the page. Before, they did nothing.

- [#86](https://github.com/arg1998/BrowserHive/pull/86) [`a5e8d0d`](https://github.com/arg1998/BrowserHive/commit/a5e8d0d0157d5feeb63c1ec576e88782d41c7dd1) Thanks [@arg1998](https://github.com/arg1998)! - Dashboard: Websites moves into Overview, and Attention is now Attentions.

  - The sidebar no longer lists Websites. A new **Websites** card at the bottom of the Overview sums up browsing in the selected window: navigations, distinct domains, the top domain and its share, visits to destinations that are not public web pages, and the most visited domains. **View all websites** opens the full Websites page, which works as before at the same address. While you are on it, the breadcrumb reads Overview › Websites and the sidebar keeps Overview highlighted. **Go to Websites** in the command palette still opens it.
  - The sidebar item, page title, command palette and Help menu now say **Attentions**. The address stays `/attention`.

## 0.2.3

### Patch Changes

- [#64](https://github.com/arg1998/BrowserHive/pull/64) [`a07890e`](https://github.com/arg1998/BrowserHive/commit/a07890e228c6192bf2b434244f4c18e4b21b758f) Thanks [@arg1998](https://github.com/arg1998)! - Saved logins are now kept per principal. Before, all token principals shared one set of names, so an agent that saved a login under a name another agent already used replaced that agent's snapshot and its identity seed, and could then restore it. Now:

  - Every token principal has its own directory, `auth-states/p/<id>/`. The no-auth `local` principal keeps the flat `auth-states/` layout, so single-user installs see no change.
  - `list_saved_auths` and restores (`context_options.storageState`, `restore_profile`) see only the caller's own snapshots, and a restore must name the kind that was saved. Anything else answers `AUTH_STATE_NOT_FOUND` with the same text as a missing name.
  - Saving under a name you already use replaces your earlier snapshot of that name whichever kind it was, including the identity seed saved beside a full profile.
  - On first start, snapshots in the flat layout that belong to a token principal move into that principal's directory with their identity seed. An interrupted move finishes on the next start.

  A name that was already taken over before the upgrade cannot be detected afterwards. If you use more than one token, ask each agent to check its `list_saved_auths` and save again any login that is missing or wrong. After a downgrade, an older release does not see the per-principal directories. See the upgrading guide.

- [#69](https://github.com/arg1998/BrowserHive/pull/69) [`31ede03`](https://github.com/arg1998/BrowserHive/commit/31ede036e5150658195c6879f2b193f1bddb8b84) Thanks [@arg1998](https://github.com/arg1998)! - Page-side errors, downloads and reads during a navigation no longer come back as `INTERNAL_ERROR` ([#55](https://github.com/arg1998/BrowserHive/issues/55), [#56](https://github.com/arg1998/BrowserHive/issues/56)).

  - **`evaluate`** answers `SCRIPT_ERROR` with the page's message again (for example `TypeError: Cannot read properties of null (reading 'x')` or `TypeError: Failed to fetch`). Playwright 1.63 changed the wording of driver errors (`evaluate: …` instead of `page.evaluate: …`), and the error mapping only knew the old form. Download, upload and navigation-timeout errors were checked the same way.
  - **`evaluate` auto-wrap** now parses the expression instead of counting brackets. An expression that is exactly one function (`() => …`, `x => …`, `async () => …`, `function () {}`) is still called for you; anything else runs as written. An IIFE that is already invoked is never wrapped again, even when it contains `(` or `)` inside a string, template, regex or comment, so `(() => { const s = 'start('; return s.length; })()` returns `6`. Invalid code is passed through, so you get the page's own `SyntaxError`.
  - **`get_content`** while the tab is still navigating (for example right after a `navigate` that timed out) waits up to 5 s for the new page and reads again. If the page is still navigating, it answers `WAIT_TIMEOUT` ("waiting for the page to finish navigating"), which is safe to retry.
  - **`navigate` and `new_tab` to a URL that is a download** (`Content-Disposition: attachment`) now save the file into the session's downloads folder, like `download_file`, and succeed. The result keeps the tab's URL, has `status: null`, and adds a `download` field with `saved_to`, `suggested_name` and `size`. The download counts against the call's `timeout`; a download that fails or does not finish in time answers `DOWNLOAD_FAILED`.

- [#71](https://github.com/arg1998/BrowserHive/pull/71) [`cf50ac1`](https://github.com/arg1998/BrowserHive/commit/cf50ac1f29f1542fc167e5c8e7563b98d5422207) Thanks [@arg1998](https://github.com/arg1998)! - Operator API tokens issued with `scopes` are now limited to those scopes. Before, any token owned by an operator could call every route whatever scopes it was issued with, so a read-only monitoring token could also terminate sessions, change vault policy or issue new tokens.

  - A token issued with `POST /auth/tokens {owner_kind: "operator", scopes: [...]}` gets 403 `FORBIDDEN` on routes, WebSocket commands and topics outside its scopes, and on `/mcp` unless it holds `mcp:tools`. `GET /auth/me` shows the scopes it holds.
  - Managing tokens, grants, dashboard sessions and the password needs the whole operator: the dashboard, or an operator token that holds every scope. A narrowed token cannot issue a wider one.
  - Nothing changes for the dashboard, agent tokens, or operator tokens issued without `scopes`: those hold every operator scope, now including scopes added by later releases. The database moves to schema v8 (compatible, data only): it marks operator tokens issued before this release with the full scope list of their release as "every scope", so a token from 0.1.x also keeps the channel scopes added in 0.2.0.

- [#66](https://github.com/arg1998/BrowserHive/pull/66) [`50e12e7`](https://github.com/arg1998/BrowserHive/commit/50e12e7e4b8a3a28af43bbbfbfd476e6dcdf9774) Thanks [@arg1998](https://github.com/arg1998)! - `save_full_profile` no longer freezes the server while it zips a large profile, and restoring with `restore_profile` no longer loads the whole archive into memory ([#58](https://github.com/arg1998/BrowserHive/issues/58)). Both now stream the profile in small slices, so other sessions, MCP clients and the dashboard keep responding. On a 160 MB profile, the longest pause dropped from about 6 seconds to under 20 ms, and memory growth dropped from about 600 MB to under 30 MB.

  Behaviour changes:

  - Full-profile snapshots now leave out the browser's regenerable caches (`Cache`, `Code Cache`, `GPUCache`, shader and Dawn caches, `component_crx_cache`, and the service worker's `CacheStorage` and `ScriptCache`). Logins are not affected: cookies, local storage, IndexedDB, session storage, saved passwords and preferences are kept. Snapshots are much smaller as a result, and a restored session starts with a cold cache.
  - A snapshot is written to a temporary file and renamed into place when it is complete. A save that fails no longer leaves a partial archive and no longer replaces the previous snapshot of that name.
  - Restored profile files are created owner-only (0600), and each file is checked against its CRC, so a damaged archive fails the launch instead of restoring corrupt data.

  Snapshots saved by earlier versions restore unchanged.

- [#67](https://github.com/arg1998/BrowserHive/pull/67) [`4bd229b`](https://github.com/arg1998/BrowserHive/commit/4bd229b468bc1845ba63d4269d824f39c21ea650) Thanks [@arg1998](https://github.com/arg1998)! - Agent tokens can no longer be created under the names BrowserHive uses for its own principals: `local`, `browserhive`, `system`, and any name starting with `template:`. Letter case and extra spaces or punctuation do not matter (`Local`, `local `, `-system-` are refused); names that only contain one of them, such as `local-runner`, still work. Previously an agent token named "Local" acted as the `local` principal and owned every session created under `--auth off` and every saved login without an owner. `POST /auth/tokens`, `browserhive admin tokens create` and the dashboard now answer HTTP 400 `VALIDATION_FAILED` with `subject is reserved`, and the dashboard shows it under the name field.

  Tokens that an earlier version created under a reserved name keep working: BrowserHive never revokes them for you. `browserhive doctor` has a new `reserved subjects` check, and the server logs `reserved subjects in use` once at startup. Both name each such token by credential id and prefix, and each `BROWSERHIVE_AUTH_TOKENS` entry with a reserved name. Revoke those tokens with `browserhive admin tokens revoke <credential id>` or on the dashboard, and create new ones under other names.

- [#65](https://github.com/arg1998/BrowserHive/pull/65) [`a08b404`](https://github.com/arg1998/BrowserHive/commit/a08b4043f25d302387d1b55c8851387f373353cd) Thanks [@arg1998](https://github.com/arg1998)! - `navigate` and `new_tab` now open only web URLs: `http://`, `https://`, `about:blank` and `data:`. Any other scheme is refused with the new error `URL_SCHEME_NOT_ALLOWED` (400, retry with different arguments) before the browser is touched. That covers `file:`, `view-source:`, `chrome:`, `chrome-untrusted:`, `chrome-extension:`, `devtools:`, `javascript:`, `blob:`, `filesystem:`, `mailto:`, `about:` pages other than `about:blank`, and app schemes. Before this change these URLs reached the browser: `file:` read local files, `chrome:` pages exposed browser settings and history, and a `javascript:` URL ran script in the page even in a session launched with `disable_evaluate: true`, while the tool reported a navigation failure.

  Behaviour changes:

  - Input without a scheme is refused instead of passed to the browser. Write `example.com` as `https://example.com/` and `localhost:3000` as `http://localhost:3000/`.
  - The browser is given the normalized URL (`HTTPS://Example.COM` opens `https://example.com/`), so case, whitespace, tabs and newlines cannot hide a scheme.
  - A `new_tab` call with a refused URL opens no tab.
  - As a backstop, a tab whose page ends up on a non-web URL without a tool asking for it is closed, and the server logs `non-web scheme page closed` with the session id and scheme. Pages a site opens as `blob:` or `data:` documents, `about:srcdoc` frames, Chromium's error page and downloads are unaffected.

  The `navigate` and `new_tab` tool descriptions say which URLs can be opened, and the security guide has a new section on it. The blocklist still covers network schemes only.

- [#63](https://github.com/arg1998/BrowserHive/pull/63) [`dcc5ed1`](https://github.com/arg1998/BrowserHive/commit/dcc5ed146d618f28ed6e7ecb7c5707533763aa1e) Thanks [@arg1998](https://github.com/arg1998)! - `vault_fill` now types the password only into a password input. Before the credential is fetched, and again immediately before each value is typed, `password_selector` must match exactly one visible, enabled, writable `<input type="password">`, and `username_selector` exactly one text input (not a password, hidden, file, checkbox, radio or button input). Otherwise the fill returns `blocked` with the new reason `password_target_invalid`, nothing is fetched from the vault, and the Vault log records which field was wrong and why. Previously an agent could point `password_selector` at a search box or another visible field and read the password back with `snapshot` or `screenshot`.

  Behaviour change: a fill whose selectors match a `textarea`, a `contenteditable` element or several elements is now refused instead of attempted. As before, `vault_fill` waits up to 30 seconds for the password field to appear, so login forms rendered after the page loads still fill. A password field that never appears still returns `auth_failed` / `fill_failed`, but now nothing is fetched from the vault first. A site's own "show password" control can still reveal a filled password; `require_no_evaluate`, `redact_username` and `dashboard_confirm` remain the per-entry hardening.

## 0.2.2

### Patch Changes

- [#45](https://github.com/arg1998/BrowserHive/pull/45) [`00f7d57`](https://github.com/arg1998/BrowserHive/commit/00f7d579ab3d44a0bb03b30bf29f014ff4e7246f) Thanks [@arg1998](https://github.com/arg1998)! - Installing BrowserHive now also gives you `bh`, a shorthand for the `browserhive` command: `bh init`, `bh doctor` and `bh --admin` work exactly like the full name. It is a second `bin` entry for the same file, so a global npm, pnpm or Bun install creates both commands (on Windows, the `.cmd` and `.ps1` shims for npm and the `.exe` launcher for Bun).

  - `browserhive` stays the documented name: help text, error messages and the docs keep using it, and scripts, CI jobs and MCP client configurations should too, since `bh` may be something else on another machine.
  - `browserhive doctor` has a new `bh` row. It warns (exit code 2) when the first `bh` on `PATH` is not BrowserHive's, for example a script of your own, and names its path. It is never a failure, and it is fine when there is no `bh` at all. Shell aliases and functions are not visible to `doctor`; `type -a bh` or `Get-Command bh -All` lists them.

- [#40](https://github.com/arg1998/BrowserHive/pull/40) [`54ce912`](https://github.com/arg1998/BrowserHive/commit/54ce912bfb5125697d420a00349ccdc65eefd2ae) Thanks [@arg1998](https://github.com/arg1998)! - Security updates for dependencies with high-severity advisories, and size limits on `/mcp`.

  - **MCP SDK 1.30.0 → 1.32.2.** Request bodies the MCP transport reads are capped at 4 MiB (HTTP 413) and JSON-RPC batches at 100 messages (HTTP 400), GHSA-f897-62hf-6gxq. The `initialize` body, which BrowserHive reads itself, now has the same 4 MiB cap; before, it had none.
  - **Tool-input element cap.** A tool call whose arguments hold more than 100,000 array elements and object members fails with `INVALID_ARGUMENTS` before it is validated, so one request cannot exhaust memory during validation (GHSA-46jr-4wx8-v453). Real inputs are far below the cap.
  - **zod 4.6.5 → 4.6.7** (GHSA-mrhx-c7xc-m3w5) and **hono 4.13.8 → 4.13.11**. The MCP SDK's own `express`/`body-parser` (GHSA-27r3-jxmh-p828) are updated with it.

- [#51](https://github.com/arg1998/BrowserHive/pull/51) [`e8e08cc`](https://github.com/arg1998/BrowserHive/commit/e8e08cc35fff86e13af8ebbc1432894f784f4fb5) Thanks [@arg1998](https://github.com/arg1998)! - The dashboard's connection pill no longer turns **Degraded** when a page is left idle. It used to count "no request in the last 30 seconds" as a REST failure, so quiet pages such as System or Settings flipped to Degraded after about half a minute and back to Live on the next click. It also compared a browser timestamp with a server-anchored one, so clock skew between host and browser shifted that window.

  - REST is now marked failing only when a request actually fails: a network error, a timeout, or a 5xx where the daemon could not answer (for example a proxy's 502). 4xx answers and failed operations the daemon reports (a navigation that failed, a channel test the platform refused) do not count.
  - The next successful request clears it. While failing, the dashboard checks `GET /health` every 15 seconds, so a single blip on a quiet page clears itself.
  - The popover shows when the daemon last answered ("2m ago") and, when REST is failing, why ("Failing (network error)").

- [#39](https://github.com/arg1998/BrowserHive/pull/39) [`15edc49`](https://github.com/arg1998/BrowserHive/commit/15edc4907b9d2dc38ec6f4dde2272568863b8934) Thanks [@arg1998](https://github.com/arg1998)! - On macOS, read-only commands now work on a database that was just restored or copied.

  - **`admin tokens list`, `db status`, `db backup`, `purge` and `doctor` no longer fail with `DB_OPEN_FAILED`** ("unable to open database file") on macOS when the database has no `-wal`/`-shm` files beside it, as after `browserhive db restore` or after copying the database. macOS's own SQLite cannot create those files from a read-only connection; BrowserHive now opens such a file without the read-only flag while still refusing every write, and never migrates it.

- [#43](https://github.com/arg1998/BrowserHive/pull/43) [`ab26ed3`](https://github.com/arg1998/BrowserHive/commit/ab26ed3bd85d259613518d6be127e2510b427fde) Thanks [@arg1998](https://github.com/arg1998)! - Tool-call history stores at most 64 KiB of each call's arguments (D-47). Before, every call's arguments were stored whole, so an agent looping on oversized calls (up to 4 MiB each, including calls rejected with `INVALID_ARGUMENTS`) could grow the database by gigabytes and slow the session timeline.

  - Larger arguments are stored as `{"_truncated": true, "bytes": <full size>, "preview": "<start of the arguments>"}`, which `GET …/tool-calls?expand=detail` and `GET …/tool-calls/{event_id}` return in `args_json`. The dashboard shows them with a note giving the full size, and the start as text.
  - Redaction still runs first: the cut only ever sees redacted arguments.
  - Tool results keep their 16 KiB cap. Rows recorded before this release are left as they are until retention removes them.

- [#46](https://github.com/arg1998/BrowserHive/pull/46) [`55aa579`](https://github.com/arg1998/BrowserHive/commit/55aa57974b0265f2363a4824d2dcb0bf89a25def) Thanks [@arg1998](https://github.com/arg1998)! - Vault bindings and folder policies can now be limited to specific agent harnesses. In the dashboard's binding and folder editors, a new **Harnesses** field lets you pick known harnesses (Claude Code, OpenCode, Codex, Cursor and more), **Unknown**, or a case-sensitive custom name; **All harnesses** stays the default, so existing rules are unchanged. The check runs after the principal and slug rules and only ever takes access away. Harness names are reported by the client, so this guards against mistakes, not against a client that lies: per-agent tokens remain the real boundary. An agent sees a harness refusal exactly like any other `not_authorized`; the Vault log records the real reason, `harness_not_allowed`. The database gains four nullable columns (schema v7, compatible), the REST API an optional `harnesses` field on bindings, policies and the export document, and `GET /vault/harnesses`. The vault **Tester** tab takes an optional harness and declared name and checks harness lists exactly as a fill would, naming the binding's or the folder's list when it refuses; without a harness it says which bindings have a list it did not check. The harness list recognises 16 more clients, among them Amp, Kiro, Warp, Qwen Code, Factory Droid and ChatGPT.

## 0.2.1

### Patch Changes

- [#35](https://github.com/arg1998/BrowserHive/pull/35) [`b6f8377`](https://github.com/arg1998/BrowserHive/commit/b6f837789008da0a833b14562b3ef60a058c85e9) Thanks [@arg1998](https://github.com/arg1998)! - Microsoft Edge under stealth now presents itself as Microsoft Edge.

  - **Client hints match the browser.** With `channel: "edge"` and stealth on, `navigator.userAgentData` used to say `Google Chrome` (with Edge's version as the Chromium version) while the user agent said `Edg/`, a mismatch sites can check. BrowserHive now uses Edge's own client hints: `Microsoft Edge` at Edge's version, `Chromium` at the real Chromium version underneath, and Edge's own GREASE entry, exactly what real Edge sends. Chrome and the bundled Chromium are unchanged.
  - **Checked on every run.** The stealth checks (`sandbox-matrix` and the sandbox parity test) now assert per channel that the vendor brand appears once, the other vendor never, and that brands, user agent and versions agree.

- [#35](https://github.com/arg1998/BrowserHive/pull/35) [`b6f8377`](https://github.com/arg1998/BrowserHive/commit/b6f837789008da0a833b14562b3ef60a058c85e9) Thanks [@arg1998](https://github.com/arg1998)! - Windows fixes: a clean stop from the console, the Bitwarden vault, full-profile saves, and browser memory metrics.

  - **Ctrl+Break and closing the console window stop BrowserHive cleanly** on Windows (sessions closed, database flushed), like Ctrl+C. Before, both ended the process at once.
  - **The database file is released as soon as BrowserHive stops**, including after a failed start (for example a port already in use). On Windows the data directory used to stay locked until the process exited.
  - **The Bitwarden vault works on Windows.** `bw` now gets the locations it needs there (`APPDATA`, where it keeps its login, plus `LOCALAPPDATA`, `USERPROFILE`, `SYSTEMROOT`, `TEMP`, `TMP` and `PATHEXT`), and on every platform `BITWARDENCLI_APPDATA_DIR` when you set it. Still no credentials in its environment besides `BW_SESSION`.
  - **`save_full_profile` on a live session** skips the lock files a running browser holds and the temporary files it deletes while the snapshot is taken, instead of failing with `INTERNAL_ERROR`. On Windows, where a running browser locks its cookie database, it fails with the new `PROFILE_FILE_LOCKED` error naming the file and pointing to `save_storage_state`, instead of `INTERNAL_ERROR`.
  - **`browserhive.browser.rss_bytes` reports on Windows too** (the working set of each session's browser and all its processes, every 10 seconds).
  - **Session, trace and profile folders are removed reliably on Windows**, waiting out the moment a just-closed browser still holds its files.

## 0.2.0

### Minor Changes

- [#17](https://github.com/arg1998/BrowserHive/pull/17) [`a4b5b8a`](https://github.com/arg1998/BrowserHive/commit/a4b5b8a83c785b7fdba29a003325de90a49e1b95) Thanks [@arg1998](https://github.com/arg1998)! - Choose which browser sessions use, and run it inside Chromium's sandbox.

  - **Sessions run inside Chromium's sandbox wherever your machine allows it.** The new `--sandbox` setting (`BROWSERHIVE_SANDBOX`) defaults to `auto`: each browser is tried with the sandbox on its first launch and keeps it where it works (macOS, Windows, most Linux, and Google Chrome on Ubuntu). Where it cannot (Ubuntu 23.10+ with the bundled browser, running as root, Docker), sessions run as before, with one warning in the log, and `browserhive doctor` explains why with the fix for your machine. `--sandbox off` is exactly the old behaviour.
  - **`--sandbox on` makes the sandbox a guarantee.** The server checks the configured browser before it opens its port and refuses to start (exit code 3) when it cannot sandbox, printing the reason and what to do on your machine, easiest first: an installed browser that does sandbox, an AppArmor profile, running as a normal user, or `--sandbox auto`.
  - **A sandbox the machine cannot provide is now a clear error.** `launch_session` with `launch_options: { chromiumSandbox: true }` on such a host used to answer `INTERNAL_ERROR` with "retry with backoff"; it now answers `SANDBOX_UNAVAILABLE`, "retrying will not help", with the channels that do work.
  - **`browserhive init` shows the browsers on your machine and lets you pick one.** It lists the bundled Chromium, an installed Google Chrome or Microsoft Edge, whether each can run sandboxed, and the pros and cons of each for your system. Enter keeps the current choice; a new choice is saved to your config file after you confirm. It can also install Google Chrome for you (Google's installer, administrator rights). In scripts: `--channel chrome --yes`, `--installChrome`; nothing is asked without a terminal.
  - **`browserhive doctor` checks the browser you configured.** A `defaultChannel=chrome` without Chrome installed is now a failure instead of a green check. New checks: installed Chrome and Edge, a browser that has moved more than one major version ahead of the tested build, managed policies that block automation, the sandbox per browser with the fix for your OS, and running as root or in a container. `doctor --printApparmorProfile` prints (never installs) the profile that lets the bundled browser sandbox on Ubuntu.
  - **The dashboard shows browsers and the sandbox.** The System page lists the browsers found, their versions and whether each runs sandboxed; a session's Details tab shows its browser version and sandbox state.
  - A missing Google Chrome now names the command that installs it (`browserhive init --installChrome`), and `--no-sandbox` suggests `--sandbox`.

- [#20](https://github.com/arg1998/BrowserHive/pull/20) [`15871c2`](https://github.com/arg1998/BrowserHive/commit/15871c22d16732cb18058aebac0fadcbbcb68597) Thanks [@arg1998](https://github.com/arg1998)! - Read environment variables in `browserhive.config.json`, and see which variable every value came from.

  - **Keep secrets out of the config file.** A string in `browserhive.config.json` can now contain `{env:NAME}`, and BrowserHive reads that environment variable when it starts: `"authTokens": "ci-runner:{env:CI_TOKEN}"`, `"otelHeaders": { "Authorization": "Bearer {env:OTLP_TOKEN}" }`, `"otelEndpoint": "http://{env:OTLP_HOST}:4318"`. The file can be committed and shared while tokens and per-machine values stay in the environment. It works for every key, in whole values, inside longer strings, in lists and in header maps; `"maxSessions": "{env:MAX_SESSIONS}"` accepts exactly what `BROWSERHIVE_MAX_SESSIONS` would.
  - **Defaults for one file everywhere.** `{env:NAME:-default}` uses `default` when `NAME` is not set or is empty, so the same file works on a laptop and on a server. `{env:NAME}` without a default is required: if the variable is missing, startup stops and says which key, which file and which variable, and how to add a default.
  - **Every place shows where a value came from.** The startup log reads `config: otelEndpoint=… (config-file via $OTLP_HOST) shadows env=…`, `browserhive config show` prints `config-file via $OTLP_HOST` in the SOURCE column, `config show --json` and `GET /api/v1/system/config` add `refs` and `template` fields, and the dashboard's System page shows a `$OTLP_HOST` chip next to the source. Select it to see the value as written in the file; a new **Only values from references** switch lists just those keys.
  - **Secrets stay hidden.** For `authTokens`, `otelHeaders`, and any value whose variable name looks like a credential (it contains `token`, `secret`, `password` and the like), you see the variable's name, never its value, and the value is scrubbed from logs. `browserhive doctor` no longer asks you to `chmod 600` a config file whose `authTokens` only reference variables, and it warns when a variable was not set so its default is in use.
  - **Mistakes are caught, not ignored.** `${env:NAME}` (the OpenTelemetry Collector's spelling) stops startup with "Did you mean '{env:NAME}'?"; `{ENV:NAME}` or `{file:…}` stop it too, with how to keep such text literal (`{{…}}`). Braces that are not references, like `{trace_id}` in `otelTraceUrlTemplate`, are left alone, so existing config files work as before. References are not expanded in `BROWSERHIVE_*` variables or command-line flags (your shell does that); BrowserHive warns if it finds one there.
  - The JSON Schema for the config file (`browserhive config schema`) accepts a reference for every key, so editors no longer underline `"stealth": "{env:STEALTH}"`.

- [#21](https://github.com/arg1998/BrowserHive/pull/21) [`43d2f5e`](https://github.com/arg1998/BrowserHive/commit/43d2f5e8a061d52905886c15c784233c1cd2f6c2) Thanks [@arg1998](https://github.com/arg1998)! - See which agent is connected (Claude Code, Codex, Cursor, OpenCode, Gemini CLI and others), count sessions and tool calls per agent, and filter by it.

  - **Recognised with nothing to configure.** Claude Code and Gemini CLI over stdio, and Claude Code, Codex, OpenCode, Cursor, VS Code, Cline, Continue and Zed over HTTP, are recognised from what they already send. Anything BrowserHive can't place is shown as **Unknown**, which is counted and filterable like any other agent, never an empty cell.
  - **Name any agent in one line.** Add an `X-BH-Agent-Harness` header, a `BROWSERHIVE_HARNESS` variable in a stdio server's `env` block, or `?harness=<name>` to the MCP URL when a client only has a URL field. `X-BH-Agent-Model` / `BROWSERHIVE_MODEL` and `X-BH-Workspace` / `BROWSERHIVE_WORKSPACE` label the model and the workspace; `X-BH-Meta-<Name>` headers add a few extra labels. Tool calls can carry the same in `_meta` (`ai.browserhive/harness`, `ai.browserhive/model`, `ai.browserhive/workspace`), read on every call.
  - **In the dashboard.** The sessions list has a Harness filter and an Agent column; a session's Details tab has a Client panel (the agent and how it was recognised, the model or "not reported", the workspace, the client's name, version and protocol); the Overview has a Harnesses card with sessions and tool calls per agent; the System page lists live and recent MCP connections, with the User-Agent, IP, conflicting signals and extra labels of each. A tool call's details show which agent made it.
  - **In the API and telemetry.** `GET /api/v1/sessions` accepts `harness=` and returns a `harnesses` facet, each session has a `harness`, tool calls carry `harness` (and `GET /api/v1/tool-calls` filters by it), and there are two new endpoints: `GET /api/v1/metrics/harnesses` and `GET /api/v1/system/mcp/connections`. Traces carry `browserhive.harness` (and the declared model); the tool-call and live-session metrics gain a `harness` attribute limited to known names plus `other` and `unknown`.
  - **Reported, not verified.** All of this is what the client or your own configuration says. BrowserHive shows it faithfully and never uses it to allow or refuse anything. MCP gives a server no way to learn the model, so a model is shown only when one is declared.
  - Existing sessions and databases keep working: the database upgrades on start (schema v3), sessions from before read Unknown, and every field that was there before is still there. `BROWSERHIVE_HARNESS`, `BROWSERHIVE_MODEL` and `BROWSERHIVE_WORKSPACE` are not configuration settings, so they are no longer rejected as unknown, and a misspelled one gets a suggestion.

- [#28](https://github.com/arg1998/BrowserHive/pull/28) [`9470feb`](https://github.com/arg1998/BrowserHive/commit/9470feb26f740a6cf9c2cf009c3124241d737fc5) Thanks [@arg1998](https://github.com/arg1998)! - Answer from your phone: Approve, Reject and Mark resolved right in Telegram, Discord and ntfy, and richer Telegram messages.

  - **Answer without opening the dashboard.** Switch on **Answer from the chat** for a channel, and a notification that waits for you carries buttons that act: **Mark resolved** and **Reject** for an attention request, **Approve** and **Deny** for a vault fill. Press one and BrowserHive does what the same button in the dashboard does, then edits the message: the buttons disappear and it says who answered ("Resolved on Telegram by … after 42 s"). Off by default.
  - **Only the right person, only once.** On Telegram and Discord only the accounts on the channel's allow-list may press; by default that is the person who connected the chat, and anyone else is told their id so you can add them. Every button works once, for 24 hours, only in its own chat, and only while the request still waits. Every press is listed under the new **Notifications → Actions**. The agent learns that you answered from Telegram, Discord or ntfy, never your chat identity.
  - **Discord bot mode.** A Discord channel can now use a bot instead of a webhook, the only way to press buttons in Discord. The wizard walks through the Developer Portal, builds the invite link with the minimal permissions, lists your servers and channels, and links your account with a **This is me** button. The channel card shows whether the bot is connected.
  - **ntfy answers through a second topic.** Give an ntfy channel a reply topic, and its buttons make your phone post the answer there; BrowserHive listens and updates the notification. Works on Android and iOS.
  - **Nothing to expose.** Every connection goes out from your machine (Telegram long polling, the Discord gateway, an ntfy subscription). Presses made while BrowserHive was stopped are handled at the next start when the platform kept them. The webhook channel carries the act actions as they are, and your receiver answers through the REST API.
  - **Telegram Rich Messages.** Telegram notifications now have a heading, the facts as a table, real tables, collapsible quotes and coloured buttons, with the screenshot inside the message. If Telegram refuses one, the classic format is sent instead.
  - **Setup and terminal.** Startup channels take `actButtons=true` and `allow=<user ids>`, `mode=bot` for Discord and `reply=` for ntfy. `browserhive channels list` shows whether answers reach BrowserHive.
  - New REST endpoints: `GET /api/v1/channels/actions` and the Discord bot setup under `/api/v1/channels/discord/…`; channels report `connection`; the `channels` WebSocket topic adds `action.recorded`. The database moves to schema v6 (three new tables; an older release still opens it).

- [#27](https://github.com/arg1998/BrowserHive/pull/27) [`fb94fbc`](https://github.com/arg1998/BrowserHive/commit/fb94fbcfcc3aadb310a933d0d4cfa02217491e63) Thanks [@arg1998](https://github.com/arg1998)! - Notifications on your phone: Telegram, Discord, ntfy and webhook channels, with screenshots, live updates and messages that delete themselves.

  - **Get a message when an agent needs you.** Add a channel under **Notifications → Channels**: a Telegram bot (one-tap connect, no chat id to look up), a Discord webhook, an ntfy topic (scan a QR code with the ntfy app) or a webhook of your own. A wizard shows the exact line to set the token for how you run BrowserHive, checks that it is set, previews the message exactly as it will look, and sends a test. Presets pick what to send (_Needs me now_, _Problems_, _Wrap-ups_); **Advanced** adds minimum severity, session patterns, harness, quiet hours with a time zone and the content level.
  - **Messages keep up.** When you resolve an attention request, the chat message is edited in place, silently, and its buttons disappear; a growing group of tool errors updates its count. Every send, edit and delete is in the new **Delivery log**, live, with a sentence for anything that was not sent ("quiet hours", "the platform refused the token").
  - **Screenshots, when you want them.** Off by default, per channel and category: the page when an agent asked for help (CAPTCHAs included), the login page before a vault fill (never during one), a crashed session's last frame. Form fields can be masked.
  - **Self-destruct.** Delete messages after a time you choose per category, or once they are resolved. Telegram only allows 48 hours, so its timers stop at 47.
  - **Links that open on your phone.** The new `publicUrl` key (`--publicUrl`, `BROWSERHIVE_PUBLIC_URL`) is the address where you reach the dashboard (a Tailscale name, your reverse proxy, a Cloudflare tunnel). Notification links use it, its host is trusted without `allowedHosts`, and the CSRF check accepts it even when your proxy rewrites `Host`. The System page and `browserhive doctor` check that it really reaches this BrowserHive.
  - **Your accounts, your tokens.** BrowserHive runs no servers or shared bots. Tokens stay in environment variables; channels store only the variable names, so a database backup never contains one.
  - **For servers and containers**, declare channels at startup with `--notificationChannel "telegram:name=phone,token=env:BH_TG_TOKEN,chat=123456"` (repeatable; a token typed into the flag is refused). They show in the dashboard with a "from startup" badge.
  - **From a terminal:** `browserhive channels list`, `channels test <name>` and `channels preview <name>`; `browserhive doctor` checks every channel's variables and `publicUrl`.
  - New REST endpoints under `/api/v1/channels` (scopes `channels:read`, `channels:write`), `GET /api/v1/system/public-url`, a `channels` WebSocket topic, and `instance_id` in `GET /health`.

- [#25](https://github.com/arg1998/BrowserHive/pull/25) [`9fce259`](https://github.com/arg1998/BrowserHive/commit/9fce259c7e059faa35bed49540be5094927c4f3d) Thanks [@arg1998](https://github.com/arg1998)! - Notifications now follow what they announce, and every notification is a versioned message that can be delivered reliably to other apps.

  - **A notification keeps its place as things change.** When you resolve an attention request or a vault confirmation, reject it, or it times out, its notification shows the outcome (**resolved**, **expired**) as a small pill in the bell and on the Notifications page, instead of staying as if it were still waiting. A toast still on screen for it closes. A recovered subsystem marks its degradation notification resolved the same way.
  - **Richer notification data in the API.** `GET /api/v1/notifications` and the `notifications` WebSocket topic add `kind`, `category`, `severity`, `state`, `revision` and `thread` to every notification. Existing fields are unchanged.
  - **Safer text.** An agent's attention reason and other text copied into a notification now go through the same redaction as the logs, and page addresses lose their query strings.
  - **Built for delivery to your phone.** Every notification is also a versioned message document, whose JSON Schema is published in the reference docs (the webhook channel sends it as is). Delivery to Telegram, Discord, ntfy and webhooks goes through a new outbox in the database, with retries and a circuit breaker, so nothing is lost when a service is down. With no channel configured nothing extra runs.
  - The database upgrades on start (schema v5: new columns on notifications and three new tables; a backup is written first). Older releases can still open it. Existing notifications are classified from what they already recorded; nothing is invented for them.

- [#29](https://github.com/arg1998/BrowserHive/pull/29) [`7873a06`](https://github.com/arg1998/BrowserHive/commit/7873a06679d4aae924a447779e5ad2cd423d0a56) Thanks [@arg1998](https://github.com/arg1998)! - A daily summary and a heads-up when something's off.

  - **Daily or weekly digest.** Give a channel a digest (every day at 09:00, optionally weekdays only with Monday covering the weekend, or every week on Friday at 17:00; day and time are yours to change) and it gets the period in numbers: sessions, tool calls and errors with the rate, attention requests and how fast they were answered, vault fills, blocked requests, the slowest tool against the period before, the top errors, open problems, a small chart of tool calls per hour and a table per harness, with a link to the Overview for exactly that period. The new **Daily digest** preset sets it up in one click.
  - **In your time zone.** Each channel has a time zone, BrowserHive's own unless you pick another, and digests and quiet hours follow it through daylight saving time.
  - **Nothing lost, nothing spammed.** If BrowserHive was off when a digest was due, the most recent one arrives when it starts again, marked late, with how many earlier ones were skipped. A day with no activity sends nothing (the delivery log says so). A digest due in quiet hours arrives silently.
  - **Tell me when something looks off.** An hourly check that stays silent until a threshold is crossed: many tool calls failing, a request waiting too long, sessions at the limit, a spike in blocked requests, BrowserHive degraded. The alert updates itself and says **Back to normal** when things recover, without flapping. Thresholds can be tuned per channel.
  - **Reports in BrowserHive.** Every digest and anomaly alert also lands in the dashboard once per period, however many channels it reached: in the bell and the inbox (a new **Reports** filter), quietly for digests (no pop-up, no badge) and like a System notification for anomaly alerts. The new **Notifications → Reports** tab keeps them for 90 days, even after you dismiss them, with filters and a page per report (its numbers, chart and tables, the channels it reached, and Open Overview for this period). It can also run a digest and anomaly alerts for the dashboard alone, with no channel at all.
  - **Send a digest now.** Preview the real digest exactly as your phone will show it, then send it on demand, from the channel card or `POST /api/v1/channels/{id}/digest`.
  - **Setup and terminal.** Startup channels take `digest=daily@09:00`, `digest=daily:weekdays` or `digest=weekly` (Friday 17:00; `weekly:mon@08:30` for another day), `tz=` and `anomaly=on` with `anomaly.*` thresholds; `browserhive channels list` shows each channel's next digest, and `channels preview --sample digest|anomaly` renders the samples.
  - **Also:** the Allow this person button explains when you lack `channels:write`, a deleted channel's reply-topic cursor goes with it, the live delivery log no longer shows stale superseded rows, and the public address check reports a proxy's 5xx page as unreachable. The message contract gains the `digest.weekly` kind, a `chart` block and an optional `report` field (schema 1, additive); `GET /api/v1/notifications` takes a `category` filter; new `GET /api/v1/notifications/reports`, `GET /api/v1/notifications/reports/{id}` and `GET`/`PUT /api/v1/notifications/report-settings`; no database migration.

- [#24](https://github.com/arg1998/BrowserHive/pull/24) [`6c90ade`](https://github.com/arg1998/BrowserHive/commit/6c90adef085a166c2b72cf0a54023bed842f8aeb) Thanks [@arg1998](https://github.com/arg1998)! - Closed sessions now keep showing whether they ran inside Chromium's sandbox, and with which browser version.

  - **Recorded at launch.** When a session's browser starts, BrowserHive stores whether it runs sandboxed and the browser's real version with the session. Under the default `--sandbox auto` the answer depends on the browser and the machine (on Ubuntu, Google Chrome sandboxes and the bundled Chromium falls back), so it is recorded rather than worked out later.
  - **In the dashboard.** A session's Details tab shows the browser version and a **sandboxed** / **not sandboxed** state for finished sessions too, not only while they run. Sessions from before this release show **not recorded**, with a note that this does not mean the sandbox was off; a session whose browser never started shows **not launched**.
  - **In the API.** `browser: { version, sandboxed }` on `GET /api/v1/sessions` and `GET /api/v1/sessions/{id}` is now filled for closed sessions from what was recorded at launch. It is still left out when nothing was recorded, so read a missing `browser` as "unknown", never as "not sandboxed".
  - The database upgrades on start (schema v4, two new columns, a backup is written first); older releases can still open it. Nothing is guessed for existing sessions.

### Patch Changes

- [#22](https://github.com/arg1998/BrowserHive/pull/22) [`a7a79d8`](https://github.com/arg1998/BrowserHive/commit/a7a79d8ecf93c76950ede4d56f36a609222aebf1) Thanks [@arg1998](https://github.com/arg1998)! - The System page's **MCP connections** list now shows 10 connections per page, with the usual pager underneath (10, 25 or 50 rows per page, previous/next, "1–10 of 23"). Before, it showed up to 50 at once with no way to see older ones. For API clients, `GET /api/v1/system/mcp/connections` accepts an `offset` for paging and returns `total`, the number of stored connections; existing calls behave exactly as before.

- [#33](https://github.com/arg1998/BrowserHive/pull/33) [`f4ebe1a`](https://github.com/arg1998/BrowserHive/commit/f4ebe1ad68e7bab526f9c7b81d9574d0d0aa37e0) Thanks [@arg1998](https://github.com/arg1998)! - OpenTelemetry now exports the notification, attention, session-launch, WebSocket, write-queue and browser-memory metrics the docs describe.

  - **Metrics that were documented but never sent** now reach your collector: `browserhive.attention.wait`, `browserhive.session.launch.duration`, `browserhive.ws.connections`, `browserhive.ws.buffered_bytes`, `browserhive.ws.frames_dropped`, `browserhive.db.dropped_writes`, `browserhive.browser.rss_bytes` (each session's browser with all its processes, every 10 seconds; Linux and macOS) and `browserhive.process.event_loop_lag`.
  - **Attributes the docs promised** are now set: `closed_reason` on `browserhive.session.lifetime`, `kind` on `browserhive.attention.open` (vault confirmations count too), `table` on `browserhive.retention.pruned_rows`.
  - **The notification metrics** `browserhive.notifications.deliveries`, `.actions` and `.reports` are now in the [telemetry guide](https://browserhive.ai/docs/guide/telemetry). `.reports` now counts on-demand digests as `manual`, as documented, and no longer counts a silent revision of an open in-app anomaly alert.
  - **Gauges only report what exists**: a closed session's browser memory or a closed WebSocket's buffered bytes disappears from the next export instead of repeating its last value. `browserhive.db.dropped_writes` reports every recorder table from the start, at 0.
  - **Every metric has a unit** (`ms`, `By`, or a count such as `{call}`), and the guide's table lists each one with its type, unit and attributes. With telemetry off nothing is measured, as before.

- [#15](https://github.com/arg1998/BrowserHive/pull/15) [`280ec1f`](https://github.com/arg1998/BrowserHive/commit/280ec1f68e42f839afb248380e51020f368d9f73) Thanks [@arg1998](https://github.com/arg1998)! - Fixes found while researching the next features.

  - **MCP works behind a port mapping or SSH tunnel.** `/mcp` rejected every request whose `Host` named a different port (`localhost:8080` for a server on 9876) while the dashboard kept working. Both now use the same check, which ignores the port.
  - **New `--allowedHosts` setting** (`BROWSERHIVE_ALLOWED_HOSTS`) for the name a reverse proxy forwards, so the recommended TLS proxy setup works without rewriting `Host`.
  - **Session details show the MCP client that launched the session** — its name and version, plus the model and workspace when it sends `X-BH-Agent-Model` / `X-BH-Workspace`. `X-BH-Agent-Harness` no longer overwrites the workspace. Stdio connections record their client too.
  - **Saved storage states keep IndexedDB**, so sites that store their login there (Firebase Auth, among others) restore logged in.
  - **A malformed secret setting is no longer printed in the error.** `BROWSERHIVE_AUTH_TOKENS` and `otelHeaders` values from env or the config file are also scrubbed from logs and telemetry now.
  - **Takeover input is audited**: one audit row per session and second with counts only, never the keys typed.
  - **`maxSessions` respects container and systemd memory limits** instead of deriving from the host's full RAM.
  - **A data directory on a filesystem that refuses `chmod`** (network shares, some bind mounts) no longer stops the server from starting; it logs a warning.
  - **Toggling fullscreen in the live view no longer restarts the stream.**
  - Old MCP connection records are now pruned by retention.
  - A helper process (such as the Bitwarden CLI) that exits before reading its input no longer raises a spurious `UNHANDLED` degradation.

## 0.1.3

### Patch Changes

- [#13](https://github.com/arg1998/BrowserHive/pull/13) [`3752bc9`](https://github.com/arg1998/BrowserHive/commit/3752bc9ea714c5c87baaf4f84e683d5d18bb90b3) Thanks [@arg1998](https://github.com/arg1998)! - Dashboard: links to the documentation on browserhive.ai, the website and GitHub.

  - A Help menu in the top bar opens the guide for the current page, the dashboard guide, MCP client setup, troubleshooting, release notes and issue reporting.
  - The sidebar footer links to Docs, GitHub and the website, and the version links to its release notes.
  - The command palette can open the docs, the tool reference, the website and GitHub.
  - Info popovers are fixed: inline code and bold text no longer break onto their own lines. They now have paragraph spacing and a "Read the docs" link.
  - New explainers were added across Overview, Websites, Vault, Vault log, System (tokens, configuration, storage, migrations, degradations) and session details.
  - System setting hints now use the real camelCase flags (`--maxSessions`, `--allowEvaluate`, `--retentionDays`) and link to each key in the configuration reference.

## 0.1.2

### Patch Changes

- [#9](https://github.com/arg1998/BrowserHive/pull/9) [`52929f9`](https://github.com/arg1998/BrowserHive/commit/52929f9974cffee31a5213f8708ed8d6568e42d1) Thanks [@arg1998](https://github.com/arg1998)! - The npm package homepage now points at https://browserhive.ai.

## 0.1.1

### Patch Changes

- [#5](https://github.com/arg1998/BrowserHive/pull/5) [`1bd3de0`](https://github.com/arg1998/BrowserHive/commit/1bd3de0ca905a990c84b18fd07496382326fbd97) Thanks [@arg1998](https://github.com/arg1998)! - Point README, changelog, and dashboard documentation links at the real repository, github.com/arg1998/BrowserHive.

## 0.1.0

### Minor Changes

Initial release of BrowserHive, a local Model Context Protocol server that runs isolated, observable Chromium sessions for AI agents.

- MCP server (official SDK) with 43 browser tools over Streamable HTTP or stdio: session lifecycle, navigation, page interaction, content and snapshots, tabs, cookies and storage, downloads and uploads, saved logins, attention and vault. Tools carry titles, annotations and `outputSchema`/`structuredContent`; failed calls return the `[CODE] message` text with the structured error in `_meta["browserhive.ai/error"]`.
- Runs on Bun ≥ 1.4. MCP, the admin REST API, the realtime WebSocket and the dashboard share one port (`127.0.0.1:9876` by default); non-loopback binds require bearer tokens.
- Each session is its own Chromium process and browser context, with a sliding lease, memory or persistent profiles, and per-principal ownership on every tool.
- Admin dashboard (React 19): sessions with live view and human takeover, timeline, websites, blocklist with hot reload, vault, logs, system status and persisted notifications.
- Human attention: `request_attention` hands the page to an operator and blocks until it is resolved, with timeouts and a configurable minimum wait.
- Vault credential injection through Bitwarden: bindings and folder policies stored in the database, origin, session and principal checks, optional confirmations with deadlines, redacted tool results, credential typing excluded from Playwright traces, and one audit row per fill.
- Stealth: full Chromium in new-headless mode, Patchright when installed, automation signals removed, a coherent identity derived from the host, optional display fingerprint and human-like input.
- One configuration schema: every key works as a camelCase CLI flag, a `BROWSERHIVE_*` environment variable and a `browserhive.config.json` key, with precedence defaults < env < file < CLI, shadow logging, "did you mean" hints and fail-fast validation.
- CLI: `serve` (default), `init` (installs Chromium; nothing is downloaded at install time), `doctor`, `purge`, `config show|schema|validate`, `db status|backup|restore|migrate`, `admin reset-password`, `admin tokens list|create|revoke`.
- SQLite storage via `bun:sqlite` with forward-only migrations, automatic pre-migration backups and a downgrade compatibility window (`DB_NEWER_THAN_BINARY`, `db restore`).
- Operator authentication with Argon2id, a one-time seed password and forced change; hashed bearer tokens for agents.
- Opt-in OpenTelemetry export of traces, metrics and logs over OTLP/HTTP.
- Configurable recording (`--recordToolResults full|shape|none`) and retention; cookie values are never stored and URL query strings are stripped unless allow-listed.
- Programmatic API: `createServer()` with typed configuration, error codes and tool contracts.
