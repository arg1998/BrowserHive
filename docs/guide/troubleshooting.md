# Troubleshooting

Start with:

```bash
browserhive doctor
```

It prints a ✓ or ✗ per check and the fix for each ✗. Every error code, its cause and resolution is in the [error reference](../reference/errors.md).

## Startup

**`bh` runs something else, or `doctor` says "is not BrowserHive's, so bh runs it"**
Another `bh` comes first on your `PATH`, or your shell has a `bh` alias or function (which `doctor` cannot see). `browserhive` always works. To make `bh` ours, rename or remove the other one, or move BrowserHive's bin directory earlier on `PATH`. `type -a bh` (bash, zsh) or `Get-Command bh -All` (PowerShell) lists every candidate. See [the `bh` shorthand](installation.md#the-bh-shorthand).

**[`BROWSER_NOT_INSTALLED`](../reference/errors.md#BROWSER_NOT_INSTALLED)**
Run `browserhive init`. If you keep browsers elsewhere, set `PLAYWRIGHT_BROWSERS_PATH` the same way for `init` and the server (Patchright, BrowserHive's browser driver, reads it under that name). For `--defaultChannel chrome` (or a session asking for `channel: "chrome"`), install Google Chrome: `browserhive init --installChrome`. BrowserHive never falls back to another browser when the one asked for is missing.

**[`SANDBOX_UNAVAILABLE`](../reference/errors.md#SANDBOX_UNAVAILABLE)** at startup (exit code 3)
You set `--sandbox on` and the configured browser cannot run inside Chromium's sandbox on this machine. The message below the first line names the browser, Chrome's own reason, the cause on your OS, and what you can do, easiest first. On Ubuntu 23.10 and later that is usually: use the installed Google Chrome (`--defaultChannel chrome`), or give the bundled browser an AppArmor profile with `browserhive doctor --printApparmorProfile`. See [Security: the browser sandbox](security.md#the-browser-sandbox). `--sandbox auto` (the default) sandboxes where possible and never refuses to start.

**[`PORT_IN_USE`](../reference/errors.md#PORT_IN_USE)**
Another process holds the port, often a BrowserHive you started earlier. Find it with `lsof -i :9876` (macOS, Linux) or `netstat -ano | findstr 9876` (Windows), or use `--port`.

**[`INSECURE_BIND_REFUSED`](../reference/errors.md#INSECURE_BIND_REFUSED)**
You bound a non-loopback host without authentication. Add `--auth token`, or `--allowInsecureBind` on a network you control. See [Security](security.md).

**[`ADMIN_REQUIRES_HTTP`](../reference/errors.md#ADMIN_REQUIRES_HTTP)**
The dashboard is not available under `--transport stdio`. Run the HTTP transport.

**[`CONFIG_INVALID`](../reference/errors.md#CONFIG_INVALID) or [`CONFIG_UNKNOWN_KEY`](../reference/errors.md#CONFIG_UNKNOWN_KEY)**
The message names the key, the source it came from (flag, environment variable or file and key) and the accepted values. Common causes: a kebab-case flag, a leftover `BROWSERHIVE_*` variable in your shell, an empty value, or a boolean written as `--admin false` instead of `--admin=false`. `browserhive config validate` reproduces the check, and `browserhive config show` shows which source won.

**`… references {env:NAME}, but NAME is not set`**
A value in `browserhive.config.json` reads an environment variable that the server's environment does not have. Export it in the shell or service that starts BrowserHive (a systemd `Environment=` line, `docker run -e`), or give the reference a default: `{env:NAME:-value}`. `unknown reference scheme` means text such as `{file:…}` or `{ENV:NAME}` looked like a reference; write `{{…}}` to keep it literal. See [References](configuration.md#references).

**[`BLOCKLIST_LOAD_FAILED`](../reference/errors.md#BLOCKLIST_LOAD_FAILED)**
The `--blocklist` file is missing or unreadable. A configured blocklist that cannot be read is fatal on purpose.

**[`DB_NEWER_THAN_BINARY`](../reference/errors.md#DB_NEWER_THAN_BINARY)**
The database was written by a newer BrowserHive. Upgrade again, or restore the pre-upgrade backup: see [Upgrading](upgrading.md#downgrade).

**[`MIGRATION_FAILED`](../reference/errors.md#MIGRATION_FAILED), [`DB_CORRUPT`](../reference/errors.md#DB_CORRUPT)**
Nothing was changed; a backup exists in `<data-dir>/backups/`. Run `browserhive db status`, and open an issue with the output.

**[`DATA_DIR_UNWRITABLE`](../reference/errors.md#DATA_DIR_UNWRITABLE)**
Fix ownership of the data directory, or point `--dataDir` somewhere you own.

## Sessions and tools

**[`SANDBOX_UNAVAILABLE`](../reference/errors.md#SANDBOX_UNAVAILABLE)** from `launch_session`
The sandbox was required for this session (the server runs with `--sandbox on`, or the agent passed `launch_options: { chromiumSandbox: true }`) and this browser cannot provide it here. Retrying does not help. The message names the channels that do sandbox on this machine; otherwise drop `chromiumSandbox` or ask the operator to run `browserhive doctor`.

**`doctor` says "cannot run sandboxed here, falls back to no sandbox"**
Under the default `--sandbox auto`, that browser runs without Chromium's sandbox on this machine (typical on Ubuntu 23.10+ with the bundled browser, as root, or in Docker). Sessions work; the guidance under the table says how to get the sandbox. The log says `sandbox fell back` once per browser.

**A managed policy blocks automation**
`doctor` reports policies such as `RemoteDebuggingAllowed=false` set by your organisation for Chrome or Edge. BrowserHive cannot drive that browser; use the bundled Chromium (`--defaultChannel chromium`) or ask your administrator.

**[`SESSION_LIMIT_REACHED`](../reference/errors.md#SESSION_LIMIT_REACHED)**
The cap is derived from RAM by default. Close idle sessions, shorten `--sessionLease`, or raise `--maxSessions` if the host can take it.

**Sessions disappear**
Idle sessions are closed after `--sessionLease` (default `2h`). The dashboard's session list shows the lease countdown and the closed reason.

**[`URL_BLOCKED`](../reference/errors.md#URL_BLOCKED)**
The operator's blocklist matched. The Blocklist page shows which pattern.

**[`EVALUATE_DISABLED`](../reference/errors.md#EVALUATE_DISABLED)**
`--allowEvaluate false` on the server, or `disable_evaluate: true` on the session. To read the page without `evaluate`, use `get_text` (readable text), `get_content` (HTML) or `snapshot` (accessibility tree).

**Page reads come back cut off (`truncated: true`)**
`get_text` (20,000 characters by default), `get_content` and `snapshot` (60,000) return the text in pages. Call again with `offset` set to the returned `next_offset` until `next_offset` is `null`, raise `max_chars` (up to 200,000), or narrow the read with `selector`. Since 0.3.0 `get_content` pages large documents by default; before, it returned the whole document in one result, which could overflow the MCP client.

**Elements not found or not actionable**
Use `snapshot` to see the page as the agent does, `wait_for_selector` before interacting, and check the tool call's screenshot on the session's Timeline tab.

**Sites detect automation**
Check the session's Identity tab. Make sure `--stealth` is not `off`. Read the [stealth ceilings](stealth.md#ceilings); some checks need [human takeover](attention.md).

## Vault

**[`VAULT_LOCKED`](../reference/errors.md#VAULT_LOCKED)** — paste a session token from `bw unlock --raw` on the dashboard's Vault page, or start the server with `BW_SESSION` exported.

**[`VAULT_UNLOCK_FAILED`](../reference/errors.md#VAULT_UNLOCK_FAILED)** — the pasted session token was rejected by `bw status`. It expires on `bw lock` or `bw logout`, and only works for the `bw` login of the user running BrowserHive. Run `bw unlock --raw` again and paste the new token.

**[`VAULT_BACKEND_ERROR`](../reference/errors.md#VAULT_BACKEND_ERROR)** — `bw` is missing, timed out, or failed. Run `bw status` in the same environment as the server.

**`vault_fill` returns `blocked` / `not_authorized`** — the entry has no binding for this session slug or principal, or its folder is `reject_all`. Use the origin tester on the Vault page.

**`origin_mismatch`** — the page is not on the binding's allowed origins. Remember that `github.com` does not match `gist.github.com`; use `*.github.com`.

## Session templates

Where to look: `browserhive templates list` shows each template's status and the state of its browser; `GET /api/v1/templates/{id}` shows the browser's `state` and `last_error`; a browser that cannot start is also a [`TEMPLATE_HOST_FAILED`](../reference/errors.md#TEMPLATE_HOST_FAILED) degradation on the System page and in the log. Agents only ever see [`TEMPLATE_DISABLED`](../reference/errors.md#TEMPLATE_DISABLED), whatever the cause.

**`no_display`: the template's browser cannot open a window**
The template is headed and the machine running BrowserHive has no display BrowserHive can use. On a Linux server, run it under `xvfb-run -a browserhive serve --admin`, or a sidecar `Xvfb :99 -nolisten tcp -auth <file>` with `DISPLAY` and `XAUTHORITY` set; on macOS run it from a LaunchAgent (not a LaunchDaemon); on Windows run it in a logged-in session, not as a service. Then restart BrowserHive. See [Displays](templates.md#displays). A headless template needs no display, but you cannot sign in to one by hand.

**`host_failed`: the browser failed five times in 30 minutes**
After five failed starts or crashes within 30 minutes, BrowserHive stops trying and the template stays down. The daemon log has each failure. Common causes: the browser channel is not installed (`browserhive init`, or `browserhive init --installChrome`), the machine is out of memory, or the profile is held by a process outside BrowserHive. Fix the cause, then run `browserhive templates host <name> restart` (or restart BrowserHive). Other causes that stop the browser at once: `proxy_unreachable` (BrowserHive could not open a connection to the template's proxy within 3 s; it never falls back to your own IP) and `sandbox_unavailable` (`--sandbox on` and the browser cannot sandbox here, see [the browser sandbox](security.md#the-browser-sandbox)).

**Agents get [`TEMPLATE_NOT_FOUND`](../reference/errors.md#TEMPLATE_NOT_FOUND) for a template that exists**
Agents get the same answer for a name that does not exist, a template they may not use, and one still being set up. Check, in order: the template's status is `ready` (`templates list`; finish it with `templates finish <name>`); the agent's principal is in the template's access rule (under `--auth token` it is the token's name; a template created under `--auth off` without `--allPrincipals` or `--principal` allows only `local`, which no token can be); the agent's harness is allowed, if the template lists harnesses. The log line `template launch refused` gives the reason for each refusal. `templates=false` also turns every template off.

**[`SESSION_LIMIT_REACHED`](../reference/errors.md#SESSION_LIMIT_REACHED) on a template launch**
The template's browser was not running, and starting it needs a browser slot: it takes one `maxSessions` slot, like one ordinary session. Close a session or raise `--maxSessions`. Once the browser runs, further sessions of the template need no slot.

**[`TEMPLATE_BUSY`](../reference/errors.md#TEMPLATE_BUSY)**
`limit_kind: capacity`: the template already runs `max_concurrent` sessions, or its browser holds `templateMaxPagesPerHost` agent pages. `limit_kind: tabs`: this session holds its share of those pages. Close sessions or tabs that are no longer needed, or raise `templateMaxPagesPerHost`.

**[`TEMPLATE_UNAVAILABLE`](../reference/errors.md#TEMPLATE_UNAVAILABLE)**
The browser is starting, restarting (after `templateRecycleAfter`) or recovering from a crash. Agents should retry after `retry_after_ms`.

**Agents get `TEMPLATE_UNAVAILABLE` with `reason: paused`, or their tool calls hang for 15 seconds**
A re-login or sign-in window is open on the template, and its agents wait until you finish ([Agents wait while you sign in](templates.md#agents-wait-while-you-sign-in)). Finish signing in, cancel the re-login, or press **Let agents continue** on the template page. A window nobody is at (a re-login started from another machine, or forgotten) closes by itself after 30 minutes.

**A site shows signed out, or agents get `TEMPLATE_NEEDS_LOGIN`**
A [health check](templates.md#health-checks) found the site's sign-in cookies gone: the site ended the session, or one of the template's sessions signed out. Agents get `TEMPLATE_NEEDS_LOGIN` only when every enabled site is signed out; with some still signed in, sessions start with a `TEMPLATE_SITE_SIGNED_OUT` warning. Sign the site in again: **Re-login** on the template page, or `browserhive templates login <name> --site <site>` ([Signing in again](templates.md#signing-in-again)). If it keeps happening soon after you sign in, an agent may be signing out (a "Log out" link it followed), or the site may limit concurrent sessions; lower `max_concurrent` or look at the sessions' history.

**A site shows "couldn't tell"**
`partial_cookies`: only some of the sign-in cookies BrowserHive learned are there. Run `browserhive templates probe <name>` again later, open a session and look, or sign in again to be sure; signing in again also relearns the cookie names. `no_pack`: BrowserHive never learned the site's sign-in cookies (a template you only seeded, or a site you did not confirm). Sign it in again in a window and press **I'm signed in** (Enter on the command line), and later checks can tell.

**The re-login window does not open**
- The re-login came from a notification's **Re-login on …** button: it is queued on purpose. Press **Show window** on the template page, at the machine running BrowserHive.
- The window opened on another machine: it always opens on the machine running BrowserHive, and `templates login` warns when `--url` points elsewhere. On a server, use VNC ([Signing in on Xvfb](templates.md#signing-in-on-xvfb-vnc)), or [seed the template](templates.md#seeding-from-a-storage-state) from a browser you can see.
- The browser cannot start (`no_display`, `host_failed`, below).

**Auto-relogin is refused, or does not run**
The re-login fails with `not_authorized`, or the link answer lists `binding_problems`:
- `principals_open` or `principal_not_listed`: the binding must name `template:<template_id>` among its principals. Press **Allow this template** (needs `vault:write`).
- `harness_list`: the binding or its folder lists harnesses, and a template's fill has none. Use a binding without a harness list for the template.
- `binding_not_found`: the handle no longer exists; link another one.

Other causes: the vault is locked (unlock it on the Vault page), the sign-in page is not on the binding's allowed origins, the `form` selectors do not match the page (`password_target_invalid` or `fill_failed` in the [Vault log](vault.md#7-audit)), or a `dashboard_confirm` binding waits for your approval. After one automatic attempt, a second sign-out within 24 hours is not retried: you get `template.relogin_failed`, and the site waits for you ([When it runs](vault.md#when-it-runs)).

**A template's browser starts though no agent uses it**
A [scheduled check](templates.md#when-sites-are-checked) needs the browser: BrowserHive starts a stopped one for it and lets it stop again after `templateHostIdleTimeout`. Raise the template's check interval (`policy.health_interval_ms`, or `templateHealthInterval` for new templates) to start it less often, or set `templateHostIdleTimeout` to `0` to keep it running.

**"I'm signed in" answers `409 CONFLICT`, or a site stays signed out after Enter**
No new cookie appeared on that site's registrable domain since the sign-in window opened (analytics cookies do not count), or no recording is open. Finish the sign-in in the site's own tab and confirm again. A site that signs you in on another domain only (a separate single sign-on domain) cannot be confirmed this way yet.

**A browser window pops up while agents work**
Headed sessions' windows open minimized ([`headedWindows`](../reference/configuration.md#headedWindows), default `minimized`; a template uses its own **Agent windows** setting). On Linux, Chrome brings a window to the front when an agent clicks in it, and BrowserHive minimizes it again within about 40 ms for as long as the call lasts; a site's popup is minimized as soon as it appears. A JavaScript dialog (`alert`) also brings its window up, and BrowserHive then leaves it open, since the dialog may need you. On Linux without a window manager (a bare Xvfb), windows cannot be minimized at all and stay where they are. If you set `headedWindows` to `normal`, or a template's Agent windows to Normal, windows open in the background, but on Linux an agent's click brings one to the front and takes the focus. A window you restore yourself stays restored; to watch a session without that, use its live view in the dashboard. Windows, macOS and Wayland desktops were not measured: if windows still pop up there, tell us what you see.

**A window took the focus when an agent launched, or out of nowhere**
A template's browser starts with no window, and neither its start nor its checkpoints take the focus. On Linux, an agent's click brings its window to the front (see the entry above), and a JavaScript dialog brings up the window it belongs to. On macOS and Windows a start has not been measured yet: if a window comes up when a template's browser starts, tell us what you see.

**A template's browser stopped when I closed its window**
Closing the browser's last window, or **Exit** in its menu, stops the template's browser: BrowserHive saves its checkpoint, ends its sessions and closes it; the next launch starts it again. To close one session's window without stopping the browser, close the session instead (`close_session`, or **Terminate** in the dashboard). Closing the sign-in window does not stop it.

**The log says the template's identity drifted**
The browser reported a different Chrome major version than at the template's first start: Chrome or BrowserHive's Chromium was updated. Launches continue, and the user agent follows the real browser. Some sites ask you to sign in again after a browser update; delete and recreate the template if one does.

**`host.profile_secrets` is true**
The template's profile holds saved passwords or autofill data, which agents could trigger. Clear them with `POST /api/v1/templates/{id}/host/clear-profile-secrets` (scope `templates:write`); the browser stops and starts again on its next use.

**`templates rm` fails with [`TEMPLATE_IN_USE`](../reference/errors.md#TEMPLATE_IN_USE)**
Sessions of the template are still running. Wait for them, or pass `--force` to close them.

**[`TEMPLATE_KEY_MISSING`](../reference/errors.md#TEMPLATE_KEY_MISSING): encrypted files exist and no key resolves**
The template key is gone: `templateKey` is no longer set in BrowserHive's environment, or `<data-dir>/admin/template.key` was deleted, or the data directory was copied without it. BrowserHive never creates a new key over existing files, so nothing is silently lost. Until you act, checkpoints and versions are skipped and restores are refused; template browsers and their sessions keep running. Set `templateKey` (`BROWSERHIVE_TEMPLATE_KEY`) to the key that wrote the files, or restore the key file from your backup, and restart. `browserhive doctor` shows this as a failed `template key` check. If the key is lost for good, the encrypted files cannot be recovered. To start over, stop BrowserHive and delete the `*.state.enc` files under every `templates/<id>/versions/`; at the next start BrowserHive creates a new key file, and the old versions show as unreadable. The templates' live profiles, and so their sign-ins, are not affected.

**[`TEMPLATE_KEY_MISMATCH`](../reference/errors.md#TEMPLATE_KEY_MISMATCH), or versions marked unreadable**
Some files were written with a key BrowserHive does not hold: typically `templateKey` was changed without [rotating](templates.md#rotating-the-key), or a template directory was copied from another installation. `templates versions <name>` marks them `no` under READABLE, and restoring one answers `409` [`TEMPLATE_VERSION_UNREADABLE`](../reference/errors.md#TEMPLATE_VERSION_UNREADABLE). Give the key that wrote them as `templateKeyPrevious` and restart: they become readable. Then, with the server stopped, run `browserhive templates rekey --oldKeyEnv BROWSERHIVE_TEMPLATE_KEY_PREVIOUS` and remove `templateKeyPrevious`. A version is also unreadable when its file is missing (for example after restoring an older database backup) or fails authentication (altered, truncated, or moved from another template or version); such a file cannot be recovered.

**[`TEMPLATE_CHECKPOINT_FAILED`](../reference/errors.md#TEMPLATE_CHECKPOINT_FAILED)**
A checkpoint or version could not be written: the disk is full, a permission is wrong, or the browser closed while its state was read. The previous file and its version row are unchanged. Free disk space or fix the permissions of `<data-dir>/templates/<id>/` (`browserhive doctor` checks them); the next checkpoint retries on its own and clears the warning.

**[`TEMPLATE_CHECKPOINT_TOO_LARGE`](../reference/errors.md#TEMPLATE_CHECKPOINT_TOO_LARGE)**
A template's state is over the 64 MiB cap of a checkpoint or version, so the IndexedDB data of the largest origins (named in the warning) was left out of the encrypted copy. The live browser still has it; only a restore of that copy lacks it. If the template does not need those origins, [remove their sign-in](templates.md#unlisted-sign-ins); otherwise accept that restores leave their IndexedDB data out.

**Sessions get [`SESSION_RESOURCE_LIMIT`](../reference/errors.md#SESSION_RESOURCE_LIMIT), or a template's browser restarts on its own**
The template's browser used more memory than `templateRecycleRss` (default `3GiB`). BrowserHive acted on the session whose pages hold the most JavaScript memory: it closed that session's largest background tab (or nothing, when it had only its active tab) and warned it; a minute later, still over the limit, it closed all of that session's tabs; when the browser was still above the limit 5 minutes later, it restarted the browser, giving sessions one minute to finish. On Linux the memory is PSS (shown as `rss_bytes`). Have agents close pages they no longer need, lower the template's `max_concurrent`, or raise `templateRecycleRss` on a machine with more memory. `templates show <name>` shows the browser's current memory.

**A restore or seed waits, or agents get [`TEMPLATE_UNAVAILABLE`](../reference/errors.md#TEMPLATE_UNAVAILABLE) during it**
A restore waits for the template's sessions to end, up to `templateDrainTimeout` (default `15m`), and launches answer `TEMPLATE_UNAVAILABLE` (`restarting`) until it finishes. Pass `--forceClose` to close the sessions at once. Ctrl+C only stops the command from waiting; `GET /api/v1/templates/operations/{operation_id}` shows how the operation ended.

**`templates rekey` refuses with [`DATA_DIR_LOCKED`](../reference/errors.md#DATA_DIR_LOCKED)**
A server is using the data directory. Stop it, run `rekey`, then start it again.

## Dashboard

**"offline" or back at the login page** — the server restarted or your session expired (15 minutes idle, 8 hours total). Sign in again.

**"reconnecting…" for more than a minute** — the server is down or unreachable.

**Forgot the password** — stop the server and run `browserhive admin reset-password`.

**Live view is black or says "Screencast failed"** — the session is closed or crashed, or the screencast could not start; the panel shows the code.

**Takeover input is ignored** — input is only accepted while an attention request is open for that session ([`INPUT_NOT_PERMITTED`](../reference/errors.md#INPUT_NOT_PERMITTED)).

## The app says BrowserHive isn't running

Once you have opened the dashboard at an address, your browser keeps a small help page for it. When BrowserHive does not answer there, the installed app (or the browser tab) shows that page instead of an error. It checks again by itself (after 1 s, 2 s, then every 3 s while the window is visible) and opens the dashboard as soon as BrowserHive is ready. **Retry now** checks at once. Each command on the page has a **Copy** button. See [Install as an app](dashboard.md#install-as-an-app).

What each message means, and what to do:

| The page says | What happened | Fix |
|---|---|---|
| **BrowserHive isn't running** | Nothing listens on this port on this computer. | Start it with `browserhive --admin` (the page adds `--port` when you use another one). If it was started by an MCP client, a service manager or a container, start it the way you usually do. `browserhive doctor` checks the setup. |
| **Can't reach BrowserHive** | Nothing answered at a remote address. | Check this device's network, any tunnel or proxy in between, and that BrowserHive runs on the other machine. Run the commands there. |
| **This device is offline** | The browser reports no network. | Reconnect; the page checks again by itself. |
| **BrowserHive isn't responding** | Something accepted the connection but sent nothing back within 5 seconds. | BrowserHive is stuck or overloaded: restart it. If it still hangs, read its log (see [Logs](#logs)) and run `browserhive doctor`. |
| **BrowserHive is starting** | BrowserHive answers but is not ready yet. | Wait: the dashboard opens by itself. If it stays here, `browserhive doctor` says why. |
| **BrowserHive is unreachable behind …** | A proxy or tunnel (nginx, Caddy, Cloudflare) answered with an error because BrowserHive behind it did not. | Check that BrowserHive runs and that the proxy points at its address and port (`browserhive config show`). |
| **BrowserHive turned this request away** | BrowserHive runs, but refused the address you used (for example HTTP 421). | Allow the new name with `--allowedHosts`, set `--publicUrl`, or open the address the startup banner prints. |
| **Another program is using this address** | A different program answers on this port. | If BrowserHive moved to another port, open that address and install the app from there. Use the port commands on the page to see what holds the port. |
| **BrowserHive answers, but the dashboard didn't load** | BrowserHive is ready, but the page reloaded three times within a minute without reaching the dashboard (or the browser blocks this site's storage), so it stopped reloading by itself. | Click **Reload**. If it comes back, restart BrowserHive and check `browserhive doctor`. |

**Forget this address** removes the help page from this address: from then on the browser shows its normal error page when nothing answers. The help page comes back the next time you open the dashboard there. The page also forgets an address by itself when a different program's web page answers on it.

To remove it by hand, open the browser's developer tools, then **Application › Service workers › Unregister**, or clear the site data for the address in the browser's settings.

The page stores only BrowserHive's public page files (the help page, its script, styles and fonts), never anything you see after signing in.

## Notifications

**A notification did not reach my phone** — open **Notifications → Delivery log**: every row that was not delivered says why in a sentence (filtered by the channel's rules, quiet hours, the channel was paused, the platform refused the token, …). `browserhive channels test <name>` sends a real test message and prints the platform's answer. See [the delivery log](notifications.md#delivery-log).

**The channel shows a variable as missing, or `doctor` says it is not set** — a channel stores only the name of the environment variable that holds its token. Set it in the environment of the process that runs BrowserHive (the shell, a systemd `Environment=` line, `docker run -e`) and restart. See [Channels](notifications.md#channels).

**A channel is marked broken** — five sends in a row failed, so its deliveries paused. Fix the cause shown on the card and in the delivery log, then resume the channel.

**Links in a notification do not open on my phone** — they point at this computer until you set `publicUrl`. The System page and `browserhive doctor` check whether it reaches this BrowserHive. See [Public address](notifications.md#public-address).

**Discord buttons say "This interaction failed", or the bot is offline** — see [Troubleshooting Discord bot mode](notifications.md#troubleshooting-discord-bot-mode).

**No digest arrived** — a period with no activity sends nothing, and the delivery log says *nothing happened in the period*. If BrowserHive was off at the scheduled time, only the most recent missed digest is sent when it starts, marked late. See [Daily digests and anomaly alerts](notifications.md#daily-digests-and-anomaly-alerts).

## MCP clients

**401 on `/mcp`** — `--auth token` is on and the client sent no token or a revoked one. See [MCP clients](mcp-clients.md#authentication-tokens).

**stdio client hangs or reports invalid JSON** — something is writing to stdout. BrowserHive never does under stdio; check wrapper scripts. Use absolute paths to `bun` and `browserhive` in desktop apps that do not inherit your shell's `PATH`.

**`request_attention` returns `ATTENTION_REQUIRES_HTTP`** — you are on stdio. Use the HTTP transport with `--admin`.

## Logs

- `--logLevel debug`, or per module: `--logLevel info,sessions=debug`. You can also change the level at runtime from the System page.
- `--logFormat json` for log collectors; JSON logs go to stderr.
- The dashboard's Logs page tails the last 5,000 records with filters.
