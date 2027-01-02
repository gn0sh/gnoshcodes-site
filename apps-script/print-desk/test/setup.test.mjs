// setup() (B2, §5.2, §11.2, §12): tabs and headers exactly as the architecture doc, formats, validation,
// secrets, Drive folders, triggers; a second run changes nothing. Plus the other owner entry points.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { archSection } from './contract-lib.mjs';

/** §5.2 headers parsed from the architecture doc: tables for tickets/messages/uploads, lists for outbox/log. */
function docHeaders() {
  const s = archSection(5);
  const sub = s.slice(s.indexOf('### 5.2'), s.indexOf('### 5.3'));
  const out = {};
  for (const tab of ['tickets', 'messages', 'uploads']) {
    const start = sub.indexOf(`**\`${tab}\`**`);
    const lines = sub.slice(start).split('\n').slice(1);
    const headers = [];
    let seenTable = false;
    for (const line of lines) {
      if (line.startsWith('|')) {
        seenTable = true;
        const m = /^\| (\d+) \| `([^`]+)` \|/.exec(line);
        if (m) headers.push(m[2]);
      } else if (seenTable) break;
    }
    out[tab] = headers;
  }
  for (const tab of ['outbox', 'log']) {
    const start = sub.indexOf(`**\`${tab}\`**:`) + `**\`${tab}\`**:`.length;
    const text = sub.slice(start, sub.indexOf('`. ', start) + 1).replace(/\([^)]*\)/g, '');
    out[tab] = [...text.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
  }
  return out;
}

function fresh(opts = {}) {
  const h = createHarness(opts);
  h.fn('setup')();
  return h;
}

function state(h, { withoutLog = false } = {}) {
  return JSON.stringify({
    sheets: h.ss.snapshot().filter((t) => !(withoutLog && t.name === 'log')),
    props: Object.fromEntries(h.props.store),
    triggers: h.script.state.triggers.map((t) => t.spec),
    drive: [...h.drive.files.values()].map((f) => ({ id: f.id, name: f.name, parents: f.parents, trashed: f.trashed })),
  });
}

test('headers match §5.2 of the architecture doc byte for byte, in order', () => {
  const expected = docHeaders();
  assert.deepEqual(Object.keys(expected), ['tickets', 'messages', 'uploads', 'outbox', 'log']);
  assert.equal(expected.tickets.length, 31);
  assert.ok(expected.tickets.includes('sys_email_sig') && expected.tickets.includes('sys_owner_sig'));
  assert.ok(expected.messages.includes('sys_approved_sig'));
  assert.ok(!expected.uploads.includes('sys_upload_uri'));
  const h = fresh();
  for (const [tab, headers] of Object.entries(expected)) {
    const sheet = h.sheet(tab);
    assert.ok(sheet, `tab ${tab}`);
    const row1 = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    assert.deepEqual(row1, headers, tab);
  }
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(SHEET_SCHEMA)')), expected);
});

test('running setup twice changes nothing the second time', () => {
  const h = fresh();
  const first = state(h, { withoutLog: true });
  const changed = h.fn('setup')();
  assert.equal(changed, 0);
  assert.equal(state(h, { withoutLog: true }), first);
  const codes = h.rows('log').map((r) => r.code);
  assert.deepEqual(codes, ['TZ_CHECK', 'SETUP', 'TZ_CHECK', 'TZ_CHECK'], 'only the first run logs SETUP; each run checks before and after');
});

test("setup sets the Sheet's time zone to the script's when they differ, once, and records it", () => {
  const h = createHarness();
  assert.equal(h.ss.getSpreadsheetTimeZone(), 'America/Los_Angeles', 'a new Sheet starts in its creator default');
  h.fn('setup')();
  assert.equal(h.ss.getSpreadsheetTimeZone(), 'America/Chicago');
  assert.match(h.rows('log').find((r) => r.code === 'SETUP').detail, /Sheet time zone America\/Los_Angeles -> America\/Chicago/);
  let sets = 0;
  const set = h.ss.setSpreadsheetTimeZone.bind(h.ss);
  h.ss.setSpreadsheetTimeZone = (tz) => {
    sets += 1;
    set(tz);
  };
  assert.equal(h.fn('setup')(), 0);
  assert.equal(sets, 0, 'second run does not set it again');
});

