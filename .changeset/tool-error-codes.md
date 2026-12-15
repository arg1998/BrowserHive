---
"browserhive": patch
---

Tools report the right error when a page navigates or closes under a call.

- `evaluate` whose page navigates while it runs answers `SCRIPT_ERROR` ("Execution context was destroyed, most likely because of a navigation"), not `BROWSER_CRASHED`, which told agents to abandon a healthy session.
- A tool call whose tab closes under it (a popup closing itself, a tab closed by another call) answers `PAGE_CLOSED` with that tab's id, not `BROWSER_CRASHED`, also when the call named no `tab_id`.
- `navigate` and `new_tab` keep a navigation failure's own code: a navigation the page interrupts with one of its own is `NAVIGATION_FAILED` (`interrupted by another navigation`), and only a failed download save is `DOWNLOAD_FAILED`. Before, every navigation failure BrowserHive did not recognize came back as `DOWNLOAD_FAILED`.
- `wait_for_url` with a `pattern` or `flags` that is not a valid regular expression answers `INVALID_ARGUMENTS` on that field instead of `INTERNAL_ERROR`.
