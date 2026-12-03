# Spec: Print Desk

- Feature slug: `print-desk`
- Status: draft for build (2026-12-03). Architecture: [`docs/architecture/print-desk.md`](../architecture/print-desk.md),
  ADR [`0001`](../adr/0001-print-desk-backend.md), tasks [`docs/tasks/print-desk.md`](../tasks/print-desk.md).
- **Primary user: Brian and the people he gives the PIN to (confirmed by CEO via Lead, 2026-12-03).** Owner side:
  Brian and his assistant AI, the Lead, which sweeps the inbox through its Google Sheets and Drive connectors.

## Goal
People without a Claude account can ask Brian for a free 3D print and follow it to pickup, from a private page on
gnoshcodes.com, with no account and no password. Brian (and the Lead) run the queue from one Google Sheet.

Example: Brian texts a neighbour the desk address and the PIN. She enters the PIN, asks for "Replacement dishwasher
rack clip", attaches the STL and two photos, picks "white", and gets ticket #1009 with a private link by email. When
Brian sets the status to `printing` she gets an email; when it is `ready` the page shows a Ready banner with pickup
notes.

## Scope
In: PIN gate, request form with uploads, ticket page with status stepper and two-way thread, emails to the
requester, owner inbox in a Google Sheet + private Drive folder, spam and abuse limits, 60-day file purge.
Out: payments of any kind, accounts, an owner web UI (the Sheet is the owner UI), uploads after the ticket is
created, showing photos or files back on the ticket page, public listing or marketing of the desk.

## Acceptance criteria
Gate
- **AC-1** The desk page asks for a PIN before showing the form. The form and every upload and submit call need a
  valid server-issued session; without it the server rejects the call (`SESSION_INVALID`). Checked server-side.
- **AC-2** A wrong PIN returns `PIN_WRONG`. 5 wrong PINs within 15 minutes lock the gate for everyone for 1 hour
  (`GATE_LOCKED`, with the unlock time); a correct PIN is also refused while locked. Brian gets one email per lock.
- **AC-3** The PIN lives only in the script's Script Properties (`PRINT_DESK_PIN`), set by Brian. It never appears
  in the repo, docs, PR text, logs, emails or the Sheet. Changing the property takes effect on the next request
  without a redeploy and ends every open session. A PIN shorter than 6 characters, or none, keeps the gate closed
  (`GATE_CLOSED`).
Form
- **AC-4** Fields: kind (new print / reprint / fix / other), title, link to model, model file (STL, 3MF, STEP;
  max 25 MB), up to 3 photos, colors (swatches, "any color", color note), quantity (1-20), size, need-by date,
  notes, name, email. Required: kind, title, name, email; for kind "new print" a model link or model file.
- **AC-5** Photos are shrunk in the browser to about 2 MB or less (JPEG, long side at most 2560 px) before upload;
  the server refuses a photo over 2.5 MB or one that is not a JPEG by its first bytes.
- **AC-6** The server refuses a model file over 25 MB (26,214,400 bytes), with a wrong extension, or whose first
  bytes don't match its type (STL ASCII/binary, 3MF zip, STEP `ISO-10303-21;`), with `FILE_TYPE` / `FILE_TOO_BIG`.
- **AC-7** A filled honeypot field, or a submit less than 15 seconds after the PIN was accepted, is refused
  (`BOT_CHECK`). The form keeps what the person typed so a real person can retry.
- **AC-8** One session can submit one ticket (`SESSION_USED` after). Daily caps (tickets, upload bytes, replies)
  return `RATE_LIMITED`.
Ticket
- **AC-9** On submit the person gets the next ticket number (first one #1009, never reused, no gaps from races)
  and a private link of the form `.../ticket.html#<number>.<key>` with a 128-bit key. The link is shown on screen
  with a copy button and emailed.
- **AC-10** The ticket page, opened with the link, shows: number, title, kind, a status stepper
  new > reviewing > queued > printing > ready > done, with `waiting` and `cancelled` shown as side states; the thread
  (requester and "desk" messages, oldest first); a Ready banner (with Brian's pickup note) when status is `ready`;
  the list of attached file names (or "files removed" after purge); and, when Brian has entered a filament cost, a
  row reading exactly: `for educational purposes only - gnoshcodes doesn't charge for 3D prints`.
- **AC-11** The ticket page has no upload control. The requester can post a text reply (max 2,000 characters).
- **AC-12** A wrong or missing key shows the same "ticket not found" for every case (no hint whether the number
  exists).
Emails (to the requester, plain text, from Brian's Gmail)
- **AC-13** Sent on: ticket created (with link), status changed to `printing`, status changed to `ready`, and each
  desk reply (with the reply text). Each includes the ticket link. Each is sent at most once.
- **AC-14** Status changes and desk replies made in the Sheet (by Brian or the Lead) are emailed within about 10
  minutes. Emails that hit the daily quota are queued and sent the next day, not lost.
Owner side
- **AC-15** Every ticket is a row in the "Print Desk inbox" Sheet; replies are rows in a `messages` tab; files are
  in a private Drive folder per ticket. Brian or the Lead sets status from a dropdown, replies by adding a
  `messages` row with author `desk`, adds private notes with author `note` (never shown or emailed), and downloads
  files from the ticket's folder link.
- **AC-16** Brian gets at most one digest email per 5-minute run listing new tickets and requester replies
  (can be turned off).
Privacy and retention
- **AC-17** Only the link holder and the owner side can see a ticket. The page shows the requester's name but masks
  the email. Nothing on the ticket page loads from a third party with the key in the URL; the key is in the URL
  fragment and pages send no referrer.
- **AC-18** Files of a ticket are moved to Drive trash 60 days after it is `done` or `cancelled` (Drive deletes them
  for good 30 days later); uploads never attached to a ticket are trashed after 24 hours.
Private page
- **AC-19** The desk pages carry `<meta name="robots" content="noindex, nofollow">`, are linked from nowhere on
  the site, and are not in `robots.txt` or any sitemap.
- **AC-20** $0 and no new accounts: Brian's existing Google account (Apps Script, Sheets, Drive, Gmail) and the
  existing GitHub Pages site only.

## Assumptions (made by the architect; reversible unless noted)
1. Backend is a Google Apps Script web app bound to the "Print Desk inbox" Sheet (ADR 0001). Default direction,
   pending Brian's confirmation.
2. Ticket numbers start at #1009 to continue the existing numbering. If another system still hands out numbers
   (the earlier desk for Claude users), the Sheet becomes the one counter; see open question 1 in the architecture.
3. "Purge" = move to Drive trash (auto-deleted after 30 days), not an immediate permanent delete. Ticket rows (name,
   email, thread) are kept; see open question 2.
4. Ticket links stay valid after the ticket closes; Brian can issue a new link (old one stops working) by ticking
   `send_new_link`.
5. Requester replies are allowed on closed tickets until the files are purged (then read-only).
6. The color swatch list is a starter palette (architecture §5.3) until Brian names his filament colors.
7. Emails are plain text, sent with MailApp from Brian's Gmail with the name "gnoshcodes print desk"; consumer
   quota is 100 recipients a day, so daily ticket cap defaults to 15.
8. The desk path is not a secret (the repo is public); the PIN is the control.

## Panels
Brain Trust and Focus Group skipped: internal tool for the CEO and people he hands the PIN to, $0, reversible.
A `security-engineer` review of the architecture substitutes (it touches personal data, uploads and external
input) and is required before build starts.
