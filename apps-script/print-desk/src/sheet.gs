/**
 * Sheet layer (§5.2, §13, §14): header-name column maps, fail-safe schema checks, batch reads, cell-level
 * writes, formula-injection escaping, and the log writer.
 */

/** Strings starting with = + - @ TAB or CR could run as formulas (in Sheets or after a CSV export). */
const FORMULA_START_ = /^[=+\-@\t\r']/;

/**
 * Prefixes a ' to any string starting with = + - @ TAB, CR, or ' itself (§13). A leading ' is escaped too
 * so a requester's own leading apostrophe survives Sheets swallowing the first one.
 */
function escapeCell_(value) {
  if (typeof value !== 'string') return value;
  return FORMULA_START_.test(value) ? "'" + value : value;
}

/**
 * Undoes escapeCell_ on read. General-format cells already hide the ' (Sheets treats it as "text" marker);
 * plain-text ('@') cells keep it literally, so strip one ' when it guards an escaped character.
 */
function unescapeCell_(value) {
  if (typeof value !== 'string' || value.length < 2 || value.charAt(0) !== "'") return value;
  return FORMULA_START_.test(value.slice(1)) ? value.slice(1) : value;
}

/** A value on its way into tab `name`, column `header`: a Date bound for a time column becomes text, strings are escaped. */
function cellValue_(name, header, value) {
  if (isDate_(value) && isTimeColumn_(name, header)) return cellTime_(value);
  return escapeCell_(value);
}

function isTimeColumn_(name, header) {
  return (TIME_COLUMNS[name] || []).indexOf(header) >= 0;
}

/** Before a time is written to a cell: make it plain text so Sheets keeps the ISO string as typed (§5.2). */
function ensureTextCell_(range) {
  if (range.getNumberFormat() !== '@') range.setNumberFormat('@');
}

/**
 * Before appendRow: the row it will land on gets its time cells formatted as text. On or past the last row, the tab
 * first grows by 500 formatted rows (formatTab_), so a concurrent append still lands on a formatted row. One read of
 * the row's formats per append; every time cell that isn't '@' is set.
 */
function prepareAppend_(sheet, name, cols) {
  const times = (TIME_COLUMNS[name] || []).filter(function (h) {
    return cols[h];
  });
  if (!times.length) return;
  const r = sheet.getLastRow() + 1;
  if (r >= sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), 500);
    formatTab_(sheet, name);
  }
  let width = 0;
  times.forEach(function (h) {
    if (cols[h] > width) width = cols[h];
  });
  const formats = sheet.getRange(r, 1, 1, width).getNumberFormats()[0];
  times.forEach(function (h) {
    if (formats[cols[h] - 1] !== '@') sheet.getRange(r, cols[h]).setNumberFormat('@');
  });
}

/** {header: 1-based column} from row 1. First occurrence wins; blank headers are ignored. */
function headerMap_(sheet) {
  const lastCol = sheet.getLastColumn();
  const map = {};
  if (lastCol < 1) return map;
  const row = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  for (let i = 0; i < row.length; i += 1) {
    const h = String(row[i]).trim();
    if (h && !map[h]) map[h] = i + 1;
  }
  return map;
}

/**
 * Opens a tab and checks the headers this step needs (default: all of SHEET_SCHEMA[name]). A missing tab
 * or header logs SHEET_SCHEMA and returns null, so the caller does nothing (fail safe, §5.2).
 */
function openTable_(name, required) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) {
    reportSchema_(name, 'tab missing');
    return null;
  }
  const cols = headerMap_(sheet);
  const need = required || SHEET_SCHEMA[name] || [];
  const missing = need.filter(function (h) {
    return !cols[h];
  });
  if (missing.length) {
    reportSchema_(name, 'missing headers: ' + missing.join(', '));
    return null;
  }
  return makeTable_(name, sheet, cols);
}

