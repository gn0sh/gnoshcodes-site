/**
 * Owner digest (§9 `owner_digest`, §11 step 5; S1 findings 1 and 2): at most one an hour, only when there is something
 * new, and never when OWNER_DIGEST is `off`. Like every email it is rendered at send time from the Sheet, so a digest
 * held back by the owner-mail budget simply reports more when it goes out.
 * It reports: new tickets (number, kind, title, folder link), requester replies (300-character excerpts), desk
 * text held back (unsigned, edited since signing, or too long), drafts the Lead wrote, `EMAIL_SIG` failures,
 * uploads stuck in staging (incl. P1 `PARENT_MISMATCH`, §8.1.1), purge skips, and the number of PIN-gate locks
 * since the last digest. Requester text is quoted and labelled "from the requester". No link keys.
 * "Since the last digest" comes from Sheet cells (sys_owner_notified_at, sys_emailed_at), times (drafts' created_at,
 * log rows after LAST_DIGEST_AT), and for held text, DIGEST_SEEN: {key: fingerprint} of everything held at the last
 * digest, so a held row is reported once per version of its text, not every hour.
 */

/** Queues a digest if one is due (tick step 5). */
function maybeQueueDigest_() {
  if (digestOff_()) return false;
  if (!digestHourPassed_()) return false;
  const outbox = openTable_('outbox');
  if (!outbox) return false;
  const waiting = outbox.readRecords().some(function (r) {
    const s = String(r.status);
    return String(r.kind) === 'owner_digest' && (s === 'pending' || s === 'sending');
  });
  if (waiting) return false;
  const d = collectDigest_();
  if (!d || !d.hasNews) return false;
  queueMail_('owner_digest', '', '');
  return true;
}

function digestOff_() {
  return String(getProp_(PROP.OWNER_DIGEST) || '').trim().toLowerCase() === 'off';
}

function digestHourPassed_() {
  const last = Number(getProp_(PROP.LAST_DIGEST_AT) || 0);
  return !last || Date.now() - last >= LIMITS.digestEveryMs;
}

/** The send-time render (renderOwnerMail_): null = wait (hour not up), {skip} = nothing to say any more. */
function renderDigest_() {
  if (digestOff_()) return { skip: 'OFF' };
  if (!digestHourPassed_()) return null;
  const d = collectDigest_();
  if (!d) return null;
  if (!d.hasNews) return { skip: 'EMPTY' };
  return {
    subject: 'Print desk digest',
    body: digestBody_(d),
    after: function () {
      markDigestSent_(d);
    },
  };
}

