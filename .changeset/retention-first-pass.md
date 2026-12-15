---
"browserhive": patch
---

Retention now runs its first pass two minutes after the server starts, then every 6 hours. The first pass used to wait a full 6 hours, so a server restarted more often than that (a stdio server lives only as long as its MCP client; a laptop that stops it every evening) never pruned anything: `retentionDays` and `retentionBytes` had no effect and the database kept growing.
