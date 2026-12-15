---
"browserhive": patch
---

vault_fill types a credential only into fields on the entry's allowed origins. Right before each value it checks again that the page and the field's document are on an allowed origin, and it types into the exact element that check accepted instead of looking the selector up again. A page that moved to another origin after the origin check, or a selector that reaches into a frame on another origin, now answers `origin_mismatch` and receives nothing; a navigation that starts between that check and the typing answers `auth_failed` / `fill_failed` and the value is not typed into the new page. The audit row of an origin refusal names the origin where the page or field was (`field_origin`).
