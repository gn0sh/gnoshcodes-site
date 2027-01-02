/**
 * Owner entry points: setup() (idempotent), unlockGate(), rotateLinkSecret(), sendNow(), onOpen() menu.
 * Brian runs setup from the Sheet (Print desk > Set up the desk, which is setupDesk in pin.gs) once after the code
 * is pushed, and again after any update; a second run changes nothing. setup() never reads or writes
 * PRINT_DESK_PIN: the only code that writes it is saveDeskPin (pin.gs), for the owner only.
 */

function setup() {
  // Granular consent lets the owner untick scopes; stop here, before any change, unless all seven were granted.
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Run setup from the Apps Script project of the "Print Desk inbox" Sheet (Extensions > Apps Script).');
  }
  const changes = [];
  // Evidence, before and after the zone change. The tabs (and their one-time move of Date cells to text) go first,
  // so legacy cells are read under the zone the "before" check just measured, and corrected by that skew.
  const skewMs = checkTimeZoneRoundTrip_(ss, 'before');
  Object.keys(SHEET_SCHEMA).forEach(function (name) {
    ensureTab_(ss, name, changes, skewMs);
  });
  if (getProp_(PROP.AI_KEY)) ensureProofs_(ss, changes); // §18: only a desk with an AI key has the proof columns
  try {
    ensureTimeZone_(ss, changes);
  } catch (err) {
    logEvent_({ level: 'warn', action: 'setup', code: 'TZ_SET_FAIL', detail: String((err && err.message) || err).slice(0, 200) });
  }
  checkTimeZoneRoundTrip_(ss, 'after');
  ensureSecrets_(changes);
  ensureFolders_(changes);
  ensureTriggers_(ss, changes);
  if (changes.length) logEvent_({ level: 'info', action: 'setup', code: 'SETUP', detail: changes.join('; ') });
  console.log(changes.length ? 'Setup changed: ' + changes.join('; ') : 'Setup: everything was already in place.');
  return changes.length;
}

/**
 * The Sheet's own time zone should be the script's (America/Chicago): a new Sheet gets its creator's default
 * (America/Los_Angeles for the setup script's Sheet). The mismatch is the suspected cause of the 8-hour skew seen live
 * on 2026-12-04; times no longer depend on it (they are text, §5.2), but the Sheet's display and NOW() still do.
 */
function ensureTimeZone_(ss, changes) {
  const tz = Session.getScriptTimeZone();
  const was = ss.getSpreadsheetTimeZone();
  if (was === tz) return;
  ss.setSpreadsheetTimeZone(tz);
  changes.push('Sheet time zone ' + was + ' -> ' + tz);
}

/**
 * Evidence on how Sheets converts Dates (2026-12-04): writes the time as a Date to the spare cell right of the log
 * headers, reads it back, clears the cell and logs TZ_CHECK "<phase> sheet <tz> script <tz> skew_min <n>" (n = read -
 * written, in minutes; 0 when a Date survives the Sheet). Not a change, so setup still counts 0 on a re-run.
 * Returns the skew in ms (whole minutes), or null when it couldn't be measured. Never throws: a problem is TZ_CHECK_FAIL.
 */
function checkTimeZoneRoundTrip_(ss, phase) {
  const fail = function (detail) {
    logEvent_({ level: 'warn', action: 'setup', code: 'TZ_CHECK_FAIL', detail: phase + ': ' + detail });
    return null;
  };
  try {
    const sheet = ss.getSheetByName('log');
    if (!sheet) return fail('no log tab yet');
    const col = sheet.getLastColumn() + 1;
    if (col > sheet.getMaxColumns()) return fail('no spare cell on the log tab');
    const cell = sheet.getRange(1, col);
    const written = new Date();
    let read;
    try {
      cell.setValue(written);
      SpreadsheetApp.flush();
      read = cell.getValues()[0][0];
    } finally {
      cell.clear();
    }
    if (!isDate_(read)) return fail('read back ' + (read === '' ? 'a blank' : 'a ' + typeof read) + ', not a date');
    const skew = Math.round((read.getTime() - written.getTime()) / 60000);
    logEvent_({
      level: skew === 0 ? 'info' : 'warn',
      action: 'setup',
      code: 'TZ_CHECK',
      detail: phase + ' sheet ' + ss.getSpreadsheetTimeZone() + ' script ' + Session.getScriptTimeZone() + ' skew_min ' + skew,
    });
    return skew * 60000;
  } catch (err) {
    return fail(String((err && err.message) || err).slice(0, 160) + '; cell may remain');
  }
}