/** openTable_ for request paths: a missing tab or header (already logged as SHEET_SCHEMA) becomes INTERNAL. */
function requireTable_(name, required) {
  const t = openTable_(name, required);
  if (!t) throw new Error('SHEET_SCHEMA ' + name);
  return t;
}

function reportSchema_(name, problem) {
  if (name === 'log') {
    console.error('SHEET_SCHEMA log: ' + problem);
    return;
  }
  logEvent_({ level: 'error', action: 'sheet', code: 'SHEET_SCHEMA', detail: name + ': ' + problem });
}

function makeTable_(name, sheet, cols) {
  let width = 0;
  Object.keys(cols).forEach(function (h) {
    if (cols[h] > width) width = cols[h];
  });

  function colOf(header) {
    const c = cols[header];
    if (!c) throw new Error('No column "' + header + '" in tab ' + name);
    return c;
  }

  function toRecord(values, rowNumber) {
    const rec = { _row: rowNumber };
    Object.keys(cols).forEach(function (h) {
      rec[h] = unescapeCell_(values[cols[h] - 1]);
    });
    return rec;
  }

  function sameKey(cell, key) {
    if (typeof key === 'number') return cell !== '' && cell !== null && Number(cell) === key;
    if (isDate_(key)) return isDate_(cell) && cell.getTime() === key.getTime();
    return String(cell) === String(key);
  }

  /**
   * Row identity (M1 review CR#1 / SEC#1): the current row of the record whose `keyHeader` cell is `keyValue`.
   * Row numbers go stale whenever someone sorts, inserts or deletes rows in the Sheet (the owner, the Lead) while
   * an execution is between its read and its write, so a row number is only a hint: it is used if its key still
   * matches, else the column is searched again. 0 if the record is gone.
   * Composite keys (rows without an id of their own, e.g. a `messages` row before tick gives it a sys_msg_id):
   * `keyHeader` and `keyValue` are equal-length arrays and every cell must match; '' then matches a blank cell.
   */
  function locate(keyHeader, keyValue, rowHint) {
    const composite = Array.isArray(keyHeader);
    const headers = composite ? keyHeader : [keyHeader];
    const keys = composite ? keyValue : [keyValue];
    if (!Array.isArray(keys) || keys.length !== headers.length || !headers.length) return 0;
    const blank = function (v) {
      return v === '' || v === null || v === undefined;
    };
    if (!composite && blank(keyValue)) return 0;
    if (keys.some(function (v) {
      return v === null || v === undefined;
    }) || keys.every(blank)) return 0;
    const last = sheet.getLastRow();
    const keyCols = headers.map(colOf);
    const matches = function (cells) {
      for (let k = 0; k < keys.length; k += 1) {
        if (!sameKey(unescapeCell_(cells[k]), keys[k])) return false;
      }
      return true;
    };
    if (rowHint >= 2 && rowHint <= last) {
      const cells = keyCols.map(function (c) {
        return sheet.getRange(rowHint, c).getValue();
      });
      if (matches(cells)) return rowHint;
    }
    if (last < 2) return 0;
    const columns = keyCols.map(function (c) {
      return sheet.getRange(2, c, last - 1, 1).getValues();
    });
    for (let i = 0; i < last - 1; i += 1) {
      const cells = columns.map(function (col) {
        return col[i][0];
      });
      if (matches(cells)) return i + 2;
    }
    return 0;
  }

  return {
    name: name,
    sheet: sheet,
    cols: cols,
    locate: locate,
    /** The record keyed `keyValue` as it is now (re-found if it moved), or null if it's gone. */
    readByKey: function (keyHeader, keyValue, rowHint) {
      const row = locate(keyHeader, keyValue, rowHint);
      return row ? toRecord(sheet.getRange(row, 1, 1, width).getValues()[0], row) : null;
    },
    /**
     * The write to use after any read (M1 review CR#1): writes `values` ({header: value}) as single cells into the
     * row whose `keyHeader` is `keyValue`, re-finding it if it moved. If it's gone, writes nothing and logs
     * ROW_MOVED. Returns the row written, or 0.
     */
    setByKey: function (keyHeader, keyValue, rowHint, values) {
      const row = locate(keyHeader, keyValue, rowHint);
      if (!row) {
        logEvent_({
          level: 'warn',
          action: 'sheet',
          ticket: name === 'tickets' && !Array.isArray(keyHeader) ? keyValue : '',
          code: 'ROW_MOVED',
          detail: name + ': record gone, not written: ' + Object.keys(values).join(','),
        });
        return 0;
      }
      Object.keys(values).forEach(function (h) {
        const cell = sheet.getRange(row, colOf(h));
        const v = cellValue_(name, h, values[h]);
        if (isTimeColumn_(name, h) && v !== '') ensureTextCell_(cell);
        cell.setValue(v);
      });
      return row;
    },
    lastRow: function () {
      return sheet.getLastRow();
    },
    /** Every data row (2..last) as {_row, header: value}, in one batch read. */
    readRecords: function () {
      const last = sheet.getLastRow();
      if (last < 2) return [];
      const values = sheet.getRange(2, 1, last - 1, width).getValues();
      return values.map(function (row, i) {
        return toRecord(row, i + 2);
      });
    },
    /** One column for rows 2..last, in one batch read. */
    readColumn: function (header) {
      const last = sheet.getLastRow();
      if (last < 2) return [];
      return sheet
        .getRange(2, colOf(header), last - 1, 1)
        .getValues()
        .map(function (r) {
          return unescapeCell_(r[0]);
        });
    },
    readRow: function (rowNumber) {
      return toRecord(sheet.getRange(rowNumber, 1, 1, width).getValues()[0], rowNumber);
    },
    /** Appends one whole row (only used on create); strings are escaped. Returns the row number. */
    append: function (record) {
      const row = [];
      for (let i = 0; i < width; i += 1) row.push('');
      Object.keys(record).forEach(function (h) {
        row[colOf(h) - 1] = cellValue_(name, h, record[h]);
      });
      prepareAppend_(sheet, name, cols);
      sheet.appendRow(row);
      return sheet.getLastRow();
    },
    /**
     * Writes one cell by row number. Row numbers go stale (sorts, deletes): app code writes through setByKey;
     * this stays for tests and setup only.
     */
    setCell: function (rowNumber, header, value) {
      const cell = sheet.getRange(rowNumber, colOf(header));
      const v = cellValue_(name, header, value);
      if (isTimeColumn_(name, header) && v !== '') ensureTextCell_(cell);
      cell.setValue(v);
    },
    getCell: function (rowNumber, header) {
      return unescapeCell_(sheet.getRange(rowNumber, colOf(header)).getValue());
    },
    /** Row numbers whose cell in `header` equals `value` exactly (TextFinder, case-sensitive). */
    findRows: function (header, value) {
      const last = sheet.getLastRow();
      if (last < 2) return [];
      return sheet
        .getRange(2, colOf(header), last - 1, 1)
        .createTextFinder(String(value))
        .matchEntireCell(true)
        .matchCase(true)
        .findAll()
        .map(function (r) {
          return r.getRow();
        });
    },
  };
}

