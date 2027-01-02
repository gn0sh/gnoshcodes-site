/**
 * Trigger entry points (§11, §11.2). setup() installs them.
 * - tick: every 5 minutes. Steps 1-6 of §11: status diff, new links, desk replies, file-move retries, owner digest,
 *   outbox; then AI proofs (§18, proofs.gs). Stops starting new work after 4 minutes; one run at a time (TICK_RUNNING_AT claim).
 * - daily: 03:00 America/Chicago (daily.gs).
 * - onOwnerEdit: installable on-edit trigger. Signs the owner text Brian types in the Sheets UI (§11.2). The
 *   Lead's connector writes through the Sheets API, which never fires triggers (F11), so its text stays unsigned.
 * Every write after a read goes through setByKey (§14 row identity).
 */

const TICK_STEPS_ = [
  ['status', tickStatuses_],
  ['links', tickNewLinks_],
  ['messages', tickMessages_],
  ['attach', tickAttachRetries_],
  ['digest', tickDigest_],
  ['outbox', tickOutbox_],
  ['proofs', tickProofs_],
];

function tick() {
  const claim = claimJob_(PROP.TICK_RUNNING_AT);
  if (!claim) {
    logEvent_({ level: 'info', action: 'tick', code: 'TICK_SKIPPED', detail: 'another run is active' });
    return;
  }
  const deadline = Date.now() + LIMITS.jobBudgetMs;
  try {
    runSteps_('tick', TICK_STEPS_, deadline);
  } finally {
    releaseJob_(PROP.TICK_RUNNING_AT, claim);
  }
}

/** Runs each [name, fn(deadline)] until the deadline; one step's failure is logged and the next step still runs. */
function runSteps_(job, steps, deadline) {
  for (let i = 0; i < steps.length; i += 1) {
    if (Date.now() >= deadline) {
      logEvent_({ level: 'warn', action: job, code: 'JOB_BUDGET', detail: 'stopped before ' + steps[i][0] });
      return false;
    }
    try {
      steps[i][1](deadline);
    } catch (err) {
      logEvent_({
        level: 'error',
        action: job,
        code: job === 'tick' ? 'TICK_ERROR' : 'DAILY_ERROR',
        detail: steps[i][0] + (err && err.httpStatus ? ' HTTP ' + err.httpStatus : ''),
      });
    }
  }
  if (Date.now() >= deadline) {
    logEvent_({ level: 'warn', action: job, code: 'JOB_BUDGET', detail: 'budget ran out by the end of the run; a step may have left work for the next run' });
    return false;
  }
  return true;
}

/**
 * One tick at a time (sendNow can overlap the timed run): a claim in Script Properties, taken under the script lock.
 * A claim older than jobClaimStaleMs belongs to a run that died. Returns the claim token, or null.
 */
function claimJob_(prop) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LIMITS.lockWaitMs)) return null;
  try {
    const p = scriptProps_();
    const held = String(p.getProperty(prop) || '');
    const at = Number(held.split(':')[0]);
    if (held && Number.isFinite(at) && Date.now() - at < LIMITS.jobClaimStaleMs) return null;
    const token = Date.now() + ':' + randomHex_(8);
    p.setProperty(prop, token);
    return token;
  } finally {
    lock.releaseLock();
  }
}

function releaseJob_(prop, token) {
  try {
    withScriptLock_(function () {
      if (getProp_(prop) === token) scriptProps_().deleteProperty(prop);
    });
  } catch (err) {
    // Lock busy: the claim goes stale on its own.
  }
}

function timeUp_(deadline) {
  return Date.now() >= deadline;
}

/** Logs a warning once per (key, value) while the cache remembers it (≤ 6 h), so a bad cell doesn't flood the log. */
function warnOnce_(cacheKey, value, entry) {
  const cache = CacheService.getScriptCache();
  const v = sha256Hex_(String(value)).slice(0, 16);
  if (cache.get(cacheKey) === v) return;
  cache.put(cacheKey, v, 21600);
  logEvent_(entry);
}

/**
 * Logs something that keeps happening as one line per spell: silent again until it stayed away for six hours (the longest the cache
 * remembers). Returns when this spell began, in ms.
 */
function logSpell_(key, entry) {
  const cache = CacheService.getScriptCache();
  const before = Number(cache.get(key)) || 0;
  const since = before || Date.now();
  cache.put(key, String(since), 21600);
  if (!before) logEvent_(entry);
  return since;
}

