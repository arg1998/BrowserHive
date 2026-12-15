# Stealth

Stealth makes a BrowserHive session report what a real Chrome on your machine would report, and optionally makes input look hand-made. It is **not** invisibility. This page says what it does, what it does not do, and where the ceilings are.

The principle: **assert nothing rather than assert something wrong.** BrowserHive never invents an operating system, GPU, timezone or location. Everything it presents is derived from the real host.

Every session runs on [Patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright), a patched build of Playwright that hides the automation control plane. It is BrowserHive's only browser driver since 0.3.0; there is no setting to choose another one.

## Levels

| `--stealth` | What you get |
|---|---|
| `off` | No BrowserHive stealth: no identity override, no fingerprint, no human-like input. The session still runs on Patchright ([what that leaves](#what-off-still-includes)). |
| `standard` (default) | The full Chromium binary in new-headless mode, automation flags removed, and a coherent identity applied through the DevTools protocol. |
| `max` | `standard` plus a display fingerprint (`fingerprint` defaults to `true`). |

Related keys:

| Key | Default | Effect |
|---|---|---|
| `--fingerprint` | `true` only with `max` | Coherent screen and window geometry per session. Requires `standard` or `max`. |
| `--humanize` | `false` | Human-like pointer paths and typing rhythm. Requires `standard` or `max`. |
| `--defaultHeadless` | `true` | Default for `launch_session` `headless`. |
| `--defaultChannel` | `chromium` | Default browser: `chromium`, `chrome` or `edge`. |

An agent can override `stealth`, `fingerprint`, `humanize`, `headless` and `channel` per session in [`launch_session`](../reference/tools.md#launch_session). The dashboard's **Identity** tab shows what each session actually presents, and `list_sessions` / `session_info` return it as `identity`.

## What `standard` does

- **Real browser binary.** `chromium` runs the full Chromium build, never the stripped headless shell. That restores `window.chrome`, plugins, MIME types, the PDF viewer flag and hardware WebGL.
- **Automation signals removed.** `navigator.webdriver` is `false`; the `--enable-automation` switch is not passed.
- **Patchright** patches the remaining automation leaks at launch. `evaluate` still runs in the page's main world.
- **One coherent identity**, set through the DevTools protocol on every page, including new tabs and popups before their first request:
  - User agent: the real one, with `HeadlessChrome` rewritten to `Chrome`.
  - Client hints: brands `Chromium` and `Google Chrome` with the real version, platform and architecture from the host, platform version from the OS release.
  - `Accept-Language` from the host locale (`en-CA` → `en-CA,en`), and `navigator.deviceMemory` when the browser would report none.
- **Locale and timezone** from the host (`LC_ALL`, `LANG`, the system timezone). No coordinates are ever set.
- **Sandboxed frames share their page's process.** Chromium normally runs a sandboxed frame without `allow-same-origin` (such as a `srcdoc` frame with `sandbox="allow-scripts"`) in a process of its own, and nothing can run in such a frame before its own script does, so it would show the browser's own identity next to the page's (`HeadlessChrome`, other brands, another screen size). A stealth session therefore keeps these frames in the process of the page that embeds them (Chromium's `IsolateSandboxedIframes` turned off), and they present the same identity as the page, nested ones too. That weakens the isolation between a sandboxed frame and its page, and a site could in principle notice the shared process (for example by timing a busy frame); frames from other sites keep their own processes. BrowserHive puts a consistent identity first here. With stealth `off`, Chromium's default stays. (A `--disable-features` switch of your own is refused by the [launch-argument guard](#launch-argument-guard).)
- `set_extra_http_headers` refuses to change `user-agent`, `accept-language` and `sec-ch-ua*` on stealth sessions, so the identity stays consistent.

## What `off` still includes

`--stealth off` turns off everything BrowserHive adds: the identity override, the display fingerprint, the `deviceMemory` fix, human-like input and BrowserHive's own launch flags. It does not switch to another driver, because there is none. What Patchright itself does stays on:

- `navigator.webdriver` is `false` (Patchright passes `--disable-blink-features=AutomationControlled` and drops `--enable-automation` by default).
- Page scripts run without the DevTools `Runtime.enable` call that detectors look for.
- Pages' `console` messages and uncaught page errors are not reported: Patchright never enables the console and runtime domains. This holds at every stealth level.
- Closed shadow roots are reachable by selectors.
- Chromium's popup blocker stays on (Patchright does not pass `--disable-popup-blocking`): a page opens a popup only from a user gesture such as a click, like a normal browser.

A headless session with `off` still reports `HeadlessChrome` in its user agent; rewriting it is part of the identity override. Use `off` when you want a browser without BrowserHive's patches, for example to compare what a site sees.

## Which browser

The browser a session runs in matters as much as the patches applied to it. Three channels are available ([Installation: choosing the browser](installation.md#choosing-the-browser)):

- **`chromium`** (default): the Chrome for Testing build BrowserHive downloads and pins. It is identical everywhere and needs nothing installed, but it reports its pinned full version (for example `160.0.8195.19`), a build real users may not be running.
- **`chrome`**: the Google Chrome installed on the machine, at the version real users run. **This is the recommended setup for stealth** (Patchright recommends the same). On Ubuntu 23.10+ it is also the browser that can use Chromium's sandbox.
- **`edge`**: the installed Microsoft Edge. Under stealth it presents itself as Microsoft Edge, with the client hints real Edge sends.

BrowserHive **never fakes the browser version**: the client-hint version list is the real engine's. With real Chrome the brands read `Not_A Brand, Chromium, Google Chrome` exactly as Chrome's own do (`Google Chrome` appears once).

**Version drift.** An installed Chrome updates itself and can move ahead of the Chromium build a BrowserHive release was tested with. `browserhive doctor` warns when the browser you use is more than one major version ahead ("update BrowserHive, or use the bundled Chromium"), and a weekly job in BrowserHive's own CI runs the whole browser test suite against current stable Chrome to catch drift early.

The sandbox does not change what a page sees: sessions with and without Chromium's sandbox report identical signals (measured on Linux, macOS and Windows for all three channels).

## What `fingerprint` adds

A believable screen for headless sessions: a display size from a catalogue that matches the host OS family (for example 1512×982 at 2× on macOS, 1920×1080 on Windows and Linux; never Playwright's default 1280×720), with a window size and position derived from it so that `innerHeight < outerHeight ≤ availHeight ≤ screen.height` always holds. The patched getters report themselves as native code.

It is seeded per session. A profile saved with `save_full_profile` keeps its seed, so restoring it brings back the same screen with the same cookies. Hardware concurrency, WebGL vendor and renderer, canvas, audio and fonts are left native on purpose: they are cross-checkable against the real GPU.

Downgrades, each recorded as a session warning:

- A headed session gets locale and timezone only, because its window is really on screen.
- A caller-supplied `viewport` keeps the geometry unasserted ([`VIEWPORT_OVERRIDE_UNASSERTED`](../reference/errors.md#VIEWPORT_OVERRIDE_UNASSERTED)).
- A proxy passed in `launch_options` or `context_options` disables the host locale and timezone, because host values over someone else's exit IP are worse than none ([`BYO_PROXY_UNSEEDED`](../reference/errors.md#BYO_PROXY_UNSEEDED)).
- A caller-supplied `locale` or `timezoneId` is honoured.

If applying the identity fails, the session continues without it and records [`STEALTH_INIT_FAILED`](../reference/errors.md#STEALTH_INIT_FAILED).

## What `humanize` adds

With `humanize` on, BrowserHive drives the browser the way a person does. There is nothing to configure and nothing changes for agents: the tools take the same arguments and return the same results.

- **Pointer.** `click`, `hover` and `type_text` move the pointer along curved paths with overshoot and Fitts-law timing, rest on the target for a moment before pressing, and hold the press. A target below the visible part of the page is brought into view with the mouse wheel first, as a person would scroll to it, instead of jumping there.
- **Keys.** `type_text`, `fill` and vault typing type with varied intervals, word pauses and occasional corrected typos, and every key is held down for a human length of time (`press_key` too). `fill` clicks the field, selects what it holds and types the new value; fields that are not text (dates, colours, ranges, files) are filled natively, and so are values that typing would change (a line break into a one-line field, text into a number field).
- **Scrolling.** `scroll` turns the mouse wheel in every mode (`by`, `to`, `selector`), in fixed notches the size of a real wheel's, in short bursts. Very long scrolls (over 60 notches) finish natively. `behavior: smooth` does not apply.
- **Approach.** `select_option` and `drag_and_drop` move the pointer onto the element first; the choice in the select list and the drag itself stay native.
- **Reading between calls.** While the agent is thinking between two calls, the session keeps "reading" the page: the pointer follows lines of text, drifts and rests, and now and then the wheel scrolls up a little to re-read and comes back down. Before the agent's next call, BrowserHive puts the page back where the agent left it: the scroll offset (to within 2 px). The pointer stays where it is, as a person's hand would. This reading never clicks a link or a button, never types, and never moves focus. It stays still on a page with an open menu, a dialog or a focused field (only tiny movements of the hand), keeps a menu the agent hovered open, never scrolls below where the agent left the page, and stops as soon as an operator takes over the live view, the session waits for an operator, or a window of the session is restored by hand. A call that follows idle reading can start a little later while the offset is put back (about 0.2 s typically, a few seconds at most).

It is seeded per session, so each session has one consistent "hand". Long text (over 400 characters) and calls whose timeout budget is too small fall back to native input, so timeouts keep working. `upload_file` stays native.

## Launch-argument guard

To protect isolation, `launch_options.args` may not contain `--user-data-dir`, `--profile-directory`, `--disk-cache-dir`, `--no-sandbox`, `--disable-setuid-sandbox`, `--disable-web-security`, `--disable-site-isolation-trials`, `--disable-features`, `--single-process`, `--no-zygote` or the remote-debugging switches. Every spelling Chromium accepts counts: a single `-` or a `/` instead of `--`, and any letter case (`-no-sandbox`, `/User-Data-Dir=…`). A bare `--` is refused too. `chromiumSandbox: false`, `env`, `downloadsPath` and `recordVideo` are refused too, and so is `ignoreDefaultArgs` unless it only drops `--enable-automation` (`true`, which drops every default, is refused): Playwright's default arguments include the managed profile directory, the debugging pipe, the proxy settings and the sandbox switch. (`chromiumSandbox: true` is allowed: it requires the sandbox for that session; the operator's `--sandbox` setting decides otherwise, see [Security](security.md#the-browser-sandbox).) Violations fail with [`UNSAFE_LAUNCH_ARG`](../reference/errors.md#UNSAFE_LAUNCH_ARG). An `executablePath` override is allowed but disables channel routing ([`EXECUTABLE_PATH_OVERRIDE`](../reference/errors.md#EXECUTABLE_PATH_OVERRIDE)).

## Proxies

There is no managed proxy support. Bring your own through Playwright's options:

```jsonc
launch_session({
  "slug": "geo",
  "launch_options": { "proxy": { "server": "http://proxy.example:3128", "username": "u", "password": "p" } }
})
```

Loopback and private network ranges are always bypassed so local tooling never goes through the proxy. The session records a `proxy_label` (never credentials). Chromium's raw proxy switches are also accepted in `args`. A managed pool with rotation and exit-IP geolocation is planned; the configuration key `proxy` is reserved for it and rejected today.

## Session templates: one pinned identity

A [session template](templates.md) is one person on one device, so its identity is pinned instead of chosen per session:

- **Fixed at creation:** the fingerprint seed, the locale and languages, the time zone, and coordinates only if you give them. With a proxy, the locale and time zone must be given explicitly so they match the proxy's country. A different identity is a different template.
- **Recorded at the first start, never faked:** the Chrome version, user agent, client hints, screen and window size. A later Chrome update is recorded as identity drift; launches continue.
- **The same for every session of the template.** Every session shares the template's browser, its fingerprint, its IP address and its cookies; a launch with a different `stealth` or `fingerprint` is refused, and `channel` and `headless` are ignored ([options a template fixes](templates.md#options-a-template-fixes)).
- **Site packs can ask for more.** A site's [pack](site-packs.md) records the browser and headedness the site expects and whether location, time zone and language must stay pinned; these are shown when you add the site.

See [Identity](templates.md#identity) in the templates guide.

## Site pack stealth strategies

A site's [pack](site-packs.md#strategies) can select three stealth strategies. They change what the site sees of the whole template, because one template is one device:

- **`stealth-profile`** sets a floor: the template's **Hide automation** level must be at least `min_level` (`standard` by default, or `max`), and its fingerprint noise (**Consistent fingerprint**) must be on (`required`) or off (`forbidden`, for sites known to flag canvas and audio noise) unless the pack says `any`. A template below the floor of one of its sites cannot be created and cannot add or re-enable that site (`VALIDATION_FAILED`, issue codes `stealth_below_floor`, `fingerprint_required`, `fingerprint_forbidden`). The new-template wizard shows each site's needs on its card ("Needs stealth Max", "Fingerprint noise must be off") and lists them on the Identity step with one-click fixes. Stealth level and fingerprint are fixed for a template's life, so a new pack version that raises the floor above a template's settings cannot be applied (nor reverted to) until you turn the site off on that template (or create a new template that meets it); see [When a version raises the stealth floor](site-packs.md#when-a-version-raises-the-stealth-floor). `humanize: true` refuses nothing: it turns humanized pointer movement and typing on for the site's pages in every session.
- **`single-focus`**: a person has one tab in focus at a time. When several sessions of a template have the same site open, every page normally reports that it has focus, because BrowserHive keeps background pages rendering. With `single-focus`, only the site's page that the template's sessions acted on last keeps that emulated focus; the site's other pages report their real focus (`document.hasFocus()` is false and they get a `blur` event), and focus moves to a page when an agent acts on it. BrowserHive turns Chromium's focus emulation off for those pages through a second DevTools session, again after every navigation; on a headless template on Linux it also minimizes such a page's window, which pages cannot observe (sizes, visibility and animation timing stay the same). On headless templates on macOS and Windows, a page that once received a click keeps the window's real focus, so it can still report focus after another page took over; the template page shows this as a note on the site's card ("One focused tab is limited on this machine"). Headed windows are never touched. Unfocused pages still report `visibilityState: 'visible'`, so screenshots, the live view and timers keep working. A page the site itself reloads while unfocused reports focus for its first few milliseconds, then a `blur`. A page that leaves the site, or a pack update that drops the strategy, gets its focus back.
- **`webrtc-policy`**: WebRTC can reveal a browser's local and public IP addresses to a site even behind a proxy. A pack can select a policy for its site: `default_public_interface_only` (WebRTC uses only the default route's public interface; no local addresses) or `disable_non_proxied_udp` (no UDP unless it can go through the proxy; without a proxy WebRTC finds no direct path). While any enabled site of a template selects one, the template's browser runs with the strictest. BrowserHive sets it both as the Chrome switch `--force-webrtc-ip-handling-policy` and as the profile setting `webrtc.ip_handling_policy` (current Chrome honours only the profile setting; the headless shell only the switch), both from values built into BrowserHive. When the policy changes (a pack version applied or reverted, a pack enabled or disabled, a site added, enabled or disabled), a running template browser is restarted: new sessions wait while running ones finish (up to `templateDrainTimeout`), then it starts with the new policy; agents see the usual `TEMPLATE_UNAVAILABLE` with a retry. A change made while the template's browser is starting is applied as soon as it is running: the browser restarts once more with the new policy. Sites can observe a policy (fewer or no ICE candidates); one browser has one policy for all its sites, as one device would.

Canvas and audio noise cannot be switched per page inside one shared browser, so a pack expresses that need only through the floor.

## Minimized windows

[`headedWindows`](../reference/configuration.md#headedWindows) (default `minimized`) keeps the windows of headed sessions minimized, and a template's **Agent windows** does the same for its sessions. Measured on Linux (X11 with a window manager, Chromium 153), a page in a minimized window sees exactly what it sees in a normal background window:

- `document.visibilityState` is `visible` and `document.hasFocus()` is `true` (BrowserHive's focus emulation, as in every session);
- `window.screenX` / `screenY` keep the window's last normal position, and `outerWidth` / `outerHeight`, `innerWidth` / `innerHeight` and `screen.*` are unchanged;
- animation frames run at the display rate (about 60 per second) and timers are not throttled;
- minimizing and restoring fire no `visibilitychange`, `blur`, `focus` or `resize` event.

`new_tab` in such a session opens a new minimized window rather than a tab: a background tab of a minimized window reports `outerWidth` / `outerHeight` equal to its inner size, which a real window's front tab never does.

What differs is outside the page. On Linux, Chrome brings a window to the front and gives it the keyboard focus when a pointer is pressed in its page, also a click from an agent; while such a call runs, BrowserHive minimizes the window again every 40 ms, so after each press it can be in front for up to about 40 ms (measured: 2 or 3 samples at 13 ms during a 1.5 s call and during 2 s of typing). A popup is visible for up to about 0.1 s. Keys you type in that moment can reach the agent's page. A page that shows a JavaScript dialog brings its window up too, and BrowserHive leaves it up.

Not measured: Windows, where the system places minimized windows at -32000, -32000 and a page may read that as `screenX` / `screenY`; macOS; and Wayland compositors. Chrome's raise on a click is Linux code (Chromium source); on Windows and macOS clicks are not expected to raise a window, which was not measured either. If a site behaves differently with minimized windows there, set `headedWindows` to `normal` (and a template's Agent windows to Normal); ordinary background windows are what BrowserHive used before.

## Ceilings

These are known and documented, not bugs:

- **TLS fingerprints** (JA3/JA4) cannot be changed through the browser driver. They are already close to Chrome's.
- **Out-of-process iframes** are not covered by the user-agent override; cross-origin frames may report the raw user agent.
- **The hardest bot checks** (for example Cloudflare Turnstile in strict mode) can still detect DevTools-protocol automation and synthetic input. Use [human takeover](attention.md) for them.
- **Canvas, audio and font entropy** are the host's own: a stable identity tied to your machine, not a rotating one.
- **GREASE brand and platform version** are plausible values, not byte-exact copies of the installed Chrome (Edge sends its own).
- **Headless sessions render WebGL in software.** The reported WebGL renderer is SwiftShader on Linux even on a machine with a GPU ("Microsoft Basic Render Driver" on a Windows VM), so a headless session looks like one without a GPU. Headed sessions use the real GPU. The same for all three channels.
- **Headless sessions deny notification requests silently**: `Notification.requestPermission()` resolves `denied` after about 1.7 s without showing anything (both the bundled Chromium and Google Chrome). Before a request the Permissions API (`prompt`) and `Notification.permission` (`default`) agree.
- **Edge opens one extra page at launch.** To copy Edge's own client hints, a stealth Edge session loads one local page before it starts (nothing goes over the network). With a persistent profile it can show in that profile's history.
- **Without `--fingerprint`, headless sessions use Playwright's default 1280×720 screen**, a size real users rarely have. `--fingerprint` (on by default with `--stealth max`) picks a common display size instead.
- **WebAuthn and passkeys** cannot be replayed from saved state.
- **Firefox and WebKit** are not supported.

Stealth is a capability for legitimate automation of sites you are allowed to use. Respect their terms.
