/**
 * Emails (§9): the outbox, fixed templates, the recipient check and the two daily budgets.
 * - Every email is an `outbox` row first; no body and no link are stored, both are rendered at send time.
 * - No requester-written text ever goes into an email to a requester (S1 finding 3): subject `Print desk #<n>`,
 *   fixed templates filled with the number, the link and Brian's signed text only (a `desk` body or `ready_note`,
 *   §11.2), re-checked at send time.
 * - Requester mail: recipient check against sys_email_sig (finding 6), sent only while the remaining quota is
 *   above the reserve. Owner mail: at most LIMIT_OWNER_MAILS_PER_DAY (finding 2).
 * - Delivery is at most once in normal operation and at least once after a crash: a row is claimed `sending`
 *   before MailApp is called, so two runs never both send it, but if an execution dies between sendEmail and
 *   marking the row `sent`, the claim goes stale after 10 minutes and the row is sent again (§14).
 * The owner digest is built in digest.gs; tick (triggers.gs) queues status, reply and new-link mail.
 */

const REQUESTER_MAIL_KINDS = ['created', 'printing', 'ready', 'reply', 'new_link', 'proofs', 'proofs_person'];
const OWNER_MAIL_KINDS = ['owner_digest', 'lockout', 'sharing', 'storage_low'];

const MAIL_FOOTER = [
  'Keep this link private: anyone with it can see your ticket.',
  "gnoshcodes doesn't charge for 3D prints.",
];

/** Appends a pending outbox row and returns its id. */
function queueMail_(kind, ticket, ref) {
  const t = requireTable_('outbox');
  const id = randomHex_(16);
  t.append({
    id: id,
    created_at: cellTime_(),
    kind: kind,
    ticket: ticket === undefined || ticket === null ? '' : ticket,
    ref: ref || '',
    to: '',
    status: 'pending',
    attempts: 0,
    sent_at: '',
    last_error: '',
  });
  return id;
}

/** The id of an outbox row of this kind still waiting to go out (`pending` or `sending`), or ''. */
function waitingOutboxId_(kind) {
  const t = requireTable_('outbox');
  const rows = t.readRecords();
  for (let i = 0; i < rows.length; i += 1) {
    const s = String(rows[i].status);
    if (String(rows[i].kind) === kind && (s === 'pending' || s === 'sending')) return String(rows[i].id);
  }
  return '';
}

/** Tries to send one outbox row now (by id). True if it was sent (now or before). Never throws. */
function trySendOutboxRow_(id) {
  try {
    const t = requireTable_('outbox');
    const rows = t.findRows('id', id);
    if (!rows.length) return false;
    return sendOutboxRow_(t, rows[0]);
  } catch (err) {
    logEvent_({ level: 'error', action: 'mail', code: 'MAIL_ERROR', detail: err && err.name === 'DriveError' ? 'drive' : 'send' });
    return false;
  }
}

/**
 * A `sending` claim older than this belongs to an execution that died (6 min max, F2): the row is pending again.
 * If that execution died after MailApp accepted the message, the row is sent a second time (at-least-once, §14).
 */
const OUTBOX_CLAIM_STALE_MS = 10 * 60 * 1000;

/**
 * Sends a pending outbox row if its budget allows; returns true when sent. A row left pending (quota reserve,
 * owner budget, template not built yet, lock busy) is retried by tick. `to` is filled at send time from the
 * verified ticket cell (requester) or OWNER_EMAIL (owner), never trusted from the outbox row.
 * Claim (M1 review CR#2 / SEC#2): the row is claimed `pending` -> `sending` (claim time in `sent_at`) under the
 * script lock before MailApp is called, so the inline send and tick can't both send it. Every write re-finds the
 * row by its id. A template may return `after`, run once the row is marked sent (e.g. mark a desk reply emailed),
 * or `skip` (nothing to send any more: the row is closed as `failed` with that code, without an error log).
 */
