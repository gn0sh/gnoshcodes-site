# Platform facts

Facts about the platforms this site's features depend on, with how each was checked. Full table with design
consequences: [`docs/architecture/print-desk.md` §2](architecture/print-desk.md#2-platform-facts).

## Google Apps Script (Print Desk), checked 2026-12-03
Verified in Google's docs:
- Consumer accounts: 100 email recipients/day; 6 min per execution; 90 min/day trigger runtime; 30 simultaneous
  executions per user; Script Properties 9 KB/value, 500 KB/store; URL Fetch 50 MB per call, 20,000 calls/day.
  [Quotas](https://developers.google.com/apps-script/guides/services/quotas)
- `doPost(e)` gets the body in `e.postData.contents`; no request-size limit is documented.
  [Web Apps](https://developers.google.com/apps-script/guides/web)
- ContentService output redirects to a one-time `script.googleusercontent.com` URL; clients must follow redirects.
  [Content Service](https://developers.google.com/apps-script/guides/content)
- Drive resumable uploads: chunks in multiples of 256 KB, `308` until complete, session URI valid one week.
  [Drive uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
- "Script executions and API requests don't cause triggers to run" (`setValue` doesn't fire `onEdit`), so the
  Lead's Sheets-connector writes never fire the owner-approval edit trigger.
  [Triggers](https://developers.google.com/apps-script/guides/triggers)
- Drive `about.get` (storage quota) is authorized by `drive.file`.
  [about.get](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get)

Community-reported, to confirm at first deploy (task R1 in `docs/tasks/print-desk.md`):
- `text/plain` POST from another origin works without preflight and the redirected JSON is readable.
- The real `doPost` body cap; `UrlFetchApp` with `Content-Range` and a `308` reply; `getActiveSpreadsheet()` in a
  bound web app under `spreadsheets.currentonly`.
- Unverified: an installable `onEdit` fires for edits made in the Sheets mobile apps.
- Unverified (F14): Drive REST through `UrlFetchApp` with the script's own token works without enabling the Drive
  API in the script's default Cloud project, and whether enabling the Drive advanced service changes the OAuth
  scopes. Google's docs couldn't be fetched from the build sandbox on 2026-12-03 (proxy 403). The manifest now
  enables the Drive advanced service (M2 security review); R1 check: the consent screen lists exactly the six scopes
  of architecture §12.1, and `setup()` creates the Drive folders; `HTTP 403` there means add the Drive service once
  in the editor (README).
- Unverified (F15): in an installable on-edit trigger, `e.user.getEmail()` gives the owner's address when he edits
  his own Sheet. If it is blank, nothing gets signed (held replies show in the digest). R1 check: a desk reply typed
  on a computer is sent.

## Site
- Repo `gn0sh/gnoshcodes-site` is public (checked with `gh api`, 2026-12-03); Pages serves the `gh-pages` branch,
  whose tree mirrors `main` (including `docs/`). There is no sitemap; `robots.txt` allows everything.

## Publish allowlist and HTTPS (D1, 2026-12-03)

- Publishing: `scripts/publish-pages.sh` (allowlist, `--dry-run`). Dry run: 39 files, the desk folder included, 0 from `apps-script/`, 0 sitemap files. `robots.txt` on `main` is identical to `gh-pages` (`User-agent: *`, `Allow: /`).
- Existing `gh-pages` also carries `README.md` and `docs/quick-invoice-page-research.md`; the allowlist drops them, so the first publish removes both from the live site.
- Pages `https_enforced`: **unverified**. `gh api repos/gn0sh/gnoshcodes-site/pages` returns 403 from the agent proxy, and `curl -sI http://gnoshcodes.com` is blocked too (host not allowed). Needs a check from Brian's side: Settings > Pages > "Enforce HTTPS" checked, or `curl -sI http://gnoshcodes.com` shows `301` to `https://`.
