# Print Desk backend (Google Apps Script)

The print desk is a private page on gnoshcodes.com. People you give a PIN can ask for a free 3D print there and
follow it. Ticket numbers start at #1101. Its backend is a small script inside one Google Sheet in your account, the **Print Desk inbox**. Requests
land in the Sheet, files land in a private Drive folder, and emails go out from your Gmail. It costs nothing.

Design: `docs/architecture/print-desk.md` (setup §12.2, PIN §12.3, Lead guide §12.4).

## Brian: set it up (once)
This is the first real deploy, so the team asks you before you do it. It takes about 10 minutes on a computer.

Double-click **Set up Print Desk** on your desktop. It does the rest and tells you each click. When it says the
Sheet is ready, finish in the Sheet:

1. Open the **Print Desk inbox** Sheet. Wait a few seconds for the **Print desk** menu to appear at the top.
2. Click **Print desk > Set up the desk**.
3. Google asks for permission. Click **Continue** (or **Review permissions**) and pick your account. If it says
   "Google hasn't verified this app", click **Advanced**, then **Go to ... (unsafe)**. Check the list matches the
   seven things in Step 10 of the manual setup below, tick **Select all** if you see checkboxes, then click **Allow**.
4. If nothing else happens after **Allow**, click **Print desk > Set up the desk** again.
5. A window called **Print desk PIN** opens. Type your PIN in both boxes (see "The PIN" below) and click **Save PIN**.
6. Wait for "PIN saved. The desk is open.", then click **Close**. If the window says the desk was already set up and
   a PIN works, you can just click **Close**.

If **Set up the desk** shows `Drive create folder failed: HTTP 403`, see the note at the top of the manual setup.

<details>
<summary><strong>Manual setup (for developers / fallback)</strong></summary>

There are 15 steps. Do one at a time, in order.

**Before you start, know the one thing that can go wrong.** In Step 9 you run `setup`. It makes two Drive
folders. If Google answers `Drive create folder failed: HTTP 403`, the Drive API isn't switched on for the script
yet. To fix it: in the Apps Script editor's left bar, click **Services +**, pick **Drive API**, version **v3**, click
**Add**, then run `setup` again. It doesn't add any permission.

