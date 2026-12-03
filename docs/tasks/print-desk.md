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
| S1 | security-engineer | Review architecture + ADR 0001 (personal data, uploads, external input) | none | Report with findings; high/critical folded into the architecture by the architect before B3/B4 start. B1, F1 may start meanwhile |

## Backend (`backend-engineer`)
| ID | Task | Depends | Definition of done |
|---|---|---|---|
| B1 | **Scaffold + harness + stub.** `apps-script/print-desk/` layout (§4), `package.json` (no runtime deps), `build.mjs` → `dist/Code.gs`, `appsscript.json` (§12.1), `test/harness` with every mock in §15 (signed bytes in `Utilities`, controllable clock, fake Drive server), `contract/examples.json` covering every action and every error code in §6, `dev/stub.mjs` serving those examples on `:8787/exec` | none (|| S1, F1) | `npm test` runs a harness self-test; `npm run stub` answers every example; dist-freshness test passes. **Unblocks frontend: land first.** |
| B2 | **Sheet layer + setup.** Header-name maps, `SHEET_SCHEMA` fail-safe, cell-level writes, formula-injection escaping (§13), `log` writer that refuses secret-looking fields; `setup()` idempotent (tabs, headers exactly as §5.2, dropdown, checkbox, `@` format, secrets, `NEXT_TICKET=1009`, `OWNER_EMAIL`, Drive folders via REST, triggers), `unlockGate`, `rotateLinkSecret`, `sendNow`, `onOpen` menu | B1 | Tests: running `setup` twice changes nothing the second time; headers match §5.2 byte for byte; escaping of `=1+1`, `+x`, `-x`, `@x`, tab/CR starts |
| B3 | **Gate + sessions + daily counters** (§7): `health`, `gate.unlock`, session sign/verify, lockout in Script Properties, PIN-hash in key, `BOT_CHECK`, `GATE_CLOSED`, lockout email queued | B2, S1 | Tests for AC-1, AC-2, AC-3, AC-7 (honeypot), all gate/session error codes; constant-time compare; PIN change ends sessions; no PIN in any mock state but Properties |
| B4 | **Uploads** (§8): `upload.start`, `upload.chunk`, magic bytes (§8.3), name sanitising (§8.4), Drive resumable proxy, per-session and daily caps | B3 (|| B5) | Tests for AC-5, AC-6, all upload error codes, 25 MB in 7 chunks, offset replay, wrong-type at offset 0 never forwarded to Drive, Drive size mismatch → `UPLOAD_FAILED` |
| B5 | **Submit + counter + links + created email** (§6.1 submit, §10, §9 `created`): validation (§6.3), replay, lock, folder + moves, inline send with outbox fallback | B3 (|| B4; upload attach part after B4) | Tests for AC-4, AC-8, AC-9, AC-13 (created), counter with higher existing rows, lock busy → `BUSY`, `emailed:false` at quota |
| B6 | **Ticket read + reply** (§6.1 `ticket.get`, `ticket.reply`) | B5 | Tests for AC-10 data, AC-11, AC-12 (wrong key, unknown number, bad format, revoked nonce all identical), AC-17 (masked email, no `note` rows), `clientMsgId` dedupe, `TICKET_CLOSED` |
| B7 | **`tick` trigger** (§11 steps 1-6, §9 outbox/quota) | B5, B6 | Tests for AC-13 (printing/ready/reply once each), AC-14, AC-15, AC-16; printing→queued→printing sends one email; Lead-style rows with blank columns handled; 4-minute budget respected |
| B8 | **`daily` trigger + purge** (§11, §11.1): purge, stale staging, log/outbox trim, permissions check | B7 | Tests for AC-18 at day 59 vs 60, reopen clears `sys_closed_at`, sharing alert |
| B9 | **README for Brian** (§12.2-12.4 as numbered one-action steps; the Lead guide) + `dev/server.mjs` (real `src/` in the harness, serves `desk-<slug>/`, fake PIN from `DEV_PIN`) | B6 (|| B7) | A fresh clone runs `npm run dev` and completes a request end to end in a browser with the fake PIN |

