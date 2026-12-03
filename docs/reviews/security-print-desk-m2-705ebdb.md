# Security review: Print Desk M2 uploads (705ebdb)

Reviewer: security-engineer (opus/high), 2026-12-03. **Verdict: OK WITH FOLLOW-UPS** (no critical/high). Probe (not committed): 12 sessions each started a 25 MiB upload before sending bytes; all completed; day counter 300 MiB vs 100 MiB cap.

| # | Sev | Location | Key | Problem | Fix |
|---|---|---|---|---|---|
| 1 | med | uploads.gs:48-61, 134-138; arch §8.1.2 | `print-desk-upload/storage-fill` (2nd hit) | Day cap checked only at start against received bytes; chunks never re-check; unlimited sessions overshoot | In chunk step under lock, refuse `RATE_LIMITED{day}` when `uploadBytes + len > cap + LIMITS.sessionDeclaredBytes`, mark failed; N-session test; correct §8.1 overshoot claim |
| 2 | med | uploads.gs:48-61 | `print-desk-upload/start-flood` | Starts limited only per session (cache); abandoned starts cost a fetch, a row and a `UPLOAD_URI_*` property; ~2k fill Script Properties (~500 KB, verify) and break `NEXT_TICKET`/`DAY_COUNTERS` | Durable `uploadStarts` in `DAY_COUNTERS` under the lock, cap ~4 × tickets/day |
| 3 | low | uploads.gs:256-269 | `print-desk-upload/storage-fill` | Lock busy 10 s → accepted bytes logged, never counted | Pending-bytes in cache added on next lock, or count inside `receiveChunk_` under the mutex |
| 4 | low | uploads.gs:331-336, 283-300 | `print-desk-sheet/trust-boundary` | Purge/attach trust editable `drive_file_id` | B8: require staging folder as parent before delete |
| 5 | low | uploads.gs:50; upload.js | `print-desk-upload/restart-cap` | Failed starts' declared bytes block an honest restart | Refund `size_declared` on failure, or count only open/complete |

F14 recommendation: add `"dependencies":{"enabledAdvancedServices":[{"userSymbol":"Drive","serviceId":"drive","version":"v3"}]}` in the manifest file (Google: the API is enabled automatically when the service is added, [guide](https://developers.google.com/apps-script/guides/services/advanced)); scope effect unverified but no `Drive.*`/`DriveApp` calls and explicit `oauthScopes`. Add a dist test that scopes are unchanged and no such calls exist; at R1 Brian's consent screen must list exactly the six scopes; if R1 still 403s, add the service once in the UI.

Checked and sound: no Authorization on session-URI PUTs, URI from Drive `Location` only, prefix-checked, Properties-only, deleted after; no SSRF; 128-bit upload ids bound to session at 3 points; offsets from Drive 308 Range, exact chunk sizes, final size verified; mutex failure only duplicates a PUT; magic bytes before Drive; server MIME; name allowlist; EXIF scrub (client re-encodes anyway); errors carry code + status only.

## Delta re-review at d523ff8: OK WITH FOLLOW-UPS
Closed: #1, #2, #3 (reserve before PUT under lock; durable start count; busy lock sends nothing). #4: attach closed; purge handled in B8 (961f040: deletes from Drive's `_staging` listing, not the cell). #5 mostly closed; new low: `UPLOAD_FAILED` at start keeps the session's declared bytes, blocking an honest restart → refund session bytes/starts under the lock before throwing (day `uploadStarts` stays). Accepted tradeoff (manager, 2026-12-03): a PIN holder can use the 80 daily starts and block uploads for everyone that day; text-only requests still work; the PIN is shared only with people Brian trusts. Nit: `submit.js:73` formatting `res.resume ?{`.
