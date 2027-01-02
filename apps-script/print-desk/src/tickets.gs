/**
 * Tickets (§6.1 submit / ticket.get / ticket.reply, §6.3 validation, §10 creation).
 * - submit: session, honeypot, server-side fill time, validation, uploads, then under the script lock: replay,
 *   day cap, one ticket per email address per day, counter, row. After the lock: Drive folder, uploads attach
 *   (uploads.gs), created email (inline, outbox fallback).
 * - ticket.get / ticket.reply: the link key is checked before anything else (links.gs). Only signed, in-cap
 *   owner text is shown (§11.2); draft and note rows never are.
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
  const ideas = ideasWanted_(req.request, r, uploads.models);
  const fields = validateRequest_(r, uploads.models, uploads.photos, ideas);
  if (Object.keys(fields).length) throw deskError_('VALIDATION', { fields: fields });
  if (uploads.incomplete.length) throw deskError_('UPLOAD_INCOMPLETE', { uploadIds: uploads.incomplete });

  const created = withScriptLock_(function () {
    const again = ticketForSession_(session.sid);
    return again ? { replay: again } : newTicket_(r, session.sid, uploads.rows, ideas, false);
  });
  if (created.replay) return submitReplay_(created.replay);
  const emailed = finishTicket_(created, r.title, uploads.rows);
  const out = { ticket: created.n, url: ticketUrl_(created.n, created.nonce), emailed: emailed, replayed: false };
  if (ideas) out.ideas = true;
  return out;
}

/** sys_session_id of a ticket the owner made with "AI ideas: draw me a test" (proofs_key.gs) starts with this. */
const OWN_TEST_SID = 'owner-test-';

/**
 * Under the lock: the day cap, one ticket per email address per day, the number, the row and its first email. Only the owner's own test
 * skips the address rule, and such tickets don't use up the address's one request on the form.
 */
function newTicket_(r, sid, uploadRows, ideas, ownTest) {
  const counters = dayCounters_();
  if (counters.tickets >= limit_('LIMIT_TICKETS_PER_DAY')) throw deskError_('RATE_LIMITED', { scope: 'day' });
  const t = requireTable_('tickets');
  const records = t.readRecords();
  const email = r.email.toLowerCase();
  const address = addressKey_(email);
  const today = todayLocal_();
  const tz = Session.getScriptTimeZone();
  const recent = Date.now() - 36 * 60 * 60 * 1000;
  const sameEmailToday = !ownTest && records.some(function (rec) {
    if (String(rec.sys_session_id).indexOf(OWN_TEST_SID) === 0) return false;
    const at = cellDate_(rec.created_at);
    // Older rows can't be "today" in any time zone: skip them before the costly formatDate (M1 review #8).
    if (!at || at.getTime() < recent) return false;
    return addressKey_(rec.requester_email) === address && Utilities.formatDate(at, tz, 'yyyy-MM-dd') === today;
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
  const now = cellTime_();
  const record = {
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
    sys_session_id: sid,
    sys_email_sig: sig_(emailSigParts_(n, email)),
  };
  const row = t.append(ideas ? Object.assign(record, proofStartCells_(r)) : record);
  bumpDayCounter_('tickets', 1);
  claimUploads_(uploadRows, n);
  const mailId = queueMail_('created', n, '');
  return { n: n, nonce: nonce, row: row, mailId: mailId };
}

/** After the lock: the ticket exists from here on, so problems are logged and retried by tick, never returned. True if the email went out. */
function finishTicket_(created, title, uploadRows) {
  logEvent_({ level: 'info', action: 'submit', ticket: created.n, code: 'TICKET_CREATED' });
  afterCreate_(created.n, created.row, title, uploadRows);
  return trySendOutboxRow_(created.mailId);
}

function submitReplay_(ticket) {
  const url = ticketLinkFor_(ticket);
  if (!url) throw deskError_('SESSION_INVALID');
  const out = { ticket: Number(ticket.ticket), url: url, emailed: createdMailSent_(Number(ticket.ticket)), replayed: true };
  if (String(ticket.proof_state || '')) out.ideas = true;
  return out;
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
    t.setByKey('ticket', n, row, { sys_folder_id: folder.id, folder_url: folder.webViewLink || '' });
    if (uploadRows.length) attachUploads_(n, folder.id);
  } catch (err) {
    logEvent_({
      level: 'error',
      action: 'submit',
      ticket: n,
      code: 'FOLDER_FAILED',
      detail: err && err.httpStatus ? 'HTTP ' + err.httpStatus : 'error',
    });
  }
  t.setByKey('ticket', n, row, { files: filesSummary_(uploadRows) });
}

/**
 * The address as the one-ticket-per-address-per-day cap sees it (§10 step 3, M1 security #3): lowercase, `+tag`
 * dropped, and for gmail.com / googlemail.com the dots too, since those all reach the same inbox. Used for this
 * check only; the ticket keeps and emails the address as typed.
 */
function addressKey_(email) {
  const s = String(email).trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 1) return s;
  let local = s.slice(0, at);
  let domain = s.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return local + '@' + domain;
}