// ---------------------------------------------------------------------------------------------- step 1: status diff

/**
 * §11 step 1. A status change (from Brian or the Lead) stamps the change time; printing and ready each queue their
 * fixed-template email at most once per ticket (sys_status_emails); done/cancelled set sys_closed_at and any other
 * status clears it (reopen). The Sheet is written before the email is queued, so a crash can lose an email but
 * never send one twice.
 */
function tickStatuses_(deadline) {
  const t = openTable_('tickets');
  if (!t) return;
  t.readRecords().forEach(function (rec) {
    if (timeUp_(deadline)) return;
    const n = Number(rec.ticket);
    if (!Number.isInteger(n) || n < 1 || String(rec.ticket).trim() === '') return;
    const s = normalizeStatus_(rec.status);
    if (STATUSES.indexOf(s) < 0) {
      warnOnce_('badstatus:' + n, s, { level: 'warn', action: 'tick', ticket: n, code: 'BAD_STATUS' });
      return;
    }
    if (s === normalizeStatus_(rec.sys_status_notified)) return;
    const now = cellTime_();
    const values = { sys_status_notified: s, sys_status_changed_at: now, last_activity_at: now };
    const emailed = String(rec.sys_status_emails)
      .split(',')
      .map(function (x) {
        return x.trim().toLowerCase();
      })
      .filter(Boolean);
    let mail = null;
    if ((s === 'printing' || s === 'ready') && emailed.indexOf(s) < 0) {
      mail = s;
      values.sys_status_emails = emailed.concat([s]).join(',');
    }
    const closed = s === 'done' || s === 'cancelled';
    if (closed && !cellDate_(rec.sys_closed_at)) values.sys_closed_at = now;
    if (!closed && String(rec.sys_closed_at) !== '') values.sys_closed_at = '';
    const row = t.setByKey('ticket', n, rec._row, values);
    if (row && mail) queueMail_(mail, n, '');
  });
}

// ---------------------------------------------------------------------------------------------- step 2: new links

/** §11 step 2: `send_new_link` ticked → new nonce (old link dead), untick, email the new link (recipient check, §9). */
function tickNewLinks_(deadline) {
  const t = openTable_('tickets');
  if (!t) return;
  t.readRecords().forEach(function (rec) {
    if (timeUp_(deadline)) return;
    const box = rec.send_new_link;
    if (!(box === true || String(box).trim().toUpperCase() === 'TRUE')) return;
    const n = Number(rec.ticket);
    if (!Number.isInteger(n) || n < 1) return;
    const row = t.setByKey('ticket', n, rec._row, { sys_link_nonce: randomHex_(32), send_new_link: false });
    if (!row) return;
    queueMail_('new_link', n, '');
    logEvent_({ level: 'info', action: 'tick', ticket: n, code: 'NEW_LINK' });
  });
}

// ---------------------------------------------------------------------------------------------- step 3: messages

/**
 * §11 step 3. First pick-up of desk/draft/note rows (blank sys_msg_id): fill created_at and a sys_msg_id. Then every
 * signed, in-cap desk row not yet emailed gets one `reply` outbox row; unsigned or over-cap rows are held and
 * reported by the digest. A held row is sent on the first tick after Brian signs it.
 */
function tickMessages_(deadline) {
  const t = openTable_('messages');
  const tickets = openTable_('tickets', ['ticket']);
  const outbox = openTable_('outbox');
  if (!t || !tickets || !outbox) return;
  const known = {};
  tickets.readColumn('ticket').forEach(function (v) {
    if (v !== '') known[Number(v)] = true;
  });
  // Reply rows already queued, by message id. A row that failed only because the text was held may be re-queued.
  const queued = {};
  outbox.readRecords().forEach(function (o) {
    if (String(o.kind) !== 'reply') return;
    const ref = String(o.ref);
    const retryable = String(o.status) === 'failed' && String(o.last_error) === 'HELD';
    if (!retryable) queued[ref] = true;
  });

  t.readRecords().forEach(function (m) {
    if (timeUp_(deadline)) return;
    const author = normalizeStatus_(m.author);
    if (author !== 'desk' && author !== 'draft' && author !== 'note') return;
    let id = String(m.sys_msg_id);
    if (!id) {
      id = randomHex_(32);
      const now = cellTime_();
      const row = t.setByKey(['ticket', 'author', 'body', 'sys_msg_id'], [m.ticket, m.author, m.body, ''], m._row, {
        created_at: now,
        sys_msg_id: id,
      });
      if (!row) return;
      m._row = row;
      m.sys_msg_id = id;
      m.created_at = now;
    }
    if (author !== 'desk') return;
    const n = Number(m.ticket);
    if (!known[n] || String(m.ticket).trim() === '') {
      warnOnce_('msgticket:' + id, String(m.ticket), { level: 'warn', action: 'tick', code: 'UNKNOWN_TICKET', detail: 'messages row' });
      return;
    }
    if (String(m.sys_emailed_at) !== '' || queued[id]) return;
    if (!deskMessageSendable_(m)) return;
    queueMail_('reply', n, id);
    queued[id] = true;
  });
}

