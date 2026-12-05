# Status: gnoshcodes-site

## Print Desk (private, PIN-gated print requests) — draft PR #23
- Stage: M3 cleared (code delta APPROVE, security delta CLEAR at 0704731; docs D1/D2 fixed 216beb5). Tickets start at #1101 (the Lead). Brian chose (Dec 2 CT) the Google Apps Script backend and an own PIN page over a Google Form.
- Done: design + S1; frontend F1-F7 (e2e + axe: 0 violations); backend B1-B9, B4.1; D1 publish script; M1 code review approved; M2 security OK after storage invariant; M3 code review approve-with-nits.
- Lead sweep gate: L1 brief rule + Lead kit guard MERGED in gnoshcodes PR #156 (d1954d1; security approve, code approve). Takes effect after Brian runs Update AI Lake bridge.cmd (batch into the R1 card). Follow-up (devops, free): Lead's Chrome extension in a separate Chrome profile not signed in to Brian's Google (real wall for print-desk-lead/residual-gap). Open low: brief omits 'filter' (hook blocks browser filter; no room under the brief cap).
- Next: Brian's Google setup (README Steps 1-15) -> /exec URL -> scripts/set-desk-exec-url.sh -> HTTPS check via RC -> Brian's typed yes -> publish (docs/ops/print-desk-release.md) -> R1 phone test -> Update AI Lake bridge.cmd.
- L1: fitting the rule by trimming the brief (BRIEF_MAX not raised: memory would lose room). The Lead was told by note (Dec 3) not to sweep until it lands.
- Pacing (Dec 3 12:24 AM CT note): one subagent at a time until ~6:24 AM CT.
- B10: blank ticket rows 1 year after close, due 2027-11-15.

## Waiting on the CEO
- Google setup, Steps 1-15 of the README (do it yes/later) | https://github.com/gn0sh/gnoshcodes-site/blob/claude/project-thread-opi1u0/apps-script/print-desk/README.md | do the steps, paste the /exec URL in the thread | asked 2026-12-03 in the Print Desk thread | default: hold; nothing goes live without it

## Problem-key ledger
- print-desk-lead/injection-exfil: 2 hits (S1, M3) → invariant by architect, cleared by ADR 0002. print-desk-lead/ui-channel: 1 hit (M3 delta), fixed by gnoshcodes #156; url-bypass, redos, matcher-narrow 1 hit each; read-verb-prefix 2 hits (fixed both times). print-desk-docs/ticket-seed-drift: 1 hit.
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
