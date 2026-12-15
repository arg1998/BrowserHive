---
"browserhive": patch
---

Site pack registry: a signed `keys.json` or `index.json` whose `expires`, `issued_at` or online-key
`not_after` is not a real date (for example month 13) is now refused as malformed. Before, such a
date could not be compared, so the file was treated as never expiring.
