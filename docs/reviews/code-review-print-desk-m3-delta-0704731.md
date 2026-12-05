# Code review delta: Print Desk M3, 961f040..0704731

**APPROVE.** test:all 398 tests, 397 pass, 0 fail, 1 skipped. Rebuilding dist leaves it unchanged.

- **Fixed:** S1, S2 (`requireAllScopes` before any change), S3 (`LAST_DIGEST_AT` stamped first), N1–N6.
- **Correct:**
  - start refund (`uploads.gs:77-87, 330-338`);
  - `driveFolderLink_` regex;
  - stuck-uploads digest and attach backoff (8462a65);
  - `FIRST_TICKET = 1101`, with test vector `_wP3ABVmThDnXL__9KbcVQ` checked independently.
- **D1 (should-fix, `print-desk-docs/ticket-seed-drift`):** the docs disagree on whether the artifact desk still issues numbers, and on the attribution. Fixed in 216beb5. The Lead set #1101, and the artifact desk keeps counting until it's unified.
- **D2 (nit):** B5.1 and ADR 0002 said the vector "keeps 1009". Fixed in 216beb5.
