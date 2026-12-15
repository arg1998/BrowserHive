---
"browserhive": patch
---

Session templates: **Restart browser** (and `host/start`, `host/restart`) on a template whose
browser crashed now starts it at once. Before, it answered `TEMPLATE_UNAVAILABLE` until the
restart backoff (up to almost 7 minutes) ran out, although the dashboard offers the action.
