# Print Desk one-click setup (clasp)

Brian double-clicks **Set up Print Desk.cmd**. It runs `setup-print-desk.mjs` with Node, which uses Google's clasp
(`@google/clasp@3.4.1` via `npx -y`) to create the "Print Desk inbox" Sheet and its script (or update the existing
one), upload `Code.gs` + `appsscript.json`, and publish the web app. He presses Enter once, clicks Allow at Google's
sign-in, flips the Apps Script API switch if Google says it's off, then follows the last line it prints
(**Print desk > Set up the desk** in the Sheet; the PIN is typed there, never here).

| Command (in `apps-script/print-desk`) | What it does |
|---|---|
| `npm run setup:bundle` | Builds `out/print-desk-setup/` (gitignored): the .cmd (CRLF), the .mjs, `Code.gs`, `appsscript.json`, `CHECKSUMS.txt` |
| `npm run setup:check` | `--check`: shows what it found and that clasp runs; writes nothing. Run this on Brian's PC before handing over |
| `npm test` | Includes `test/setup-script.test.mjs` (fake clasp, no network) |

- Local project folder: `%USERPROFILE%\OneDrive\Documents\App Development\print-desk-google` (`.clasp.json`, `src/`,
  `deployment.json`). Without OneDrive: `%USERPROFILE%\Documents\print-desk-google`.
- Result for the team (no secrets): `%USERPROFILE%\OneDrive\Desktop\cleanup\print-desk-setup-result.json`. Its
  `execUrl` goes into the desk page with `scripts/set-desk-exec-url.sh`.
- The clasp sign-in is kept only in a fresh temp folder passed with `-A`; at the end the token is revoked and the
  folder deleted. `~/.clasprc.json` is never used.
- An update keeps the deployment id (`create-deployment -i`), so the `/exec` address stays the same.
- Test/dev overrides (`PD_CLASP`, `PD_STATE_DIR`, `PD_RESULT_FILE`, `PD_SKIP_REVOKE`, `PD_NO_BROWSER`,
  `PD_SKIP_API_PREFLIGHT`, `PD_SCRIPT_API_BASE`) are listed at the top of `setup-print-desk.mjs`.
