/**
 * Uploads (§6.1 upload.start / upload.chunk, §8; S1 findings 4, 6, 15; invariants I-STORE / I-START, §8.1.1).
 * - upload.start: session, role, extension, size; then in one lock hold, before any fetch: per-session caps
 *   (CacheService `sess:<sid>`), the storage pause, fewer than URI_LIVE_MAX live URIs, the day byte cap (checked,
 *   not counted: declared sizes never burn it) and the day start count (counted, never given back). Then a Drive
 *   resumable session in `_staging`; its URI lives only in Script Properties `UPLOAD_URI_<uploadId>`. If Drive
 *   gives no URI, the session gets its declared bytes back (refundFailedStart_); both start counts stay spent.
 * - upload.chunk: per-upload mutex (`inflight:<uploadId>`, BUSY), offset must equal bytes_received, magic bytes
 *   at offset 0 before anything reaches Drive, the chunk's bytes reserved against cap + slack under the lock
 *   before the PUT (R1), PUT without Authorization, bytes_received only from Drive's 308 Range header, size check
 *   on completion; refunds R2 (bytes Drive says it didn't keep) and R5 (a failed upload's declared size back to
 *   its session) when the chunk ends.
 * - submit (tickets.gs) claims complete uploads; attachUploads_ moves them into the ticket folder (P1).
 * - purgeStagingUpload_ is the stale-row hook for `daily` (B8, P2 in §8.1.1); daily deletes the files from Drive's listing.
 */

const UPLOAD_INFLIGHT_TTL_S = 120;
const SESSION_COUNTS_TTL_S = 7200;
const UPLOAD_NAME_RAW_MAX = 255;
const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------- upload.start

function actionUploadStart_(req) {
  const session = verifySession_(req.session);
  if (ticketForSession_(session.sid)) throw deskError_('SESSION_USED');

  const fields = {};
  const role = req.role;
  if (role === undefined || role === null || role === '') fields.role = 'required';
  else if (role !== 'model' && role !== 'photo') fields.role = 'invalid';
  let base = '';
  if (req.name === undefined || req.name === null) fields.name = 'required';
  else if (typeof req.name !== 'string') fields.name = 'invalid';
  else if (req.name.length > UPLOAD_NAME_RAW_MAX) fields.name = 'too_long';
  else {
    base = baseFileName_(req.name);
    if (!base) fields.name = 'required';
  }
  const size = req.size;
  if (size === undefined || size === null) fields.size = 'required';
  else if (typeof size !== 'number' || !Number.isInteger(size)) fields.size = 'invalid';
  else if (size < 1) fields.size = 'out_of_range';
  if (Object.keys(fields).length) throw deskError_('VALIDATION', { fields: fields });

  const ext = fileExtension_(base);
  const type = fileTypeFor_(role, ext);
  if (!type) throw deskError_('FILE_TYPE');
  if (size > (role === 'model' ? LIMITS.modelMaxBytes : LIMITS.photoMaxBytes)) throw deskError_('FILE_TOO_BIG');
  const fileName = sanitizeFileName_(base, ext);

  // One lock hold, before the fetch (§8.1 step 1, I-START): lock busy -> BUSY with nothing counted or fetched.
  withScriptLock_(function () {
    const counts = sessionUploadCounts_(session.sid);
    if (counts.starts >= LIMITS.sessionUploadStarts || counts.bytes + size > LIMITS.sessionDeclaredBytes) {
      throw deskError_('RATE_LIMITED', { scope: 'session' });
    }
    if (uploadsPaused_()) throw deskError_('RATE_LIMITED', { scope: 'day' });
    // Live session URIs (M2 #2): keeps a start flood from filling the property store.
    if (liveUploadUriCount_() >= URI_LIVE_MAX) throw deskError_('RATE_LIMITED', { scope: 'day' });
    const day = dayCounters_();
    // Checked against bytes already reserved today; nothing is added here (S1 finding 4).
    if (day.uploadBytes + size > dayUploadCapBytes_()) throw deskError_('RATE_LIMITED', { scope: 'day' });
    if (day.uploadStarts >= dayUploadStartsCap_()) throw deskError_('RATE_LIMITED', { scope: 'day' });
    // Counted before the fetch and never given back: the fetch, row and property are spent either way. A failed
    // write throws here, so nothing is fetched.
    bumpDayCounter_('uploadStarts', 1);
    CacheService.getScriptCache().put(
      sessionCountsKey_(session.sid),
      JSON.stringify({ starts: counts.starts + 1, bytes: counts.bytes + size }),
      SESSION_COUNTS_TTL_S,
    );
  });

  const stagingId = getProp_(PROP.STAGING_FOLDER_ID);
  if (!stagingId) throw new Error('STAGING_FOLDER_ID missing: run setup');
  let started;
  try {
    started = driveStartResumable_(fileName, type.mime, size, stagingId);
  } catch (err) {
    refundFailedStart_(session.sid, size);
    throw err;
  }
  if (!started.uri) {
    refundFailedStart_(session.sid, size);
    logEvent_({ level: 'error', action: 'upload.start', code: 'UPLOAD_FAILED', detail: 'start HTTP ' + started.status });
    throw deskError_('UPLOAD_FAILED');
  }

  const uploadId = randomHex_(32);
  // Row first, then the URI property: a property never exists without its row, so `daily` can treat a
  // UPLOAD_URI_* property with no open row as an orphan.
  requireTable_('uploads').append({
    upload_id: uploadId,
    session_id: session.sid,
    ticket: '',
    role: role,
    file_name: fileName,
    mime: type.mime,
    size_declared: size,
    bytes_received: 0,
    status: 'open',
    drive_file_id: '',
    created_at: cellTime_(),
  });
  setProp_(PROP.UPLOAD_URI_PREFIX + uploadId, started.uri);
  return { uploadId: uploadId, chunkSize: LIMITS.chunkSize };
}

