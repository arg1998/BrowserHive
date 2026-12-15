---
"browserhive": patch
---

Notification deliveries: a platform `Retry-After` longer than a delivery's 24-hour lifetime now ends the delivery as `dead` (`expired`) at once instead of leaving it `retrying` for years.