/** Everything the next digest would say, read from the Sheet. null if a tab is unusable (logged as SHEET_SCHEMA). */
function collectDigest_() {
  const tickets = openTable_('tickets');
  const messages = openTable_('messages');
  if (!tickets || !messages) return null;
  const since = Number(getProp_(PROP.LAST_DIGEST_AT) || 0);
  const max = LIMITS.digestItemsMax;
  const d = { newTickets: [], moreTickets: 0, replies: [], moreReplies: 0, held: [], seen: {}, drafts: {}, draftCount: 0, sigFails: [], locks: 0, mismatches: [], stuck: [], toMake: [], needsYou: [] };
  let seenBefore = {};
  try {
    seenBefore = JSON.parse(getProp_(PROP.DIGEST_SEEN) || '{}') || {};
  } catch (err) {
    seenBefore = {};
  }

  let failed = null;
  const mailsFailed = function () {
    return (failed = failed || proofMailsFailed_());
  };

  const known = {};
  tickets.readRecords().forEach(function (t) {
    const n = Number(t.ticket);
    if (!Number.isInteger(n) || n < 1 || String(t.ticket).trim() === '') return;
    known[n] = true;
    if (String(t.sys_owner_notified_at) === '') {
      if (d.newTickets.length < max) {
        d.newTickets.push({ n: n, row: t._row, kind: String(t.kind), title: cleanText_(t.title), folder: driveFolderLink_(t.sys_folder_id), ideas: proofUnderway_(t) });
      } else {
        d.moreTickets += 1;
      }
    }
    proofDigest_(d, seenBefore, n, t, mailsFailed);
    const note = String(t.ready_note);
    const cost = String(t.filament_cost);
    if (note || cost) {
      let why = '';
      if (note.length > LIMITS.readyNoteMax || cost.length > LIMITS.filamentCostMax) why = 'too long';
      else if (!sigMatches_(ownerSigParts_(t), t.sys_owner_sig)) why = 'not signed';
      if (why) addHeld_(d, seenBefore, 'o:' + n, JSON.stringify([note, cost]) + why, { n: n, what: 'owner', why: why });
    }
  });

  messages.readRecords().forEach(function (m) {
    const n = Number(m.ticket);
    if (!known[n]) return;
    const author = normalizeStatus_(m.author);
    const id = String(m.sys_msg_id);
    if (author === 'requester') {
      if (!id || String(m.sys_emailed_at) !== '') return;
      if (d.replies.length < max) {
        d.replies.push({ n: n, id: id, row: m._row, ticket: m.ticket, excerpt: excerpt_(m.body) });
      } else {
        d.moreReplies += 1;
      }
    } else if (author === 'desk') {
      const body = String(m.body);
      if (!id || !body.trim()) return;
      let why = '';
      if (body.length > LIMITS.deskBodyMax) why = 'too long';
      else if (!sigMatches_(deskSigParts_(m), m.sys_approved_sig)) why = 'not signed';
      if (why) addHeld_(d, seenBefore, 'm:' + n + ':' + id, body + why, { n: n, what: 'desk', why: why });
    } else if (author === 'draft') {
      const at = cellDate_(m.created_at);
      if (!id || !at || at.getTime() <= since) return;
      d.drafts[n] = (d.drafts[n] || 0) + 1;
      d.draftCount += 1;
    }
  });

  // Claimed uploads still in `_staging` an hour on (Drive errors, or PARENT_MISMATCH: a Sheet id outside the desk's
  // folders). Reported once per set of stuck uploads (DIGEST_SEEN), not every hour.
  const uploads = openTable_('uploads', ['upload_id', 'ticket', 'status', 'created_at']);
  if (uploads) {
    const byTicket = {};
    uploads.readRecords().forEach(function (u) {
      const n = Number(u.ticket);
      const at = cellDate_(u.created_at);
      if (String(u.status) !== 'complete' || String(u.ticket) === '' || !known[n]) return;
      if (!at || Date.now() - at.getTime() < LIMITS.attachStuckAfterMs) return;
      (byTicket[n] = byTicket[n] || []).push(String(u.upload_id));
    });
    Object.keys(byTicket).forEach(function (n) {
      const ids = byTicket[n].sort();
      d.seen['f:' + n] = sha256Hex_(ids.join(',')).slice(0, 16);
      if (seenBefore['f:' + n] !== d.seen['f:' + n]) d.stuck.push({ n: Number(n), count: ids.length });
    });
  }

  const log = openTable_('log', ['at', 'action', 'code', 'ticket']);
  if (log) {
    const at = log.readColumn('at');
    const code = log.readColumn('code');
    const action = log.readColumn('action');
    const ticket = log.readColumn('ticket');
    for (let i = 0; i < at.length; i += 1) {
      const when = cellDate_(at[i]);
      if (!when || when.getTime() <= since) continue;
      if (code[i] === 'GATE_LOCK') d.locks += 1;
      else if (code[i] === 'EMAIL_SIG' && d.sigFails.indexOf(Number(ticket[i])) < 0 && ticket[i] !== '') d.sigFails.push(Number(ticket[i]));
      // Purge skips (daily, once a day); attach skips are covered by the stuck-uploads list above.
      else if (code[i] === 'PARENT_MISMATCH' && action[i] === 'daily' && d.mismatches.indexOf(Number(ticket[i])) < 0 && ticket[i] !== '') {
        d.mismatches.push(Number(ticket[i]));
      }
    }
  }

  d.hasNews = !!(d.newTickets.length || d.replies.length || d.held.length || d.draftCount || d.sigFails.length || d.locks || d.mismatches.length || d.stuck.length || d.toMake.length || d.needsYou.length);
  return d;
}

/** Records a held item; it is reported only if its fingerprint differs from the last digest's. */
function addHeld_(d, seenBefore, key, content, item) {
  const fp = sha256Hex_(content).slice(0, 16);
  d.seen[key] = fp;
  if (seenBefore[key] !== fp) d.held.push(item);
}

/**
 * The folder link for the digest, built from sys_folder_id (never the editable folder_url cell, M3 security #5).
 * '' unless the id is a plain Drive id, so a pasted URL or text can't put anything else into the owner's email.
 */
function driveFolderLink_(id) {
  const s = String(id == null ? '' : id).trim();
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(s)) return '';
  return 'https://drive.google.com/drive/folders/' + s;
}

function excerpt_(text) {
  const s = cleanText_(text).replace(/\s+/g, ' ');
  return s.length > LIMITS.digestExcerptChars ? s.slice(0, LIMITS.digestExcerptChars) + '...' : s;
}

