# Code review: Print Desk M3 (961f040)

Reviewer: code-reviewer (opus/high), 2026-12-03. Tests reproduced: 392, 391 pass, 0 fail, 1 skipped. **Verdict: APPROVE WITH NITS** (no must-fix). Most serious: README steps may not match what Brian sees (S1, S2).

| # | Sev | Where | Key | Problem | Fix |
|---|---|---|---|---|---|
| S1 | should-fix | README.md:42, 59, 69 | `print-desk-readme/ui-names` | After `setup` writes properties, Script properties shows only **Edit script properties**; **Add script property** appears after it (unverified live) | Steps: Edit script properties → Add script property → Save script properties |
| S2 | should-fix | README.md:28-37; src/setup.gs:7 | `print-desk-readme/consent` | Consent screen may show per-scope checkboxes; link text is "Go to Untitled project (unsafe)" | README: tick Select all, real link text; `ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL)` first in `setup()` |
| S3 | should-fix | src/digest.gs:211-228 | `print-desk-digest/at-most-hourly` | `LAST_DIGEST_AT` stamped last; a failed mark resends every tick until the owner cap is spent | Stamp `LAST_DIGEST_AT` first |
| N1 | nit | README.md:50 | — | New version steps omit `appsscript.json` | Add it |
| N2 | nit | README.md:21 | — | GitHub "Copy raw file" is an icon | "the copy icon at the top right of the code" |
| N3 | nit | docs/tasks/print-desk.md:62 | — | R1 row omits F15 (`e.user`) | Add F15 |
| N4 | nit | src/daily.gs:279 | — | Sharing alert queues a row nightly with no dedupe | Skip while one is pending |
| N5 | nit | src/triggers.gs:53 | — | Misleading `JOB_BUDGET stopped during outbox` | Fix message |
| N6 | nit | test mocks; dev/server.mjs | — | `driveListChildren_` paging untested; dev endpoints send ACAO * (dev-only) | Add a paging test |

Checked and sound: tick guard and stale limit vs 6-min cap; status emails at most once; desk sig re-checked at send; onOwnerEdit owner-only single-row, blank `e.user` signs nothing; purge day 59/60; staging sweep from Drive listing; bottom-up trims; storage pause hysteresis; uploads.gs merge; manifest six scopes + Drive service.
