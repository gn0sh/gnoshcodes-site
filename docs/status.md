# Status: gnoshcodes-site

## Print Desk (private, PIN-gated print requests) — draft PR #23
- Stage: build. Brian chose (Dec 2 CT) the Google Apps Script backend and an own PIN page over a Google Form.
- Done: spec, ADR 0001, architecture + API contract, security review S1 folded in; frontend F1-F3, F6.
- Done also: B1 (scaffold, harness, stub), B2 (Sheet layer, setup); 131 tests pass.
- Running: backend B3, B5, B6 (M1); frontend F4, F5.
- Next: B3-B9, F4, F5, F7, D1; reviews per milestone; Q2; one card to Brian (setup + deploy + R1 device check; hard stop 1).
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
| 2026-12-03 | backend-engineer | opus/high | B3, B5, B6 | running |
