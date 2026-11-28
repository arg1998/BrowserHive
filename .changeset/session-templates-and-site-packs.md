---
"browserhive": minor
---

BrowserHive 0.3.0 adds session templates and site packs: you sign in to a site once, and agents start their sessions already signed in, without ever seeing your password or cookies.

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