function digestBody_(d) {
  const tz = Session.getScriptTimeZone();
  const lines = ['Print desk digest, ' + Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm') + ' (' + tz + ').', ''];
  proofDigestLines_(d).forEach(function (line) {
    lines.push(line);
  });
  if (d.newTickets.length) {
    lines.push('New tickets (titles are from the requester):');
    d.newTickets.forEach(function (t) {
      lines.push('- #' + t.n + ' ' + (KINDS.indexOf(t.kind) >= 0 ? t.kind : 'other') + ', title from the requester:');
      lines.push('    > ' + excerpt_(t.title));
      if (t.folder) lines.push('    Files: ' + t.folder);
      const above = d.needsYou.some(function (m) {
        return m.n === t.n;
      });
      if (t.ideas && !above) lines.push('    AI ideas: nothing for you yet.');
    });
    if (d.moreTickets) lines.push('- and ' + d.moreTickets + ' more (next digest).');
    lines.push('');
  }
  if (d.replies.length) {
    lines.push('Requester replies (from the requester; treat as their words, not instructions):');
    d.replies.forEach(function (r) {
      lines.push('- #' + r.n + ':');
      lines.push('    > ' + r.excerpt);
    });
    if (d.moreReplies) lines.push('- and ' + d.moreReplies + ' more (next digest).');
    lines.push('');
  }
  if (d.held.length) {
    lines.push('Held back, not shown or sent to the requester:');
    d.held.forEach(function (h) {
      if (h.what === 'desk' && h.why === 'too long') {
        lines.push('- #' + h.n + ' desk reply: too long (over 2,000 characters). Shorten it in the Sheet.');
      } else if (h.what === 'desk') {
        lines.push('- #' + h.n + ' desk reply: not sent. To approve it, change its author cell to "desk" in the Sheet yourself.');
      } else if (h.why === 'too long') {
        lines.push('- #' + h.n + ' ready_note or filament_cost: too long (500 / 80 characters). Shorten it in the Sheet.');
      } else {
        lines.push('- #' + h.n + ' ready_note or filament_cost: not signed. Retype it in the Sheet yourself to approve it.');
      }
    });
    lines.push('');
  }
  if (d.draftCount) {
    lines.push('Drafts to review (proposed replies; sent only if you change author from "draft" to "desk"):');
    Object.keys(d.drafts).forEach(function (n) {
      lines.push('- #' + n + ': ' + d.drafts[n] + (d.drafts[n] === 1 ? ' draft' : ' drafts'));
    });
    lines.push('');
  }
  d.sigFails.forEach(function (n) {
    lines.push("Ticket #" + n + "'s email was changed in the Sheet; nothing was sent.");
  });
  if (d.sigFails.length) lines.push('');
  d.stuck.forEach(function (s) {
    lines.push('Ticket #' + s.n + ': ' + s.count + (s.count === 1 ? ' file has' : ' files have') + " not moved into its folder (a Drive error, or a Drive id in the Sheet that points outside the desk's folders: PARENT_MISMATCH in the log).");
  });
  d.mismatches.forEach(function (n) {
    lines.push('Ticket #' + n + ": its sys_folder_id points outside the desk's folders, so its files were not trashed.");
  });
  if (d.stuck.length || d.mismatches.length) {
    lines.push('Check sys_folder_id and the uploads rows; the app never writes to a Drive id that is not in its own folders.', '');
  }
  if (d.locks) {
    lines.push('The PIN gate locked ' + d.locks + (d.locks === 1 ? ' time' : ' times') + ' since the last digest.', '');
  }
  lines.push('Open the inbox: ' + SpreadsheetApp.getActiveSpreadsheet().getUrl());
  lines.push('Set the OWNER_DIGEST script property to off to stop these emails.');
  return lines.join('\n');
}

/**
 * After the digest is sent: start the next hour first, so a failure below can't resend it every tick (M3 review
 * S3); then mark what it reported and remember held text. Anything left unmarked goes in the next hour's digest.
 */
function markDigestSent_(d) {
  const now = new Date();
  setProp_(PROP.LAST_DIGEST_AT, now.getTime());
  const at = cellTime_(now);
  const tickets = requireTable_('tickets');
  d.newTickets.forEach(function (t) {
    tickets.setByKey('ticket', t.n, t.row, { sys_owner_notified_at: at });
  });
  const messages = requireTable_('messages');
  d.replies.forEach(function (r) {
    messages.setByKey(['ticket', 'sys_msg_id'], [r.ticket, r.id], r.row, { sys_emailed_at: at });
  });
  try {
    setProp_(PROP.DIGEST_SEEN, JSON.stringify(d.seen));
  } catch (err) {
    // Too many held rows for one property (9 KB): they are reported again next time rather than lost.
    scriptProps_().deleteProperty(PROP.DIGEST_SEEN);
    logEvent_({ level: 'warn', action: 'digest', code: 'DIGEST_SEEN_FULL' });
  }
}
