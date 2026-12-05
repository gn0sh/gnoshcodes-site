# ADR 0001: Print Desk backend on Google Apps Script, Sheet and Drive

- Status: Accepted (2026-12-03). Brian confirmed Apps Script + Sheet + Drive under his account and an own PIN page
  over a Google Form. Security review S1 (`docs/reviews/security-print-desk-arch-73fac26.md`) folded in: decisions
  5, 6, 7, 8 and the consequences below changed.
- **Partly superseded by [ADR 0002](0002-print-desk-lead-read-only.md) (2026-12-03):** in v1 the Lead only reads the
  Sheet; decision 8's Lead writes (status, `draft`/`note` rows) no longer apply. Ticket numbers seed at #1101.
- Feature: `print-desk`. Spec: [`docs/specs/print-desk.md`](../specs/print-desk.md). Architecture:
  [`docs/architecture/print-desk.md`](../architecture/print-desk.md).

## Context
gnoshcodes.com is static GitHub Pages. The Print Desk needs a server for: a PIN check that can't be bypassed,
uploads up to 25 MB, a ticket counter, private ticket pages, emails, and an owner inbox the Lead can read and write
with the Google Sheets connector it already has. Constraints: $0, no new accounts, Brian sets the PIN
himself in a server-side store.

## Decision
1. **One Apps Script web app, bound to a Google Sheet "Print Desk inbox"** in Brian's account. Deployed
   *Execute as: Me*, *Who has access: Anyone*. The static pages call its `/exec` URL with `fetch`, POST,
   `Content-Type: text/plain` (a CORS "simple request", so no preflight), `redirect: "follow"`,
   `credentials: "omit"`. Every response is JSON from `ContentService` in an `{ok, data | error}` envelope (Apps
   Script can't set HTTP status codes).
2. **The Sheet is the owner UI and the Lead's API.** Tabs `tickets`, `messages`, `uploads`, `outbox`, `log`.
   Brian edits only named owner columns and appends `messages` rows (the Lead less, decision 8); a 5-minute time trigger notices status
   changes and new desk replies and sends emails (API edits don't fire `onEdit`, so polling is the one path).
3. **Least-privilege scopes, set explicitly in `appsscript.json`:** `spreadsheets.currentonly` (only this Sheet),
   `drive.file` (only files the app made), `script.send_mail` (MailApp, not GmailApp), `script.external_request`,
   `script.scriptapp`, `userinfo.email`. No `DriveApp` and no `GmailApp` in the code, because those force full
   Drive / Gmail scopes: a bug or a hijacked deployment could then reach all of Brian's Drive or mail. Drive work goes
   through the Drive v3 REST API with `UrlFetchApp` and `ScriptApp.getOAuthToken()`.
4. **Chunked uploads proxied into a Drive resumable upload.** The browser sends each file in 4 MiB chunks
   (base64 in JSON, about 5.6 MB per POST); the script starts a Drive resumable session server-side and forwards each
   chunk with `Content-Range`. The Google OAuth token and the session URI never reach the browser. Reasons: Google
   documents no request-size limit for `doPost` (so a single 33 MB base64 POST is unproven), each execution stays
   small in memory and time, and phones get progress and per-chunk retry. Spike B0 measures the real limits.
5. **PIN gate with global lockout and HMAC sessions.** PIN in Script Properties. Apps Script can't see client IPs,
   so lockout is global: 5 wrong in 15 minutes locks the gate 1 hour for everyone and emails Brian (at most once
   per 24 h); sessions already issued keep working during a lock, and weak PINs keep the gate closed. A correct PIN
   returns a 2-hour HMAC-SHA256 session token; the HMAC key mixes an auto-generated secret with a hash of the
   current PIN, so changing the PIN ends all sessions. Lockout state is kept in Script Properties (durable), not
   CacheService (which may evict).
6. **Ticket links are HMAC-derived, not stored.** *Deviation from the brief (which said: random token, store its
   SHA-256).* Key = first 128 bits of `Utilities.computeHmacSha256Signature("<ticket>:<link_nonce>", LINK_SECRET)`
   (value first, key second; test vector in architecture §10), base64url; the Sheet
   holds only the random `link_nonce`, `LINK_SECRET` lives in Script Properties. Why: with hash-only storage the
   server can never show the link again, so the "printing", "ready" and reply emails couldn't carry it and a failed
   first email would lose it. With this scheme the Sheet alone still can't produce a link (it needs the secret, which
   only the script editor sees), every email carries the link, and a new nonce revokes a link. Rotating
   `LINK_SECRET` revokes every link at once (emergency).
7. **Ticket counter under `LockService`**: next number = max(`NEXT_TICKET` property, highest number in the Sheet + 1),
   seeded at 1101 (clear of the Lead's artifact desk, which still uses 1009 and up), so rows added by hand can't
   collide. This Sheet is the only ticket counter from 1101 on.
8. **The Lead drafts; Brian signs what requesters see** (security review S1, finding 1, high). The Lead reads
   untrusted requester text, so its output must not reach a requester on its own. The Lead writes only `status` and
   `messages` rows with author `draft` or `note`. Text shown or emailed to a requester (`desk` rows, `ready_note`,
   `filament_cost`) must carry an HMAC signature (`HMAC_SECRET`, which the Lead can't read) that only an installable
   `onEdit` trigger writes. Google documents that API writes never fire triggers, so the Lead's connector writes can't
   be signed; Brian's own edits in the Sheets UI are. Brian approves a draft by changing its author to `desk`.
   Unsigned or over-cap text (2,000 / 500 / 80 chars) is held and listed in his digest. Lead sweeps run with this
   Sheet only (no Gmail, other Drive, artifacts or web) and never open model files or requester links. Requester
   emails carry no requester text (fixed templates, subject `Print desk #<n>`) and go only to the address signed at
   creation (`sys_email_sig`).

## Alternatives considered
- **Cloudflare Workers + D1/KV/R2 + an email API (Resend, Postmark, MailChannels).** Strongest case for it: real
  HTTP status codes, client IP for per-person rate limits, large request bodies, fast cold starts, proper secrets
  (`wrangler secret`), a generous free tier. Rejected: two new accounts (Cloudflare, email provider) are a hard stop
  and break the "no new accounts" constraint; email from a new domain sender needs DNS (SPF/DKIM) work on
  gnoshcodes.com; and the Lead can't read D1 or R2 with its connectors, so requirement 5 would need an export job or a
  new connector. Revisit if Apps Script quotas or anonymous web-app access stop working.
- **Google Forms with file upload.** Zero code, but file-upload questions require the respondent to sign in to
  Google, and there's no private ticket page or thread. Rejected.
- **GitHub Issues / Discussions.** Needs a GitHub account and is public. Rejected.
- **Hosted form services (Formspree, Tally, Jotform).** New account, files on a third party, no ticket page.
  Rejected.
- **Hash-only ticket tokens (the brief's version).** Simpler and the server can't recover links; rejected for the
  email and recovery reasons in decision 6.
- **Single-POST upload of the whole base64 file, or chunks saved as temp Drive files and joined at the end.**
  Single POST relies on an undocumented limit; joining needs the whole 25 MB decoded in one execution (Apps Script
  byte arrays are JS number arrays, memory-heavy). Kept as the fallback if the resumable proxy fails the spike.
- **`DriveApp` / `GmailApp`.** Less code, but full Drive and Gmail scopes for an anonymous-facing web app. Rejected.
- **Lead boundary as a written rule only** (the original design: the Lead guide marks requester text untrusted, the
  Lead may write `desk` rows). Strongest case: zero code, the Lead is Brian's own assistant, and the desk is tiny.
  Rejected: an injected instruction is exactly the case where the Lead stops following its guide, and the result
  (other requesters' names and emails mailed out from Brian's Gmail) is not reversible.
- **No Lead access at all** (Brian sweeps alone). Strongest case: removes the risk completely. Rejected: the Lead's
  triage and drafting is half the reason for the Sheet; with signatures the residual is a wrong status or a bad
  draft Brian reads first.
- **Approval by a checkbox or a menu item instead of the edit trigger.** A checkbox can be ticked by the Lead through
  the API, so it proves nothing; a menu needs the `script.container.ui` scope and a computer. The edit trigger needs
  no new scope; its gap (mobile apps, F13 in the architecture) is checked at first deploy.
- **Standalone script with `openById`.** Keeps the script separate from the Sheet (a Sheet editor could otherwise
  open the script and read Script Properties), but needs the full `spreadsheets` scope. Rejected while the Sheet is
  shared with no one; revisit if Brian ever shares it with edit rights.

## Consequences
- $0; runs in Brian's existing Google account. Brian deploys it himself (production deploy, hard stop 1) and sets
  the PIN himself (secret, hard stop 5); the team never sees the PIN.
- Consumer quotas bound the desk (verified, see architecture §2): 100 email recipients a day, 6 min per execution,
  90 min a day of trigger runtime, 30 simultaneous executions per user. Daily ticket cap defaults to 15.
- Global lockout means anyone who knows the path can lock the gate for an hour at a time (denial of service on a
  free internal tool, **accepted** after S1 finding 5): the `/exec` URL is public in the repo, 5 POSTs an hour keep
  the gate locked, and floods can fill the 30 simultaneous executions. Mitigations: issued sessions keep working,
  `health` no longer reveals gate state, Brian gets one email a day and can unlock, change the PIN or close the desk.
  Recorded option, not built: carry the deployment id in the link fragment Brian hands out instead of the repo.
- Any change to the scope list (including the `openById` and `script.container.ui` fallbacks) needs a new
  `security-engineer` review first.
- Replies Brian writes on the Sheets mobile apps may need approval from a computer if the edit trigger doesn't fire
  there (checked at first deploy).
- Status emails lag up to ~5 minutes (trigger interval); Lead-drafted replies wait for Brian.
- Each request is a cold-ish Apps Script execution (about 1-3 s). Fine for a low-volume desk.
- Google could change anonymous web-app access or the redirect/CORS behaviour; that is unversioned and only
  community-documented. The alternative above is the exit.
- Reversible: data is one Sheet and one Drive folder; nothing is migrated.
