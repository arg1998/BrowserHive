---
"browserhive": patch
---

`backupsKeep` above 5 now takes effect. The server pruned the backups folder to 5 files whenever it migrated the database at startup, before applying `backupsKeep`, so older backups beyond the fifth were deleted on every upgrade whatever the setting. The pre-migration backup and every backup the server writes now keep `backupsKeep` files.
