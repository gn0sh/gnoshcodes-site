// Times are text (§5.2, 2026-12-04): every timestamp the desk writes to the Sheet is ISO 8601 UTC text in a '@'
// cell, and every read goes through cellDate_, which still reads Date cells written before the change. A mock that
// reads Dates back 8 h early (the skew seen live) shows the desk no longer depends on how Sheets converts Dates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { makeTicket, startUpload, unlock } from './contract-lib.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HOUR = 60 * 60 * 1000;
const WRONG = 'test-pin-999999';

function fresh(opts = {}) {
  const h = createHarness(opts);
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

const tick = (h) => h.fn('tick')();
const timeColumns = (h) => JSON.parse(h.run('JSON.stringify(TIME_COLUMNS)'));
const headerCol = (sheet, name) => sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].indexOf(name) + 1;
const reply = (h, t, body) =>
  h.call({ v: 1, action: 'ticket.reply', ticket: t.ticket, key: t.key, body, clientMsgId: '00000000-0000-4000-8000-000000000001', hp: '' });

/** Everything that stamps a time: submit, upload.start, reply, tick (status, closed, desk pick-up), digest, lockout. */
function busyDesk(opts) {
  const h = fresh(opts);
  const t = makeTicket(h);
  const session = unlock(h);
  startUpload(h, session, { role: 'model', name: 'clip.stl', size: 1000 });
  assert.equal(reply(h, t, 'A question').ok, true);
  h.apiAppend('messages', { ticket: t.ticket, author: 'draft', body: 'a draft' });
  tick(h);
  h.uiEdit('tickets', t.row, 'status', 'done');
  tick(h);
  h.clock.advanceMinutes(61);
  tick(h);
  for (let i = 0; i < 5; i += 1) h.call({ v: 1, action: 'gate.unlock', pin: WRONG, hp: '' });
  return { h, t };
}

test('every time the desk writes, on all five tabs, is ISO UTC text in a plain-text (@) cell', () => {
  const { h } = busyDesk();
  const seen = {};
  for (const [tab, cols] of Object.entries(timeColumns(h))) {
    const sheet = h.sheet(tab);
    h.rows(tab).forEach((rec, i) => {
      for (const c of cols) {
        const v = rec[c];
        if (v === '') continue;
        assert.equal(typeof v, 'string', `${tab}.${c} row ${i + 2} is text, not a ${Object.prototype.toString.call(v)}`);
        assert.match(v, ISO, `${tab}.${c}`);
        assert.equal(sheet.getRange(i + 2, headerCol(sheet, c)).getNumberFormat(), '@', `${tab}.${c} format`);
        seen[`${tab}.${c}`] = true;
      }
    });
  }
  for (const key of [
    'tickets.created_at', 'tickets.last_activity_at', 'tickets.sys_status_changed_at', 'tickets.sys_closed_at',
    'tickets.sys_owner_notified_at', 'messages.created_at', 'messages.sys_emailed_at', 'uploads.created_at',
    'outbox.created_at', 'outbox.sent_at', 'log.at',
  ]) {
    assert.ok(seen[key], `the flow wrote ${key}`);
  }
});

test('setup formats every time column @ down the tab', () => {
  const h = fresh();
  for (const [tab, cols] of Object.entries(timeColumns(h))) {
    const sheet = h.sheet(tab);
    for (const c of cols) {
      assert.equal(sheet.getRange(2, headerCol(sheet, c)).getNumberFormat(), '@', `${tab}.${c}`);
      assert.equal(sheet.getRange(900, headerCol(sheet, c)).getNumberFormat(), '@', `${tab}.${c} far down`);
    }
  }
});

test('a time cell someone set back to General is made @ before the desk writes to it', () => {
  const h = fresh();
  const t = makeTicket(h);
  tick(h);
  const sheet = h.sheet('tickets');
  const col = headerCol(sheet, 'sys_status_changed_at');
  sheet.getRange(t.row, col).setNumberFormat('General');
  h.clock.advanceMinutes(1);
  h.uiEdit('tickets', t.row, 'status', 'printing');
  tick(h);
  assert.equal(sheet.getRange(t.row, col).getNumberFormat(), '@');
  assert.equal(h.rows('tickets')[0].sys_status_changed_at, new Date(h.clock.now()).toISOString());
});

test('appending onto the last row grows the tab by 500 formatted rows first, leaving slack (the time stays text)', () => {
  const h = fresh();
  const log = h.sheet('log');
  log.maxRows = log.getLastRow() + 1; // the next append would land on the very last row
  h.run("logEvent_({ level: 'info', action: 'test', code: 'FULL_TAB' })");
  const last = h.rows('log').at(-1);
  assert.equal(last.code, 'FULL_TAB');
  assert.match(last.at, ISO);
  assert.ok(log.getMaxRows() >= log.getLastRow() + 499);
  assert.equal(log.getRange(log.getLastRow() + 1, 1).getNumberFormat(), '@');
});