/** Creates the tab if missing, writes or completes its headers, and (re)applies formats and validation. */
function ensureTab_(ss, name, changes, skewMs) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    changes.push('created tab ' + name);
  }
  const headers = SHEET_SCHEMA[name];
  if (sheet.getLastColumn() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers.map(escapeCell_)]);
    changes.push(name + ' headers');
  } else {
    const cols = headerMap_(sheet);
    const missing = headers.filter(function (h) {
      return !cols[h];
    });
    if (missing.length) {
      // Never reorder or rename what is there (columns may have been moved); append what is missing.
      sheet.getRange(1, sheet.getLastColumn() + 1, 1, missing.length).setValues([missing.map(escapeCell_)]);
      changes.push(name + ' added headers ' + missing.join(', '));
    }
  }
  migrateTimeCells_(sheet, name, changes, skewMs === undefined ? null : skewMs);
  formatTab_(sheet, name);
}

/**
 * One-time move to text times (§5.2): Date cells in a time column (written before 2026-12-04) become ISO text in '@'
 * cells, corrected by the "before" TZ_CHECK skew (true instant = read - skew; null = not measured, kept as read).
 * A tab with no Dates costs one read per time column. Otherwise it takes the tick claim (TICK_RUNNING_AT, so no tick
 * runs meanwhile) and, per column, the script lock; either busy: MIGRATE_SKIPPED, and the next setup run finishes it
 * (cellDate_ reads the Date cells meanwhile). Only cells that were Dates are written, and only while they still hold
 * the same Date, so an edit or a row move between the read and the write is never undone.
 */
function migrateTimeCells_(sheet, name, changes, skewMs) {
  const cols = headerMap_(sheet);
  const pending = (TIME_COLUMNS[name] || []).filter(function (h) {
    if (!cols[h] || sheet.getLastRow() < 2) return false;
    return sheet
      .getRange(2, cols[h], sheet.getLastRow() - 1, 1)
      .getValues()
      .some(function (row) {
        return isDate_(row[0]);
      });
  });
  if (!pending.length) return;
  const skipped = function (what, why) {
    logEvent_({ level: 'warn', action: 'setup', code: 'MIGRATE_SKIPPED', detail: what + ' ' + why + '; the next setup run moves it' });
  };
  const claim = claimJob_(PROP.TICK_RUNNING_AT);
  if (!claim) return skipped(name + '.' + pending.join(','), 'tick running');
  try {
    pending.forEach(function (h) {
      try {
        withScriptLock_(function () {
          migrateTimeColumn_(sheet, name, h, cols[h], changes, skewMs);
        });
      } catch (err) {
        if (!isDeskError_(err) || err.deskCode !== 'BUSY') throw err;
        skipped(name + '.' + h, 'busy');
      }
    });
  } finally {
    releaseJob_(PROP.TICK_RUNNING_AT, claim);
  }
}