// ---------------------------------------------------------------------------------------------- step 4: file moves

/**
 * §11 step 4 (§8.1 step 3): uploads claimed by a ticket but still in `_staging` (status `complete`). If the ticket's
 * folder was never made (Drive failed at submit), it is made now; a folder id read from the Sheet must pass P1 first
 * (§8.1.1), because attachUploads_ trusts the folder id it is given. A ticket whose move fails, or whose folder
 * fails P1, waits an hour, then 5 h while it keeps failing; the digest lists it (stuck uploads).
 */
function tickAttachRetries_(deadline) {
  const u = openTable_('uploads');
  if (!u) return;
  const pending = [];
  u.readRecords().forEach(function (rec) {
    if (String(rec.status) !== 'complete' || String(rec.ticket) === '') return;
    const n = Number(rec.ticket);
    if (Number.isInteger(n) && pending.indexOf(n) < 0) pending.push(n);
  });
  if (!pending.length) return;
  const cache = CacheService.getScriptCache();
  const t = requireTable_('tickets');
  pending.forEach(function (n) {
    if (timeUp_(deadline)) return;
    if (cache.get('attach:' + n) !== null) return;
    const ticket = loadTicket_(n);
    if (!ticket || String(ticket.sys_files_purged_at) !== '') return;
    let folderId = String(ticket.sys_folder_id);
    let ok = false;
    try {
      if (!folderId) {
        const rootId = getProp_(PROP.ROOT_FOLDER_ID);
        if (!rootId) throw new Error('ROOT_FOLDER_ID missing: run setup');
        const folder = driveCreateFolder_(ticketFolderName_(n, ticket.title), rootId);
        folderId = folder.id;
        t.setByKey('ticket', n, ticket._row, { sys_folder_id: folder.id, folder_url: folder.webViewLink || '' });
        logEvent_({ level: 'info', action: 'attach', ticket: n, code: 'FOLDER_CREATED' });
      } else if (ticketFolderCheck_(folderId) !== 'ok') {
        // P1 (§8.1.1): an id read from the Sheet must be a live folder inside the desk's root; no move otherwise.
        logEvent_({ level: 'warn', action: 'attach', ticket: n, code: 'PARENT_MISMATCH', detail: 'ticket folder' });
        folderId = '';
      }
      ok = folderId ? attachUploads_(n, folderId) : false;
    } catch (err) {
      logEvent_({ level: 'error', action: 'attach', ticket: n, code: 'FOLDER_FAILED', detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error' });
    }
    // Backoff: an hour after the first failure, then 5 h while it keeps failing (a PARENT_MISMATCH row stays
    // `complete` until someone fixes the Sheet; the digest lists such tickets instead of the log filling up).
    const failsKey = 'attachfails:' + n;
    if (ok) {
      cache.remove(failsKey);
      return;
    }
    const fails = (Number(cache.get(failsKey)) || 0) + 1;
    cache.put(failsKey, String(fails), LIMITS.attachFailMemoryS);
    cache.put('attach:' + n, '1', fails > 1 ? LIMITS.attachRetryBackoffMaxS : LIMITS.attachRetryBackoffS);
  });
}

// ---------------------------------------------------------------------------------------------- steps 5-6

function tickDigest_() {
  maybeQueueDigest_();
}

/** §11 step 6: every pending (or stale `sending`) outbox row, oldest first, within the budgets of §9. */
function tickOutbox_(deadline) {
  const t = openTable_('outbox');
  if (!t) return;
  t.readRecords().forEach(function (rec) {
    if (timeUp_(deadline)) return;
    if (!outboxClaimable_(rec)) return;
    try {
      sendOutboxRow_(t, rec._row);
    } catch (err) {
      logEvent_({ level: 'error', action: 'mail', ticket: rec.ticket, code: 'MAIL_ERROR', detail: String(rec.kind) });
    }
  });
}

// ---------------------------------------------------------------------------------------------- onOwnerEdit

/**
 * Installable on-edit trigger (§11.2, S1 finding 1). Signs only when all of these hold:
 * - the edit came from the Sheets UI: installable triggers never fire for Sheets API writes such as the Lead's
 *   connector (F11), even though the connector acts as Brian's account;
 * - the editing user is OWNER_EMAIL (another editor's UI edit signs nothing);
 * - the edit covers exactly one data row (a sort, fill or paste over many rows signs nothing, so a bulk action can't
 *   approve rows Brian never read; he edits one row at a time to approve).
 * On `messages`: a row whose author is `desk` with a non-blank body gets sys_approved_sig = sig(["desk", ticket,
 * body]). On `tickets`, only when the edit covers ready_note or filament_cost: sys_owner_sig = sig(["owner", n,
 * ready_note, filament_cost]). It never sends anything and never writes any other sys_* cell.
 */
function onOwnerEdit(e) {
  try {
    if (!e || !e.range || typeof e.range.getSheet !== 'function') return;
    const name = e.range.getSheet().getName();
    if (name !== 'messages' && name !== 'tickets') return;
    if (!editByOwner_(e)) {
      logEvent_({ level: 'info', action: 'sign', code: 'SIGN_SKIPPED', detail: 'not the owner' });
      return;
    }
    const row = e.range.getRow();
    if (e.range.getNumRows() !== 1) {
      logEvent_({ level: 'info', action: 'sign', code: 'SIGN_SKIPPED', detail: 'more than one row' });
      return;
    }
    if (row < 2) return;
    if (name === 'messages') signDeskRow_(row);
    else signOwnerText_(row, e.range.getColumn(), e.range.getNumColumns());
  } catch (err) {
    logEvent_({ level: 'error', action: 'sign', code: 'SIGN_ERROR' });
  }
}

/** True only for an edit event whose user is OWNER_EMAIL (case-insensitive). A missing user is not the owner. */
function editByOwner_(e) {
  const owner = String(getProp_(PROP.OWNER_EMAIL) || '').trim().toLowerCase();
  if (!owner) return false;
  let email = '';
  try {
    const u = e.user;
    email = u && typeof u.getEmail === 'function' ? String(u.getEmail() || '') : '';
  } catch (err) {
    email = '';
  }
  return email.trim().toLowerCase() === owner;
}

function signDeskRow_(row) {
  const t = openTable_('messages', ['ticket', 'author', 'body', 'sys_approved_sig']);
  if (!t) return;
  const m = t.readRow(row);
  if (normalizeStatus_(m.author) !== 'desk' || String(m.body) === '' || String(m.ticket).trim() === '') return;
  const n = Number(m.ticket);
  if (!Number.isInteger(n) || n < 1) return;
  const signature = sig_(deskSigParts_(m));
  if (String(m.sys_approved_sig) === signature) return;
  // Keyed on what was signed: if the row moved or changed since it was read, nothing is written.
  t.setByKey(['ticket', 'author', 'body'], [m.ticket, m.author, m.body], row, { sys_approved_sig: signature });
}

function signOwnerText_(row, col, numCols) {
  const t = openTable_('tickets', ['ticket', 'ready_note', 'filament_cost', 'sys_owner_sig']);
  if (!t) return;
  const covers = function (c) {
    return c >= col && c < col + numCols;
  };
  if (!covers(t.cols.ready_note) && !covers(t.cols.filament_cost)) return;
  const rec = t.readRow(row);
  const n = Number(rec.ticket);
  if (!Number.isInteger(n) || n < 1 || String(rec.ticket).trim() === '') return;
  const signature = sig_(ownerSigParts_(rec));
  if (String(rec.sys_owner_sig) === signature) return;
  t.setByKey(['ticket', 'ready_note', 'filament_cost'], [n, rec.ready_note, rec.filament_cost], row, { sys_owner_sig: signature });
}
