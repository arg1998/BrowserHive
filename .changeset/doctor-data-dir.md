---
"browserhive": patch
---

`browserhive doctor` checks the data directory you gave it (`--dataDir` or `BROWSERHIVE_DATA_DIR`) even when the configuration cannot be resolved. Before, a broken `--config` file (an unset `{env:…}` reference, invalid JSON) made it inspect the OS default data directory instead, reporting another installation's database, channels and disk.
