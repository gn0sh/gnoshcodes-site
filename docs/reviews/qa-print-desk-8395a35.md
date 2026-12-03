# QA: Print Desk (Q2), gn0sh/gnoshcodes-site @ 8395a35 (branch claude/project-thread-opi1u0)

Verdict: PASS WITH MINOR ISSUES (no blocker or major issues; 2 minor bugs; nothing fails an AC).
Run 2026-12-03, Node 22.23.5, Playwright chromium (default launch). Product code untouched; nothing committed; working tree clean.
All data was made up (example.com / example.org / example.net addresses, names like "Testy McTestface", fake PIN test-pin-000000).

## Suites
- `npm run test:all`: 398 tests, 397 pass, 0 fail, 1 skip (`replay ticket.reply/TICKET_CLOSED`: replay:false, not produced by the v1 backend; this is by design).
- `npm run test:e2e`: 5/5 pass (phone-light, phone-dark, desktop-light, desktop-dark, privacy). axe finds 0 serious or critical issues on gate, form, errors, success, ticket and error states.

## Exploratory scripts (scratchpad/qa/*.cjs, *.mjs) against `npm run dev` (DEV_TICK_SECONDS=0)
- gate.cjs (390x844 dark): an empty PIN gives "Enter the PIN you were given."; wrong PINs 1-5 give PIN_WRONG; the 6th gives "locked ... Try again after <time>", and the button and field are disabled. A reload and the right PIN while locked are refused. Only one lockout email goes out over 2 locks (owner only, no PIN in it). After the clock moves +61 min, the right PIN with spaces around it opens the form, and focus goes to request-h.
- api.mjs: submit, upload.start and upload.chunk with no session or a forged one return SESSION_INVALID. Submit at under 15 s or with the honeypot returns BOT_CHECK. A second submit on the same session replays the same ticket, and upload.start then returns SESSION_USED. The same email with different case and a +tag returns RATE_LIMITED{email}. Also checked: .obj gives FILE_TYPE; 26,214,401 bytes gives FILE_TOO_BIG; a photo of 2.5 MB+1 gives FILE_TOO_BIG; PNG bytes sent as .jpg give FILE_TYPE; STL bytes sent as .step give FILE_TYPE; quantity 0, a bad email and a blank title give VALIDATION; a 100k-character title gives too_long. health shows no gate state.
- flow.cjs (390x844 light, 1280x900 dark): the "new print needs link or file" error shows. On the client, 26 MB+1 and .obj are refused and exactly 25 MiB is accepted. A 4800x3600 2.9 MB JPEG uploads at 1.54 MB, and a PNG becomes .jpg. Quantity 21 and http:// links are refused. The submit has a 25 MiB STL plus 2 photos (all attached). The success screen shows #1101, the link, Copy (the clipboard matches the link) and the "emailed" line, and focus goes to success-h. No horizontal scroll. No third-party requests.
- shrink.cjs: 4800x3600 (31.8 MB) becomes 2560x1920 at 1.77 MB; 3000x8000 becomes 960x2560 at 1.39 MB; 800x600 keeps its size. All outputs are JPEG by their magic bytes.
- ticket.cjs (both sizes):
  - Display: the hostile title `<b>` and a reply with `<img onerror>` show as text. The email is masked (q***@example.com) and the full address appears nowhere in the DOM. No file input. The reply field caps at 2000 ("2000 of 2000"), and a blank reply shows an error. RLO is stripped.
  - Sheet edits: a filament_cost written the Lead's way is held, with no cost row. With Brian's cost, the row reads exactly `for educational purposes only - gnoshcodes doesn't charge for 3D prints`, and the cost line is "Filament cost: $1.40 (45 g PETG)". The stepper marks done/now ("Printing now (now)"). Brian's desk reply shows. Lead desk rows and `note` rows are not shown. The Ready banner shows the pickup note.
  - Emails: created, printing, ready (with the note) and desk reply, one each, even after ready>printing>ready. Subject "Print desk #1101". None contains requester text.
  - Digest: lists new tickets, requester replies, held items and the lock count, at most one an hour.
- side.cjs: waiting shows "Waiting on you"; cancelled shows "Closed ... request is closed". Done +59 days still opens. Done +60 days shows "not found" after the daily run (PURGED logged). Reopening (queued) brings it back with "files removed".
- bad.cjs: 12 bad fragments give the same h1, text and title "Ticket not found". The fragments were none, `#`, number only, wrong key, key one char off, unknown number, short key, `<script>`, a key of 500+ chars, upper-cased key, the key on a different number, and a trailing dot.
- kb.cjs and focus.cjs (1280x900 dark, keyboard only): the skip link, PIN and Enter work. The tab order through the form follows the page order with a focus ring on every stop; the date field segments have no ring on the last one (browser native). Arrow keys move the radios, Space works on swatches (and clears "Any"), and Enter submits. Dark theme: data-theme=dark, body rgb(15,31,61) on rgb(245,235,212).
- Privacy: `scripts/publish-pages.sh --out` builds 39 files. Only desk-i216781j4t/{index,ticket}.html name the desk, and both carry noindex. No apps-script/, docs/ or sitemap is in the build, and robots.txt is `Allow: /`, unchanged. The current origin/gh-pages has no desk mention. The Sheet tabs, the log and the dev log hold no PIN, session or requester email; the only exception is the dev banner, which shows the fake PIN by design.