function sendOutboxRow_(t, row) {
  const rec = t.readRow(row);
  const id = String(rec.id);
  if (String(rec.status) === 'sent') return true;
  if (!outboxClaimable_(rec)) return false;
  const kind = String(rec.kind);
  const ownerEmail = getProp_(PROP.OWNER_EMAIL);
  let to;
  let msg;
  let owner = false;

  if (REQUESTER_MAIL_KINDS.indexOf(kind) >= 0) {
    if (MailApp.getRemainingDailyQuota() <= LIMITS.mailReserve) return false;
    const ticket = loadTicket_(Number(rec.ticket));
    if (!ticket) {
      failOutboxRow_(t, row, rec, 'NO_TICKET');
      return false;
    }
    if (!recipientVerified_(ticket)) {
      failOutboxRow_(t, row, rec, 'EMAIL_SIG');
      return false;
    }
    msg = renderRequesterMail_(kind, ticket, rec);
    if (!msg) return false;
    if (msg.error) {
      failOutboxRow_(t, row, rec, msg.error);
      return false;
    }
    to = String(ticket.requester_email);
  } else if (OWNER_MAIL_KINDS.indexOf(kind) >= 0) {
    if (!ownerEmail) return false;
    if (MailApp.getRemainingDailyQuota() < 1) return false;
    msg = renderOwnerMail_(kind, rec);
    if (!msg) return false;
    if (msg.skip) {
      t.setByKey('id', id, row, { status: 'failed', last_error: msg.skip });
      logEvent_({ level: 'info', action: 'mail', code: 'MAIL_SKIPPED', detail: kind + ' ' + msg.skip });
      return false;
    }
    owner = true;
    to = ownerEmail;
  } else {
    failOutboxRow_(t, row, rec, 'BAD_KIND');
    return false;
  }

  const claim = claimOutboxRow_(t, id, row);
  if (claim !== 'claimed') return claim === 'sent';
  // The owner budget is taken only once the row is ours, so a lost claim never spends it.
  if (owner && !reserveOwnerMail_()) {
    t.setByKey('id', id, row, { status: 'pending', sent_at: '' });
    return false;
  }

  const options = { to: to, subject: msg.subject, body: msg.body, name: MAIL_FROM_NAME };
  if (ownerEmail) options.replyTo = ownerEmail;
  try {
    MailApp.sendEmail(options);
  } catch (err) {
    const attempts = (Number(rec.attempts) || 0) + 1;
    const failed = attempts >= LIMITS.mailMaxAttempts;
    t.setByKey('id', id, row, { attempts: attempts, last_error: 'MAIL_ERROR', status: failed ? 'failed' : 'pending', sent_at: '' });
    if (failed) logEvent_({ level: 'error', action: 'mail', ticket: rec.ticket, code: 'MAIL_FAILED', detail: kind });
    return false;
  }
  t.setByKey('id', id, row, { status: 'sent', sent_at: cellTime_(), to: to });
  if (typeof msg.after === 'function') {
    try {
      msg.after();
    } catch (err) {
      logEvent_({ level: 'error', action: 'mail', ticket: rec.ticket, code: 'MAIL_AFTER', detail: kind });
    }
  }
  return true;
}

/** `pending`, or a `sending` claim gone stale (its execution died before marking the row). */
function outboxClaimable_(rec) {
  const status = String(rec.status);
  if (status === 'pending') return true;
  if (status !== 'sending') return false;
  const at = cellDate_(rec.sent_at);
  return !at || Date.now() - at.getTime() >= OUTBOX_CLAIM_STALE_MS;
}

/**
 * Under the script lock: re-reads the row by id and, if still claimable, marks it `sending` with the claim time.
 * Returns 'claimed', 'sent' (another run already sent it), or 'skip' (lock busy, row gone, claimed elsewhere).
 */
function claimOutboxRow_(t, id, rowHint) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LIMITS.lockWaitMs)) return 'skip';
  try {
    const now = t.readByKey('id', id, rowHint);
    if (!now) return 'skip';
    if (String(now.status) === 'sent') return 'sent';
    if (!outboxClaimable_(now)) return 'skip';
    return t.setByKey('id', id, now._row, { status: 'sending', sent_at: cellTime_() }) ? 'claimed' : 'skip';
  } finally {
    lock.releaseLock();
  }
}

