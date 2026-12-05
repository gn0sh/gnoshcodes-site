# Security review: Print Desk M1 (afe2444)

Reviewer: security-engineer (opus/high), 2026-12-03. **Verdict: OK WITH FOLLOW-UPS** (no critical/high/medium). Every S1 item assigned to B1-B3, B5, B6, F1-F6 is implemented in code; HTTPS enforcement (D1) still unverified.

| # | Sev | Location | Key | Problem | Fix |
|---|---|---|---|---|---|
| 1 | low | src/tickets.gs:126-145, :531 | `print-desk-sheet/row-drift` (same family as code review #1) | Row numbers reused after a Drive call / outside the lock | Find row by ticket number before each write; use in B7/B8 |
| 2 | low | src/mail.gs:57-114 | `print-desk-mail/double-send` | Inline send can race tick | Claim `pending`→`sending` under lock |
| 3 | low | src/tickets.gs:45-52 | `print-desk-mail/alias-cap` | +tag / Gmail-dot aliases bypass 1 ticket/address/day | Normalise for this check only (drop +tag; dots for gmail.com) |
| 4 | low | platform-facts; js/theme.js | `print-desk-web/framing-https` | Enforce HTTPS unverified | D2 release gate |
| 5 | low | index.html:5, ticket.html:5 | `print-desk-web/csp-connect` | connect-src allows any Apps Script app | At D2 pin to `https://script.google.com/macros/s/<ID>/exec` |
| 6 | low | tests, harness/services.mjs:121 | `print-desk-gate/lock-proof` | Nothing proves gate/counter writes happen under the lock | Props mock records lock state on writes to `GATE_*`, `DAY_COUNTERS`, `NEXT_TICKET`; assert |
| 7 | verify | src/setup.gs:125-128, triggers.gs:13 | `print-desk-lead/onedit-identity` | B7's onOwnerEdit must sign only Brian's own UI edits | Sign only when `e.user` is `OWNER_EMAIL`; test API edits never fire it |

Checked and sound: gate under one lock, lock before compare, constant-time SHA-256, weak PIN/closed handling, `health` silent; session key separation from `sig_` and `LINK_SECRET`, signature before parse, expiry; link test vector recomputed (`rW9VywiW3c54rn9k9Pv7tQ`), uniform not-found; escaping on every write path, Cf stripping; fixed templates, `sys_email_sig`, mail caps; log allowlist; scopes unchanged; no DOM sinks, https-only links, Trusted Types, frame-buster, `?api=` localhost only, sessionStorage only; no secrets in repo; dist reproducible.
