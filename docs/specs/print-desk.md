# Spec: Print Desk

- Feature slug: `print-desk`
- Status: draft for build (2026-12-03). Architecture: [`docs/architecture/print-desk.md`](../architecture/print-desk.md),
  ADR [`0001`](../adr/0001-print-desk-backend.md), tasks [`docs/tasks/print-desk.md`](../tasks/print-desk.md).
- **Primary user: Brian and the people he gives the PIN to (confirmed by CEO via Lead, 2026-12-03).** Owner side:
  Brian and his assistant AI, the Lead, which **reads** the Sheet about every 30 minutes and mirrors tickets into its
  own daily print page for Brian; it never writes the Sheet (ADR 0002, 2026-12-03).

## Goal
People without a Claude account can ask Brian for a free 3D print and follow it to pickup, from a private page on
gnoshcodes.com, with no account and no password. Brian runs the queue from one Google Sheet; the Lead reads it.

Example: Brian texts a neighbour the desk address and the PIN. She enters the PIN, asks for "Replacement dishwasher
rack clip", attaches the STL and two photos, picks "white", and gets ticket #1101 with a private link by email. When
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
  (`GATE_LOCKED`, with the unlock time); a correct PIN is also refused while locked. Sessions already issued keep
  working during a lock. Brian gets at most one lockout email per 24 hours.
- **AC-3** The PIN lives only in the script's Script Properties (`PRINT_DESK_PIN`), set by Brian. It never appears
  in the repo, docs, PR text, logs, emails or the Sheet. Changing the property takes effect on the next request
  without a redeploy and ends every open session. A PIN shorter than 6 characters, a weak one (repeated, sequential
  or common, e.g. `123456`, `121212`, `password`), or none keeps the gate closed (`GATE_CLOSED`). Brian is advised
  to use 8+ characters or a short phrase.
Form
- **AC-4** Fields: kind (new print / reprint / fix / other), title, link to model, model file (STL, 3MF, STEP;
  max 25 MB), up to 3 photos, colors (swatches, "any color", color note), quantity (1-20), size, need-by date,
  notes, name, email. Required: kind, title, name, email; for kind "new print" a model link or model file. Colors
  are the starter palette (black, white, gray, silver, red, orange, yellow, green, blue, purple, pink, brown, gold,
  clear) until Brian lists his filaments. Below the form a privacy line reads: "We keep your name, email, request and
  files to handle your print. Brian and his AI assistant can see them. If you ask for AI ideas, Claude, an AI
  service from Anthropic, reads your description too. Files are deleted 60 days after your ticket closes, and your
  name, email and messages a year after. To have them deleted sooner, say so in a reply on your ticket page."
- **AC-5** Photos are shrunk in the browser to about 2 MB or less (JPEG, long side at most 2560 px) before upload;
  the server refuses a photo over 2.5 MB or one that is not a JPEG by its first bytes.
- **AC-6** The server refuses a model file over 25 MB (26,214,400 bytes), with a wrong extension, or whose first
  bytes don't match its type (STL ASCII/binary, 3MF zip, STEP `ISO-10303-21;`), with `FILE_TYPE` / `FILE_TOO_BIG`.
- **AC-7** A filled honeypot field, or a submit less than 15 seconds after the PIN was accepted, is refused
  (`BOT_CHECK`). The form keeps what the person typed so a real person can retry.
- **AC-8** One session can submit one ticket: a repeat `submit` returns that same ticket again (no second ticket), and uploads after it get `SESSION_USED`. Daily caps return `RATE_LIMITED`: 15 tickets,
  1 ticket per email address, 100 MB of uploaded bytes (counted as they arrive), 100 replies, 10 replies per ticket.
  Uploads also pause when Brian's Drive has under 2 GB free (text-only requests still work).
Ticket
- **AC-9** On submit the person gets the next ticket number (first one #1101, never reused, no gaps from races;
  the Sheet is the only counter)
  and a private link of the form `.../ticket.html#<number>.<key>` with a 128-bit key. The link is shown on screen
  with a copy button and emailed.
