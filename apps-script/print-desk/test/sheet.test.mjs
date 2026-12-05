// Sheet layer (B2, §5.2, §13, §14): escaping, header-name maps, fail-safe schema, batch reads, single-cell
// writes, the log writer's field and secret rules, and sig().
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN } from './harness/load.mjs';

const DANGEROUS = ['=1+1', '+x', '-x', '@x', '\tx', '\rx', '=HYPERLINK("https://evil.example","click")', "'quoted"];
const SAFE = ['plain', '1/2 inch clip', 'x=1', 'a-b', 'email@example.com', '', ' =leading space'];

function fresh() {
  const h = createHarness({ props: { PRINT_DESK_PIN: TEST_PIN } });
  h.fn('setup')();
  return h;
}
const js = (h, code) => JSON.parse(h.run(`JSON.stringify(${code})`));

test('escapeCell_ prefixes a quote to = + - @ TAB CR (and a leading quote); unescapeCell_ undoes it', () => {
  const h = createHarness();
  for (const v of DANGEROUS) {
    const esc = h.fn('escapeCell_')(v);
    assert.equal(esc, "'" + v, JSON.stringify(v));
    assert.equal(h.fn('unescapeCell_')(esc), v);
  }
  for (const v of SAFE) assert.equal(h.fn('escapeCell_')(v), v);
  for (const v of [42, true, null]) assert.equal(h.fn('escapeCell_')(v), v);
  assert.equal(h.fn('unescapeCell_')("'plain"), "'plain", 'a quote not guarding anything is data');
});

test('requester strings written through the table reach no cell unescaped and read back exactly', () => {
  const h = fresh();
  const t = h.run("openTable_('tickets')");
  const record = {
    ticket: 1101,
    status: 'new',
    title: '=1+1',
    requester_name: '-x',
    requester_email: '@x',
    notes: '+x',
    color_note: '\tx',
    size: '\rx',
    need_by: '2026-12-20',
    files: "'quoted",
    sys_link_nonce: '00112233445566778899aabbccddeeff',
  };
  const row = t.append(record);
  assert.equal(row, 2);
  assert.deepEqual(h.ss.unsafeWrites(), [], 'no unescaped dangerous write anywhere');
  assert.deepEqual(h.sheet('tickets').formulas.size, 0);
  const back = t.readRecords()[0];
  for (const [k, v] of Object.entries(record)) assert.equal(back[k], v, k);
  assert.equal(back._row, 2);
});

test('non-requester strings are escaped too: single-cell writes, General-format columns, log details', () => {
  const h = fresh();
  const t = h.run("openTable_('tickets')");
  t.append({ ticket: 1101, status: 'new', title: 'ok' });
  for (const v of DANGEROUS) {
    t.setCell(2, 'folder_url', v); // '@' column
    assert.equal(t.getCell(2, 'folder_url'), v);
    t.setCell(2, 'created_at', v); // General column
    assert.equal(t.getCell(2, 'created_at'), v);
  }
  h.fn('logEvent_')({ level: 'warn', action: 'sheet', code: 'X', detail: '=cmd|"/c calc"' });
  assert.deepEqual(h.ss.unsafeWrites(), []);
  assert.equal(h.sheet('tickets').formulas.size + h.sheet('log').formulas.size, 0);
});

test('columns are found by header name: moved columns still work; setCell writes exactly one cell', () => {
  const h = fresh();
  const s = h.sheet('tickets');
  // Swap the title and kind headers (as if Brian dragged the columns).
  s.getRange(1, 3).setValue('title');
  s.getRange(1, 4).setValue('kind');
  const t = h.run("openTable_('tickets')");
  t.append({ ticket: 1101, kind: 'fix', title: 'Clip' });
  assert.equal(s.getRange(2, 3).getValue(), 'Clip');
  assert.equal(s.getRange(2, 4).getValue(), 'fix');
  const writes = h.ss.stats.cellWrites;
  t.setCell(2, 'status', 'reviewing');
  assert.equal(h.ss.stats.cellWrites - writes, 1);
  assert.deepEqual(t.findRows('ticket', 1101), [2]);
  assert.deepEqual(t.findRows('ticket', 1102), []);
  assert.deepEqual(t.readColumn('title'), ['Clip']);
});

test('readRecords is one batch read; an empty tab reads as []', () => {
  const h = fresh();
  const t = h.run("openTable_('tickets')");
  assert.deepEqual(js(h, "openTable_('tickets').readRecords()"), []);
  for (let i = 0; i < 20; i += 1) t.append({ ticket: 1101 + i, status: 'new' });
  const before = h.ss.stats.getRange;
  assert.equal(t.readRecords().length, 20);
  assert.equal(h.ss.stats.getRange - before, 1);
});

test('SHEET_SCHEMA fail-safe: a missing tab or header returns null and logs SHEET_SCHEMA', () => {
  const h = fresh();
  h.sheet('tickets').getRange(1, 2).setValue('Status'); // renamed
  assert.equal(h.run("openTable_('tickets')"), null);
  const last = h.rows('log').at(-1);
  assert.equal(last.code, 'SHEET_SCHEMA');
  assert.equal(last.level, 'error');
  assert.match(last.detail, /tickets: missing headers: status/);
  assert.notEqual(h.run("openTable_('tickets', ['ticket', 'title'])"), null, 'a step needing other columns still runs');
  h.ss.deleteSheet(h.sheet('outbox'));
  assert.equal(h.run("openTable_('outbox')"), null);
  assert.match(h.rows('log').at(-1).detail, /outbox: tab missing/);
});