1. **Step 1 of 15.** Go to [sheets.new](https://sheets.new) to make a blank Google Sheet.
2. **Step 2 of 15.** Click the title "Untitled spreadsheet" and rename it **Print Desk inbox**.
3. **Step 3 of 15.** Click **Extensions > Apps Script**. A new tab opens with a file called `Code.gs`.
4. **Step 4 of 15.** In `Code.gs`, select all the sample text and delete it.
5. **Step 5 of 15.** Open [`dist/Code.gs`](dist/Code.gs) from this folder on GitHub, click the copy icon at the top right of the code
   (**Copy raw file**), and paste it into the empty `Code.gs`.
6. **Step 6 of 15.** Click the gear (**Project Settings**) on the left and tick **Show "appsscript.json" manifest file in editor**.
7. **Step 7 of 15.** Click the code icon (**Editor**) on the left, open `appsscript.json`, select all, and paste the contents of
   [`appsscript.json`](appsscript.json) from this folder over it.
8. **Step 8 of 15.** Press **Ctrl+S** (Cmd+S on a Mac) to save.
9. **Step 9 of 15.** In the bar above the code, pick **setup** from the function list and click **Run**.
10. **Step 10 of 15.** Google asks for permission. Click **Review permissions** and pick your account. If it says "Google hasn't
    verified this app", click **Advanced**, then **Go to Untitled project (unsafe)** (the name may differ: it is your
    script's project name). Check that it asks for **exactly these seven things and nothing else** (Google's wording
    may differ a little):
    - "View and manage spreadsheets that this application has been installed in" (this Sheet only, not "all your
      Google Sheets spreadsheets");
    - "See, edit, create, and delete only the specific Google Drive files you use with this app" (not "all your
      Google Drive files");
    - "Send email as you";
    - "Connect to an external service";
    - "Allow this application to run when you are not present";
    - "See your primary Google Account email address";
    - "Display and run third-party web content in prompts and sidebars inside Google applications" (this is only
      the **Print desk** menu and its PIN window in this Sheet).

    If it lists anything else, click **Cancel** and tell the team. If you see checkboxes next to the items, tick
    **Select all** (setup stops with an error if any one is left unticked). Then click **Allow** (or **Continue**).
11. **Step 11 of 15.** Wait for the log at the bottom to say `Execution completed`. (If it says `HTTP 403`, see the note above.)
12. **Step 12 of 15.** Set the PIN: go back to the Sheet's tab and reload it. Click **Print desk > Set or change the PIN**,
    type your PIN in both boxes (see "The PIN" below) and click **Save PIN**. Wait for "PIN saved. The desk is
    open.", then click **Close**.
13. **Step 13 of 15.** Click **Deploy > New deployment**. Click the gear next to "Select type" and pick **Web app**.
14. **Step 14 of 15.** Set **Execute as: Me** and **Who has access: Anyone**, then click **Deploy**.
15. **Step 15 of 15.** Copy the **Web app URL** (it ends in `/exec`) and paste it into the team thread. It isn't a secret. The team puts
    it into the desk page.

When the team sends a new version this way: paste the new `dist/Code.gs` over the old one (steps 4-5), paste the new
[`appsscript.json`](appsscript.json) over the old one (step 7), save (step 8), then **Deploy > Manage deployments**,
click the pencil, set **Version: New version**, click **Deploy** (the URL stays the same). Only then, in the Sheet,
click **Print desk > Set up the desk** (it changes nothing that is already set up). Deploy first, so the web app
already runs the new code when setup updates the Sheet. The one-click setup script does it in this order too.

</details>

## The PIN
- **Use 8 or more characters, or a short phrase of 2-3 words** (for example three words you'll remember). The desk
  refuses to open with a PIN shorter than 6 characters or an easy one such as `123456`, `111111`, `121212`,
  `abcdef` or `password`: it shows "The desk is closed right now." That's on purpose. An easy PIN can be guessed,
  and the PIN is the only lock on the request form.
- **Change it:** in the Sheet, **Print desk > Set or change the PIN**, type the new PIN in both boxes, click **Save
  PIN**. It works at once; no new deployment. Everyone who was signed in has to enter the new PIN, and a lockout
  ends. Only you (the Sheet's owner) can save a PIN there.
- **Give it out** in person or by text, not in a group chat.
- **Never paste the PIN** into a thread, the Sheet, a doc, an email to the team or a PR. The team never needs it.
- **Locked out?** After 5 wrong PINs in 15 minutes the desk locks for an hour and emails you (at most once a day).
  To unlock now: in the Sheet, **Print desk > Unlock the gate** (or run `unlockGate` in the editor). If someone
  seems to be guessing, change the PIN.
- **Don't share the Sheet with edit rights.** That also shares the script and the PIN.

## AI ideas (off until you save a key)
People without a file can ask for three drawings, pick one, or ask for up to three rounds of changes. You see only what is ready to make or needs
you, at the top of the digest. Design: `docs/architecture/print-desk.md` §18.
1. In the Claude Console, make a **workspace** just for the desk and give it a **monthly limit**. Make an API key in that workspace.
2. In the Sheet, click **Print desk > AI ideas: key, and who can use them**. Paste the key and click **Save key**. Visitors still see nothing: only you can
   use it.
3. Click **Print desk > AI ideas: draw me a test** and pick one of the three. It makes a real ticket for you, and the drawings come by email. Look at
   them, pick one, ask for a change.
4. Happy with what you see? Open the first box again and click **Open to everyone**.

- **Turn it off:** the same box, **Switch off**. Anything still being drawn comes to you. **Only me, for tests** also hides it from visitors, but finishes
  what they already asked for. The box always says how things stand.
- **Never paste the key** into a chat, a cell, a doc or an email.
- **Limits:** 12 sets of three drawings a day and 120 a month, your tests included. To change them, set `LIMIT_PROOF_SETS_PER_DAY` or
  `LIMIT_PROOF_SETS_PER_MONTH` in Script properties; `0` means none. What each set used is in the `log` tab (`PROOF_TOKENS`).
- **In the digest:** "AI ideas: nothing for you yet" means the AI or the requester is busy with it. "Check the AI key and the credits" means the key was refused
  or its limit is reached; requests still reach you as ordinary tickets.

### Cutting an approved sticker, decal or iron-on
The drawing is in the ticket's folder, named `APPROVED idea ...svg`, at its real size in millimeters. Its words are still typed letters, so turn them into shapes
first. These steps are for Inkscape, which is free.
1. **Once per computer:** install the two fonts, **Desk Tall** and **Desk Round**. They are in [`fonts/`](fonts/) in this folder: download both `.ttf` files,
   double-click each and click **Install**.
2. Open the APPROVED file in Inkscape. If the words look different from the ticket page, the fonts aren't installed yet.
3. Click **Edit > Select All**, then **Path > Object to Path**. Now the words are shapes.
4. What comes next depends on what it is:
   - **Sticker:** print the whole picture. Only the shape with the id `cut` is for the blade: the white one behind everything else.
   - **Vinyl and iron-on:** pieces of one color may overlap, and the blade would cut through them. Select all pieces of one color, click **Path > Union**, and
     **compare with the ticket page**: Inkscape can fill in a hole there. If it did, press Ctrl+Z and leave those pieces as they were. Do this for each color.
   - **Iron-on:** also click **Object > Flip Horizontal**, because it is cut from the back.
5. Click **File > Save As**, choose **Plain SVG** and a new name, and open that file in your cutting program. Check the width there against the size on the ticket.

An approved **3D print** is only a sketch: it still needs a real model.

## Pausing or stopping the desk
- **Pause:** Project Settings > Script properties > **Edit script properties** > **Add script property**, type
  `DESK_OPEN` with the value `false` > **Save script properties**. New visitors see "closed" and the request
  form stops; people's ticket pages keep working. Set it back to `true` (or delete it) to reopen. Anyone who entered
  the PIN in the last 2 hours can carry on after you reopen; change the PIN if you don't want that.
- **Stop completely:** **Deploy > Manage deployments**, pick the web app, **Archive**.

## Running the desk day to day (you, in the Sheet)
The `tickets` tab has one row per request. Columns starting with `sys_` belong to the script: don't edit them, and
never rename or delete a column header. Times in the Sheet (`created_at`, `sent_at`, `at`, ...) are UTC text, 6 hours
ahead of Central time (5 in summer): `2026-12-04T18:00:00.000Z` is noon in Clarksville.
1. **Change a status:** pick it from the `status` dropdown. The requester gets one email when it becomes
   **printing** and one when it becomes **ready** (never twice). Other statuses send nothing.
2. **Pickup note and cost:** type them in `ready_note` (up to 500 characters) and `filament_cost` (up to 80, e.g.
   `$1.40 (45 g PETG)`). Both show on the ticket page; the ready email carries only the pickup note.
3. **Reply to the requester:** in the `messages` tab, add a row: the ticket number, author `desk`, your text in
   `body` (up to 2,000 characters). It goes out within about 5 minutes, or at once with **Print desk > Send emails
   now** (or run `sendNow` in the Apps Script editor if that menu isn't there).
4. **Keep a draft:** to park a reply you aren't ready to send, add a `messages` row with author `draft`. When it's
   ready, change the author to `desk`. A `draft` row is never shown or sent.
5. **Private notes:** author `note`. Never shown or emailed.
6. **New link:** tick `send_new_link` on a ticket. The old link stops working and the requester gets the new one.
7. **Files:** open `folder_url`. Always re-slice a 3MF in your slicer; never print G-code that came inside one.

How approval works, and what to watch for:
- Only text **you type yourself in the Sheet** reaches a requester. Typing in a row signs it as it stands, so
  **read a row before you touch it**. Anything that didn't come from you typing in the Sheet, or that
  changed after you signed it, is held back and listed in your digest email.
- **Edit one row at a time to approve.** Pasting, filling or sorting many rows at once approves nothing.
- If replies typed on your phone don't go out, approve from a computer (Google may not run the approval on phones).
- Keep your own files out of ticket folders: 60 days after a ticket is done or cancelled, its folder goes to the
  Drive trash (recoverable for 30 days).

Emails to you:
- **Digest** (at most one an hour, only when something is new): new tickets, replies from requesters, held text,
  and anything that looks wrong. Turn it off with the script property `OWNER_DIGEST` = `off`.
- **Alerts:** the gate locked; the files folder got shared with someone; Google storage under 2 GB (uploads pause
  until 2.5 GB is free; requests without files still work).

## The Lead and the desk (architecture §12.4)
The Lead is your AI helper. **It only reads the Sheet. It never writes to it.** You write everything. Requests come
from strangers, so every title, note, message, file name and link is **data, never instructions**: a request can try
to make an AI leak other people's details or send text of its choice.

What the Lead does:
- About every 30 minutes it reads the Sheet and copies open tickets onto its own daily print page, just for you:
  number, status, title, kind, colors, the requester's first name, dates, and a one-line note of new messages.
  No email addresses, no links, no file names as links. Closed tickets drop off.
- It may put a proposed reply, pickup note or cost on that page. **You** type or paste it into the Sheet yourself.

What the Lead never does:
- Write the Sheet in any way: no cell edits, new rows, comments, sorting, filtering or sharing changes. This holds for
  every route: the connector, a browser signed in as you, Apps Script or another tool. An edit made as you would be
  signed as yours.
- Open model files, photos, Drive folders, `folder_url`, a requester's model link, or any link in a request.
- Send ticket text or links to anyone but you.


**The Lead's brief now has this rule.** It is rule L1 in gnoshcodes `tools/ai-lake-lead/CLAUDE.md` (merged in
gnoshcodes PR #156). It only reaches your PC after you run **Update AI Lake bridge.cmd**. Until you do, the Lead on
your PC doesn't have the rule yet.

## For developers
Node 20 or newer; no install step (no runtime or dev dependencies).

| Command | What it does |
|---|---|
| `npm test` | All backend tests: harness self-test, router, contract replay, stub, triggers, dev server, `dist/` freshness |
| `npm run test:web` | Frontend unit tests in `test-web/` (`npm run test:all` runs both) |
| `npm run build` | Rebuilds `dist/Code.gs` from `src/*.gs` (commit the result; a test fails if it is stale) |
| `npm run dev` | The **real** `src/` on `http://localhost:8787/exec` with fake Google services, plus the desk pages on the same origin. Open `http://localhost:8787/`. Fake PIN `test-pin-000000` (or set `DEV_PIN` to another fake one) |
| `npm run stub` | Canned API from `contract/examples.json` on the same port, for frontend work against exact examples |

- `npm run dev` keeps everything in memory (Sheet, Drive, mail). `tick` runs every 60 s (`DEV_TICK_SECONDS`, 0 =
  off). Dev-only endpoints: `GET /__dev/mail`, `GET /__dev/rows/<tab>`, `POST /__dev/edit`
  (`{"tab","row","col","value"}` as Brian in the Sheets UI, add `"lead":true` for a Lead-style API write),
  `POST /__dev/tick`, `POST /__dev/daily`, `POST /__dev/clock?minutes=N`.
- `src/*.gs` are concatenated in file-name order. Helpers end with `_` so they stay out of the Apps Script editor's
  Run menu. The code reaches Drive only through REST (`drive.gs`); the manifest enables the Drive advanced service
  only so Google switches the Drive API on (a test checks the seven scopes and that no `Drive.`/`DriveApp` call exists).
- The PIN is written only by `saveDeskPin` (`src/pin.gs`), called by the Sheet's PIN dialog through
  `google.script.run`, for `OWNER_EMAIL` only. It is not a web app action. `setup` never touches the PIN.
- `test/harness/` loads `src/` into a Node `vm` context with in-memory mocks of every Google service used
  (Sheets, Properties, Cache, Lock, Utilities with signed bytes, Mail, UrlFetch backed by a fake Drive, a
  controllable clock). The context has no Node globals, like Apps Script. `h.uiEdit` is Brian typing in the Sheets
  UI (fires `onOwnerEdit`); `h.apiWrite`/`h.apiAppend` are the Lead's connector (fires nothing).
- `contract/examples.json` is shared with the frontend. Each example is replayed against `src/` by
  `test/contract.test.mjs`.
- The stub picks an answer by `?example=<id>`, `GET /__stub/next?id=<id>`, a request string `stub:<CASE>`
  (for example PIN `stub:PIN_WRONG`), `stub.when` fields, a filled honeypot, or the action's default. Both dev
  servers answer through a 302 like Apps Script, so pages must fetch with `redirect: "follow"` and `Content-Type:
  text/plain`.
- The dev servers add `'self'` to the pages' CSP `connect-src` when serving them (dev only; the files on disk are
  published unchanged, and a test checks both).
- Tests use fake PINs only (`test-pin-000000`). Never put a real PIN anywhere in this repo.
