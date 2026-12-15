---
"browserhive": patch
---

A session's lease stays paused until its last open operator request settles. With two requests open on one session (an attention request beside a vault confirm or a site check), settling the first one resumed the lease and showed the session as live again, so the lease could expire and the session be closed while the operator was still working on the other request.
