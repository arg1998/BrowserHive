---
"browserhive": patch
---

Revoking an API token now closes the dashboard WebSocket connections it opened (close code 4401), and a connection whose token expires is closed at its next message. Before, a socket opened with a token kept receiving live events and could still send commands (screencast, input, `logs.tail`) after the token was revoked or expired, although every REST and `/mcp` request with it was refused.
