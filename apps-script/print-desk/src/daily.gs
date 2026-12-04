/**
 * `daily`, 03:00 America/Chicago (§11, §11.1; S1 findings 4 and 10). Each step is independent: one failing is logged
 * and the next still runs; the whole run stops starting new work after 4 minutes.
 * 1. Purge: closed tickets' Drive folders go to the trash 60 days after close (trash, not delete: the folder may hold
 *    Brian's own files), after the parent check P1 (§8.1.1). Their upload rows become `purged`.
 * 2. Staging sweep P2 (§8.1.1): files in `_staging` created 24+ h ago are hard-deleted, the ids coming from Drive's
 *    own listing, never from the Sheet (DELETE skips the trash, so they never sit in Brian's quota); stale rows →
 *    `purged`; orphan UPLOAD_URI_* keys dropped; unattached `purged` rows older than 7 days deleted.
 * 3. Trim `log` to the newest 5,000 rows and `outbox` to the last 90 days.
 * 4. Sharing: the "Print Desk files" folder must be shared with the owner only, else log SHARING + owner email.
 * 5. Storage: below 2 GB free, pause uploads (UPLOADS_PAUSED) and email the owner once; clear at 2.5 GB.
 * 6. Retention reminder for task B10 (1-year blanking, §11.1), which isn't built yet: a warning in `log` once a
 *    closed ticket is 300 days closed, so the dated task can't be missed. When B10 lands it replaces this step.
 */

const DAILY_STEPS_ = [
  ['purge', dailyPurgeClosed_],
  ['staging', dailyPurgeStaging_],
  ['trim', dailyTrim_],
  ['sharing', dailySharingCheck_],
  ['storage', dailyStorageCheck_],
  ['retention', dailyRetentionReminder_],
];

function daily() {
  const deadline = Date.now() + LIMITS.jobBudgetMs;
  runSteps_('daily', DAILY_STEPS_, deadline);
}

// ---------------------------------------------------------------------------------------------- 1. purge