test('before an append, every time cell of the target row is made @, not just the first', () => {
  const h = fresh();
  const outbox = h.sheet('outbox');
  const r = outbox.getLastRow() + 1;
  assert.equal(outbox.getRange(r, headerCol(outbox, 'created_at')).getNumberFormat(), '@');
  outbox.getRange(r, headerCol(outbox, 'sent_at')).setNumberFormat('General');
  h.run("requireTable_('outbox').append({ id: 'x1', created_at: cellTime_(), kind: 'lockout', status: 'sent', sent_at: cellTime_() })");
  assert.equal(outbox.getRange(r, headerCol(outbox, 'sent_at')).getNumberFormat(), '@');
  assert.match(h.rows('outbox')[0].sent_at, ISO, 'stays text (a General cell would have parsed it into a Date)');
});

test('cellDate_ reads ISO text and legacy Date cells; blank and other text read as null', () => {
  const h = createHarness();
  const ms = Date.UTC(2026, 11, 4, 6, 53, 31, 123);
  const read = (v) => h.run(`(function () { const d = cellDate_(${v}); return d ? d.getTime() : null; })()`);
  assert.equal(read("'2026-12-04T06:53:31.123Z'"), ms);
  assert.equal(read("'2026-12-04T06:53:31Z'"), ms - 123);
  assert.equal(read(`new Date(${ms})`), ms);
  assert.equal(read("''"), null);
  assert.equal(read("'12/3/2026 22:53:31'"), null);
  assert.equal(h.run('cellTime_(new Date(' + ms + '))'), '2026-12-04T06:53:31.123Z');
});

test('legacy rows: a ticket whose times are Date cells still shows them on the ticket page', () => {
  const h = fresh();
  const t = makeTicket(h);
  const created = Date.UTC(2026, 11, 3, 18, 0, 0);
  h.apiWrite('tickets', t.row, 'created_at', new Date(created));
  h.apiWrite('tickets', t.row, 'sys_status_changed_at', new Date(created + HOUR));
  const data = h.call({ v: 1, action: 'ticket.get', ticket: t.ticket, key: t.key }).data;
  assert.equal(data.createdAt, '2026-12-03T18:00:00Z', 'API format unchanged: seconds, Z');
  assert.equal(data.statusChangedAt, '2026-12-03T19:00:00Z');
});

test('setup moves legacy Date cells in time columns to ISO text once, and records it', () => {
  const h = createHarness();
  h.fn('setup')();
  const at = Date.UTC(2026, 11, 4, 6, 53, 31, 0);
  h.apiAppend('outbox', { id: 'abc', created_at: new Date(at), kind: 'lockout', status: 'sent', sent_at: new Date(at + 2000) });
  const outbox = h.sheet('outbox');
  outbox.getRange(2, 1, 1, outbox.getLastColumn()).setNumberFormat('General'); // as the live Sheet had them
  assert.equal(h.fn('setup')(), 2);
  const row = h.rows('outbox')[0];
  assert.equal(row.created_at, '2026-12-04T06:53:31.000Z');
  assert.equal(row.sent_at, '2026-12-04T06:53:33.000Z');
  assert.equal(outbox.getRange(2, headerCol(outbox, 'created_at')).getNumberFormat(), '@');
  assert.match(h.rows('log').findLast((r) => r.code === 'SETUP').detail, /outbox\.created_at 1 dates to text \(corrected by skew_min 0\); outbox\.sent_at 1 dates to text \(corrected by skew_min 0\)/);
  assert.equal(h.fn('setup')(), 0, 'a second run finds no Dates');
});

/** A legacy outbox row whose time cells hold Dates in General cells, as the live Sheet had them. */
function legacyOutboxRow(h, at) {
  h.apiAppend('outbox', { id: 'abc', created_at: new Date(at), kind: 'lockout', status: 'sent', sent_at: new Date(at + 2000) });
  const outbox = h.sheet('outbox');
  outbox.getRange(2, 1, 1, outbox.getLastColumn()).setNumberFormat('General');
}

