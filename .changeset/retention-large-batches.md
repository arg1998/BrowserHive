---
"browserhive": patch
---

Retention no longer fails when more than about 16 000 screenshots or empty sessions expire in one pass (a first pass after a long stop, or a lowered `retentionDays`). The step used to fail on every pass while the tool-call cleanup removed the screenshot rows, so their image files were never deleted. Screenshots and sessions are now moved to the deletion queue in batches of 1 000.