function dailyPurgeClosed_(deadline) {
  const t = openTable_('tickets');
  if (!t) return;
  const cutoff = Date.now() - LIMITS.purgeAfterDays * DAY_MS_;
  t.readRecords().forEach(function (rec) {
    if (timeUp_(deadline)) return;
    const n = Number(rec.ticket);
    if (!Number.isInteger(n) || n < 1 || String(rec.ticket).trim() === '') return;
    const s = normalizeStatus_(rec.status);
    if (s !== 'done' && s !== 'cancelled') return;
    if (String(rec.sys_files_purged_at) !== '') return;
    const closedAt = cellDate_(rec.sys_closed_at);
    if (!closedAt || closedAt.getTime() > cutoff) return;
    try {
      const folderId = String(rec.sys_folder_id);
      if (folderId) {
        const check = ticketFolderCheck_(folderId);
        if (check === 'mismatch') {
          logEvent_({ level: 'warn', action: 'daily', ticket: n, code: 'PARENT_MISMATCH', detail: 'purge' });
          return;
        }
        if (check === 'ok') driveTrashFile_(folderId);
      }
      purgeTicketUploads_(n);
    } catch (err) {
      logEvent_({ level: 'error', action: 'daily', ticket: n, code: 'PURGE_FAILED', detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error' });
      return;
    }
    if (t.setByKey('ticket', n, rec._row, { sys_files_purged_at: cellTime_() })) {
      logEvent_({ level: 'info', action: 'daily', ticket: n, code: 'PURGED' });
    }
  });
}

/**
 * A purged ticket's upload rows become `purged` and lose any URI property. Nothing is deleted by a Sheet id: a file
 * that never left `_staging` is removed by the staging sweep (P2) from Drive's listing, once its row is no longer
 * `complete` with a ticket.
 */
function purgeTicketUploads_(n) {
  const u = openTable_('uploads');
  if (!u) return;
  u.readRecords().forEach(function (rec) {
    if (String(rec.ticket) === '' || Number(rec.ticket) !== n) return;
    if (String(rec.status) === 'purged') return;
    scriptProps_().deleteProperty(PROP.UPLOAD_URI_PREFIX + String(rec.upload_id));
    u.setByKey('upload_id', String(rec.upload_id), rec._row, { status: 'purged' });
  });
}

// ---------------------------------------------------------------------------------------------- 2. staging (P2)

function dailyPurgeStaging_(deadline) {
  // Property keys first, then the rows: upload.start writes its row before its property, so every key listed here
  // finds its row in the read below (no live upload is mistaken for an orphan).
  const keys = scriptProps_()
    .getKeys()
    .filter(function (k) {
      return k.indexOf(PROP.UPLOAD_URI_PREFIX) === 0;
    });
  const u = openTable_('uploads');
  if (!u) return;
  const now = Date.now();
  const records = u.readRecords();

  // Files: from Drive's listing of _staging. Keep a file whose row is claimed by a ticket and still waiting to move.
  const stagingId = getProp_(PROP.STAGING_FOLDER_ID);
  if (stagingId) {
    const claimed = {};
    records.forEach(function (rec) {
      if (String(rec.status) === 'complete' && String(rec.ticket) !== '' && String(rec.drive_file_id)) claimed[String(rec.drive_file_id)] = true;
    });
    let deleted = 0;
    try {
      driveListChildren_(stagingId).forEach(function (f) {
        if (timeUp_(deadline)) return;
        const made = f.createdTime ? new Date(f.createdTime).getTime() : NaN;
        if (!Number.isFinite(made) || now - made < STAGING_MAX_AGE_MS || claimed[f.id]) return;
        try {
          driveDeleteFile_(f.id);
          deleted += 1;
        } catch (err) {
          logEvent_({ level: 'error', action: 'daily', code: 'STAGING_DELETE', detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error' });
        }
      });
    } catch (err) {
      logEvent_({ level: 'error', action: 'daily', code: 'STAGING_LIST', detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error' });
    }
    if (deleted) logEvent_({ level: 'info', action: 'daily', code: 'STAGING_DELETED', detail: String(deleted) });
  }

  // Rows: stale unattached rows -> purged (URI property dropped).
  records.forEach(function (rec) {
    if (timeUp_(deadline)) return;
    if (!isStaleStagingUpload_(rec, now)) return;
    purgeStagingUpload_(u, rec);
    rec.status = 'purged';
  });

  // Orphan session URIs: the key's row is missing or no longer open (old open rows were just purged above).
  const byId = {};
  records.forEach(function (rec) {
    byId[String(rec.upload_id)] = rec;
  });
  let dropped = 0;
  keys.forEach(function (k) {
    const rec = byId[k.slice(PROP.UPLOAD_URI_PREFIX.length)];
    if (rec && String(rec.status) === 'open') return;
    scriptProps_().deleteProperty(k);
    dropped += 1;
  });
  if (dropped) logEvent_({ level: 'info', action: 'daily', code: 'UPLOAD_URI_DROPPED', detail: String(dropped) });

  // I-START: unattached `purged` rows go after 7 days, each re-found by its upload_id.
  if (timeUp_(deadline)) return;
  const drop = records.filter(function (rec) {
    const at = cellDate_(rec.created_at);
    return String(rec.status) === 'purged' && String(rec.ticket) === '' && at && now - at.getTime() >= LIMITS.uploadRowKeepDays * DAY_MS_;
  });
  deleteRowsChecked_(
    u,
    'upload_id',
    drop.map(function (rec) {
      return { row: rec._row, key: String(rec.upload_id) };
    }),
    function (v) {
      return String(v);
    },
  );
}

/**
 * P1 (§8.1.1) for a ticket folder id read from the Sheet: 'ok' = a live folder directly inside ROOT_FOLDER_ID that
 * is neither the root nor `_staging`; 'gone' = Drive no longer has it or it is already in the trash; 'mismatch' =
 * anything else (no Drive write may target it). Throws a DriveError if Drive can't answer.
 */
function ticketFolderCheck_(id) {
  const rootId = getProp_(PROP.ROOT_FOLDER_ID);
  const stagingId = getProp_(PROP.STAGING_FOLDER_ID);
  if (!id || !rootId || id === rootId || id === stagingId) return 'mismatch';
  const f = driveGetFile_(id, 'id,mimeType,trashed,parents');
  if (!f) return 'gone';
  if (f.mimeType !== DRIVE_FOLDER_MIME || (f.parents || []).indexOf(rootId) < 0) return 'mismatch';
  return f.trashed ? 'gone' : 'ok';
}

// ---------------------------------------------------------------------------------------------- 3. trim

function dailyTrim_(deadline) {
  const log = openTable_('log');
  if (log) {
    const at = log.readColumn('at');
    if (at.length > LIMITS.logKeepRows) {
      const rows = at.map(function (v, i) {
        const d = cellDate_(v);
        return { row: i + 2, t: d ? d.getTime() : 0, key: d ? d.getTime() : String(v) };
      });
      // Newest first (ties: lower in the Sheet = newer); everything past the newest 5,000 goes.
      rows.sort(function (a, b) {
        return b.t - a.t || b.row - a.row;
      });
      const drop = rows.slice(LIMITS.logKeepRows);
      deleteRowsChecked_(log, 'at', drop, function (v) {
        const d = cellDate_(v);
        return d ? d.getTime() : String(v);
      });
    }
  }
  if (timeUp_(deadline)) return;
  const outbox = openTable_('outbox');
  if (outbox) {
    const cutoff = Date.now() - LIMITS.outboxKeepDays * DAY_MS_;
    const drop = [];
    outbox.readRecords().forEach(function (rec) {
      const d = cellDate_(rec.created_at);
      if (d && d.getTime() < cutoff) drop.push({ row: rec._row, key: String(rec.id) });
    });
    deleteRowsChecked_(outbox, 'id', drop, function (v) {
      return String(v);
    });
  }
}

/**
 * Deletes rows bottom-up in contiguous runs. Before each run its key cells are read again and must still be the
 * keys that were chosen (§14 row identity: a sort or insert in between makes the run skip, logged ROW_MOVED).
 * Returns the number of rows deleted.
 */
function deleteRowsChecked_(t, keyHeader, items, keyOf) {
  if (!items.length) return 0;
  const list = items.slice().sort(function (a, b) {
    return b.row - a.row;
  });
  const col = t.cols[keyHeader];
  let deleted = 0;
  let i = 0;
  while (i < list.length) {
    let j = i;
    while (j + 1 < list.length && list[j + 1].row === list[j].row - 1) j += 1;
    const start = list[j].row;
    const count = j - i + 1;
    const cells = t.sheet.getRange(start, col, count, 1).getValues();
    let same = true;
    for (let k = 0; k < count; k += 1) {
      if (keyOf(unescapeCell_(cells[k][0])) !== list[j - k].key) same = false;
    }
    if (same) {
      deleteRowsSafely_(t.sheet, start, count);
      deleted += count;
    } else {
      logEvent_({ level: 'warn', action: 'daily', code: 'ROW_MOVED', detail: t.name + ': trim run skipped' });
    }
    i = j + 1;
  }
  if (deleted) logEvent_({ level: 'info', action: 'daily', code: 'TRIMMED', detail: t.name + ' ' + deleted });
  return deleted;
}

/** Sheets refuses to delete every non-frozen row: when a run reaches the last row from row 2, keep one blank row. */
function deleteRowsSafely_(sheet, start, count) {
  if (start <= 2 && start + count - 1 >= sheet.getMaxRows()) {
    if (count > 1) sheet.deleteRows(start, count - 1);
    sheet.getRange(start, 1, 1, Math.max(sheet.getLastColumn(), 1)).clearContent();
    return;
  }
  sheet.deleteRows(start, count);
}

// ---------------------------------------------------------------------------------------------- 4. sharing

function dailySharingCheck_() {
  const rootId = getProp_(PROP.ROOT_FOLDER_ID);
  if (!rootId) return;
  let perms;
  try {
    perms = driveListPermissions_(rootId);
  } catch (err) {
    logEvent_({ level: 'warn', action: 'daily', code: 'SHARING_UNCHECKED', detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error' });
    return;
  }
  const owner = String(getProp_(PROP.OWNER_EMAIL) || '').trim().toLowerCase();
  const others = perms.filter(function (p) {
    const mine = p.role === 'owner' && p.type === 'user' && (!owner || String(p.emailAddress || '').trim().toLowerCase() === owner);
    return !mine;
  });
  if (!others.length) return;
  logEvent_({ level: 'error', action: 'daily', code: 'SHARING', detail: others.length + ' extra permission(s)' });
  // One alert at a time: while one waits (e.g. the owner-mail budget is spent), don't queue another each night.
  trySendOutboxRow_(waitingOutboxId_('sharing') || queueMail_('sharing', '', ''));
}

// ---------------------------------------------------------------------------------------------- 5. storage

function dailyStorageCheck_() {
  let q;
  try {
    q = driveStorageQuota_();
  } catch (err) {
    logEvent_({ level: 'warn', action: 'daily', code: 'STORAGE_UNKNOWN', detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error' });
    return;
  }
  if (q.limit === null || q.usage === null) {
    logEvent_({ level: 'info', action: 'daily', code: 'STORAGE_UNKNOWN', detail: 'no limit reported' });
    return;
  }
  const free = q.limit - q.usage;
  logEvent_({ level: 'info', action: 'daily', code: 'STORAGE', detail: 'free MB ' + Math.floor(free / 1048576) });
  const paused = uploadsPaused_();
  if (free < LIMITS.storagePauseBytes) {
    if (paused) return;
    setProp_(PROP.UPLOADS_PAUSED, 'low-storage');
    logEvent_({ level: 'warn', action: 'daily', code: 'UPLOADS_PAUSED' });
    trySendOutboxRow_(queueMail_('storage_low', '', ''));
  } else if (free >= LIMITS.storageResumeBytes && paused) {
    scriptProps_().deleteProperty(PROP.UPLOADS_PAUSED);
    logEvent_({ level: 'info', action: 'daily', code: 'UPLOADS_RESUMED' });
  }
}

// ---------------------------------------------------------------------------------------------- 6. B10 reminder

function dailyRetentionReminder_() {
  const t = openTable_('tickets', ['ticket', 'status', 'sys_closed_at']);
  if (!t) return;
  const cutoff = Date.now() - LIMITS.retentionWarnDays * DAY_MS_;
  const due = t.readRecords().filter(function (rec) {
    const s = normalizeStatus_(rec.status);
    const at = cellDate_(rec.sys_closed_at);
    return (s === 'done' || s === 'cancelled') && at && at.getTime() <= cutoff;
  }).length;
  if (due) logEvent_({ level: 'warn', action: 'daily', code: 'RETENTION_B10_DUE', detail: due + ' ticket(s) closed 300+ days' });
}
