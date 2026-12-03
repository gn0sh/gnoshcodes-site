# Security delta re-review: Print Desk M3, 961f040..0704731

**Verdict: CLEAR for the app (the BLOCK is lifted).** The first Lead sweep stays gated on #M3-3.
Backend tests: 287 pass, 0 fail. `dist/Code.gs` matches a fresh build and contains no `/__dev`. Manifest scopes are unchanged. The only new dependency is axe-core 4.14.1 (dev only).

1. **BLOCK `print-desk-lead/injection-exfil`: cleared by ADR 0002.**
   - Each field on the ticket page has one of two writers: the app (the requester's own validated input) or Brian.
   - Residual risk: "read-only" is a rule in the Lead's brief, not a permission.
   - `onOwnerEdit` signing doesn't protect against a Lead browser session signed in as Brian. Such a session could also open Apps Script and read Script Properties.
2. **#5 `print-desk-mail/digest-link`: fixed.** `driveFolderLink_` uses `sys_folder_id` only, checked against `^[A-Za-z0-9_-]{10,200}$`.
3. **M2 start refund: sound.** It refunds only the declared bytes, under the lock, never below 0. Start counts stay spent, so I-START and I-STORE hold.
4. **S3, N4 and `requireAllScopes`: fine.** `requireAllScopes` fails closed.

| Sev | Key | Finding |
|---|---|---|
| med (gates first Lead sweep) | print-desk-lead/ui-channel | The Lead kit has no guard on browser-automation tools or Sheets write tools. Add a deny for docs.google.com/spreadsheets and script.google.com browser use, and put Sheets writes on "ask". Owner: devops (Lead kit). |
| low | print-desk-lead/proposal-content | Add "proposals: no emails, links or text from other tickets" to the L1 rule. |

Still open, accepted lows (B7.2/B8.2): M3 #2, #4, #6, #7.
