# Security review S1: Print Desk architecture (commit 73fac26)

Reviewer: security-engineer (opus/high), 2026-12-03. Design documents only; no code yet.

**Verdict: BLOCK until the high finding is written into the architecture.** B1, F1, D1, B3, B4 may proceed with the medium fixes added. Finding 1 must be fixed in §9, §11, §12.4 before B7 (`tick`) and before any Lead sweep. Critical 0, high 1, medium 5, low 9.

**Most serious:** the Lead (an AI with private-data access) reads untrusted requester text from the Sheet, and its output (`desk` rows, `ready_note`, `filament_cost`) reaches the requester automatically by email and on the ticket page. A crafted reply can make it leak other requesters' names and emails.

**Checked and sound:** PIN in Script Properties only, SHA-256 constant-time compare, lock checked before compare; sessions keyed on PIN hash, 2 h expiry, idempotent submit, server-side 15 s fill time; 128-bit HMAC ticket keys in the URL fragment with nonce revocation; uniform `TICKET_NOT_FOUND`; minimal OAuth scopes (`currentonly`, `drive.file`, `send_mail`); no SSRF (`modelLink` never fetched); upload extension + magic bytes, server MIME, EXIF stripped; no CSRF surface; `textContent` rendering; `?api=` localhost only; no-referrer meta. Public repo leaks only accepted items (desk path, `/exec` URL, logic, honeypot name).

| # | Sev | Location | Key | Problem | Fix |
|---|---|---|---|---|---|
| 1 | high | §12.4, §11 2-3, §9, §13 | `print-desk-lead/injection-exfil` | Requester text steers the Lead; output auto-reaches attacker | Only `desk` rows email/show; Lead writes `author=draft` only, Brian promotes. Same for `ready_note`/`filament_cost` (Lead proposes in a `note`). Lead sweeps limited to this Sheet (no Gmail, other Drive, artifacts, web). Lead never opens model files or `modelLink`. Cap outbound desk text ~2,000 chars |
| 2 | med | §9, §7.5, AC-2, AC-16 | `print-desk-mail/quota-burn` | Lockout emails + reply floods burn the 100/day quota | ≤1 lockout email/24 h; digest ≤ hourly; owner emails capped (~15/day) apart from requester budget; per-ticket reply cap (~10/day) |
| 3 | med | §9, §13 | `print-desk-mail/phish-relay` | PIN holder can send text of their choice from Brian's Gmail to any address | No requester text in emails: subject `Print desk #<n>`, fixed template + link; 1 ticket/day per email address |
| 4 | med | §11.1, AC-18, §5.1 | `print-desk-upload/storage-fill` | Trash counts against Brian's 15 GB shared with Gmail | Hard-DELETE unattached staging; daily cap ~100 MB; `daily` checks storage (verify under `drive.file`), closes uploads + alerts below 2 GB free |
| 5 | med | ADR §5, §7, §16 | `print-desk-gate/lockout-dos` | Public `/exec` URL: 5 POSTs/h keep gate locked; `health` reveals state; floods fill 30 concurrent executions | Accept, but sessions issued keep working while locked (test); drop `gate` from `health`; record option of deployment ID in the link fragment |
| 6 | med | §5.2, §9 `new_link` | `print-desk-sheet/trust-boundary` | Script trusts editable cells: edited email + `send_new_link` leaks a link; edited upload URI leaks Drive token | Store `sys_email_sha` at creation, mismatch = send nothing + alert; upload URIs in Properties/Cache; no `Authorization` on session-URI PUTs; URI prefix check |
| 7 | low | §7, AC-3 | `print-desk-gate/weak-pin` | `123456` allowed | Refuse common/repeated/sequential PINs (`GATE_CLOSED`); recommend 8+ chars or a phrase |
| 8 | low | §13, §8.4, §6.3 | `print-desk-sheet/formula-escape` | Per-field escaping misses some strings | Escape every string on write; `@` format on all app text columns |
| 9 | low | §6.3 | `print-desk-mail/email-syntax` | Email pattern too loose | `^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$`; strip Unicode Cf everywhere |
| 10 | low | AC-18, §11.1 | `print-desk-privacy/retention` | Links never expire; no privacy notice | Not-found 60 days after close; dated 1-year blanking task; privacy line on the form (kept data, Brian and his AI assistant see it, how to ask for deletion) |
| 11 | low | §5.2 log, §14 | `print-desk-log/redaction` | Exceptions may log URIs, addresses, PIN | Log code + HTTP status only; redact `pin`, `session`, `key`, `data`; grep test covers console mock |
| 12 | low | §13, F1 | `print-desk-web/framing-https` | Meta CSP can't stop framing; HTTPS enforcement unverified | JS frame-buster; `require-trusted-types-for 'script'`; devops confirms Enforce HTTPS |
| 13 | low | §6.1, §10, ADR §6 | `print-desk-ticket/check-order` | Rate-limit/closed errors before key check; blank nonce; HMAC arg order inconsistent | Verify key first; blank/short nonce = not found; pin HMAC call with a test vector |
| 14 | low | §16, §12.1 | `print-desk-scope/fallbacks` | `openById` fallback grants all Sheets; menu may need `script.container.ui` | Any scope change needs a new security review; add UI scope only if R1 shows it's needed |
| 15 | low | §8.1, §14 | `print-desk-upload/offset-race` | Parallel chunks pass offset check; declared sizes burn cap | `bytes_received` from Drive's 308 Range; per-upload mutex; count bytes on arrival |
