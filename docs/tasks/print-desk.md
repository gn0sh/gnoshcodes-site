# Tasks: Print Desk

Spec: [`docs/specs/print-desk.md`](../specs/print-desk.md) · Architecture: [`docs/architecture/print-desk.md`](../architecture/print-desk.md)
(§ numbers below point there) · ADR [0001](../adr/0001-print-desk-backend.md).

Rules for every task: work in your own worktree, `cd apps-script/print-desk && npm test` green before review, no real
PIN anywhere (fake test PINs like `test-pin-000000` only), never write the desk folder's real name into `docs/`.
The API contract (§6) is fixed; a change to it is an edit to the architecture doc first, approved by the manager.
`||` = can run in parallel with the tasks named.

## Milestones
- **M1 thin slice:** gate, form without files, submit, ticket page, created email. B1 B2 B3 B5 B6 + F1 F2 F3 F5 F6.
- **M2 uploads:** B4 + F4.
- **M3 sheet-driven emails and retention:** B7 B8 B9.
- **M4 release:** F7, D1, Q2, R1 (Brian), D2.
Review per milestone (code-reviewer; security-engineer on M1, M2 and the final diff).

## Gate before build
| ID | Owner | Task | Depends | Done when |
|---|---|---|---|---|
| S1 | security-engineer | Review architecture + ADR 0001 (personal data, uploads, external input) | none | **Done** (`docs/reviews/security-print-desk-arch-73fac26.md`); all 15 findings folded in or accepted, see [S1 fixes](#security-review-s1-fixes) |
| L1 | manager | Update the Lead's brief (gnoshcodes `tools/ai-lake-lead/CLAUDE.md`) with the sweep rules of architecture §12.4: this Sheet only, writes only `status` and `draft`/`note` rows, never opens files or links | S1 fold-in | Brief committed. **No Lead sweep of the desk Sheet before L1 and B7 are live** |

## Backend (`backend-engineer`)
| ID | Task | Depends | Definition of done |
|---|---|---|---|
| B1 | **Scaffold + harness + stub.** `apps-script/print-desk/` layout (§4), `package.json` (no runtime deps), `build.mjs` → `dist/Code.gs`, `appsscript.json` (§12.1), `test/harness` with every mock in §15 (signed bytes in `Utilities`, controllable clock, fake Drive server), `contract/examples.json` covering every action and every error code in §6, `dev/stub.mjs` serving those examples on `:8787/exec`. S1: the fake Drive server also answers `Range` on 308, `DELETE` and `about`; a `console` mock for the log grep test; an `onEdit` event helper; examples include the §6 S1 changes (health without `gate`, `RATE_LIMITED{scope:"email"}`, `BUSY` on `upload.chunk`) | none (|| S1, F1) | `npm test` runs a harness self-test; `npm run stub` answers every example; dist-freshness test passes. **Unblocks frontend: land first.** |
| B2 | **Sheet layer + setup.** Header-name maps, `SHEET_SCHEMA` fail-safe, cell-level writes, formula-injection escaping of **every** app-written string (§13), `log` writer keeping codes + HTTP status only and dropping `pin` `session` `key` `data` `uri` `email` `body` (§5.2); `sig(parts)` helper (§10); `setup()` idempotent (tabs, headers exactly as §5.2 incl. `tickets.sys_email_sig`, `tickets.sys_owner_sig`, `messages.sys_approved_sig`, **no** `uploads.sys_upload_uri`; dropdown, checkbox, `@` format on every app text column, secrets, `NEXT_TICKET=1009`, `OWNER_EMAIL`, Drive folders via REST, triggers `tick`, `daily` and the installable on-edit `onOwnerEdit`), `unlockGate`, `rotateLinkSecret`, `sendNow`, `onOpen` menu | B1 | Tests: running `setup` twice changes nothing the second time; headers match §5.2 byte for byte; escaping of `=1+1`, `+x`, `-x`, `@x`, tab/CR starts on requester and non-requester strings; log/console grep finds no redacted field |
| B3 | **Gate + sessions + daily counters** (§7): `health` (no gate state), `gate.unlock`, session sign/verify, lockout in Script Properties, PIN-hash in key, weak-PIN refusal, `BOT_CHECK`, `GATE_CLOSED`, lockout email at most once per 24 h | B2, S1 | Tests for AC-1, AC-2, AC-3, AC-7 (honeypot), all gate/session error codes; constant-time compare; PIN change ends sessions; **sessions keep working while locked**; weak list (`123456`, `654321`, `111111`, `121212`, `abcdef`, `password`); 3 locks in 24 h → 1 email; no PIN in any mock state but Properties |
| B4 | **Uploads** (§8): `upload.start`, `upload.chunk`, magic bytes (§8.3), name sanitising (§8.4), Drive resumable proxy, per-session and daily caps; S1: URI in `UPLOAD_URI_<id>` property with prefix check, PUT without `Authorization`, `bytes_received` from Drive's `Range`, per-upload mutex (`BUSY`), day bytes counted on arrival (100 MB), `UPLOADS_PAUSED` → `RATE_LIMITED{scope:"day"}` | B3 (|| B5) | Tests for AC-5, AC-6, AC-8 upload cap, all upload error codes, 25 MB in 7 chunks, offset replay, parallel chunk → `BUSY`, wrong-type at offset 0 never forwarded to Drive, Drive size mismatch → `UPLOAD_FAILED`, bad URI never fetched, no `Authorization` on PUT, abandoned start doesn't burn the day cap, no URI in any Sheet cell |
| B5 | **Submit + counter + links + created email** (§6.1 submit, §10, §9 `created`): validation (§6.3 incl. S1 email pattern and Cf stripping), replay, lock, one ticket per email per day (`RATE_LIMITED{scope:"email"}`), `sys_email_sig`, folder + moves, fixed `created` template (subject `Print desk #<n>`, no requester text), recipient check, inline send with outbox fallback | B3 (|| B4; upload attach part after B4) | Tests for AC-4, AC-8, AC-9, AC-13 (created), counter with higher existing rows, lock busy → `BUSY`, `emailed:false` at quota, link key test vector (§10), created email subject/body contain none of title/name/notes, zero-width chars stripped |
| B6 | **Ticket read + reply** (§6.1 `ticket.get`, `ticket.reply`): key verified first; blank/short nonce and closed ≥ 60 days = not found; only signed, ≤ 2,000-char `desk` rows; `readyNote`/`filamentCost` only with a matching `sys_owner_sig`; 10 replies per ticket per day | B5 | Tests for AC-10 data, AC-11, AC-12 (wrong key, unknown number, bad format, revoked nonce, blank nonce, closed 60 days all identical; wrong key beats `RATE_LIMITED`/`BOT_CHECK`), AC-14 held text, AC-17 (masked email, no `note`/`draft` rows), `clientMsgId` dedupe, 11th reply → `RATE_LIMITED{scope:"ticket"}` |
| B7 | **`tick` trigger + `onOwnerEdit`** (§11 steps 1-6, §11.2, §9 templates, recipient check, owner/requester budgets, hourly digest) | B5, B6 | Tests for AC-13 (printing/ready/reply once each, fixed templates), AC-14, AC-15, AC-16; printing→queued→printing sends one email; Lead-style rows (API writes, no `onOwnerEdit`) never sent and listed once in the digest, sent after an `onEdit` event signs them; `draft`→`desk` via `onEdit` sends; Lead edit after signing holds it; over-cap held; edited `requester_email` → nothing sent + `EMAIL_SIG`; 16th owner mail waits; digest ≤ 1/h; 4-minute budget respected |
| B8 | **`daily` trigger + purge** (§11, §11.1): purge (trash), stale staging hard `DELETE`, orphan `UPLOAD_URI_*` sweep, log/outbox trim, permissions check, storage check (`about`, pause < 2 GB, clear ≥ 2.5 GB, one alert) | B7 | Tests for AC-18 at day 59 vs 60, reopen clears `sys_closed_at`, staging uses `DELETE` and purge uses `trashed:true`, storage pause/clear, `about` failure leaves the flag, sharing alert |
| B9 | **README for Brian** (§12.2-12.4 as numbered one-action steps: PIN 8+ chars or a phrase and why a weak one keeps the desk closed; how to approve a Lead draft; the Lead rules) + `dev/server.mjs` (real `src/` in the harness, serves `desk-<slug>/`, fake PIN from `DEV_PIN`) | B6 (|| B7) | A fresh clone runs `npm run dev` and completes a request end to end in a browser with the fake PIN |
| B10 | **Dated: 1-year blanking** (§11.1): `daily` blanks name, email, title, notes, color note, size, model link, `ready_note`, `filament_cost` and message bodies of tickets closed ≥ 365 days; number, status, dates stay | B8. **Due 2027-11-15** (live before the first ticket is a year closed); manager tracks the date in `docs/status.md` | Tests at day 364 vs 365; reopened tickets untouched; deploy goes through the normal Brian ask |

## Frontend (`frontend-engineer`) — reads `docs/design/print-desk.md` if the UX designer has written it
| ID | Task | Depends | Definition of done |
|---|---|---|---|
| F1 | **Scaffold.** Create `desk-<slug>/` with `<slug>` = 10 random `[a-z0-9]` (`openssl rand`); `index.html`, `ticket.html` with `<meta name="robots" content="noindex, nofollow">`, `<meta name="referrer" content="no-referrer">`, the CSP meta (§13, now ending in `require-trusted-types-for 'script'`), `tokens.css`, no third-party requests (no Google Fonts); `js/config.js` (frame-buster first: page hidden unless `window.top === window.self`, §13; `API_URL` placeholder; `?api=` honoured only on `localhost`); `js/api.js` (envelope, `text/plain`, `redirect:"follow"`, `credentials:"omit"`, `BUSY` retry, network retry rules) | none (|| B1, S1) | Pages load locally against `npm run stub`; framed in an `<iframe>` they stay hidden; no Trusted Types violations in the console; no link to the folder added anywhere; `robots.txt` untouched |
| F2 | **PIN gate** (`js/gate.js`): PIN field, honeypot, `PIN_WRONG` / `GATE_LOCKED` (show time) / `GATE_CLOSED`; session in `sessionStorage` only; re-ask on `SESSION_*` without losing the form; never reads gate state from `health` (S1: field removed) | F1, B1 | AC-1/AC-2 behaviour against the stub; keyboard and screen-reader usable |
| F3 | **Form** (`js/form.js`, `js/validate.js`): all fields of AC-4, starter-palette swatches + "any color" + note, honeypot, client validation mirroring §6.3 (S1 email pattern, Cf stripping), the privacy line of AC-4 under the form, server `VALIDATION.fields` mapped to fields, state kept across re-PIN and errors | F2 | Unit tests for `validate.js` incl. the new email pattern and a zero-width-space case; every field labelled; errors announced; privacy line text exact |
| F4 | **Photos + uploads** (`js/shrink.js`, `js/upload.js`): shrink to JPEG ≤ 2,000,000 bytes, long side ≤ 2560 (step down to 1920), quality 0.85→0.5; clear error if the browser can't decode (e.g. HEIC outside Safari); chunked upload per §8.1 with progress, `UPLOAD_OFFSET` resume, `BUSY` retry, restart on `UPLOAD_FAILED`, `RATE_LIMITED` on start says files can't be taken today and a model link still works; model ≤ 25 MB and extension checked before upload | F3, B1 (stub); integration after B4 | Unit tests for chunk planning and shrink policy; 25 MB file uploads against `dev/server.mjs` |
| F5 | **Submit + success screen**: upload all, then `submit`; show number, link, copy button, emailed / not emailed message, "keep this link private"; `RATE_LIMITED{scope:"email"}` → "You already sent a request today with this email" (unknown scopes like `day`) | F3 (F4 for files) | Replay-safe (retry after a lost response shows the same ticket); AC-9; scope messages |
| F6 | **Ticket page** (`js/ticket.js`): parse fragment (§10 regex, no call if it fails), stepper with side states, Ready banner + `readyNote` (hidden when `null`), filament row with the exact text `for educational purposes only - gnoshcodes doesn't charge for 3D prints`, file names / "files removed", thread, reply box (no upload control), `TICKET_NOT_FOUND` (also for expired links), `TICKET_CLOSED` (kept though not produced in v1); `textContent` rendering only (Trusted Types on); https links only | F1, B1 | AC-10, AC-11, AC-12, AC-17 against the stub; exact-string test for the filament row |
| F7 | **Web tests**: Playwright smoke + axe on both pages + noindex/no-link/no-robots/no-sitemap checks (§15) against `dev/server.mjs` | F2-F6, B9 | Preflight output pasted in the PR |

## DevOps (`devops-engineer`)
| ID | Task | Depends | Definition of done |
|---|---|---|---|
| D1 | **Publish allowlist + HTTPS**: the copy to `gh-pages` excludes `apps-script/` (and anything Node); confirm no sitemap is generated and `robots.txt` is unchanged; confirm Pages "Enforce HTTPS" is on (`gh api repos/gn0sh/gnoshcodes-site/pages` → `https_enforced`) | none (|| all) | Documented step or script; dry run lists what would publish, desk folder included, `apps-script/` not; `https_enforced` value recorded in `docs/platform-facts.md` (if false, the manager turns it on) |
| D2 | **Release prep**: release + rollback plan (rollback = `DESK_OPEN=false` pauses, Deploy > Archive is the full stop, §7; page removal from `gh-pages`); put the `/exec` URL Brian sends into `js/config.js`; decide uptime monitoring (add the `GET` health check to `gn0sh/gnosh-uptime` only if that repo is private, else skip and record why: a public config would name the desk) | R1 | Plan in the PR; manager asks Brian for the go-ahead (hard stop 1) |

## Verification
| ID | Owner | Task | Depends | Done when |
|---|---|---|---|---|
| Q1 | qa-engineer | Test plan mapping AC-1..AC-20 to tests and manual checks | spec (|| build) | Plan committed by the manager |
| Q2 | qa-engineer | Verify against `dev/server.mjs` at a commit SHA | M3 + F7 | PASS, or bugs tagged with problem keys |
| R1 | Brian (device check, batched with the deploy ask) | First real deploy per §12.2, then one request from his phone with a ~25 MB STL and a photo, a status change to `printing` in the Sheet, a desk reply typed in his phone's Sheets app (does it send?) and one from a computer, and 5 wrong PINs from a laptop | D2 plan, Q2 PASS | Confirms F8, F10, F13, F14 (§2: `setup()` creates the Drive folders without `HTTP 403`) and that `daily`'s storage check logs a value; any failure → fallback in §16 |
| T1 | technical-writer | Owner guide check (README) for plain language; no BMaC post (private desk, not a public release) | B9 | Approved text |

## Suggested execution order
1. In parallel: **S1**, **B1**, **F1**, **D1**, **Q1**.
2. B2 → B3 → **B4 || B5** → B6 → **B7 || B9** → B8 → B10 (dated, by 2027-11-15). L1 any time before the first
   Lead sweep, which waits for B7 live.
   Frontend in parallel against the stub: F2 → F3 → **F4 || F5 || F6**; switch to `dev/server.mjs` once B9 lands.
3. Reviews per milestone (M1 after B6 + F6; M2 after B4 + F4; M3 after B8). Security on M1, M2, final.
4. F7 → Q2 → T1 → D2 → manager's ask to Brian (deploy + R1 in one card).

## Security review S1 fixes
From `docs/reviews/security-print-desk-arch-73fac26.md` (2026-12-03). § = architecture section. Tasks already in
progress (B1, B2, F1-F3, F6) pick up the rows naming them; the §6 contract changes are listed at the top of §6.

| # | Key | Disposition | Where designed | Owner tasks |
|---|---|---|---|---|
| 1 high | `print-desk-lead/injection-exfil` | Fixed: Lead writes only `status` + `draft`/`note`; `desk`/`ready_note`/`filament_cost` shown or emailed only with Brian's UI-edit HMAC signature; caps 2,000/500/80; sweep limited to this Sheet; never opens files or links | §11.2, §12.4, §9, §6.1 | B2 (columns, trigger install, `sig`), B6 (read filter), B7 (`onOwnerEdit`, send filter, digest), B9 (README), L1 (Lead brief) |
| 2 med | `print-desk-mail/quota-burn` | Fixed: lockout mail ≤ 1/24 h, digest ≤ 1/h, owner mail ≤ 15/day apart from requester mail (reserve 5), 10 replies/ticket/day | §7, §9 | B3, B6, B7 |
| 3 med | `print-desk-mail/phish-relay` | Fixed: subject `Print desk #<n>`, fixed templates, no requester text; 1 ticket per email per day | §9, §10 | B5, B7, F5 |
| 4 med | `print-desk-upload/storage-fill` | Fixed: staging hard-DELETE; 100 MB/day counted on arrival; `daily` storage check pauses uploads < 2 GB and alerts. Closed-ticket purge stays trash (owner's own files recoverable), accepted only with these bounds | §8.1, §11, §11.1 | B4, B8, F4 |
| 5 med | `print-desk-gate/lockout-dos` | Accepted (ADR 0001 consequences) with: sessions keep working while locked (tested), `gate` dropped from `health`, deployment-id-in-fragment recorded as an option | §6.1, §7, §16 | B1 (examples), B3, F2 |
| 6 med | `print-desk-sheet/trust-boundary` | Fixed: `sys_email_sig` (keyed HMAC, stronger than the suggested plain SHA, which the Lead could recompute) checked before every requester email; upload URIs in Script Properties, prefix-checked, PUT without `Authorization` | §5.2, §8.1, §9 | B2, B4, B5, B7 |
| 7 low | `print-desk-gate/weak-pin` | Fixed: weak PINs → `GATE_CLOSED`; 8+ chars or a phrase recommended | §7, §12.3 | B3, B9 |
| 8 low | `print-desk-sheet/formula-escape` | Fixed: escape every app-written string; `@` on all app text columns | §5.2, §13 | B2 |
| 9 low | `print-desk-mail/email-syntax` | Fixed: stricter ASCII pattern; Cf stripped from every string | §6.3 | B5, F3 |
| 10 low | `print-desk-privacy/retention` | Fixed: links not-found 60 days after close; 1-year blanking as dated task B10; privacy line on the form | §10, §11.1, spec AC-4/12/18 | B6, B8, B10, F3 |
| 11 low | `print-desk-log/redaction` | Fixed: codes + HTTP status only; field redaction; `console` mock in the grep test | §5.2, §15 | B1, B2 |
| 12 low | `print-desk-web/framing-https` | Fixed: JS frame-buster, `require-trusted-types-for 'script'`; devops confirms Enforce HTTPS | §13 | F1, F6, D1 |
| 13 low | `print-desk-ticket/check-order` | Fixed: key first; blank/short nonce = not found; HMAC argument order pinned with a test vector | §6.1, §10 | B5, B6 |
| 14 low | `print-desk-scope/fallbacks` | Accepted as process: any scope change needs a new security review; `script.container.ui` only if R1 shows the menu needs it; approval doesn't depend on the menu | §12.1, ADR 0001 | R1, manager |
| 15 low | `print-desk-upload/offset-race` | Fixed: `bytes_received` from Drive's 308 `Range`; per-upload mutex (`BUSY`); bytes counted on arrival | §8.1 | B4, F4 |
