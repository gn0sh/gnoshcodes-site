# Code review: Print Desk M1 (afe2444)

Reviewer: code-reviewer (opus/high), 2026-12-03. Preflight reproduced: 287 tests, 266 pass, 0 fail, 1 skipped, 20 todo.

**Verdict: REQUEST CHANGES** (1 must-fix).

| # | Sev | Where | Key | Problem | Fix |
|---|---|---|---|---|---|
| 1 | must-fix | src/sheet.gs:134-135; tickets.gs:132,133,144,216,531 | `print-desk-row-identity/stale-row-number` | Row numbers trusted after slow/unlocked steps; a sort of the tickets tab writes another ticket's `sys_folder_id`, which B8's purge would trash | `setCellByKey_(keyHeader, keyValue, rowHint, header, value)`: verify key at hint, else re-find, else log `ROW_MOVED` and skip; use for every write after a read; test that reverses rows mid-flow |
| 2 | should-fix | src/mail.gs:57-114 | `print-desk-mail/double-send` | Inline send and tick can both send a `pending` row | Claim under lock (`pending`→`sending` + time) before send; stale `sending` treated as pending |
| 3 | should-fix | src/gate.gs:84-85 | `print-desk-gate/desk-open-fail-open` | Only exact `false` closes the desk | Fail closed: anything but unset/blank/`true` closes; tests |
| 4 | should-fix | appsscript.json:3, src/drive.gs | `print-desk-platform/drive-api-enabled` | Drive REST via UrlFetch may 403 unless the Drive API is enabled for the script project (unverified, medium) | Add to platform facts + R1 check + README step, or `enabledAdvancedServices` Drive v3 (security to confirm) |
| 5 | nit | arch §7, §6.2 | `print-desk-gate/desk-open-semantics` | `DESK_OPEN=false` pauses sessions (revive on reopen within 2 h); ticket.get/reply stay live | Document; name archiving the deployment as the full stop in D2 |
| 6 | nit | desk js/submit.js:19-28 | `print-desk-web/ticket-link-check` | localhost http exception acceptable | Prefer `u.origin === location.origin` and path = `ticket.html` |
| 7 | nit | desk js/form.js:444 | — | Replay success names the newly typed email | Say "the address on your request" when `replayed` |
| 8 | nit | src/tickets.gs:48-51 | — | `sameEmailToday` formats every row's date | Skip rows older than 36 h first |
| 9 | nit | setup | — | `@` format only on existing grid rows | Add to R1 checks |

Checked and sound: router/INTERNAL logging; gate order, constant-time compare, lockout window and email limits, weak-PIN rules, session keys, lock release in `finally`; submit replay, counter, email/day, `sys_email_sig`, template without requester text; links HMAC order vs §10 vector, uniform not-found; ticket view caps and hidden rows; reply dedupe; sheet escaping, `@` format, checkbox validation, log allowlist; V8 compatibility; frontend sinks, `?api=`, dev-only CSP, frame-buster; publish allowlist. Harness can't show true interleaving, so 1 and 2 are invisible to tests.

## Delta re-review at 705ebdb: APPROVE
Closed: 1 (setByKey/readByKey/locate, integrity tests prove it), 2 (claim under lock), 3, 6, 7, 8. Open: 4 accepted as unverified fact F14 (R1 + README fallback); 5 wording (arch still says closing "ends" sessions; it pauses them). New nit: outbox delivery is at-least-once after a crash between send and mark; fix wording in arch §14 and mail.gs or accept.