function sessionCountsKey_(sid) {
  return 'sess:' + sid;
}

/** Per-session soft counters (§7): {starts, bytes declared}. Eviction only resets these; day caps are durable. */
function sessionUploadCounts_(sid) {
  let c = null;
  try {
    c = JSON.parse(CacheService.getScriptCache().get(sessionCountsKey_(sid)) || 'null');
  } catch (err) {
    c = null;
  }
  const starts = c && Number.isInteger(c.starts) && c.starts >= 0 ? c.starts : 0;
  const bytes = c && Number.isFinite(c.bytes) && c.bytes >= 0 ? c.bytes : 0;
  return { starts: starts, bytes: bytes };
}

/** UPLOADS_PAUSED (set by `daily` below 2 GB free, §11) stops new uploads; text-only requests still work. */
function uploadsPaused_() {
  const v = getProp_(PROP.UPLOADS_PAUSED);
  return v !== null && String(v).trim() !== '';
}

/** LIMIT_UPLOAD_MB_PER_DAY in bytes (MiB: 100 = 104,857,600, four full-size models, §8.2). */
function dayUploadCapBytes_() {
  return limit_('LIMIT_UPLOAD_MB_PER_DAY') * 1048576;
}

/** LIMIT_UPLOAD_STARTS_PER_DAY, read as at most UPLOAD_STARTS_PER_DAY_MAX (§5.1, I-START). */
function dayUploadStartsCap_() {
  return Math.min(limit_('LIMIT_UPLOAD_STARTS_PER_DAY'), UPLOAD_STARTS_PER_DAY_MAX);
}

/** Number of UPLOAD_URI_* Script Properties (live upload sessions). Called under the script lock. */
function liveUploadUriCount_() {
  const keys = scriptProps_().getKeys();
  let n = 0;
  for (let i = 0; i < keys.length; i += 1) {
    if (String(keys[i]).indexOf(PROP.UPLOAD_URI_PREFIX) === 0) n += 1;
  }
  return n;
}

