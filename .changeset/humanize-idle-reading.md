---
"browserhive": minor
---

Humanize now drives the browser more like a person (D-89). While an agent thinks between two calls, a humanized session keeps reading the page: the pointer follows lines of text, drifts and rests, and the wheel now and then scrolls up a little to re-read and comes back; before the agent's next call the scroll offset and any reading selection are put back. Off-screen targets are wheeled into view instead of jumping there, `scroll` uses the wheel in every mode with notches the size of a real wheel's, `fill` types into text fields, keys are held down for a human length of time, presses wait a moment on the target, and `select_option` and `drag_and_drop` move the pointer onto the element first. Agents see no new options.