test('the move to text corrects legacy Dates by the skew the before check measured (8 h early -> the true time)', () => {
  const h = createHarness({ sheetReadSkewMs: -8 * HOUR });
  h.fn('setup')();
  const at = Date.UTC(2026, 11, 4, 6, 53, 31, 0);
  legacyOutboxRow(h, at);
  h.lock.state.acquisitions = 0;
  h.fn('setup')();
  assert.equal(h.rows('outbox')[0].created_at, '2026-12-04T06:53:31.000Z', 'read 8 h early, written back at the true time');
  assert.equal(h.rows('outbox')[0].sent_at, '2026-12-04T06:53:33.000Z');
  assert.match(h.rows('log').findLast((r) => r.code === 'SETUP').detail, /outbox\.created_at 1 dates to text \(corrected by skew_min -480\)/);
  assert.ok(h.lock.state.acquisitions >= 2, 'each migrated column ran under the script lock');
});

test('the move to text keeps Dates as read when the before check could not measure the skew', () => {
  const h = createHarness({ sheetReadSkewMs: -8 * HOUR });
  h.fn('setup')();
  const at = Date.UTC(2026, 11, 4, 6, 53, 31, 0);
  legacyOutboxRow(h, at);
  const log = h.sheet('log');
  const spare = log.getLastColumn() + 1;
  const getRange = log.getRange.bind(log);
  log.getRange = (row, col, ...rest) => {
    if (row === 1 && col === spare && !rest.length) throw new Error('Service Spreadsheets failed');
    return getRange(row, col, ...rest);
  };
  h.fn('setup')();
  assert.equal(h.rows('outbox')[0].created_at, '2026-12-03T22:53:31.000Z', 'uncorrected: as Sheets returned it');
  assert.match(h.rows('log').findLast((r) => r.code === 'SETUP').detail, /\(skew not measured, kept as read\)/);
});

test('the move to text skips a column when the script lock is busy (MIGRATE_SKIPPED); the next setup finishes it', () => {
  const h = createHarness();
  h.fn('setup')();
  const at = Date.UTC(2026, 11, 4, 6, 53, 31, 0);
  legacyOutboxRow(h, at);
  h.lock.state.busyQueue = [false, true]; // the tick claim is taken, then outbox.created_at's lock is busy
  h.fn('setup')();
  const isDateCell = (v) => Object.prototype.toString.call(v) === '[object Date]';
  assert.ok(isDateCell(h.rows('outbox')[0].created_at), 'left as a Date (still read by cellDate_)');
  assert.equal(h.rows('outbox')[0].sent_at, '2026-12-04T06:53:33.000Z', 'the next column still moved');
  assert.match(h.rows('log').find((r) => r.code === 'MIGRATE_SKIPPED').detail, /^outbox\.created_at busy/);
  h.fn('setup')();
  assert.equal(h.rows('outbox')[0].created_at, '2026-12-04T06:53:31.000Z');
});

test('the move to text waits while a tick holds its claim (MIGRATE_SKIPPED), then finishes and frees the claim', () => {
  const h = createHarness();
  h.fn('setup')();
  legacyOutboxRow(h, Date.UTC(2026, 11, 4, 6, 53, 31, 0));
  const tickClaim = `${h.clock.now()}:abcd`;
  h.props.api.setProperty('TICK_RUNNING_AT', tickClaim);
  h.fn('setup')();
  assert.equal(Object.prototype.toString.call(h.rows('outbox')[0].created_at), '[object Date]', 'untouched');
  assert.match(h.rows('log').find((r) => r.code === 'MIGRATE_SKIPPED').detail, /^outbox\.created_at,sent_at tick running/);
  assert.equal(h.props.api.getProperty('TICK_RUNNING_AT'), tickClaim, "the tick's claim is left alone");
  h.props.api.deleteProperty('TICK_RUNNING_AT');
  h.fn('setup')();
  assert.equal(h.rows('outbox')[0].created_at, '2026-12-04T06:53:31.000Z');
  assert.equal(h.props.api.getProperty('TICK_RUNNING_AT'), null, 'setup released its own claim');
});