/**
 * R1 (§8.1.1 I-STORE): reserves `len` bytes of today's upload allowance (cap + slack) under the script lock,
 * before any byte is PUT to Drive. Returns {day, len}, or null when the reservation would pass cap + slack.
 * Lock busy -> BUSY; a failed counter write throws. Either way the caller sends nothing.
 */
function reserveDayBytes_(len) {
  return withScriptLock_(function () {
    const c = dayCounters_();
    if (c.uploadBytes + len > dayUploadCapBytes_() + LIMITS.sessionDeclaredBytes) return null;
    bumpDayCounter_('uploadBytes', len);
    return { day: c.day, len: len };
  });
}

// ---------------------------------------------------------------------------------------------- upload.chunk

function actionUploadChunk_(req) {
  const session = verifySession_(req.session);
  if (typeof req.uploadId !== 'string' || !UPLOAD_ID_.test(req.uploadId)) throw deskError_('UPLOAD_NOT_FOUND');
  if (typeof req.offset !== 'number' || !Number.isInteger(req.offset) || req.offset < 0) throw deskError_('BAD_REQUEST');
  if (typeof req.data !== 'string' || req.data.length === 0) throw deskError_('BAD_REQUEST');
  if (ticketForSession_(session.sid)) throw deskError_('SESSION_USED');
  const uploadId = req.uploadId;
  const t = requireTable_('uploads');
  const rowNumber = findUploadRow_(t, uploadId, session.sid);
  if (!rowNumber) throw deskError_('UPLOAD_NOT_FOUND');

  // Per-upload mutex (S1 finding 15): one chunk of an upload at a time, so two sends can't both pass the offset check.
  const inflightKey = 'inflight:' + uploadId;
  withScriptLock_(function () {
    const cache = CacheService.getScriptCache();
    if (cache.get(inflightKey) !== null) throw deskError_('BUSY');
    cache.put(inflightKey, '1', UPLOAD_INFLIGHT_TTL_S);
  });
  // What finishChunk_ needs for the refunds (§8.1.1): the R1 reservation, Drive's answer, and whether the upload failed.
  const accepted = { sid: session.sid, offset: req.offset, size: 0, reserved: null, code: null, got: -1, failed: false };
  try {
    return receiveChunk_(t, rowNumber, uploadId, session.sid, req.offset, req.data, accepted);
  } finally {
    finishChunk_(inflightKey, accepted);
  }
}

/** The `uploads` row number for this id owned by this session, or 0. */
function findUploadRow_(t, uploadId, sid) {
  const rows = t.findRows('upload_id', uploadId);
  for (let i = 0; i < rows.length; i += 1) {
    if (String(t.getCell(rows[i], 'session_id')) === sid) return rows[i];
  }
  return 0;
}