/** One column, under the lock: each run of Date cells is re-read just before it is written, cell by cell if any moved. */
function migrateTimeColumn_(sheet, name, h, col, changes, skewMs) {
  const last = sheet.getLastRow();
  if (last < 2) return;
  const before = sheet.getRange(2, col, last - 1, 1).getValues();
  const toText = function (d) {
    return cellTime_(skewMs === null ? d : new Date(d.getTime() - skewMs));
  };
  const same = function (v, i) {
    return isDate_(v) && v.getTime() === before[i][0].getTime();
  };
  let moved = 0;
  let left = 0;
  let i = 0;
  while (i < before.length) {
    if (!isDate_(before[i][0])) {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < before.length && isDate_(before[j + 1][0])) j += 1;
    const run = sheet.getRange(i + 2, col, j - i + 1, 1);
    const now = run.getValues();
    const start = i;
    if (now.every(function (r, k) {
      return same(r[0], start + k);
    })) {
      run.setNumberFormat('@');
      run.setValues(now.map(function (r) {
        return [toText(r[0])];
      }));
      moved += now.length;
    } else {
      for (let k = start; k <= j; k += 1) {
        const cell = sheet.getRange(k + 2, col);
        const v = cell.getValue();
        if (!same(v, k)) {
          left += 1;
          continue;
        }
        cell.setNumberFormat('@');
        cell.setValue(toText(v));
        moved += 1;
      }
    }
    i = j + 1;
  }
  if (!moved) return;
  changes.push(
    name + '.' + h + ' ' + moved + ' dates to text (' +
      (skewMs === null ? 'skew not measured, kept as read' : 'corrected by skew_min ' + skewMs / 60000) + ')' +
      (left ? ', ' + left + ' changed meanwhile, left for the next run' : ''),
  );
}

/** Formats are set every run; setting the same format or rule again is a no-op, so this stays idempotent. */
function formatTab_(sheet, name) {
  const cols = headerMap_(sheet);
  const lastCol = sheet.getLastColumn();
  const dataRows = Math.max(sheet.getMaxRows() - 1, 1);
  sheet.getRange(1, 1, 1, lastCol).setFontWeight('bold');
  if (sheet.getFrozenRows() !== 1) sheet.setFrozenRows(1);
  (TEXT_COLUMNS[name] || []).forEach(function (h) {
    if (cols[h]) sheet.getRange(2, cols[h], dataRows, 1).setNumberFormat('@');
  });
  // Time columns: only the rows below the data, so a legacy Date cell the migration left is never re-formatted
  // under its value; rows in use got '@' when their time was written (ensureTextCell_, prepareAppend_, migration).
  const firstFree = Math.max(sheet.getLastRow() + 1, 2);
  const freeRows = sheet.getMaxRows() - firstFree + 1;
  (TIME_COLUMNS[name] || []).forEach(function (h) {
    if (cols[h] && freeRows > 0) sheet.getRange(firstFree, cols[h], freeRows, 1).setNumberFormat('@');
  });
  if (name === 'tickets') {
    const statusRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(STATUSES, true)
      .setAllowInvalid(true)
      .setHelpText('Pick a status. Unknown values are ignored and logged.')
      .build();
    sheet.getRange(2, cols.status, dataRows, 1).setDataValidation(statusRule);
    // A checkbox rule (not insertCheckboxes, which would fill FALSE and push appendRow to the bottom row).
    const boxRule = SpreadsheetApp.newDataValidation().requireCheckbox().build();
    sheet.getRange(2, cols.send_new_link, dataRows, 1).setDataValidation(boxRule);
  }
}

/** Secrets and counters are created only when absent, so a re-run never revokes links or sessions. */
function ensureSecrets_(changes) {
  const p = scriptProps_();
  [PROP.HMAC_SECRET, PROP.LINK_SECRET].forEach(function (key) {
    const v = p.getProperty(key);
    if (!v || v.length < 32) {
      p.setProperty(key, randomHex_(64));
      changes.push((v ? 'replaced short ' : 'created ') + key);
    }
  });
  // The ticket counter is only ever written under the script lock (§10), even here.
  withScriptLock_(function () {
    if (!p.getProperty(PROP.NEXT_TICKET)) {
      p.setProperty(PROP.NEXT_TICKET, String(FIRST_TICKET));
      changes.push('NEXT_TICKET ' + FIRST_TICKET);
    }
  });
  if (!p.getProperty(PROP.OWNER_EMAIL)) {
    const email = Session.getEffectiveUser().getEmail();
    if (!email) throw new Error('setup could not read your email address (userinfo.email scope); approve the scopes and run it again.');
    p.setProperty(PROP.OWNER_EMAIL, email);
    changes.push('OWNER_EMAIL');
  }
}