/**
 * Writes one row to the `log` tab (§5.2). Only the five LOG_FIELDS are accepted: any other field (pin,
 * session, key, data, uri, email, body, ...) is dropped unread. `detail` is meant for codes, HTTP statuses
 * and INTERNAL refs only; it is scrubbed of anything secret-looking anyway and capped. Errors are mirrored to
 * the execution log (console) with the same sanitized line. Never throws.
 * Returns {written, refused} (refused = names of dropped fields, for tests).
 */
function logEvent_(entry) {
  const row = sanitizeLogEntry_(entry);
  const result = { written: false, refused: row.refused };
  const line = row.level + ' ' + row.action + (row.ticket === '' ? '' : ' #' + row.ticket) + ' ' + row.code + ' ' + row.detail;
  if (row.level === 'error') console.error(line);
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('log');
    const cols = sheet ? headerMap_(sheet) : {};
    const missing = SHEET_SCHEMA.log.filter(function (h) {
      return !cols[h];
    });
    if (missing.length) {
      console.error('log tab unusable (missing ' + missing.join(', ') + '): ' + line);
      return result;
    }
    let width = 0;
    SHEET_SCHEMA.log.forEach(function (h) {
      if (cols[h] > width) width = cols[h];
    });
    const out = [];
    for (let i = 0; i < width; i += 1) out.push('');
    SHEET_SCHEMA.log.forEach(function (h) {
      out[cols[h] - 1] = cellValue_('log', h, row[h]);
    });
    prepareAppend_(sheet, 'log', cols);
    sheet.appendRow(out);
    result.written = true;
    return result;
  } catch (err) {
    console.error('log write failed: ' + line);
    return result;
  }
}