function failOutboxRow_(t, row, rec, code) {
  t.setByKey('id', String(rec.id), row, { status: 'failed', last_error: code });
  logEvent_({ level: 'error', action: 'mail', ticket: rec.ticket, code: code, detail: String(rec.kind) });
}

/** Takes one unit of today's owner-mail budget under the lock; false when spent or the lock is busy. */
function reserveOwnerMail_() {
  try {
    return withScriptLock_(function () {
      if (dayCounters_().ownerMails >= limit_('LIMIT_OWNER_MAILS_PER_DAY')) return false;
      bumpDayCounter_('ownerMails', 1);
      return true;
    });
  } catch (err) {
    if (isDeskError_(err) && err.deskCode === 'BUSY') return false;
    throw err;
  }
}

/**
 * Recipient check (§9, finding 6): sys_email_sig must equal sig(["email", n, lower(requester_email)]).
 * An edited email cell (or a blank signature) sends nothing.
 */
function recipientVerified_(ticket) {
  return sigMatches_(emailSigParts_(ticket.ticket, ticket.requester_email), ticket.sys_email_sig);
}

function emailSigParts_(n, email) {
  return ['email', Number(n), String(email).toLowerCase()];
}

/**
 * Requester templates (§9). Returns {subject, body, after?}, {error: code} when the row can never be sent (no link,
 * desk reply gone or no longer signed), or null to leave it pending. Filled only with the number, the link and
 * Brian's signed text (§11.2): no title, name, notes or file names.
 */
function renderRequesterMail_(kind, ticket, rec) {
  const n = Number(ticket.ticket);
  const link = ticketLinkFor_(ticket);
  if (!link) return { error: 'NO_LINK' };
  const page = ['Your ticket page:', link];
  let lines;
  let after = null;
  if (kind === 'created') {
    lines = ['Your print request is ticket #' + n + '.', ''].concat(page, ['', "We'll email you when it's printing and when it's ready."]);
  } else if (kind === 'printing') {
    lines = ['Ticket #' + n + ' is printing now.', ''].concat(page);
  } else if (kind === 'ready') {
    const note = signedReadyNote_(ticket);
    lines = ['Ticket #' + n + ' is ready.', ''].concat(note ? [note, ''] : [], page);
  } else if (kind === 'reply') {
    const msg = findMessage_(n, rec ? String(rec.ref) : '');
    if (!msg) return { error: 'NO_MESSAGE' };
    // Re-checked at send time: a Lead edit between queueing and sending breaks the signature (§11.2).
    if (!deskMessageSendable_(msg)) return { error: 'HELD' };
    lines = ['New message on ticket #' + n + ':', '', cleanText_(msg.body), ''].concat(page);
    after = function () {
      markDeskReplyEmailed_(msg);
    };
  } else if (kind === 'new_link') {
    lines = ['Here is a new link to ticket #' + n + '. Your old link no longer works.', ''].concat(page);
  } else if (kind === 'proofs') {
    // No pictures, names or words from the AI or the requester in an email (§9, §18.5): just that they are there.
    lines = ['Three ideas are ready for ticket #' + n + '.', 'Pick one, or tell us what to change.', ''].concat(page);
  } else if (kind === 'proofs_person') {
    lines = ['Brian is going to look at ticket #' + n + ' himself.', "We'll email you when there is news.", ''].concat(page);
  } else {
    return null;
  }
  const out = { subject: 'Print desk #' + n, body: lines.concat(['', MAIL_FOOTER[0], MAIL_FOOTER[1]]).join('\n') };
  if (after) out.after = after;
  return out;
}

/** Brian's signed ready_note (§11.2): '' when blank, unsigned, edited since signing or over 500 characters. */
function signedReadyNote_(ticket) {
  const note = String(ticket.ready_note);
  if (!note || note.length > LIMITS.readyNoteMax) return '';
  if (!sigMatches_(ownerSigParts_(ticket), ticket.sys_owner_sig)) return '';
  return cleanText_(note);
}