/** "Print Desk files" and its "_staging" folder, re-created if missing, trashed or moved. */
function ensureFolders_(changes) {
  let rootId = getProp_(PROP.ROOT_FOLDER_ID);
  if (!driveFolderUsable_(rootId, null)) {
    rootId = driveCreateFolder_(DRIVE_ROOT_NAME, null).id;
    setProp_(PROP.ROOT_FOLDER_ID, rootId);
    changes.push('created Drive folder ' + DRIVE_ROOT_NAME);
  }
  const stagingId = getProp_(PROP.STAGING_FOLDER_ID);
  if (!driveFolderUsable_(stagingId, rootId)) {
    setProp_(PROP.STAGING_FOLDER_ID, driveCreateFolder_(DRIVE_STAGING_NAME, rootId).id);
    changes.push('created Drive folder ' + DRIVE_STAGING_NAME);
  }
}

/** Exactly one of each: tick every 5 minutes, daily at 03:00, and the installable on-edit onOwnerEdit (§11.2). */
function ensureTriggers_(ss, changes) {
  const wanted = [
    {
      fn: 'tick',
      create: function () {
        ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
      },
    },
    {
      fn: 'daily',
      create: function () {
        ScriptApp.newTrigger('daily').timeBased().atHour(3).everyDays(1).inTimezone(Session.getScriptTimeZone()).create();
      },
    },
    {
      fn: 'onOwnerEdit',
      create: function () {
        ScriptApp.newTrigger('onOwnerEdit').forSpreadsheet(ss).onEdit().create();
      },
    },
  ];
  const existing = ScriptApp.getProjectTriggers();
  wanted.forEach(function (w) {
    const mine = existing.filter(function (t) {
      return t.getHandlerFunction() === w.fn;
    });
    if (!mine.length) {
      w.create();
      changes.push('trigger ' + w.fn);
    }
    mine.slice(1).forEach(function (t) {
      ScriptApp.deleteTrigger(t);
      changes.push('removed duplicate trigger ' + w.fn);
    });
  });
}

/** Ends a lockout now (§12.3). Run from the editor or the Sheet menu. */
function unlockGate() {
  withScriptLock_(function () {
    const p = scriptProps_();
    const wasLocked = !!p.getProperty(PROP.GATE_LOCKED_UNTIL);
    p.deleteProperty(PROP.GATE_LOCKED_UNTIL);
    p.deleteProperty(PROP.GATE_FAILS);
    logEvent_({ level: 'info', action: 'gate', code: wasLocked ? 'GATE_UNLOCKED' : 'GATE_NOT_LOCKED' });
  });
}

/** Emergency: a new LINK_SECRET makes every ticket link stop working at once (tick send_new_link per ticket). */
function rotateLinkSecret() {
  withScriptLock_(function () {
    setProp_(PROP.LINK_SECRET, randomHex_(64));
    logEvent_({ level: 'warn', action: 'links', code: 'LINK_SECRET_ROTATED' });
  });
}

/** "Print desk > Send emails now": runs the 5-minute job at once. */
function sendNow() {
  tick();
}

/**
 * Sheet menu (§12.2). Uses the script.container.ui scope (§12.1), which also lets setupDesk show the PIN dialog.
 * Approval still uses the edit trigger (§11.2), so a failure here is swallowed.
 */
function onOpen(e) {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Print desk')
      .addItem('Set up the desk', 'setupDesk')
      .addItem('Set or change the PIN', 'changeDeskPin')
      .addItem('AI ideas: key, and who can use them', 'changeAiKey')
      .addItem('AI ideas: draw me a test', 'drawTestIdeas')
      .addItem('Send emails now', 'sendNow')
      .addItem('Unlock the gate', 'unlockGate')
      .addToUi();
  } catch (err) {
    console.warn('onOpen: menu not added');
  }
}