test('setup leaves the Sheet time zone alone, with no change entry, when it already matches', () => {
  const h = createHarness({ sheetTimeZone: 'America/Chicago' });
  let sets = 0;
  const set = h.ss.setSpreadsheetTimeZone.bind(h.ss);
  h.ss.setSpreadsheetTimeZone = (tz) => {
    sets += 1;
    set(tz);
  };
  h.fn('setup')();
  assert.equal(sets, 0);
  assert.equal(h.ss.getSpreadsheetTimeZone(), 'America/Chicago');
  assert.doesNotMatch(h.rows('log').find((r) => r.code === 'SETUP').detail, /time zone/);
});

test('setup checks a Date round trip through a spare log cell, clears it and logs TZ_CHECK (skew 0 in the mock)', () => {
  const h = createHarness();
  const log = () => h.sheet('log');
  h.fn('setup')();
  const check = h.rows('log').filter((r) => r.code === 'TZ_CHECK');
  assert.equal(check.length, 1, 'no log tab yet on a first run: the before check is TZ_CHECK_FAIL (console only)');
  assert.equal(check[0].detail, 'after sheet America/Chicago script America/Chicago skew_min 0', 'checked after the zone is aligned');
  assert.equal(check[0].level, 'info');
  const width = JSON.parse(h.run('JSON.stringify(SHEET_SCHEMA.log)')).length;
  assert.equal(log().getLastColumn(), width, 'the scratch cell is cleared');
  assert.equal(log().getRange(1, width + 1).getValue(), '');
});

/** Wraps the range setup uses as its scratch cell: row 1, just right of the log headers. */
function patchLogCell(h, patch) {
  const sheet = h.sheet('log') ?? h.ss.insertSheet('log');
  const spare = JSON.parse(h.run('JSON.stringify(SHEET_SCHEMA.log)')).length + 1;
  const getRange = sheet.getRange.bind(sheet);
  sheet.getRange = (row, col, ...rest) => {
    const r = getRange(row, col, ...rest);
    return row === 1 && col === spare && !rest.length ? patch(r) : r;
  };
}

test('TZ_CHECK reports a skewed read in minutes, as a warning', () => {
  const h = createHarness();
  patchLogCell(h, (r) => {
    const getValues = r.getValues.bind(r);
    r.getValues = () => getValues().map((row) => row.map((v) => new Date(v.getTime() - 8 * 60 * 60 * 1000)));
    return r;
  });
  h.fn('setup')();
  const check = h.rows('log').find((r) => r.code === 'TZ_CHECK');
  assert.match(check.detail, / skew_min -480$/);
  assert.equal(check.level, 'warn');
});

test('a failing time zone check never stops setup: TZ_CHECK_FAIL, cell cleared, the rest still set up', () => {
  const h = createHarness();
  let cleared = false;
  patchLogCell(h, (r) => {
    r.getValues = () => {
      throw new Error('Service Spreadsheets failed');
    };
    const clear = r.clearContent.bind(r);
    r.clearContent = () => {
      cleared = true;
      return clear();
    };
    return r;
  });
  assert.doesNotThrow(() => h.fn('setup')());
  const fail = h.rows('log').find((r) => r.code === 'TZ_CHECK_FAIL');
  assert.equal(fail.detail, 'after: Service Spreadsheets failed; cell may remain');
  assert.ok(cleared, 'the scratch cell is cleared even when the read fails');
  assert.ok(!h.rows('log').some((r) => r.code === 'TZ_CHECK'));
  assert.ok(h.props.store.get('HMAC_SECRET'), 'setup carried on');
});

