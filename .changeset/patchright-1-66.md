---
"browserhive": patch
---

The bundled browser is now Chromium 160 (Chrome for Testing 160.0.8195.19, from Patchright 1.66.0; it was Chromium 153 from Patchright 1.63.0). Run `browserhive init` after upgrading to download it; the previous build is no longer used.

- Patchright 1.66 no longer passes `--disable-background-timer-throttling`, `--disable-backgrounding-occluded-windows` and `--disable-renderer-backgrounding` to the browser. BrowserHive now passes them itself on every launch, so background tabs, minimized windows and template browsers keep running at full speed as before (without them every template browser failed to start).
- Patchright 1.66 keeps Chromium's `MediaRouter` and `ThirdPartyStoragePartitioning` features on, as in a regular Chrome; stealth sessions, which repeat Patchright's `--disable-features` list, now do the same.
- Real CORS preflights in routed sessions (D-66) are verified on Patchright 1.66.
- Driver changes visible to agents: `snapshot` marks required form controls with `[required]` and leaves out text the browser does not render; `set_cookies` with a `url` scopes a cookie to the URL's directory without its trailing slash (`/api` for `https://example.com/api/login`), and `get_cookies` with `urls` follows RFC 6265 path and host matching; clicks and fills wait for an element to stop being `inert`.
