# ADR 0003: Print Desk: the app may send a request's description to Claude to draw ideas

- Status: Proposed (2027-01-02). Brian asked for the feature and approved the plan in chat; for visitors it takes effect when Brian saves a key and then opens it to everyone.
- Feature: `print-desk`. Architecture: [`docs/architecture/print-desk.md`](../architecture/print-desk.md) §18. Keeps
  [ADR 0002](0002-print-desk-lead-read-only.md) whole: the Lead still only reads.

## Context
Friends and family often know what they want but have no file. Brian wants them to describe it, get three proofs, have up to three rounds
of changes, and only then need Brian. Until now no requester text left Brian's Google account except to Brian and, by policy, to the Lead.
This feature sends some of it to an AI service and shows that service's output on a requester's page, so it needs a decision of its own.

## Decision
1. **The Apps Script app itself calls Claude's Message Batches API** with a key only Brian types, into a box in the Sheet's menu. The app
   has no other AI access. No Lead, PC or helper is in the path.
2. **What is sent:** kind, title, size, colors, color note, description, and for a change the chosen drawing and the change text. **Never:** name,
   email, link key, uploaded files, or anything from another ticket. The form says so before anyone sends. The ticket number and the round go along only as the label of the
   request (`custom_id`), outside what Claude reads, so that an answer can be matched to its ticket.
3. **What comes back is data.** The service has no tools and sees one request at a time, so an injected instruction can only affect that
   requester's own three pictures. Each drawing must pass a strict check (§18.4) on the server and again in the page, and is shown as an
   image, never as page content. AI text is cut to one plain line and never goes into an email to a requester.
4. **Nothing is made on the AI's word.** The requester approves with two clicks; Brian still makes every job.
5. **Spending is bounded five ways:** at most four sets a ticket, 12 sets a day, 120 a month, a token limit per set, and a monthly limit Brian sets on the key's
   own workspace. An ask without a clear answer counts as taken. The code never buys anything.
6. **Off means as before.** Without a key no columns, tab, actions, form choice or calls exist. Switched off, nothing is offered, asked or called.
7. **The owner goes first.** Saving a key offers nothing to visitors. The owner draws tests from the Sheet's menu, on real tickets of their own, and opens ideas to everyone with a separate
   button. So the first drawings from the real service are seen by nobody else.

## Alternatives considered
- **Brian's PC draws them.** No API cost and it could look at its own pictures. Rejected: works only while the PC and the Lead are up, and the
  Lead would have to watch and write the Sheet, which ADR 0002 rules out.
- **A hosted agent with its own workspace.** Could draw, look and correct. Kept as the next step if one try per drawing turns out too rough;
  it would replace only the "ask Claude" step. Not chosen now: more parts, in beta, costs more per set.
- **Asking while the person waits.** Rejected: one set took five to seven minutes in the trial, and Google ends a run at six.
- **Proof pictures in the email.** Rejected: mail apps mostly don't show this kind of drawing, and §9 keeps requester and AI text out of mail
  sent from Brian's address.

## Consequences
- The service may keep what it is sent for a while, under its own terms. The form says so without naming a number of days, because nobody here has
  checked Anthropic's own page for it.
- Someone can still type a name or an address into the description; that text is sent as typed. The form and the change box ask them not to.
- A new secret (`AI_KEY`) lives in Script Properties, with the same rules as the PIN: owner-only dialog, never logged or returned.
- `script.external_request` already covers the call, so the scope list is unchanged.
- Cost, waiting time and quality through the real service are unmeasured until Brian saves a key and draws a first test.
- Code review, security review and a second opinion of 2027-01-02: every finding fixed, with a test each (`test/proofs-review.test.mjs`, `test/proofs-second.test.mjs`,
  `test/proof-check-review.test.mjs`, `test-e2e/proofs.e2e.mjs`).