test('setup creates secrets and counters once and never touches the PIN', () => {
  const h = fresh();
  const p = Object.fromEntries(h.props.store);
  assert.match(p.HMAC_SECRET, /^[0-9a-f]{64}$/);
  assert.match(p.LINK_SECRET, /^[0-9a-f]{64}$/);
  assert.notEqual(p.HMAC_SECRET, p.LINK_SECRET);
  assert.equal(p.NEXT_TICKET, '1101');
  assert.equal(p.OWNER_EMAIL, OWNER_EMAIL);
  assert.ok(!('PRINT_DESK_PIN' in p), 'setup never writes the PIN');

  const keep = { PRINT_DESK_PIN: TEST_PIN, NEXT_TICKET: '1200', HMAC_SECRET: 'a'.repeat(64), LINK_SECRET: 'b'.repeat(64), OWNER_EMAIL: 'other@example.com' };
  const h2 = createHarness({ props: keep });
  h2.fn('setup')();
  for (const [k, v] of Object.entries(keep)) assert.equal(h2.props.store.get(k), v, `${k} kept`);
});

test('formats: @ on every app text column, dropdown on status, checkbox rule on send_new_link', () => {
  const h = fresh();
  const text = JSON.parse(h.run('JSON.stringify(TEXT_COLUMNS)'));
  for (const [tab, cols] of Object.entries(text)) {
    const sheet = h.sheet(tab);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    for (const c of cols) {
      const i = headers.indexOf(c) + 1;
      assert.ok(i > 0, `${tab}.${c} exists`);
      assert.equal(sheet.getRange(2, i).getNumberFormat(), '@', `${tab}.${c}`);
      assert.equal(sheet.getRange(500, i).getNumberFormat(), '@', `${tab}.${c} far down`);
    }
  }
  const t = h.sheet('tickets');
  const hdr = t.getRange(1, 1, 1, t.getLastColumn()).getValues()[0];
  const col = (name) => hdr.indexOf(name) + 1;
  assert.equal(t.getRange(2, col('need_by')).getNumberFormat(), '@');
  assert.equal(t.getRange(2, col('ticket')).getNumberFormat(), 'General', 'numbers stay numbers');
  const status = t.getRange(2, col('status')).getDataValidation();
  assert.deepEqual(status.values, ['new', 'reviewing', 'queued', 'printing', 'ready', 'done', 'waiting', 'cancelled']);
  assert.equal(t.getRange(2, col('send_new_link')).getDataValidation().type, 'CHECKBOX');
  assert.equal(t.getLastRow(), 1, 'checkbox rule does not fill rows (appendRow still lands on row 2)');
  assert.equal(t.getFrozenRows(), 1);
});

test('Drive folders: "Print Desk files" with "_staging" inside; recreated when trashed', () => {
  const h = fresh();
  const rootId = h.props.store.get('ROOT_FOLDER_ID');
  const stagingId = h.props.store.get('STAGING_FOLDER_ID');
  assert.equal(h.drive.view(rootId).name, 'Print Desk files');
  assert.deepEqual(h.drive.view(rootId).parents, []);
  assert.equal(h.drive.view(stagingId).name, '_staging');
  assert.deepEqual(h.drive.view(stagingId).parents, [rootId]);
  h.drive.files.get(rootId).trashed = true;
  h.fn('setup')();
  const newRoot = h.props.store.get('ROOT_FOLDER_ID');
  assert.notEqual(newRoot, rootId);
  assert.deepEqual(h.drive.view(h.props.store.get('STAGING_FOLDER_ID')).parents, [newRoot], 'staging follows the new root');
  assert.ok(h.drive.requests.every((r) => r.authorization), 'Drive metadata calls carry the token');
});

test('triggers: one tick (5 min), one daily (03:00), one installable on-edit onOwnerEdit; duplicates removed', () => {
  const h = fresh();
  const specs = h.script.state.triggers.map((t) => t.spec);
  assert.deepEqual(
    specs.map((s) => s.handler).sort(),
    ['daily', 'onOwnerEdit', 'tick'],
  );
  assert.equal(specs.find((s) => s.handler === 'tick').everyMinutes, 5);
  assert.equal(specs.find((s) => s.handler === 'daily').atHour, 3);
  assert.equal(specs.find((s) => s.handler === 'daily').timezone, 'America/Chicago');
  assert.equal(specs.find((s) => s.handler === 'onOwnerEdit').type, 'onEdit');
  h.run("ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create()");
  h.fn('setup')();
  assert.equal(h.script.state.triggers.filter((t) => t.getHandlerFunction() === 'tick').length, 1);
});

