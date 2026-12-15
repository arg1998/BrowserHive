---
"browserhive": patch
---

vault_fill types a credential only into fields whose document is on the entry's allowed origins, checked again right before each value: a page that navigated elsewhere after the origin check, or a selector that reaches into a frame on another origin, now answers `origin_mismatch` and receives nothing.
