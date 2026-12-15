---
"browserhive": patch
---

`go_back` and `go_forward` with `timeout: 0` wait without a limit, as every other tool does. Before, they answered `NAVIGATION_TIMEOUT` ("did not finish within 0 ms") as soon as the page took longer than a moment to load.