test('log writer keeps only level/action/ticket/code/detail and drops pin, session, key, data, uri, email, body', () => {
  const h = fresh();
  const res = js(
    h,
    `logEvent_({ level: 'warn', action: 'gate.unlock', ticket: 1101, code: 'PIN_WRONG', detail: 'HTTP 503',
      pin: ${JSON.stringify(TEST_PIN)}, session: 'v1.abc.def', key: 'Zq3x9TbR2mWk7NpL4vYc8A', data: 'AAAA',
      uri: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=XYZ', email: 'pat@example.com', body: 'secret text' })`,
  );
  assert.equal(res.written, true);
  assert.deepEqual(res.refused.sort(), ['body', 'data', 'email', 'key', 'pin', 'session', 'uri']);
  const row = h.rows('log').at(-1);
  assert.deepEqual(
    { level: row.level, action: row.action, ticket: row.ticket, code: row.code, detail: row.detail },
    { level: 'warn', action: 'gate.unlock', ticket: 1101, code: 'PIN_WRONG', detail: 'HTTP 503' },
  );
  assert.match(row.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'times are ISO text (§5.2)');
});

test('log detail is scrubbed of secret-looking text, and bad level/code/ticket values are normalised', () => {
  const h = fresh();
  const secret = h.props.store.get('LINK_SECRET');
  const detail = [
    `pin ${TEST_PIN}`,
    `secret ${secret}`,
    'tok v1.eyJzaWQiOiIwMTIzIn0.WlpaWlpaWlpa',
    'uri https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=ABC123def456',
    'link https://gnoshcodes.com/desk-x/ticket.html#1101.Zq3x9TbR2mWk7NpL4vYc8A',
    'frag #1101.Zq3x9TbR2mWk7NpL4vYc8A',
    'mail pat@example.com',
    'auth Bearer ya29.a0AfH6SMBx',
    'nonce 00112233445566778899aabbccddeeff',
  ].join(' | ');
  h.fn('logEvent_')({ level: 'loud', action: 'x y', code: 'lower', ticket: 'abc', detail });
  const row = h.rows('log').at(-1);
  assert.equal(row.level, 'info');
  assert.equal(row.action, 'other');
  assert.equal(row.code, '');
  assert.equal(row.ticket, '');
  for (const leak of [TEST_PIN, secret, 'eyJzaWQi', 'upload_id', 'ABC123def456', 'Zq3x9TbR2mWk7NpL4vYc8A', 'pat@example.com', 'ya29', '00112233445566778899aabbccddeeff']) {
    assert.ok(!row.detail.includes(leak), `detail leaks ${leak}: ${row.detail}`);
  }
  assert.match(row.detail, /https:\/\/www\.googleapis\.com\/\[redacted\]/);
  h.fn('logEvent_')({ code: 'LONG', detail: 'x'.repeat(2000) });
  assert.equal(h.rows('log').at(-1).detail.length, 500);
});

test('the log/console grep finds no PIN, session, key, URI or email after INTERNAL errors and refused fields', () => {
  const h = fresh();
  h.fn('logEvent_')({ level: 'error', code: 'X', pin: TEST_PIN, email: 'pat@example.com', uri: 'https://www.googleapis.com/upload/x?upload_id=Q' });
  // An exception whose message carries a URI and an address must not reach the log or console.
  h.run("actionHealth_ = function () { throw new Error('failed https://www.googleapis.com/upload/x?upload_id=SECRETURI for pat@example.com pin " + TEST_PIN + "'); }");
  const res = h.call({ v: 1, action: 'health' });
  assert.equal(res.error.code, 'INTERNAL');
  const logRow = h.rows('log').at(-1);
  assert.equal(logRow.detail, `ref ${res.error.ref} Error`);
  const dump = h.dumpState();
  for (const leak of [TEST_PIN, 'pat@example.com', 'SECRETURI', 'upload_id=']) assert.ok(!dump.includes(leak), leak);
  assert.ok(h.console.some((l) => l.text.includes(res.error.ref)), 'the ref reaches the execution log');
});

test('a broken log tab never throws; it falls back to the console', () => {
  const h = fresh();
  h.ss.deleteSheet(h.sheet('log'));
  const res = js(h, "logEvent_({ level: 'error', code: 'X', detail: 'HTTP 500' })");
  assert.equal(res.written, false);
  assert.ok(h.console.some((l) => /log tab unusable/.test(l.text)));
  h.props.state.failAll = true;
  assert.doesNotThrow(() => h.fn('logEvent_')({ code: 'Y' }));
});

test('sig_(parts) is HMAC-SHA256(JSON.stringify(parts), HMAC_SECRET) in lowercase hex; sigMatches_ is strict', async () => {
  const { createHmac } = await import('node:crypto');
  const h = fresh();
  const secret = h.props.store.get('HMAC_SECRET');
  const parts = ['desk', 1101, 'Printing it today.'];
  const expected = createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex');
  const got = h.run(`sig_(${JSON.stringify(parts)})`);
  assert.equal(got, expected);
  assert.equal(h.run(`sigMatches_(${JSON.stringify(parts)}, ${JSON.stringify(got)})`), true);
  assert.equal(h.run(`sigMatches_(["desk", 1101, "Printing it today. "], ${JSON.stringify(got)})`), false);
  assert.equal(h.run(`sigMatches_(["desk", "1101", "Printing it today."], ${JSON.stringify(got)})`), false);
  assert.equal(h.run(`sigMatches_(${JSON.stringify(parts)}, '')`), false);
  assert.equal(h.run(`sigMatches_(${JSON.stringify(parts)}, ${JSON.stringify(got.toUpperCase())})`), false);
});
