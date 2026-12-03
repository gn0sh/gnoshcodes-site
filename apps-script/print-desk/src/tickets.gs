/**
 * Tickets (§6.1 submit / ticket.get / ticket.reply, §6.3 validation, §10 creation).
 * - submit: session, honeypot, server-side fill time, validation, uploads, then under the script lock: replay,
 *   day cap, one ticket per email address per day, counter, row. After the lock: Drive folder, uploads attach
 *   seam (B4), created email (inline, outbox fallback).
 */

const URL_HTTPS_ = /^https:\/\/[^\s\/?#:@]+(?::\d{1,5})?(?:[\/?#][^\s]*)?$/i;
const EMAIL_ = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const ISO_DAY_ = /^(\d{4})-(\d{2})-(\d{2})$/;
const UUID_ = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPLOAD_ID_ = /^[0-9a-f]{32}$/;
const DAY_MS_ = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------- submit

function actionSubmit_(req) {
  const session = verifySession_(req.session);
  if (req.hp !== undefined && req.hp !== null && typeof req.hp !== 'string') throw deskError_('BAD_REQUEST');
  if (req.hp) throw deskError_('BOT_CHECK');

  // A lost response is retried with the same session: answer with the same ticket, change nothing.
  const earlier = ticketForSession_(session.sid);
  if (earlier) return submitReplay_(earlier);

  if (Math.floor(Date.now() / 1000) - session.iat < LIMITS.minFillSeconds) throw deskError_('BOT_CHECK');
  if (!req.request || typeof req.request !== 'object' || Array.isArray(req.request)) throw deskError_('BAD_REQUEST');
  if (req.uploads !== undefined && !Array.isArray(req.uploads)) throw deskError_('BAD_REQUEST');

  const r = cleanRequest_(req.request);
  const uploads = findSessionUploads_(session.sid, req.uploads || []);
  const fields = validateRequest_(r, uploads.models, uploads.photos);
  if (Object.keys(fields).length) throw deskError_('VALIDATION', { fields: fields });
  if (uploads.incomplete.length) throw deskError_('UPLOAD_INCOMPLETE', { uploadIds: uploads.incomplete });

  const created = withScriptLock_(function () {
    const again = ticketForSession_(session.sid);
    if (again) return { replay: again };
    const counters = dayCounters_();
    if (counters.tickets >= limit_('LIMIT_TICKETS_PER_DAY')) throw deskError_('RATE_LIMITED', { scope: 'day' });
    const t = requireTable_('tickets');
    const records = t.readRecords();
    const email = r.email.toLowerCase();
    const today = todayLocal_();
    const tz = Session.getScriptTimeZone();
    const sameEmailToday = records.some(function (rec) {
      const at = cellDate_(rec.created_at);
      return at && String(rec.requester_email).toLowerCase() === email && Utilities.formatDate(at, tz, 'yyyy-MM-dd') === today;
    });
    if (sameEmailToday) throw deskError_('RATE_LIMITED', { scope: 'email' });

    // This Sheet is the only ticket counter (§10 step 4): never below NEXT_TICKET or an existing number.
    let max = 0;
    records.forEach(function (rec) {
      const v = Number(rec.ticket);
      if (Number.isInteger(v) && v > max) max = v;
    });
    const n = Math.max(intProp_(PROP.NEXT_TICKET, FIRST_TICKET), max + 1);
    setProp_(PROP.NEXT_TICKET, n + 1);

    const nonce = randomHex_(32);
    const now = new Date();
    const row = t.append({
      ticket: n,
      status: 'new',
      kind: r.kind,
      title: r.title,
      requester_name: r.name,
      requester_email: r.email,
      model_link: r.modelLink,
      colors: r.colors.join(', '),
      color_note: r.colorNote,
      quantity: r.quantity,
      size: r.size,
      need_by: r.needBy,
      notes: r.notes,
      created_at: now,
      last_activity_at: now,
      sys_status_notified: 'new',
      sys_status_changed_at: now,
      sys_link_nonce: nonce,
      sys_session_id: session.sid,
      sys_email_sig: sig_(emailSigParts_(n, email)),
    });
    bumpDayCounter_('tickets', 1);
    claimUploads_(uploads.rows, n);
    const mailId = queueMail_('created', n, '');
    return { n: n, nonce: nonce, row: row, mailId: mailId };
  });
  if (created.replay) return submitReplay_(created.replay);

  logEvent_({ level: 'info', action: 'submit', ticket: created.n, code: 'TICKET_CREATED' });
  // The ticket exists from here on: problems below are logged and retried by tick, never returned.
  afterCreate_(created.n, created.row, r.title, uploads.rows);
  const emailed = trySendOutboxRow_(created.mailId);
  return { ticket: created.n, url: ticketUrl_(created.n, created.nonce), emailed: emailed, replayed: false };
}

function submitReplay_(ticket) {
  const url = ticketLinkFor_(ticket);
  if (!url) throw deskError_('SESSION_INVALID');
  return { ticket: Number(ticket.ticket), url: url, emailed: createdMailSent_(Number(ticket.ticket)), replayed: true };
}

/** The ticket row this session created (SESSION_USED / replay, §7), or null. */
function ticketForSession_(sid) {
  const t = requireTable_('tickets');
  const rows = t.findRows('sys_session_id', sid);
  return rows.length ? t.readRow(rows[0]) : null;
}

function createdMailSent_(n) {
  const t = openTable_('outbox');
  if (!t) return false;
  return t.readRecords().some(function (rec) {
    return String(rec.kind) === 'created' && Number(rec.ticket) === n && String(rec.status) === 'sent';
  });
}

/**
 * Post-create steps outside the lock (§10 step 6): the ticket's Drive folder, its link and the files summary,
 * then the uploads attach. A Drive failure leaves the folder cells blank and is logged.
 */
function afterCreate_(n, row, title, uploadRows) {
  const t = requireTable_('tickets');
  try {
    const rootId = getProp_(PROP.ROOT_FOLDER_ID);
    if (!rootId) throw new Error('ROOT_FOLDER_ID missing: run setup');
    const folder = driveCreateFolder_(ticketFolderName_(n, title), rootId);
    t.setCell(row, 'sys_folder_id', folder.id);
    t.setCell(row, 'folder_url', folder.webViewLink || '');
    attachUploads_(n, folder.id, uploadRows);
  } catch (err) {
    logEvent_({
      level: 'error',
      action: 'submit',
      ticket: n,
      code: 'FOLDER_FAILED',
      detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error',
    });
  }
  t.setCell(row, 'files', filesSummary_(uploadRows));
}

/** `#1009 <title, first 40 chars, [\/:*?"<>|] removed>` (§5.4). */
function ticketFolderName_(n, title) {
  const clean = String(title)
    .replace(/[\\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  return '#' + n + (clean ? ' ' + clean : '');
}

/** e.g. `model: clip.stl (1.2 MB); photos: 2`, or blank without uploads (§5.2). */
function filesSummary_(uploadRows) {
  const parts = [];
  uploadRows.forEach(function (u) {
    if (String(u.role) === 'model') {
      parts.push('model: ' + u.file_name + ' (' + (Number(u.size_declared) / 1048576).toFixed(1) + ' MB)');
    }
  });
  const photos = uploadRows.filter(function (u) {
    return String(u.role) === 'photo';
  }).length;
  if (photos) parts.push('photos: ' + photos);
  return parts.join('; ');
}

/**
 * Looks up the request's upload ids in the `uploads` tab (§8.1 step 3). Ids that aren't this session's, or are
 * already claimed by a ticket, are `incomplete` (as are rows not yet `complete`). Roles are counted over every
 * id the session owns, for the ≤ 1 model / ≤ 3 photos rule.
 */
function findSessionUploads_(sid, ids) {
  const out = { rows: [], incomplete: [], models: 0, photos: 0 };
  const seen = {};
  const wanted = [];
  ids.forEach(function (id) {
    if (typeof id !== 'string') throw deskError_('BAD_REQUEST');
    if (!seen[id]) {
      seen[id] = true;
      wanted.push(id);
    }
  });
  if (wanted.length > 20) throw deskError_('BAD_REQUEST');
  if (!wanted.length) return out;
  const t = requireTable_('uploads');
  const records = t.readRecords();
  wanted.forEach(function (id) {
    const rec = UPLOAD_ID_.test(id)
      ? records.filter(function (u) {
          return String(u.upload_id) === id && String(u.session_id) === sid;
        })[0]
      : null;
    if (!rec) {
      out.incomplete.push(id);
      return;
    }
    if (String(rec.role) === 'model') out.models += 1;
    else if (String(rec.role) === 'photo') out.photos += 1;
    if (String(rec.status) === 'complete' && String(rec.ticket) === '') out.rows.push(rec);
    else out.incomplete.push(id);
  });
  return out;
}

/** Under the lock: marks the session's uploads as belonging to ticket n (status stays `complete` until moved). */
function claimUploads_(uploadRows, n) {
  if (!uploadRows.length) return;
  const t = requireTable_('uploads');
  uploadRows.forEach(function (u) {
    t.setCell(u._row, 'ticket', n);
  });
}

/**
 * SEAM for task B4 (§8.1 step 3): move each claimed upload from `_staging` to the ticket folder
 * (`PATCH files/<id>?addParents=<folderId>&removeParents=<staging>`), rename it (§5.4: `model - <name>`,
 * `photo 1.jpg` …) and set its row to `attached`. Until B4 lands the rows stay `complete` with `ticket` set,
 * which is exactly the state tick retries (§11 step 4), so nothing is lost.
 */
function attachUploads_(n, folderId, uploadRows) {
  return uploadRows.length === 0;
}

// ---------------------------------------------------------------------------------------------- validation

/** §6.3: NFC, control characters except \n removed, Unicode format characters (Cf) removed, trimmed. */
function cleanText_(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFC')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '')
    .replace(/\p{Cf}/gu, '')
    .trim();
}

/** The request with every string cleaned; non-strings where text is expected become '' / null (then rejected). */
function cleanRequest_(raw) {
  function text(v) {
    return typeof v === 'string' ? cleanText_(v) : v === undefined || v === null ? '' : { bad: true };
  }
  const colors = Array.isArray(raw.colors)
    ? raw.colors.map(function (c) {
        return typeof c === 'string' ? cleanText_(c) : '\u0000bad';
      })
    : raw.colors === undefined || raw.colors === null
      ? []
      : null;
  let quantity = raw.quantity;
  if (typeof quantity === 'string' && /^\s*\d+\s*$/.test(quantity)) quantity = Number(quantity);
  return {
    kind: text(raw.kind),
    title: text(raw.title),
    modelLink: text(raw.modelLink),
    colors: colors,
    colorNote: text(raw.colorNote),
    quantity: quantity === undefined || quantity === null || quantity === '' ? null : quantity,
    size: text(raw.size),
    needBy: text(raw.needBy),
    notes: text(raw.notes),
    name: text(raw.name),
    email: text(raw.email),
  };
}

/** Returns {field: reason}; reasons are §6.2's `required too_long invalid out_of_range`. Mirrors js/validate.js. */
function validateRequest_(r, models, photos) {
  const f = {};
  function str(name, max, required) {
    const v = r[name];
    if (typeof v !== 'string') f[name] = 'invalid';
    else if (!v) {
      if (required) f[name] = 'required';
    } else if (v.length > max) f[name] = 'too_long';
  }

  if (typeof r.kind !== 'string') f.kind = 'invalid';
  else if (!r.kind) f.kind = 'required';
  else if (KINDS.indexOf(r.kind) < 0) f.kind = 'invalid';

  str('title', 120, true);
  str('modelLink', 500, false);
  if (!f.modelLink && r.modelLink && !URL_HTTPS_.test(r.modelLink)) f.modelLink = 'invalid';

  const c = r.colors;
  if (c === null) f.colors = 'invalid';
  else if (c.length === 0) f.colors = 'required';
  else if (c.indexOf('any') >= 0) {
    if (c.length !== 1) f.colors = 'invalid';
  } else if (c.length > 6) f.colors = 'out_of_range';
  else {
    const unique = {};
    c.forEach(function (x) {
      if (PALETTE.indexOf(x) < 0 || unique[x]) f.colors = 'invalid';
      unique[x] = true;
    });
  }

  str('colorNote', 200, false);
  str('size', 100, false);

  const q = r.quantity;
  if (q === null) f.quantity = 'required';
  else if (typeof q !== 'number' || !Number.isInteger(q)) f.quantity = 'invalid';
  else if (q < 1 || q > 20) f.quantity = 'out_of_range';

  str('needBy', 10, false);
  if (f.needBy === 'too_long') f.needBy = 'invalid';
  if (!f.needBy && r.needBy) {
    const day = parseIsoDay_(r.needBy);
    const today = todayLocal_();
    if (day === null) f.needBy = 'invalid';
    else if (r.needBy < today || r.needBy > addDaysIso_(today, 365)) f.needBy = 'out_of_range';
  }

  str('notes', 2000, false);
  str('name', 80, true);
  str('email', 254, true);
  if (!f.email && !EMAIL_.test(r.email)) f.email = 'invalid';

  if (r.kind === 'new print' && !r.modelLink && models < 1 && !f.modelLink) f.modelLink = 'required';
  if (models > LIMITS.maxModels) f.model = 'out_of_range';
  if (photos > LIMITS.maxPhotos) f.photos = 'out_of_range';
  return f;
}

/** yyyy-mm-dd of a real calendar day -> epoch ms (UTC midnight), else null. */
function parseIsoDay_(s) {
  const m = ISO_DAY_.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return t;
}

function addDaysIso_(ymd, days) {
  return new Date(parseIsoDay_(ymd) + days * DAY_MS_).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------- helpers

/** The `tickets` record with this number (first match), or null. */
function loadTicket_(n) {
  if (!Number.isInteger(n) || n < 1) return null;
  const t = requireTable_('tickets');
  const col = t.readColumn('ticket');
  for (let i = 0; i < col.length; i += 1) {
    if (col[i] !== '' && Number(col[i]) === n) return t.readRow(i + 2);
  }
  return null;
}

/** A Date cell (or an ISO string someone typed) as a Date; blank or unreadable -> null. */
function cellDate_(value) {
  if (isDate_(value)) return value;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}
