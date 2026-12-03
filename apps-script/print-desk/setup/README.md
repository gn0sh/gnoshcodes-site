# Print Desk one-click setup (clasp)

Brian double-clicks **Set up Print Desk.cmd**. It runs `setup-print-desk.mjs` with Node, which uses Google's clasp
3.4.1 to create the "Print Desk inbox" Sheet and its script (or update the existing one), upload `Code.gs` +
`appsscript.json`, and publish the web app. He presses Enter once, clicks Allow at Google's sign-in, flips the Apps
Script API switch if Google says it's off, then follows the last line it prints (**Print desk > Set up the desk** in
the Sheet; the PIN is typed there, never here). After an update that changed the code he runs **Set up the desk**
again and clicks **Close** on the PIN window.

| Command (in `apps-script/print-desk`) | What it does |
|---|---|
| `npm run setup:bundle` | Builds `out/print-desk-setup/` (gitignored): the .cmd (CRLF), the .mjs, `Code.gs`, `appsscript.json`, `clasp-lock/`, `CHECKSUMS.txt` |
| `npm run setup:check` | `--check`: shows what it found and every checksum, installs (or reuses) the locked clasp and runs `clasp --version`. Changes nothing but the clasp cache. Run this on Brian's PC before handing over |
| `npm test` | Includes `test/setup-script.test.mjs` (fake clasp and fake npm, no network) |

- **Pinned clasp.** `clasp-lock/package-lock.json` pins clasp and its whole tree (296 packages, all with integrity
  hashes, none with install scripts). The script runs `npm ci --ignore-scripts --no-audit --no-fund` into
  `%LOCALAPPDATA%\gnoshcodes\clasp-3.4.1` (Linux/macOS: `~/.cache/gnoshcodes/clasp-3.4.1`) and reuses it while the
  hash of the lock files matches. clasp is run as `node <clasp bin>`; there is no `npx` and no PATH lookup.
  To change the version: edit `clasp-lock/package.json` and `CLASP_VERSION`, run
  `npm install --package-lock-only --ignore-scripts` in `clasp-lock/`, and get a security review.
- Local project folder: `%USERPROFILE%\OneDrive\Documents\App Development\print-desk-google` (`.clasp.json`, `src/`,
  `deployment.json`). Without OneDrive: `%USERPROFILE%\Documents\print-desk-google`. The real path (no links) is
  what clasp gets.
- Result for the team (no secrets): `%USERPROFILE%\OneDrive\Desktop\cleanup\print-desk-setup-result.json`. Its
  `execUrl` goes into the desk page with `scripts/set-desk-exec-url.sh`. `revoked: false` or
  `authFolderDeleted: false` means the sign-out didn't finish; the script then tells Brian to remove clasp at
  https://myaccount.google.com/permissions.
- The clasp sign-in is kept only in a fresh temp folder passed with `-A` (clasp 3.4.1 uses `~/.clasprc.json` only
  when `-A` is absent). At the end, or on Ctrl+C or a closed window, clasp is stopped, the token is revoked and the
  folder deleted. Revoking ends clasp's grant on the whole Google account.
- An update keeps the deployment id (`create-deployment -i`), so the `/exec` address stays the same.
- The .cmd works from `%TEMP%` with `NoDefaultCurrentDirectoryInExePath=1`, so a stray `node.exe` in the download
  folder is never run.
- Test/dev overrides (`PD_CLASP`, `PD_CLASP_CACHE`, `PD_NPM_CLI`, `PD_STATE_DIR`, `PD_RESULT_FILE`,
  `PD_SKIP_REVOKE`, `PD_NO_BROWSER`, `PD_SKIP_API_PREFLIGHT`, `PD_SCRIPT_API_BASE`, `PD_REVOKE_URL`) are listed at
  the top of `setup-print-desk.mjs`.
