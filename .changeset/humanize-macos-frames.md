---
"browserhive": patch
---

Humanized clicks after a wheel scroll no longer miss their target on slow-rendering hosts (macOS): positions are read after the page has rendered the scroll, the press check follows a target that moved, and an element that never shows no longer waits the call's timeout twice.