/** Holding the upload's mutex: checks the chunk, forwards it to Drive and records what Drive says it holds. */
function receiveChunk_(t, rowHint, uploadId, sid, offset, data, accepted) {
  // Re-read by id now that we hold the mutex: the row may have moved (sort) or changed since it was found.
  const rec = t.readByKey('upload_id', uploadId, rowHint);
  if (!rec || String(rec.session_id) !== sid) throw deskError_('UPLOAD_NOT_FOUND');
  const rowNumber = rec._row;
  const status = String(rec.status);
  const size = Number(rec.size_declared);
  const received = Number(rec.bytes_received) || 0;
  // A complete upload not yet claimed: a resend of its last chunk (lost response) learns it is done.
  if (status === 'complete' && String(rec.ticket) === '') throw deskError_('UPLOAD_OFFSET', { expectedOffset: size });
  if (status !== 'open' || !Number.isInteger(size) || size < 1) throw deskError_('UPLOAD_NOT_FOUND');
  if (offset !== received) throw deskError_('UPLOAD_OFFSET', { expectedOffset: received });
  accepted.size = size;

  let bytes;
  try {
    bytes = Utilities.base64Decode(data);
  } catch (err) {
    throw deskError_('BAD_REQUEST');
  }
  const len = bytes.length;
  if (len === 0) throw deskError_('BAD_REQUEST');
  if (offset + len > size) throw deskError_('FILE_TOO_BIG');
  // Every chunk but the last is exactly chunkSize (a multiple of 256 KiB, F7).
  if (len !== LIMITS.chunkSize && offset + len !== size) throw deskError_('BAD_REQUEST');

  const ext = fileExtension_(rec.file_name);
  const type = Object.prototype.hasOwnProperty.call(FILE_TYPES, ext) ? FILE_TYPES[ext] : null;
  if (offset === 0) {
    // Before anything reaches Drive (§8.3).
    if (!type || type.role !== String(rec.role) || !magicBytesOk_(type, bytes, size)) {
      failUpload_(t, rowNumber, uploadId, 'FILE_TYPE', '', accepted);
      throw deskError_('FILE_TYPE');
    }
    if (type.magic === 'jpeg') scrubJpegMetadata_(bytes);
  }

  const uri = getProp_(PROP.UPLOAD_URI_PREFIX + uploadId);
  if (!isDriveSessionUri_(uri)) {
    // Missing or not Drive's: never fetched (S1 finding 6).
    failUpload_(t, rowNumber, uploadId, 'UPLOAD_URI', 'bad or missing session uri', accepted);
    throw deskError_('UPLOAD_FAILED');
  }

  // R1 (§8.1.1 I-STORE): no PUT without a durable reservation first. Lock busy -> BUSY and a failed counter
  // write throws; in both cases nothing is forwarded and the upload stays open.
  const reserved = reserveDayBytes_(len);
  if (!reserved) {
    failUpload_(t, rowNumber, uploadId, 'RATE_LIMITED', 'day upload bytes', accepted);
    throw deskError_('RATE_LIMITED', { scope: 'day' });
  }
  accepted.reserved = reserved;
  const put = drivePutChunk_(uri, bytes, offset, size, type ? type.mime : String(rec.mime));
  accepted.code = put.code;

  if (put.code === 308) {
    const got = driveReceivedFromRange_(put.headers);
    if (got < 0 || got > offset + len || got >= size) {
      // Unreadable or impossible Range: Drive may hold the bytes, so they stay counted (no R2 refund).
      failUpload_(t, rowNumber, uploadId, 'UPLOAD_FAILED', 'HTTP 308 bad range', accepted);
      throw deskError_('UPLOAD_FAILED');
    }
    accepted.got = got;
    t.setByKey('upload_id', uploadId, rowNumber, { bytes_received: got });
    return { received: got, complete: false };
  }

  if (put.code === 200 || put.code === 201) {
    const fileId = put.body && typeof put.body.id === 'string' ? put.body.id : '';
    let driveSize = null;
    if (fileId) {
      try {
        const meta = driveGetFile_(fileId, 'size');
        driveSize = meta ? Number(meta.size) : null;
      } catch (err) {
        driveSize = null;
      }
    }
    if (driveSize !== size) {
      if (fileId) {
        try {
          driveDeleteFile_(fileId);
        } catch (err) {
          logEvent_({ level: 'warn', action: 'upload.chunk', code: 'STAGING_DELETE', detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error' });
        }
      }
      failUpload_(t, rowNumber, uploadId, 'UPLOAD_FAILED', fileId ? 'size mismatch' : 'HTTP ' + put.code + ' no id', accepted);
      throw deskError_('UPLOAD_FAILED');
    }
    t.setByKey('upload_id', uploadId, rowNumber, { drive_file_id: fileId, bytes_received: size, status: 'complete' });
    scriptProps_().deleteProperty(PROP.UPLOAD_URI_PREFIX + uploadId);
    return { received: size, complete: true };
  }

  failUpload_(t, rowNumber, uploadId, 'UPLOAD_FAILED', put.code ? 'HTTP ' + put.code : 'fetch error', accepted);
  throw deskError_('UPLOAD_FAILED');
}

/**
 * Marks the row failed and forgets its session URI; the client restarts the file from upload.start. Flags
 * `accepted` (when given) so finishChunk_ gives the upload's declared size back to its session (R5, §8.1.1).
 */
function failUpload_(t, rowNumber, uploadId, code, detail, accepted) {
  if (accepted) accepted.failed = true;
  t.setByKey('upload_id', uploadId, rowNumber, { status: 'failed' });
  scriptProps_().deleteProperty(PROP.UPLOAD_URI_PREFIX + uploadId);
  logEvent_({ level: code === 'FILE_TYPE' || code === 'RATE_LIMITED' ? 'warn' : 'error', action: 'upload.chunk', code: code, detail: detail });
}

/**
 * R2 (§8.1.1): bytes reserved for this chunk that Drive's 308 Range says it didn't keep. Only a 308 with a valid
 * Range refunds; 200/201, fetch errors, other codes and unreadable ranges refund nothing (Drive may hold them).
 */
function unkeptChunkBytes_(accepted) {
  if (!accepted.reserved || accepted.code !== 308 || accepted.got < 0) return 0;
  const kept = Math.min(accepted.reserved.len, Math.max(0, accepted.got - accepted.offset));
  return accepted.reserved.len - kept;
}

/**
 * Drive refused to open the session (M2 security delta): the declared bytes go back to the session, under the
 * lock, so an honest restart isn't blocked by a start that never got a URI. The day's uploadStarts and the
 * session's start count stay spent (I-START). Lock busy: skipped, like R5; the soft counter expires with the cache.
 */
function refundFailedStart_(sid, size) {
  try {
    withScriptLock_(function () {
      refundSessionBytes_(sid, size);
    });
  } catch (err) {
    // BUSY or a cache error: the refund is best effort; never mask the UPLOAD_FAILED the caller is about to send.
  }
}

/** R5 (§8.1.1): gives a failed upload's declared bytes back to its session's soft counter (starts stay). */
function refundSessionBytes_(sid, bytes) {
  const counts = sessionUploadCounts_(sid);
  if (counts.bytes <= 0) return;
  CacheService.getScriptCache().put(
    sessionCountsKey_(sid),
    JSON.stringify({ starts: counts.starts, bytes: Math.max(0, counts.bytes - bytes) }),
    SESSION_COUNTS_TTL_S,
  );
}

/**
 * Runs in a finally after every chunk that took the upload's mutex. In one script-lock hold: the R2 day refund
 * (only while the reserved day is still today) and the R5 session refund. If the lock stays busy both are skipped
 * and logged (overcounting is safe). Always releases the mutex; never throws.
 */
function finishChunk_(inflightKey, accepted) {
  try {
    const unkept = unkeptChunkBytes_(accepted);
    const sessionBack = accepted.failed && Number.isInteger(accepted.size) && accepted.size > 0 ? accepted.size : 0;
    if (unkept > 0 || sessionBack > 0) {
      const lock = LockService.getScriptLock();
      if (lock.tryLock(LIMITS.lockWaitMs)) {
        try {
          if (unkept > 0 && dayCounters_().day === accepted.reserved.day) bumpDayCounter_('uploadBytes', -unkept);
          if (sessionBack > 0) refundSessionBytes_(accepted.sid, sessionBack);
        } finally {
          lock.releaseLock();
        }
      } else {
        logEvent_({ level: 'warn', action: 'upload.chunk', code: 'UPLOAD_REFUND_SKIPPED', detail: 'lock busy' });
      }
    }
  } catch (err) {
    logEvent_({ level: 'error', action: 'upload.chunk', code: 'UPLOAD_FINISH', detail: 'error' });
  } finally {
    try {
      CacheService.getScriptCache().remove(inflightKey);
    } catch (err) {
      logEvent_({ level: 'error', action: 'upload.chunk', code: 'UPLOAD_FINISH', detail: 'mutex' });
    }
  }
}

// ---------------------------------------------------------------------------------------------- attach (submit, tick)

/**
 * §8.1 step 3: moves ticket n's claimed uploads (status `complete`, `ticket` = n) from `_staging` into the ticket
 * folder, renames them (§5.4: `model - <name>`, `photo 1.jpg` …, photos numbered in Sheet order like the ticket
 * page) and marks them `attached`. A file that fails stays `complete` for tick to retry (§11 step 4). Returns true
 * when nothing is left to move. Never throws for one file's failure.
 * P1 (§8.1.1, M2 #4): `drive_file_id` is a Sheet cell anyone with the Sheet can edit, so the file is read first and
 * moved only if `_staging` is a parent. Already in the ticket folder and not in staging (an earlier move landed,
 * its row write didn't) -> `attached` without a move. Anything else -> no Drive write, PARENT_MISMATCH, stays
 * `complete`. `folderId` is trusted here: callers pass a folder Drive just created or one they checked (tick, B7).
 */
function attachUploads_(n, folderId) {
  const t = requireTable_('uploads');
  const stagingId = getProp_(PROP.STAGING_FOLDER_ID);
  let photo = 0;
  let ok = true;
  t.readRecords().forEach(function (u) {
    if (String(u.ticket) === '' || Number(u.ticket) !== n) return;
    const status = String(u.status);
    if (status !== 'complete' && status !== 'attached') return;
    const role = String(u.role);
    if (role === 'photo') photo += 1;
    if (status === 'attached') return;
    const fileId = String(u.drive_file_id);
    const name = role === 'model' ? 'model - ' + String(u.file_name) : 'photo ' + photo + '.jpg';
    try {
      if (!fileId || !folderId || !stagingId) throw new Error('attach: missing id');
      const where = stagingParentCheck_(fileId, stagingId, folderId);
      if (where === 'mismatch') {
        ok = false;
        logEvent_({ level: 'warn', action: 'attach', ticket: n, code: 'PARENT_MISMATCH', detail: 'not in staging' });
        return;
      }
      if (where === 'staging') driveMoveFile_(fileId, folderId, stagingId, name);
      t.setByKey('upload_id', String(u.upload_id), u._row, { status: 'attached' });
    } catch (err) {
      ok = false;
      logEvent_({
        level: 'error',
        action: 'attach',
        ticket: n,
        code: 'ATTACH_FAILED',
        detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error',
      });
    }
  });
  return ok;
}

/**
 * P1 for a file id read from the Sheet: 'staging' if it is a live file with `_staging` as a parent, 'moved' if it
 * is already in the ticket folder and not in staging, else 'mismatch' (missing, trashed, a folder, or elsewhere).
 * Throws a DriveError if Drive can't answer (the caller retries later).
 */
function stagingParentCheck_(fileId, stagingId, folderId) {
  const f = driveGetFile_(fileId, 'id,mimeType,trashed,parents');
  if (!f || f.trashed || f.mimeType === DRIVE_FOLDER_MIME) return 'mismatch';
  const parents = f.parents || [];
  if (parents.indexOf(stagingId) >= 0) return 'staging';
  if (parents.indexOf(folderId) >= 0) return 'moved';
  return 'mismatch';
}

// ---------------------------------------------------------------------------------------------- staging (daily, B8)

/** An upload never attached to a ticket and older than 24 h (§11.1 staging). */
function isStaleStagingUpload_(rec, nowMs) {
  const status = String(rec.status);
  if (status !== 'open' && status !== 'complete' && status !== 'failed') return false;
  if (String(rec.ticket) !== '') return false;
  const at = cellDate_(rec.created_at);
  return !!at && nowMs - at.getTime() >= STAGING_MAX_AGE_MS;
}

/**
 * Hook for `daily` (B8, P2 in §8.1.1): marks a stale unattached upload's row `purged` and drops its session URI
 * property. It deletes nothing in Drive: the staging files themselves are hard-deleted by `daily` from Drive's own
 * listing of `_staging`, never by the Sheet's `drive_file_id` (a cell anyone with the Sheet can edit, M2 #4).
 */
function purgeStagingUpload_(t, rec) {
  scriptProps_().deleteProperty(PROP.UPLOAD_URI_PREFIX + String(rec.upload_id));
  t.setByKey('upload_id', String(rec.upload_id), rec._row, { status: 'purged' });
}