## Frontend (`frontend-engineer`) — reads `docs/design/print-desk.md` if the UX designer has written it
| ID | Task | Depends | Definition of done |
|---|---|---|---|
| F1 | **Scaffold.** Create `desk-<slug>/` with `<slug>` = 10 random `[a-z0-9]` (`openssl rand`); `index.html`, `ticket.html` with `<meta name="robots" content="noindex, nofollow">`, `<meta name="referrer" content="no-referrer">`, the CSP meta (§13), `tokens.css`, no third-party requests (no Google Fonts); `js/config.js` (`API_URL` placeholder; `?api=` honoured only on `localhost`); `js/api.js` (envelope, `text/plain`, `redirect:"follow"`, `credentials:"omit"`, `BUSY` retry, network retry rules) | none (|| B1, S1) | Pages load locally against `npm run stub`; no link to the folder added anywhere; `robots.txt` untouched |
| F2 | **PIN gate** (`js/gate.js`): PIN field, honeypot, `PIN_WRONG` / `GATE_LOCKED` (show time) / `GATE_CLOSED`; session in `sessionStorage` only; re-ask on `SESSION_*` without losing the form | F1, B1 | AC-1/AC-2 behaviour against the stub; keyboard and screen-reader usable |
| F3 | **Form** (`js/form.js`, `js/validate.js`): all fields of AC-4, swatches + "any color" + note, honeypot, client validation mirroring §6.3, server `VALIDATION.fields` mapped to fields, state kept across re-PIN and errors | F2 | Unit tests for `validate.js`; every field labelled; errors announced |
| F4 | **Photos + uploads** (`js/shrink.js`, `js/upload.js`): shrink to JPEG ≤ 2,000,000 bytes, long side ≤ 2560 (step down to 1920), quality 0.85→0.5; clear error if the browser can't decode (e.g. HEIC outside Safari); chunked upload per §8.1 with progress, `UPLOAD_OFFSET` resume, restart on `UPLOAD_FAILED`; model ≤ 25 MB and extension checked before upload | F3, B1 (stub); integration after B4 | Unit tests for chunk planning and shrink policy; 25 MB file uploads against `dev/server.mjs` |
| F5 | **Submit + success screen**: upload all, then `submit`; show number, link, copy button, emailed / not emailed message, "keep this link private" | F3 (F4 for files) | Replay-safe (retry after a lost response shows the same ticket); AC-9 |
| F6 | **Ticket page** (`js/ticket.js`): parse fragment (§10 regex, no call if it fails), stepper with side states, Ready banner + `readyNote`, filament row with the exact text `for educational purposes only - gnoshcodes doesn't charge for 3D prints`, file names / "files removed", thread, reply box (no upload control), `TICKET_NOT_FOUND`, `TICKET_CLOSED`; `textContent` rendering only; https links only | F1, B1 | AC-10, AC-11, AC-12, AC-17 against the stub; exact-string test for the filament row |
| F7 | **Web tests**: Playwright smoke + axe on both pages + noindex/no-link/no-robots/no-sitemap checks (§15) against `dev/server.mjs` | F2-F6, B9 | Preflight output pasted in the PR |

## DevOps (`devops-engineer`)
| ID | Task | Depends | Definition of done |
|---|---|---|---|
| D1 | **Publish allowlist**: the copy to `gh-pages` excludes `apps-script/` (and anything Node); confirm no sitemap is generated and `robots.txt` is unchanged | none (|| all) | Documented step or script; dry run lists what would publish, desk folder included, `apps-script/` not |
| D2 | **Release prep**: release + rollback plan (rollback = `DESK_OPEN=false` and/or Deploy > Archive; page removal from `gh-pages`); put the `/exec` URL Brian sends into `js/config.js`; decide uptime monitoring (add the `GET` health check to `gn0sh/gnosh-uptime` only if that repo is private, else skip and record why: a public config would name the desk) | R1 | Plan in the PR; manager asks Brian for the go-ahead (hard stop 1) |

## Verification
| ID | Owner | Task | Depends | Done when |
|---|---|---|---|---|
| Q1 | qa-engineer | Test plan mapping AC-1..AC-20 to tests and manual checks | spec (|| build) | Plan committed by the manager |
| Q2 | qa-engineer | Verify against `dev/server.mjs` at a commit SHA | M3 + F7 | PASS, or bugs tagged with problem keys |
| R1 | Brian (device check, batched with the deploy ask) | First real deploy per §12.2, then one request from his phone with a ~25 MB STL and a photo, a status change to `printing` in the Sheet, a desk reply, and 5 wrong PINs from a laptop | D2 plan, Q2 PASS | Confirms F8/F10 (§2); any failure → fallback in §16 |
| T1 | technical-writer | Owner guide check (README) for plain language; no BMaC post (private desk, not a public release) | B9 | Approved text |

## Suggested execution order
1. In parallel: **S1**, **B1**, **F1**, **D1**, **Q1**.
2. B2 → B3 (after S1 findings are folded in) → **B4 || B5** → B6 → **B7 || B9** → B8.
   Frontend in parallel against the stub: F2 → F3 → **F4 || F5 || F6**; switch to `dev/server.mjs` once B9 lands.
3. Reviews per milestone (M1 after B6 + F6; M2 after B4 + F4; M3 after B8). Security on M1, M2, final.
4. F7 → Q2 → T1 → D2 → manager's ask to Brian (deploy + R1 in one card).