/** `#1101 <title, first 40 chars, [\/:*?"<>|] removed>` (§5.4). */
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
    t.setByKey('upload_id', String(u.upload_id), u._row, { ticket: n });
  });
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
function validateRequest_(r, models, photos, ideas) {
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

  // With ideas on, the description takes the place of the model (§18.1).
  if (ideas && !r.notes) f.notes = 'required';
  if (r.kind === 'new print' && !r.modelLink && models < 1 && !f.modelLink && !ideas) f.modelLink = 'required';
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

// ---------------------------------------------------------------------------------------------- ticket.get

function actionTicketGet_(req) {
  const ticket = ticketFromLink_(req.ticket, req.key);
  return ticketView_(ticket);
}

/** The requester's view of a ticket (§6.1 ticket.get). */
function ticketView_(ticket) {
  const n = Number(ticket.ticket);
  const createdAt = cellDate_(ticket.created_at);
  const changedAt = cellDate_(ticket.sys_status_changed_at) || createdAt;
  const ownerOk = sigMatches_(ownerSigParts_(ticket), ticket.sys_owner_sig);
  const readyNote = String(ticket.ready_note);
  const cost = String(ticket.filament_cost);
  const purged = String(ticket.sys_files_purged_at).trim() !== '';
  const link = String(ticket.model_link);
  const view = {
    ticket: n,
    title: cleanText_(ticket.title),
    kind: KINDS.indexOf(String(ticket.kind)) >= 0 ? String(ticket.kind) : 'other',
    status: viewStatus_(ticket.status),
    statusChangedAt: changedAt ? isoUtc_(changedAt) : null,
    createdAt: createdAt ? isoUtc_(createdAt) : null,
    needBy: needByText_(ticket.need_by),
    quantity: Number(ticket.quantity) || 0,
    colors: colorList_(ticket.colors),
    colorNote: cleanText_(ticket.color_note),
    size: cleanText_(ticket.size),
    modelLink: link && URL_HTTPS_.test(link) ? link : null,
    notes: cleanText_(ticket.notes),
    name: cleanText_(ticket.requester_name),
    emailMasked: maskEmail_(ticket.requester_email),
    readyNote: ownerOk && readyNote && readyNote.length <= LIMITS.readyNoteMax ? cleanText_(readyNote) || null : null,
    filamentCost: ownerOk && cost && cost.length <= LIMITS.filamentCostMax ? cleanText_(cost) || null : null,
    files: purged ? [] : ticketFiles_(n),
    filesRemoved: purged,
    canReply: true,
    messages: visibleMessages_(n),
  };
  const proofs = proofsView_(ticket);
  if (proofs) view.proofs = proofs;
  return view;
}

/** sig parts of Brian's owner text (§5.2 sys_owner_sig, §11.2); onOwnerEdit (B7) signs with the same parts. */
function ownerSigParts_(ticket) {
  return ['owner', Number(ticket.ticket), String(ticket.ready_note), String(ticket.filament_cost)];
}

/** sig parts of a desk message (§5.2 sys_approved_sig, §11.2). */
function deskSigParts_(msg) {
  return ['desk', Number(msg.ticket), String(msg.body)];
}

/** Lowercased, trimmed status; unknown values read as "reviewing" (§6.1). */
function viewStatus_(value) {
  const s = normalizeStatus_(value);
  return STATUSES.indexOf(s) >= 0 ? s : 'reviewing';
}

function normalizeStatus_(value) {
  return String(value === undefined || value === null ? '' : value)
    .trim()
    .toLowerCase();
}

function needByText_(value) {
  if (isDate_(value)) return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const s = String(value).trim();
  return parseIsoDay_(s) === null ? null : s;
}

function colorList_(value) {
  return String(value)
    .split(',')
    .map(function (c) {
      return c.trim();
    })
    .filter(Boolean);
}

/** p***@example.com: first character of the local part, then *** (AC-17). */
function maskEmail_(value) {
  const s = String(value);
  const at = s.lastIndexOf('@');
  if (at < 1) return '***';
  return s.charAt(0) + '***' + s.slice(at);
}

/** The ticket's files as the page lists them: model by its sanitized name, photos as `photo k.jpg`. */
function ticketFiles_(n) {
  const t = openTable_('uploads');
  if (!t) return [];
  const out = [];
  let photo = 0;
  t.readRecords().forEach(function (u) {
    if (Number(u.ticket) !== n || String(u.ticket) === '') return;
    const status = String(u.status);
    if (status !== 'complete' && status !== 'attached') return;
    if (String(u.role) === 'model') out.push({ role: 'model', name: String(u.file_name) });
    else if (String(u.role) === 'photo') {
      photo += 1;
      out.push({ role: 'photo', name: 'photo ' + photo + '.jpg' });
    }
  });
  out.sort(function (a, b) {
    return a.role === b.role ? 0 : a.role === 'model' ? -1 : 1;
  });
  return out;
}

/**
 * The thread as the requester sees it (§6.1, §11.2), oldest first: requester rows, and desk rows that tick has picked up
 * (created_at set), that Brian signed in the Sheets UI, and that are ≤ 2,000 chars. Never draft or note rows.
 */
function visibleMessages_(n) {
  const t = openTable_('messages');
  if (!t) return [];
  const out = [];
  t.readRecords().forEach(function (m) {
    if (Number(m.ticket) !== n || String(m.ticket).trim() === '') return;
    const author = normalizeStatus_(m.author);
    const at = cellDate_(m.created_at);
    if (!at) return;
    const body = String(m.body);
    if (author === 'requester') {
      if (!String(m.sys_msg_id)) return;
    } else if (author === 'desk') {
      if (!body || body.length > LIMITS.deskBodyMax) return;
      if (!sigMatches_(deskSigParts_(m), m.sys_approved_sig)) return;
    } else {
      return;
    }
    out.push({ id: String(m.sys_msg_id), author: author, body: cleanText_(body), at: isoUtc_(at), t: at.getTime(), i: out.length });
  });
  // Oldest first (AC-10); rows with the same time keep their Sheet order.
  out.sort(function (a, b) {
    return a.t - b.t || a.i - b.i;
  });
  return out.map(function (m) {
    return { id: m.id, author: m.author, body: m.body, at: m.at };
  });
}

// ---------------------------------------------------------------------------------------------- ticket.reply

function actionTicketReply_(req) {
  // Key first (S1 finding 13): every other error below implies a valid link.
  const ticket = ticketFromLink_(req.ticket, req.key);
  if (req.hp !== undefined && req.hp !== null && typeof req.hp !== 'string') throw deskError_('BAD_REQUEST');
  if (req.hp) throw deskError_('BOT_CHECK');
  const n = Number(ticket.ticket);
  const fields = {};
  const body = typeof req.body === 'string' ? cleanText_(req.body) : null;
  if (body === null) fields.body = req.body === undefined || req.body === null ? 'required' : 'invalid';
  else if (!body) fields.body = 'required';
  else if (body.length > LIMITS.noteMax) fields.body = 'too_long';
  if (typeof req.clientMsgId !== 'string' || !UUID_.test(req.clientMsgId)) fields.clientMsgId = 'invalid';
  if (Object.keys(fields).length) throw deskError_('VALIDATION', { fields: fields });
  const id = req.clientMsgId.toLowerCase();

  const result = withScriptLock_(function () {
    const t = requireTable_('messages');
    const records = t.readRecords();
    const mine = records.filter(function (m) {
      return Number(m.ticket) === n && normalizeStatus_(m.author) === 'requester';
    });
    const existing = mine.filter(function (m) {
      return String(m.sys_msg_id).toLowerCase() === id;
    })[0];
    if (existing) return { message: existing };

    const today = todayLocal_();
    const tz = Session.getScriptTimeZone();
    const todayCount = mine.filter(function (m) {
      const at = cellDate_(m.created_at);
      return at && Utilities.formatDate(at, tz, 'yyyy-MM-dd') === today;
    }).length;
    if (todayCount >= limit_('LIMIT_REPLIES_PER_TICKET_PER_DAY')) throw deskError_('RATE_LIMITED', { scope: 'ticket' });
    if (dayCounters_().replies >= limit_('LIMIT_REPLIES_PER_DAY')) throw deskError_('RATE_LIMITED', { scope: 'day' });

    const now = cellTime_();
    t.append({ ticket: n, author: 'requester', body: body, created_at: now, sys_msg_id: id });
    bumpDayCounter_('replies', 1);
    requireTable_('tickets').setByKey('ticket', n, ticket._row, { last_activity_at: now });
    return { message: { ticket: n, author: 'requester', body: body, created_at: now, sys_msg_id: id } };
  });
  const m = result.message;
  return {
    message: { id: String(m.sys_msg_id), author: 'requester', body: cleanText_(m.body), at: isoUtc_(cellDate_(m.created_at) || new Date()) },
  };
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