## AC table
| AC | Evidence | Result |
|---|---|---|
| 1 | api.mjs SESSION_INVALID x4; gate.test "AC-1: submit needs a valid session"; gate.cjs | PASS |
| 2 | gate.cjs lockout + one owner mail; gate.test "AC-2: 4 wrong ... 5th locks", "sessions keep working while locked", "lockout email at most one per 24 h" | PASS |
| 3 | gate.test "GATE_CLOSED: PIN unset, short...", "weak PINs keep the desk closed", "PIN change and closing end sessions", "no PIN ... in any mock state"; grep: only fake PINs in repo; logs and rows clean | PASS |
| 4 | test-web "form has all AC-4 fields", "privacy line below the form reads exactly as AC-4", validate tests; flow.cjs validation | PASS |
| 5 | shrink.cjs (2560 long side, under 2 MB, JPEG); api.mjs photo over 2.5 MB and PNG-as-JPEG refused; upload.test "magic bytes" | PASS |
| 6 | api.mjs FILE_TYPE/FILE_TOO_BIG; upload.test "magic bytes (§8.3)", "wrong type at offset 0"; flow.cjs 25 MiB accepted | PASS |
| 7 | api.mjs BOT_CHECK (<15 s, honeypot); submit.test "AC-7"; test-web "client fill timer"; kb.cjs form kept | PASS |
| 8 | api.mjs SESSION_USED, RATE_LIMITED{email}; submit.test "AC-8 daily ticket cap"; ticket.test 10/ticket, day cap; upload.test day cap, storage pause; daily.test storage | PASS (see note A) |
| 9 | flow.cjs: #1101, #1102, #1103 and #1104 in order, no gaps; 22-char key in fragment; copy works; emailed; submit.test "AC-9", "counter never reuses" | PASS |
| 10 | ticket.cjs, side.cjs (stepper, side states, thread order, Ready banner, files / "files removed", exact filament text); ticket.test "AC-10" | PASS |
| 11 | ticket.cjs: no file input, 2000 cap, reply posts; ticket.test "AC-11" | PASS |
| 12 | bad.cjs: 12 variants identical; side.cjs 60-day expiry and reopen; ticket.test "AC-12", "key is checked first" | PASS |
| 13 | ticket.cjs mails: 4 kinds, once each, fixed templates, no requester text; tick.test "AC-13", "EMAIL_SIG" | PASS |
| 14 | ticket.cjs Lead cost and Lead desk row held; tick.test "AC-14", "over-cap held", "quota reserve then goes out"; setup.test 5-min tick | PASS (live timing goes to R1) |
| 15 | Sheet rows and messages tab via /__dev/rows; tick.test "AC-15"; Lead read-only is policy (README §12.4) | PASS (Lead behaviour not testable here) |
| 16 | Digest content and hourly limit seen; tick.test "AC-16" x3, "16th owner mail waits", "OWNER_DIGEST=off" | PASS |
| 17 | ticket.cjs masked email, no third-party requests, no Referer; test-web "no-referrer", "no third-party requests" | PASS |
| 18 | side.cjs PURGED at day 60; daily.test "AC-18", "P2 hard-delete after 24 h"; B10 reminder test (blanking is a dated task) | PASS (blanking deferred to B10 per spec) |
| 19 | e2e privacy test; test-web pages tests; publish-pages build grep; robots unchanged | PASS |
| 20 | dist.test manifest is exactly the 6 scopes and has no DriveApp/GmailApp; no paid service in src | PASS (accounts are confirmed at R1) |

## Bugs
1. **print-desk-a11y/focus-kept-on-action** (minor, frontend-engineer)
   - Steps: use the keyboard only. On the ticket page, Tab to "Send reply" or "Refresh" and press Enter. On the form, press Enter on "Send".
   - Expected: focus stays on the control, or moves to the result or status (WCAG 2.4.3).
   - Actual: `document.activeElement` is BODY afterwards, so the user must tab from the top again.
   - Cause: the pressed button is disabled while busy (`desk-i216781j4t/js/ticket.js:294,342`, `js/form.js:337,357`).
   - Evidence: focus.cjs printed "after refresh focus BODY" and "after reply focus BODY"; kb.cjs printed "after early submit ... focus BODY".
2. **print-desk-docs/readme-matches-mail** (minor, technical-writer)
   - Where: `apps-script/print-desk/README.md:85` says ready_note and filament_cost "show on the ticket page and in the ready email".
   - Actual: the ready email carries only ready_note ("Ticket #1101 is ready.\n\nPick up at the front desk after 5pm\n\n..."), which matches architecture §9 line 605.
   - Fix: change the README so Brian doesn't expect the cost in the email.

## Notes (not defects)
- A. AC-8 wording says "SESSION_USED after", but a second `submit` on a used session returns the first ticket with `replayed:true`. This is the designed behaviour (arch §6.1 line 287) and no second ticket is created; uploads do return SESSION_USED. Suggest the PM aligns the AC-8 text.
- B. The 5th wrong PIN returns PIN_WRONG and locks silently (arch §7 step 5). The person learns of the lock only on the 6th try. This is a UX suggestion for the backend owner: return GATE_LOCKED on the attempt that locks.
- C. Concurrency and races (no gaps in AC-9, outbox claims, upload offsets) rest on unit tests with a forced-busy lock. The single-threaded dev server cannot reproduce a real race.

## For R1 (phone test; not testable here)
- Real Apps Script 302 redirect and CORS with text/plain from iPhone Safari.
- A ~25 MB STL in 7 chunks over mobile data, plus a real camera photo (HEIC/large JPEG through shrinkPhoto on iOS).
- Gmail delivery and spam-folder placement of all 4 requester mails, the digest and the lockout mail.
- Installable onOwnerEdit firing (with e.user) for edits in the phone Sheets app and on the desktop (F15).
- `setup()` Drive folders without HTTP 403 (F14); the real 5-minute tick latency (AC-14); the daily storage log value.
- Live lockout from a laptop; the "Print desk" menu appears; the consent screen lists exactly 6 scopes.
- The Lead staying read-only in a real sweep (AC-15 is policy, not enforced).
