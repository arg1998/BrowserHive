---
"browserhive": patch
---

`download_file` reports why the click failed when its `trigger_selector` cannot be clicked: `DOWNLOAD_FAILED` with `could not click "<selector>": click: Timeout 30000ms exceeded.` instead of `waitForEvent: Timeout … waiting for event "download"`. Both waits shared the timeout and the download wait usually ran out first (8 of 10 calls measured), which hid that the selector matched nothing. The error code is unchanged.

The tool reference now lists `PAGE_CLOSED` and `BROWSER_CRASHED` for the tools that can return them: every tool that acts on a tab through the browser (navigation, interaction, inspection, waits, `new_tab`, `switch_tab`, `set_viewport`, `upload_file`), and `BROWSER_CRASHED` for `launch_session`, `get_cookies`, `set_cookies` and `set_extra_http_headers`. Documentation only: what the tools return is unchanged.
