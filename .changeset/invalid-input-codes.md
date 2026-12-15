---
"browserhive": patch
---

Arguments the browser refuses are `INVALID_ARGUMENTS` naming the argument, not `INTERNAL_ERROR`: a selector that does not parse in `click`, `type_text`, `fill`, `press_key`, `hover`, `select_option`, `scroll`, `drag_and_drop` (`source_selector` or `target_selector`), `wait_for_selector` and `upload_file`, an unknown `press_key` key name, and a `screenshot` `clip` that is empty or outside the page. The reading tools already answered this way for selectors.