/** A `desk` row may be shown or emailed: non-blank, ≤ 2,000 chars, and signed by onOwnerEdit as it stands now. */
function deskMessageSendable_(m) {
  const body = String(m.body);
  if (normalizeStatus_(m.author) !== 'desk' || !body.trim() || body.length > LIMITS.deskBodyMax) return false;
  return sigMatches_(deskSigParts_(m), m.sys_approved_sig);
}

/** The `messages` record of ticket n with this sys_msg_id, or null. */
function findMessage_(n, msgId) {
  if (!msgId) return null;
  const t = openTable_('messages');
  if (!t) return null;
  const rows = t.findRows('sys_msg_id', msgId);
  for (let i = 0; i < rows.length; i += 1) {
    const m = t.readRow(rows[i]);
    if (Number(m.ticket) === n && String(m.ticket).trim() !== '') return m;
  }
  return null;
}

/** After a desk reply email: sys_emailed_at on the message, last_activity_at on the ticket (both re-found by key). */
function markDeskReplyEmailed_(msg) {
  const now = cellTime_();
  requireTable_('messages').setByKey(['ticket', 'sys_msg_id'], [msg.ticket, String(msg.sys_msg_id)], msg._row, { sys_emailed_at: now });
  requireTable_('tickets').setByKey('ticket', Number(msg.ticket), 0, { last_activity_at: now });
}

/**
 * Owner templates (§9): lockout, the hourly digest (digest.gs) and the `daily` alerts. Never contain the PIN or link
 * keys. Returns {subject, body, after?}, {skip: code} when there is nothing to send any more, or null to wait.
 */
function renderOwnerMail_(kind, rec) {
  const tz = Session.getScriptTimeZone();
  const at = cellDate_(rec.created_at) || new Date();
  const when = Utilities.formatDate(at, tz, 'yyyy-MM-dd HH:mm');
  if (kind === 'owner_digest') return renderDigest_();
  if (kind === 'sharing') {
    return {
      subject: 'Print desk: the files folder is shared',
      body: [
        'On ' + when + ' (' + tz + ') the nightly check found that the "' + DRIVE_ROOT_NAME + '" folder in your Google',
        "Drive is shared with someone besides you. It holds requesters' files and should stay private.",
        '',
        'To fix it: open Google Drive, right-click "' + DRIVE_ROOT_NAME + '" > Share, remove everyone but you,',
        'and set General access to Restricted.',
        '',
        'The check runs every night and emails you again while the folder stays shared.',
      ].join('\n'),
    };
  }
  if (kind === 'storage_low') {
    return {
      subject: 'Print desk: Google storage is low, file uploads paused',
      body: [
        'On ' + when + ' (' + tz + ') your Google account had less than 2 GB of storage free.',
        'The print desk stopped taking file uploads so it cannot fill the rest (your Gmail shares this space).',
        'Requests without files, and links to models, still work.',
        '',
        'Uploads turn back on by themselves the night after you have 2.5 GB or more free.',
        'To free space: empty the Google Drive trash, or delete files you no longer need.',
      ].join('\n'),
    };
  }
  if (kind !== 'lockout') return null;
  return {
    subject: 'Print desk: the PIN gate is locked',
    body: [
      'The print desk locked at ' + when + ' (' + tz + ') after 5 wrong PINs in 15 minutes.',
      'It unlocks by itself after 1 hour. People who already got past the PIN can still finish their request.',
      '',
      'To unlock now: in the Print Desk inbox Sheet, choose Print desk > Unlock the gate',
      '(or run unlockGate in the Apps Script editor).',
      '',
      'If you think someone is guessing the PIN, change it: in the Print Desk inbox Sheet, choose',
      'Print desk > Set or change the PIN. Use 8+ characters or a short phrase. Changing it signs everyone out.',
      '',
      'More locks in the next 24 hours are not emailed; the digest counts them.',
    ].join('\n'),
  };
}