- **AC-10** The ticket page, opened with the link, shows: number, title, kind, a status stepper
  new > reviewing > queued > printing > ready > done, with `waiting` and `cancelled` shown as side states; the thread
  (requester and "desk" messages, oldest first); a Ready banner (with Brian's pickup note) when status is `ready`;
  the list of attached file names (or "files removed" after purge); and, when Brian has entered a filament cost, a
  row reading exactly: `for educational purposes only - gnoshcodes doesn't charge for 3D prints`.
- **AC-11** The ticket page has no upload control. The requester can post a text reply (max 2,000 characters).
- **AC-12** A wrong or missing key shows the same "ticket not found" for every case (no hint whether the number
  exists); the key is checked before anything else. A ticket closed for 60 days or more is also "not found" (the
  link expires), unless Brian reopens it.
Emails (to the requester, plain text, from Brian's Gmail)
- **AC-13** Sent on: ticket created (with link), status changed to `printing`, status changed to `ready`, and each
  desk reply (with the reply text). Each includes the ticket link. Each is sent at most once. Subject is
  `Print desk #<n>`; bodies are fixed templates and contain no requester-written text (no title, name or notes),
  only the number, status, link and Brian's own text. An email whose address was changed in the Sheet after the
  ticket was created is not sent; Brian is told in the digest.
- **AC-14** Status changes and desk replies Brian wrote are emailed within about 10
  minutes. Emails that hit the daily quota are queued and sent the next day, not lost. Text the Lead proposes reaches
  a requester only when Brian types or pastes it into the Sheet himself; a `desk` row, `ready_note`
  or `filament_cost` written or changed outside the Sheets UI is held, never shown or emailed, and listed in the
  digest. Desk replies over 2,000 characters, `ready_note` over 500 and `filament_cost` over 80 are held too.
Owner side
- **AC-15** Every ticket is a row in the "Print Desk inbox" Sheet; replies are rows in a `messages` tab; files are
  in a private Drive folder per ticket. Only the app and Brian write the Sheet. Brian sets status from a dropdown,
  adds private notes with author `note` (never shown or emailed), replies with author `desk`, writes `ready_note` and
  `filament_cost`, and downloads files from the ticket's folder link. The Lead only reads the Sheet (about every 30
  minutes), mirrors open tickets into its own daily print page with any proposed replies, never writes the Sheet,
  never opens files, folders or links, and sends desk text only to Brian (architecture §12.4, ADR 0002).
- **AC-16** Brian gets at most one digest email per hour listing new tickets, requester replies, `draft` rows and
  held text (can be turned off). Owner emails (digest, lockout, alerts) are capped at 15 a day, apart from the
  requester emails' budget.
Privacy and retention
- **AC-17** Only the link holder and the owner side can see a ticket. The page shows the requester's name but masks
  the email. Nothing on the ticket page loads from a third party with the key in the URL; the key is in the URL
  fragment and pages send no referrer.
- **AC-18** Files of a ticket are moved to Drive trash 60 days after it is `done` or `cancelled` (Drive deletes them
  for good 30 days later); uploads never attached to a ticket are deleted permanently (not trashed) after 24 hours.
  Ticket rows and messages are blanked 1 year after close (task B10, due 2027-11-15).
Private page
- **AC-19** The desk pages carry `<meta name="robots" content="noindex, nofollow">`, are linked from nowhere on
  the site, and are not in `robots.txt` or any sitemap.
- **AC-20** $0 and no new accounts: Brian's existing Google account (Apps Script, Sheets, Drive, Gmail) and the
  existing GitHub Pages site only.

## Assumptions (made by the architect; reversible unless noted)
1. Backend is a Google Apps Script web app bound to the "Print Desk inbox" Sheet (ADR 0001). Default direction,
   pending Brian's confirmation.
2. Ticket numbers start at #1101, clear of the Lead's artifact desk (at #1008 on 2026-12-03, still counting; the Lead plans to make it take numbers from this Sheet later). Set by the Lead, 2026-12-03. **Decided
   (2026-12-03): this Sheet is the only ticket counter from #1101 on.**
3. **Decided:** closed tickets' files go to Drive trash 60 days after close (auto-deleted 30 days later); unattached
   staging uploads are deleted permanently after 24 hours. Ticket rows (name, email, thread) are kept 1 year after
   close, then blanked (dated task B10).
4. Ticket links stay valid for 60 days after the ticket closes, then show "not found"; Brian can issue a new link
   (old one stops working) by ticking `send_new_link`.
5. Requester replies are allowed while the link works (including on closed tickets, up to 60 days after close).
6. **Decided:** ship the starter color palette (architecture §5.3); Brian edits one list when he names his filaments.
7. Emails are plain text, sent with MailApp from Brian's Gmail with the name "gnoshcodes print desk"; consumer
   quota is 100 recipients a day, so daily ticket cap defaults to 15.
8. The desk path is not a secret (the repo is public); the PIN is the control. Recommended PIN: 8+ characters or
   a short phrase.
9. Security review S1 (2026-12-03) is folded into these ACs and the architecture; dispositions in
   `docs/tasks/print-desk.md`.
10. **Decided (2026-12-03): the Lead reads the Sheet, never writes it (v1)** (ADR 0002). The Lead confirmed its
    tools can read but not reliably write the Sheet. Resolves the M3 security block.

## Panels
Brain Trust and Focus Group skipped: internal tool for the CEO and people he hands the PIN to, $0, reversible.
A `security-engineer` review of the architecture substitutes (it touches personal data, uploads and external
input) and is required before build starts.
