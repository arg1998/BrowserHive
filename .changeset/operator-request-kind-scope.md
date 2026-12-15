---
"browserhive": patch
---

`/attention/{id}/resolve` and `/attention/bulk` settle only attention requests and security intercepts, and `/vault/confirm/{id}/resolve` and `/vault/confirm/bulk` only vault confirmations; an id of another kind answers 404, so an operator token scoped to one cannot decide the other.
