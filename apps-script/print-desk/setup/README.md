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
| `npm run setup:check` | `--check`: shows what it found and every checksum, installs the locked clasp (`npm ci`) and runs `clasp --version`; reports leftover sign-in folders without touching them. Changes nothing but the clasp cache. Run this on Brian's PC before handing over |
| `npm test` | Includes `test/setup-script.test.mjs` (fake clasp and fake npm, no network) |

- **Pinned clasp.** `clasp-lock/package-lock.json` pins clasp and its whole tree (296 packages, all with integrity
  hashes, none with install scripts). Every run does `npm ci --ignore-scripts --prefer-offline --no-audit --no-fund`
  (npm re-checks every package's integrity; an existing tree is never trusted) in place in
  `%LOCALAPPDATA%\gnoshcodes\clasp-3.4.1-<lock hash8>` (Linux/macOS: `~/.cache/gnoshcodes/...`). Folders for other
  hashes or older layouts are removed first, ignoring failures; nothing is renamed. clasp is run as `node <clasp bin>`; there is no `npx` and no PATH lookup.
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
  when `-A` is absent). On every exit (success, error, Ctrl+C, closed window) clasp is stopped, the tokens are read
  into memory, the folder is deleted first, and then the tokens are revoked (an interrupt finishes within 3 s). A
  `print-desk-auth-*` folder a crashed run left behind is deleted and revoked at the next start (`--check` only
  reports it). An interrupt after a good deploy keeps `ok: true`. Revoking ends clasp's grant on the whole Google
  account.
- Permission check (added after the Dec 5 2026 run failed at push with "Request had insufficient authentication
  scopes"): right after sign-in, the script POSTs the access token to Google's tokeninfo endpoint and checks the
  granted scopes for `script.projects`, `script.deployments` and `script.webapp.deploy` (plus `drive.file` for a new
  desk). If any is missing (a box left unticked on Google's consent page), it signs out and revokes that partial
  grant, tells Brian to tick every box, and signs in again, at most 3 sign-ins, before anything is changed. The
  result file records `scopeCheck` (`ok`, `missing`, `not-checked`), `signIns` and `missingScopes`. If tokeninfo
  can't be read, the run goes on as before (`not-checked`).
- An update keeps the deployment id (`create-deployment -i`), so the `/exec` address stays the same.
- The .cmd works from `%TEMP%` with `NoDefaultCurrentDirectoryInExePath=1`, so a stray `node.exe` in the download
  folder is never run.
- Test/dev overrides (`PD_CLASP`, `PD_CLASP_CACHE`, `PD_NPM_CLI`, `PD_STATE_DIR`, `PD_RESULT_FILE`,
  `PD_SKIP_REVOKE`, `PD_NO_BROWSER`, `PD_SKIP_API_PREFLIGHT`, `PD_SKIP_SCOPE_CHECK`, `PD_SCRIPT_API_BASE`, `PD_REVOKE_URL`, `PD_TOKENINFO_URL`) are listed at
  the top of `setup-print-desk.mjs`.
