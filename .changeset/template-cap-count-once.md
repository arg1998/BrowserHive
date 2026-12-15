---
"browserhive": patch
---

Session templates: a launch that was still starting no longer counted twice toward the template's
`max_concurrent`, so a second agent launching while the first was opening the browser is no longer
refused with `TEMPLATE_BUSY` below the cap.
