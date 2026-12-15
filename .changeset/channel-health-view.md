---
"browserhive": patch
---

Notification channels: the dashboard, `GET /channels` and `browserhive channels list` show a channel's last error, last failure and last success as soon as a delivery records them (they stayed empty until the next restart, so a broken channel never said why).