test('the move to text writes only cells still holding the Date it read: edits between read and write survive', () => {
  const h = createHarness();
  h.fn('setup')();
  const at = Date.UTC(2026, 11, 4, 6, 0, 0, 0);
  const outbox = h.sheet('outbox');
  const col = headerCol(outbox, 'created_at');
  // rows 2-4: Date, Date, ISO text (a row the new code wrote)
  for (const [id, v] of [['r2', new Date(at)], ['r3', new Date(at + HOUR)], ['r4', '2026-12-04T09:00:00.000Z']]) {
    h.apiAppend('outbox', { id, created_at: v, kind: 'lockout', status: 'sent' });
  }
  // Between the locked read of the column and the write, someone edits row 3 (a Date) and row 4 (text).
  const edited = new Date(at + 5 * HOUR);
  let columnReads = 0;
  const getRange = outbox.getRange.bind(outbox);
  outbox.getRange = (row, c, rows, cols) => {
    const r = getRange(row, c, rows, cols);
    if (row === 2 && c === col && rows === 3) {
      const getValues = r.getValues.bind(r);
      r.getValues = () => {
        const v = getValues();
        columnReads += 1;
        if (columnReads === 2) {
          // the second read is the one under the lock (the first is the unlocked scan)
          getRange(3, col).setValue(edited);
          getRange(4, col).setValue('2026-12-04T10:00:00.000Z');
        }
        return v;
      };
    }
    return r;
  };
  h.fn('setup')();
  outbox.getRange = getRange;
  const rows = h.rows('outbox');
  assert.equal(rows[0].created_at, '2026-12-04T06:00:00.000Z', 'the unchanged Date moved to text');
  assert.equal(rows[1].created_at.getTime(), edited.getTime(), 'the Date edited meanwhile is not overwritten');
  assert.equal(rows[2].created_at, '2026-12-04T10:00:00.000Z', 'the text edited meanwhile is not reverted');
  assert.match(h.rows('log').findLast((r) => r.code === 'SETUP').detail, /outbox\.created_at 1 dates to text .*1 changed meanwhile, left for the next run/);
  h.fn('setup')();
  assert.equal(h.rows('outbox')[1].created_at, new Date(edited).toISOString(), 'the next run moves it');
});

test('outbox claim staleness reads ISO text: 5 minutes old is held, 11 minutes old is claimable', () => {
  const h = fresh();
  const claimable = (agoMin) =>
    h.run(`outboxClaimable_({ status: 'sending', sent_at: ${JSON.stringify(new Date(h.clock.now() - agoMin * 60000).toISOString())} })`);
  assert.equal(claimable(5), false);
  assert.equal(claimable(11), true);
  assert.equal(h.run("outboxClaimable_({ status: 'sending', sent_at: '' })"), true, 'no claim time: claimable, as before');
});

test('digest window reads ISO text: a draft stamped after the last digest counts, one stamped before does not', () => {
  const h = fresh();
  const t = makeTicket(h);
  tick(h);
  h.clock.advanceMinutes(61);
  tick(h); // first digest; LAST_DIGEST_AT = now
  const since = Number(h.props.api.getProperty('LAST_DIGEST_AT'));
  const n = t.ticket;
  h.apiAppend('messages', { ticket: n, author: 'draft', body: 'old', created_at: new Date(since - 1).toISOString(), sys_msg_id: 'a'.repeat(32) });
  h.apiAppend('messages', { ticket: n, author: 'draft', body: 'new', created_at: new Date(since + 1).toISOString(), sys_msg_id: 'b'.repeat(32) });
  const d = JSON.parse(h.run('JSON.stringify(collectDigest_())'));
  assert.equal(d.draftCount, 1, 'only the draft 1 ms after the last digest (milliseconds kept in the text)');
});

test('immune to the live skew: with Dates read back 8 h early, page times, claims, the daily limit and the lockout email are right', () => {
  const skew = -8 * HOUR;
  const h = fresh({ sheetReadSkewMs: skew });
  // The mock really skews Date cells:
  assert.equal(h.run('(function () { const r = SpreadsheetApp.getActive().getSheetByName("log").getRange(1, 20); r.setValue(new Date(0)); const v = r.getValue().getTime(); r.clear(); return v; })()'), skew);

  const t = makeTicket(h);
  const created = h.clock.now();
  const data = h.call({ v: 1, action: 'ticket.get', ticket: t.ticket, key: t.key }).data;
  assert.equal(Date.parse(data.createdAt), Math.floor(created / 1000) * 1000);

  // A fresh `sending` claim is not stale (a skewed Date would look 8 h old and be claimed twice).
  const claimAt = new Date(h.clock.now()).toISOString();
  assert.equal(h.run(`outboxClaimable_({ status: 'sending', sent_at: ${JSON.stringify(claimAt)} })`), false);

  // Same-day limit: a second ticket from the same email today is still refused.
  assert.throws(() => makeTicket(h), /RATE_LIMITED/);

  // Lockout email names the time it locked.
  h.clock.advanceMinutes(30);
  h.mail.state.sent.length = 0;
  for (let i = 0; i < 5; i += 1) h.call({ v: 1, action: 'gate.unlock', pin: WRONG, hp: '' });
  const lockMail = h.mail.state.sent.find((m) => m.to === OWNER_EMAIL && m.subject === 'Print desk: the PIN gate is locked');
  const when = h.run(`Utilities.formatDate(new Date(${h.clock.now()}), 'America/Chicago', 'yyyy-MM-dd HH:mm')`);
  assert.ok(lockMail.body.includes(`locked at ${when} (America/Chicago)`), lockMail.body);
});
