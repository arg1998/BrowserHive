---
"browserhive": patch
---

Notification screenshots older than 7 days are pruned 2 minutes after start and then every 6 hours; the first prune used to wait 6 hours, so a server restarted more often (a stdio server, a laptop) never deleted them.
