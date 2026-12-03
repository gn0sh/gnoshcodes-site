/**
 * Emails (§9): the outbox, fixed templates, the recipient check and the two daily budgets.
 * - Every email is an `outbox` row first; no body and no link are stored, both are rendered at send time.
 * - No requester-written text ever goes into an email to a requester (S1 finding 3): subject `Print desk #<n>`,
 *   fixed templates filled with the number, status, link and (B7) Brian's signed text only.
 * - Requester mail: recipient check against sys_email_sig (finding 6), sent only while the remaining quota is
 *   above the reserve. Owner mail: at most LIMIT_OWNER_MAILS_PER_DAY (finding 2).
 * Templates for printing / ready / reply / new_link / owner_digest land with tick (task B7); until then such rows
 * stay pending.
 */

const REQUESTER_MAIL_KINDS = ['created', 'printing', 'ready', 'reply', 'new_link'];
const OWNER_MAIL_KINDS = ['owner_digest', 'lockout'];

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
    created_at: new Date(),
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

/** A `sending` claim older than this belongs to an execution that died (6 min max, F2): the row is pending again. */
const OUTBOX_CLAIM_STALE_MS = 10 * 60 * 1000;

/**
 * Sends a pending outbox row if its budget allows; returns true when sent. A row left pending (quota reserve,
 * owner budget, template not built yet, lock busy) is retried by tick. `to` is filled at send time from the
 * verified ticket cell (requester) or OWNER_EMAIL (owner), never trusted from the outbox row.
 * Exactly-once (M1 review CR#2 / SEC#2): the row is claimed `pending` -> `sending` (claim time in `sent_at`) under
 * the script lock before MailApp is called, so the inline send and tick can't both send it. Every write re-finds
 * the row by its id.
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
    msg = renderRequesterMail_(kind, ticket);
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
  t.setByKey('id', id, row, { status: 'sent', sent_at: new Date(), to: to });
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
    return t.setByKey('id', id, now._row, { status: 'sending', sent_at: new Date() }) ? 'claimed' : 'skip';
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
 * Requester templates. Returns {subject, body}, {error: code} when no link can be made, or null when the kind's
 * template isn't built yet (B7). Filled only with the number and the link: no title, name, notes or file names.
 */
function renderRequesterMail_(kind, ticket) {
  const n = Number(ticket.ticket);
  const link = ticketLinkFor_(ticket);
  if (!link) return { error: 'NO_LINK' };
  let lines;
  if (kind === 'created') {
    lines = ['Your print request is ticket #' + n + '.', '', 'Your ticket page:', link, '', "We'll email you when it's printing and when it's ready."];
  } else {
    return null;
  }
  return { subject: 'Print desk #' + n, body: lines.concat(['', MAIL_FOOTER[0], MAIL_FOOTER[1]]).join('\n') };
}

/** Owner templates (lockout now; owner_digest with tick, B7). Never contain the PIN or link keys. */
function renderOwnerMail_(kind, rec) {
  if (kind !== 'lockout') return null;
  const at = isDate_(rec.created_at) ? rec.created_at : new Date();
  const when = Utilities.formatDate(at, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  return {
    subject: 'Print desk: the PIN gate is locked',
    body: [
      'The print desk locked at ' + when + ' (' + Session.getScriptTimeZone() + ') after 5 wrong PINs in 15 minutes.',
      'It unlocks by itself after 1 hour. People who already got past the PIN can still finish their request.',
      '',
      'To unlock now: in the Print Desk inbox Sheet, choose Print desk > Unlock the gate',
      '(or run unlockGate in the Apps Script editor).',
      '',
      'If you think someone is guessing the PIN, change it: Apps Script editor > Project Settings >',
      'Script properties > PRINT_DESK_PIN. Use 8+ characters or a short phrase. Changing it signs everyone out.',
      '',
      'More locks in the next 24 hours are not emailed; the digest counts them.',
    ].join('\n'),
  };
}
