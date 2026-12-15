---
"browserhive": patch
---

`browserhive db restore <file>` no longer deletes the database when the file named is the database in use (or a link to it): the file is staged before the current one is removed.
