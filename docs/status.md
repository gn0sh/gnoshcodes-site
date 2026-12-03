# Status: gnoshcodes-site

## Print Desk (private, PIN-gated print requests) — draft PR #23
- Stage: build, M3 review. Brian chose (Dec 2 CT) the Google Apps Script backend and an own PIN page over a Google Form.
- Done: design + S1; frontend F1-F7 (e2e + axe: 0 violations); backend B1-B9, B4.1; D1 publish script; M1 code review approved; M2 security OK after storage invariant; M3 code review approve-with-nits.
- Blocked: M3 security BLOCK (2nd hit of print-desk-lead/injection-exfil: unsigned requester fields visible on ticket page). Architect writing the invariant + consumer list; then B7.1 fixes, code-review nits S1-S3/N1-N6, M2 low #5 refund, then security delta.
- Next: Q1/Q2 QA, T1 README check, D2 release prep, L1 Lead brief, one card to Brian (setup + R1 + deploy; hard stop 1).
- L1 (Lead brief rules from architecture §12.4): deferred. The Lead's brief has a hard size cap (lead-hooks test BRIEF_MAX, 6250 chars) with no room; needs a trim or a separate rules file the kit installs. Must land before any Lead sweep of the desk Sheet. The Lead was told by note (Dec 3) not to sweep until then.
- B10: blank ticket rows 1 year after close, due 2027-11-15.

## Waiting on the CEO
(none)

## Problem-key ledger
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
| 2026-12-03 | software-architect | opus/high | lead-exfil invariant | running |
