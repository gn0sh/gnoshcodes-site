# Status: gnoshcodes-site

## Print Desk (private, PIN-gated print requests) — draft PR #23
- Stage: M3 cleared (code delta APPROVE, security delta CLEAR at 0704731; docs D1/D2 fixed 216beb5). Tickets start at #1101 (the Lead). Brian chose (Dec 2 CT) the Google Apps Script backend and an own PIN page over a Google Form.
- Done: design + S1; frontend F1-F7 (e2e + axe: 0 violations); backend B1-B9, B4.1; D1 publish script; M1 code review approved; M2 security OK after storage invariant; M3 code review approve-with-nits.
- Lead sweep gate: L1 brief rule + Lead kit guard MERGED in gnoshcodes PR #156 (d1954d1; security approve, code approve). Takes effect after Brian runs Update AI Lake bridge.cmd (batch into the R1 card). Follow-up (devops, free): Lead's Chrome extension in a separate Chrome profile not signed in to Brian's Google (real wall for print-desk-lead/residual-gap). Open low: brief omits 'filter' (hook blocks browser filter; no room under the brief cap).
- One-click setup (Dec 3, PR #25 stacked on #23, head 1cfa9a1): `Set up Print Desk.cmd` on Brian's desktop (launcher -> Desktop\cleanup\pc-scripts\print-desk-setup, hashes verified on his PC against the bundle from 1cfa9a1) runs clasp 3.4.1 from a lockfile, creates/pushes/deploys, writes Desktop\cleanup\print-desk-setup-result.json; PIN set via Sheet menu Print desk > Set up the desk (saveDeskPin, owner-only, scope script.container.ui). Code review approve-with-nits (fixed), security clear. The PC auto-mode guard refused our RC --check; Brian's run is the first real one. Google Apps Script API user setting was Off (checked in Chrome); the script opens the page.
- LIVE 2026-12-03 3:5x PM CT: Brian ran the setup (result ok, revoked), set the PIN in the Sheet, typed yes 3:44 PM CT; Enforce HTTPS turned on; desk folder published (gh-pages 2aa9460); post-publish checks pass. Exec URL in config.js (1623009).
- Next (old order, done up to publish): Brian double-clicks Set up Print Desk -> /exec URL -> scripts/set-desk-exec-url.sh -> HTTPS check via RC -> Brian's typed yes -> publish (docs/ops/print-desk-release.md) -> R1 phone test -> Update AI Lake bridge.cmd.
- L1: fitting the rule by trimming the brief (BRIEF_MAX not raised: memory would lose room). The Lead was told by note (Dec 3) not to sweep until it lands.
- Pacing (Dec 3 12:24 AM CT note): one subagent at a time until ~6:24 AM CT.
- Time fix (Dec 4, PR #25 head 49342d6): live lockout email showed its time 8 h early (Sheet zone Los Angeles, script Chicago; Date read back from the Sheet skewed; root cause unproven). Fix: every Sheet time stored as ISO UTC text in '@' cells, read via cellDate_; setup aligns the Sheet zone, logs TZ_CHECK before/after, migrates old Date cells (skew-corrected, under tick claim + lock). Lockout email PIN advice now names the Sheet menu. 466 pass. Code review approve, security clear. NOT LIVE: needs the bundle (staged at project files print-desk/bundle-49342d6, hashes in CHECKSUMS.txt) copied to Brian's PC, his double-click, then Print desk > Set up the desk. After that, read the TZ_CHECK rows in the log tab.
- B10: blank ticket rows 1 year after close, due 2027-11-15.

## Waiting on the CEO
- R1 phone test, 3 steps (request with a file from phone, status printing, reply tested) | https://gnoshcodes.com/<desk>/ + the Sheet | asked 2026-12-03 3:5x PM CT in Make Print Desk setup one click | default: hold the Lead sweeps
- Was the 12:53 AM CT Dec 4 PIN lockout you? (yes/no) | thread Look after the Print Desk | asked 2026-12-04 6:3x AM CT | default: yes
- Desk code update (time fix): yes/no, then double-click + Sheet menu | asked 2026-12-04 in Look after the Print Desk | default: hold the update

## Problem-key ledger
- print-desk-lead/injection-exfil: 2 hits (S1, M3) → invariant by architect, cleared by ADR 0002. print-desk-lead/ui-channel: 1 hit (M3 delta), fixed by gnoshcodes #156; url-bypass, redos, matcher-narrow 1 hit each; read-verb-prefix 2 hits (fixed both times). print-desk-docs/ticket-seed-drift: 1 hit. Setup script (PR #25): secrets/token-left-on-interrupt 2 hits (invariant stated by manager in the fix brief, closed at 1cfa9a1); supply-chain/npx-unlocked-transitives, exec/cwd-binary-planting, supply-chain/checksums-colocated (closed by out-of-band hash check on PC), supply-chain/cache-reuse-unverified, process/orphan-after-interrupt, clasp-paths/realpath-mismatch, update-flow/setup-not-rerun, windows-fs/onedrive-locks, windows-fs/install-rename, stdin/typeahead: 1 hit each, all fixed.
- Time fix (Dec 4): time/* family 2 hits (first review: evidence-cannot-discriminate, zone-change-shifts-data; second: migration-freezes-skew, append-boundary-race, append-format-proxy) -> invariant stated in architecture §5.2 with every write/read site, verified by code review; setup/never-throws, setup/update-order, setup/migration-cost, setup/migration-row-shift 1 hit each; time-storage/migration-unlocked 2 hits (closed 7fb44c7), migration-runtime 1. All closed.
- S1 keys: print-desk-lead/injection-exfil (high, fixed in design), print-desk-mail/*, print-desk-upload/*, print-desk-gate/*, print-desk-sheet/*, print-desk-privacy/retention, print-desk-log/redaction, print-desk-web/framing-https, print-desk-ticket/check-order, print-desk-scope/fallbacks. One hit each (design stage).

## Run ledger
| Date | Role | Model/effort | Task | Outcome |
|---|---|---|---|---|
| 2026-12-03 | software-architect | opus/high | Spec, ADR, architecture, tasks | done, 4 pushbacks on brief |
| 2026-12-03 | security-engineer | opus/high | S1 architecture review | block: 1 high, 5 med, 9 low |
| 2026-12-03 | software-architect | opus/high | Fold S1 into design | 13 fixed, 2 accepted |
| 2026-12-03 | frontend-engineer | opus/medium | F1-F3, F6 + S1 follow-ups | done, 63 tests pass |
| 2026-12-03 | backend-engineer | opus/high | B1, B2 | done, 131 pass |
| 2026-12-03 | backend-engineer | opus/high | B3, B5, B6 | done |
| 2026-12-03 | frontend-engineer | opus/medium | F4, F5, stub checks | done |
| 2026-12-03 | devops-engineer | sonnet/medium | D1 publish allowlist | done |
| 2026-12-03 | code-reviewer | opus/high | M1 review + delta | request changes (1 must-fix) → approve |
| 2026-12-03 | security-engineer | opus/high | M1 review | ok, 7 low |
| 2026-12-03 | backend-engineer | opus/high | B4 + M1 fixes | done |
| 2026-12-03 | frontend-engineer | sonnet/medium | M1 nits, F4.1, F7 | done |
| 2026-12-03 | security-engineer | opus/high | M2 uploads + delta | 2 med → closed |
| 2026-12-03 | software-architect | opus/high | storage invariant (2nd hit) | done |
| 2026-12-03 | backend-engineer | opus/high | B4.1 storage; B7, B8, B9 | done |
| 2026-12-03 | code-reviewer | opus/high | M3 review | approve with nits |
| 2026-12-03 | security-engineer | opus/high | M3 review | block: 1 high (2nd hit lead/injection-exfil) |
| 2026-12-03 | software-architect | opus/high | lead-exfil invariant (ADR 0002) | done |
| 2026-12-03 | backend-engineer | opus/high | M3 fixes, refund, digest link, #1101 | done, 397 pass |
| 2026-12-03 | code-reviewer | opus/high | M3 delta | approve, 2 doc nits (fixed) |
| 2026-12-03 | security-engineer | opus/high | M3 delta + ADR 0002 | clear; 1 med (Lead kit), 1 low |
| 2026-12-03 | technical-writer | opus/medium | L1 brief rule fit | done (6,195 chars) |
| 2026-12-03 | devops-engineer | opus/high | Lead kit guard (ui-channel) + delta fixes | done, 363 pass |
| 2026-12-03 | security-engineer | opus/high | PR #156 + delta | approve w/ conditions → approve |
| 2026-12-03 | code-reviewer | opus/high | PR #156 + delta | approve with nits → approve |
| 2026-12-03 | qa-engineer | opus/high | Q1/Q2 all ACs | PASS, 2 minor (fixed) |
| 2026-12-03 | frontend-engineer | sonnet/medium | focus fix | done |
| 2026-12-03 | technical-writer | sonnet/medium | T1 README | done |
| 2026-12-03 | devops-engineer | sonnet/medium | D2 release prep | done; https_enforced unverified (proxy) |
| 2026-12-03 | code-reviewer | sonnet/medium | final delta + re-check | request changes (1 must-fix) → approve |
| 2026-12-03 | security-engineer | opus/high | pre-release delta | clear; 1 info (publish deletions, fixed in doc) |
| 2026-12-03 | backend-engineer | opus/high | Sheet menu PIN dialog (saveDeskPin) | done, 417 pass |
| 2026-12-03 | devops-engineer | opus/high | one-click clasp setup script + 2 fix rounds | done, 445 pass |
| 2026-12-03 | code-reviewer | opus/high | setup + PIN review, delta | request changes (1 must-fix) -> approve with nits (fixed) |
| 2026-12-03 | security-engineer | opus/high | setup + PIN review, 2 deltas | OK w/ follow-ups (1 medium) -> clear |
| 2026-12-04 | backend-engineer | opus/high | time fix: zone align, TZ_CHECK, ISO text, 3 fix rounds | done, 466 pass |
| 2026-12-04 | code-reviewer | opus/medium | zone align + TZ_CHECK (f82070d) | approve, 2 should-fix (led to ISO text) |
| 2026-12-04 | code-reviewer | opus/high | ISO text (c683572) + 2 deltas | approve -> approve -> approve (1 nit, fixed 49342d6) |
| 2026-12-04 | security-engineer | opus/high | ISO text (c683572) + 2 deltas | OK w/ 2 low -> 1 partly -> OK |