function sanitizeLogEntry_(entry) {
  const e = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : { code: 'LOG_MISUSE' };
  const refused = Object.keys(e).filter(function (k) {
    return LOG_FIELDS.indexOf(k) < 0;
  });
  const level = LOG_LEVELS.indexOf(e.level) >= 0 ? e.level : 'info';
  const action = /^[A-Za-z][A-Za-z0-9._:-]{0,39}$/.test(String(e.action || '')) ? String(e.action) : 'other';
  const code = /^[A-Z][A-Z0-9_]{0,39}$/.test(String(e.code || '')) ? String(e.code) : '';
  const ticketText = String(e.ticket === undefined || e.ticket === null ? '' : e.ticket).trim();
  const ticket = /^\d{1,7}$/.test(ticketText) ? Number(ticketText) : '';
  let detail = e.detail === undefined || e.detail === null ? '' : redactSecrets_(String(e.detail));
  detail = detail.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  if (detail.length > LOG_DETAIL_MAX) detail = detail.slice(0, LOG_DETAIL_MAX - 3) + '...';
  return {
    at: cellTime_(),
    level: level,
    action: action,
    ticket: ticket,
    code: code,
    detail: detail,
    refused: refused.map(function (k) {
      return /^[A-Za-z0-9_]{1,30}$/.test(k) ? k : '?';
    }),
  };
}

/**
 * Removes secret-looking text (§5.2 log rules): the PIN and script secrets by value, session tokens,
 * bearer tokens, URLs (keeps the host only, so upload URIs and ticket links are gone), email addresses,
 * ticket-link fragments, and any 20+ character token mixing letters and digits (keys, nonces, ids).
 */
function redactSecrets_(text) {
  let s = String(text);
  let secrets = [];
  try {
    const p = scriptProps_();
    secrets = [p.getProperty(PROP.PIN), p.getProperty(PROP.HMAC_SECRET), p.getProperty(PROP.LINK_SECRET), p.getProperty(PROP.AI_KEY)];
  } catch (err) {
    secrets = [];
  }
  secrets.forEach(function (v) {
    if (v && String(v).length >= 4) s = s.split(String(v)).join('[redacted]');
  });
  s = s.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  s = s.replace(/\bv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[session]');
  s = s.replace(/https?:\/\/[^\s"'<>]+/gi, function (url) {
    const m = /^(https?:\/\/[^\/?#\s"'<>]+)/i.exec(url);
    return (m ? m[1] : 'url') + '/[redacted]';
  });
  s = s.replace(/[^\s@<>"'(),;:\[\]]+@[^\s@<>"'(),;:\[\]]+\.[A-Za-z]{2,}/g, '[email]');
  s = s.replace(/#\d{4,7}\.[A-Za-z0-9_-]{22}/g, '#[link]');
  s = s.replace(/[A-Za-z0-9_-]{20,}/g, function (t) {
    return /[0-9]/.test(t) && /[A-Za-z]/.test(t) ? '[redacted]' : t;
  });
  return s;
}
