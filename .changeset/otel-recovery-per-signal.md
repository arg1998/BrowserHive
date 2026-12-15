---
"browserhive": patch
---

An OpenTelemetry signal that keeps failing to export stays on the System page's degradations when another signal recovers. Before, the first signal to export again (for example traces after a collector restart) resolved every `OTEL_EXPORT_FAILED` row, including the one of a signal still failing (logs refused by a collector without a logs pipeline), and that failure was never reported again.
