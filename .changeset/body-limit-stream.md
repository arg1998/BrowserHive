---
"browserhive": patch
---

The admin API stops reading a request body as soon as it passes the route's size limit. A body sent without `Content-Length` (chunked) used to be read whole, up to Bun's 128 MiB request cap, before the 413 `PAYLOAD_TOO_LARGE`; on `/auth/login`, which needs no credential and allows 64 KiB, each such request could make the server hold over 100 MiB (measured: 100 MB upload, about 150 MB more memory). It now answers 413 after the first bytes over the limit.