test('existing tabs: moved columns and data are kept, missing headers appended at the end', () => {
  const h = createHarness();
  const s = h.ss.insertSheet('messages');
  s.appendRow(['body', 'ticket', 'author']);
  s.appendRow(['hello', 1101, 'desk']);
  h.fn('setup')();
  const row1 = s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0];
  assert.deepEqual(row1, ['body', 'ticket', 'author', 'created_at', 'sys_msg_id', 'sys_emailed_at', 'sys_approved_sig']);
  assert.deepEqual(s.getRange(2, 1, 1, 3).getValues()[0], ['hello', 1101, 'desk']);
});

test('unlockGate clears the lockout; rotateLinkSecret changes only LINK_SECRET', () => {
  const h = fresh();
  h.props.api.setProperty('GATE_LOCKED_UNTIL', String(h.clock.now() + 3600000));
  h.props.api.setProperty('GATE_FAILS', '[1,2,3]');
  h.fn('unlockGate')();
  assert.equal(h.props.store.get('GATE_LOCKED_UNTIL'), undefined);
  assert.equal(h.props.store.get('GATE_FAILS'), undefined);
  assert.equal(h.rows('log').at(-1).code, 'GATE_UNLOCKED');
  const before = Object.fromEntries(h.props.store);
  h.fn('rotateLinkSecret')();
  const after = Object.fromEntries(h.props.store);
  assert.notEqual(after.LINK_SECRET, before.LINK_SECRET);
  assert.match(after.LINK_SECRET, /^[0-9a-f]{64}$/);
  assert.deepEqual({ ...after, LINK_SECRET: 0 }, { ...before, LINK_SECRET: 0 });
  assert.equal(h.rows('log').at(-1).code, 'LINK_SECRET_ROTATED');
  assert.equal(h.lock.state.held, false);
});

test('onOpen adds the Print desk menu (and never throws); sendNow runs tick', () => {
  const h = fresh();
  h.fn('onOpen')({});
  assert.deepEqual(h.ui.menus, [
    {
      name: 'Print desk',
      items: [
        { caption: 'Set up the desk', functionName: 'setupDesk' },
        { caption: 'Set or change the PIN', functionName: 'changeDeskPin' },
        { caption: 'AI ideas: key, and who can use them', functionName: 'changeAiKey' },
        { caption: 'AI ideas: draw me a test', functionName: 'drawTestIdeas' },
        { caption: 'Send emails now', functionName: 'sendNow' },
        { caption: 'Unlock the gate', functionName: 'unlockGate' },
      ],
    },
  ]);
  h.run("SpreadsheetApp.getUi = function () { throw new Error('Specified permissions are not sufficient'); }");
  assert.doesNotThrow(() => h.fn('onOpen')({}));
  h.run('var ticks = 0; tick = function () { ticks += 1; };');
  h.fn('sendNow')();
  assert.equal(h.run('ticks'), 1);
});

test('setup outside a bound Sheet explains what to do', () => {
  const h = createHarness();
  h.run('SpreadsheetApp.getActiveSpreadsheet = function () { return null; }');
  assert.throws(() => h.fn('setup')(), /Extensions > Apps Script/);
});

test('setup requires all scopes first: a partly granted consent stops it before any change (S2)', () => {
  const ok = fresh();
  assert.deepEqual(ok.script.state.requireAllScopesCalls, ['FULL']);

  const h = createHarness();
  h.script.state.missingScopes = true;
  const tabsBefore = h.ss.getSheets().length;
  assert.throws(() => h.fn('setup')(), /Authorization is required/);
  assert.equal(h.ss.getSheets().length, tabsBefore, 'no tab created');
  assert.equal(h.props.store.get('HMAC_SECRET'), undefined, 'no secret written');
  assert.equal(h.script.state.triggers.length, 0, 'no trigger created');
});
