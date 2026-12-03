// Harness self-test: each mock behaves like the Apps Script service it stands in for, in the ways src/
// relies on (§15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { createHarness } from './harness/load.mjs';

const tiny = [{ name: 'zz_probe.gs', code: 'function probe_() { return 1; }' }];

test('loads src/ and exposes its functions; no Node globals in the context', () => {
  const h = createHarness();
  assert.equal(typeof h.fn('doPost'), 'function');
  for (const name of ['Buffer', 'process', 'require', 'URL', 'TextEncoder', 'setTimeout', 'fetch']) {
    assert.equal(h.run(`typeof ${name}`), 'undefined', `${name} must not exist in the Apps Script context`);
  }
});

test('clock drives Date inside the context', () => {
  const h = createHarness({ sources: tiny, now: Date.UTC(2026, 11, 3, 15) });
  assert.equal(h.run('Date.now()'), Date.UTC(2026, 11, 3, 15));
  h.clock.advanceMinutes(90);
  assert.equal(h.run('new Date().toISOString()'), '2026-12-03T16:30:00.000Z');
  assert.equal(h.run('new Date(0).getTime()'), 0);
  assert.equal(h.run('new Date() instanceof Date'), true);
  h.run('Utilities.sleep(2000)');
  assert.equal(h.clock.now(), Date.UTC(2026, 11, 3, 16, 30, 2));
});

test('Utilities: signed bytes, real SHA-256/HMAC, padded web-safe base64, strict decode', () => {
  const h = createHarness({ sources: tiny });
  const digest = h.run("Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'abc', Utilities.Charset.UTF_8)");
  const expected = [...createHash('sha256').update('abc').digest()].map((b) => (b > 127 ? b - 256 : b));
  assert.deepEqual([...digest], expected);
  assert.ok(digest.some((b) => b < 0), 'signed bytes present');
  const mac = h.run("Utilities.computeHmacSha256Signature('payload', 'key')");
  const macExp = [...createHmac('sha256', 'key').update('payload').digest()].map((b) => (b > 127 ? b - 256 : b));
  assert.deepEqual([...mac], macExp);
  // byte-array overload
  const mac2 = h.run("Utilities.computeHmacSha256Signature(Utilities.base64Decode('cGF5bG9hZA=='), Utilities.base64Decode('a2V5'))");
  assert.deepEqual([...mac2], macExp);
  assert.equal(h.run('Utilities.base64EncodeWebSafe([-1, -2, -3, -4])'), '__79_A==');
  assert.equal(h.run("Utilities.base64Encode('hi')"), 'aGk=');
  assert.deepEqual([...h.run("Utilities.base64Decode('/w==')")], [-1]);
  assert.throws(() => h.run("Utilities.base64Decode('not base64!')"), /Could not decode/);
  assert.throws(() => h.run('Utilities.base64Encode([200])'), /signed byte/);
  assert.match(h.run('Utilities.getUuid()'), /^[0-9a-f-]{36}$/);
});

test('Utilities.formatDate uses the time zone', () => {
  const h = createHarness({ sources: tiny, now: Date.UTC(2026, 11, 4, 3, 30) }); // 21:30 Dec 3 in Chicago
  assert.equal(h.run("Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd')"), '2026-12-03');
  assert.equal(h.run("Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd')"), '2026-12-04');
  assert.equal(h.run("Utilities.formatDate(new Date(), 'America/Chicago', \"yyyy-MM-dd'T'HH:mm:ssXXX\")"), '2026-12-03T21:30:00-06:00');
});

test('PropertiesService: strings only, 9 KB cap, switchable failure', () => {
  const h = createHarness({ sources: tiny, props: { A: 1 } });
  assert.equal(h.run("PropertiesService.getScriptProperties().getProperty('A')"), '1');
  assert.equal(h.run("PropertiesService.getScriptProperties().getProperty('missing')"), null);
  assert.throws(() => h.run("PropertiesService.getScriptProperties().setProperty('B', 'x'.repeat(9300))"), /too large/);
  assert.throws(() => h.run('PropertiesService.getUserProperties()'), /Script Properties only/);
  h.props.state.failAll = true;
  assert.throws(() => h.run("PropertiesService.getScriptProperties().getProperty('A')"), /unavailable/);
});

test('CacheService: TTL follows the clock, evictAll empties it', () => {
  const h = createHarness({ sources: tiny });
  h.run("CacheService.getScriptCache().put('k', 'v', 60)");
  assert.equal(h.run("CacheService.getScriptCache().get('k')"), 'v');
  h.clock.advanceSeconds(61);
  assert.equal(h.run("CacheService.getScriptCache().get('k')"), null);
  h.run("CacheService.getScriptCache().put('k', 'v', 60)");
  h.cache.evictAll();
  assert.equal(h.run("CacheService.getScriptCache().get('k')"), null);
});

test('LockService: tryLock can be forced to fail', () => {
  const h = createHarness({ sources: tiny });
  assert.equal(h.run('LockService.getScriptLock().tryLock(10000)'), true);
  assert.equal(h.lock.state.held, true);
  h.run('LockService.getScriptLock().releaseLock()');
  h.lock.state.forceBusy = true;
  assert.equal(h.run('LockService.getScriptLock().tryLock(10000)'), false);
  assert.throws(() => h.run('LockService.getScriptLock().waitLock(10000)'), /Lock timeout/);
});

test('MailApp: records messages, spends quota per recipient, can throw', () => {
  const h = createHarness({ sources: tiny, mailQuota: 2 });
  h.run("MailApp.sendEmail({to: 'a@example.com', subject: 's', body: 'b', name: 'n', replyTo: 'o@example.com'})");
  assert.equal(h.mail.state.quota, 1);
  assert.equal(h.mail.state.sent[0].replyTo, 'o@example.com');
  h.mail.state.throwNext = 1;
  assert.throws(() => h.run("MailApp.sendEmail('a@example.com', 's', 'b')"), /MailApp failure/);
  h.run("MailApp.sendEmail('a@example.com', 's', 'b')");
  assert.equal(h.run('MailApp.getRemainingDailyQuota()'), 0);
  assert.throws(() => h.run("MailApp.sendEmail('a@example.com', 's', 'b')"), /too many times/);
  assert.throws(() => h.run("MailApp.sendEmail('a@example.com', 's\\nBcc: x', 'b')"), /CR\/LF/);
});

test('SpreadsheetApp: values, formulas, apostrophes, plain-text cells, unsafe writes, range rules', () => {
  const h = createHarness({ sources: tiny });
  const s = h.ss.insertSheet('t');
  s.appendRow(['a', 'b', 'c']);
  s.appendRow(['=1+1', "'=1+1", '0042']);
  assert.equal(s.getLastRow(), 2);
  assert.deepEqual(s.formulas.get('2,1'), '=1+1');
  assert.equal(s.getRange(2, 2).getValue(), '=1+1', 'apostrophe stripped, stored as text');
  assert.equal(s.getRange(2, 3).getValue(), 42, 'General cells parse numbers');
  assert.equal(s.unsafeWrites.length, 1);
  s.getRange(3, 3, 10, 1).setNumberFormat('@');
  s.getRange(3, 3).setValue('0042');
  assert.equal(s.getRange(3, 3).getValue(), '0042', 'plain text cells keep strings');
  assert.throws(() => s.getRange(2, 1, 0, 1), /at least 1/);
  assert.throws(() => s.getRange(1, 1, 1, 2).setValues([[1]]), /columns/);
  s.getRange(5, 2, 10, 1).setDataValidation({ type: 'CHECKBOX' });
  assert.equal(s.getLastRow(), 3, 'checkbox validation alone does not move getLastRow');
  s.getRange(20, 2, 2, 1).insertCheckboxes();
  assert.equal(s.getLastRow(), 21, 'insertCheckboxes writes FALSE, like Sheets');
  const found = s.getRange(1, 1, 3, 3).createTextFinder('B').matchEntireCell(true).findAll();
  assert.deepEqual(found.map((r) => r.getA1Notation()), ['B1']);
  h.run("SpreadsheetApp.getUi().createMenu('M').addItem('Go', 'go').addToUi()");
  assert.deepEqual(h.ui.menus, [{ name: 'M', items: [{ caption: 'Go', functionName: 'go' }] }]);
});

test('UrlFetchApp + fake Drive: folders, resumable upload with 308s, 256 KiB rule, failures', () => {
  const h = createHarness({ sources: tiny });
  const auth = "{Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}";
  const folder = JSON.parse(
    h.run(`UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files?fields=id,webViewLink', {method: 'post',
      contentType: 'application/json', headers: ${auth}, payload: JSON.stringify({name: 'F',
      mimeType: 'application/vnd.google-apps.folder'}), muteHttpExceptions: true}).getContentText()`),
  );
  assert.match(folder.webViewLink, /drive\/folders\//);
  const size = 256 * 1024 + 10;
  h.run(`var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', {
      method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
      headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': 'model/stl',
        'X-Upload-Content-Length': '${size}'},
      payload: JSON.stringify({name: 'x.stl', parents: ['${folder.id}']})});
    var uri = res.getHeaders().Location;
    function put(start, bytes, total) {
      return UrlFetchApp.fetch(uri, {method: 'put', payload: bytes, muteHttpExceptions: true, followRedirects: false,
        headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
          'Content-Range': 'bytes ' + start + '-' + (start + bytes.length - 1) + '/' + total}});
    }
    function zeros(n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; }`);
  assert.equal(h.run(`put(0, zeros(1000), ${size}).getResponseCode()`), 400, 'non-final chunk must be 256 KiB multiple');
  assert.equal(h.run(`put(0, zeros(262144), ${size}).getResponseCode()`), 308);
  assert.equal(h.run(`put(0, zeros(262144), ${size}).getResponseCode()`), 400, 'replayed offset refused');
  const done = JSON.parse(h.run(`put(262144, zeros(10), ${size}).getContentText()`));
  assert.equal(h.drive.view(done.id).size, String(size));
  assert.throws(
    () => h.run(`UrlFetchApp.fetch(uri, {method: 'put', payload: zeros(1), headers: {Authorization: 'x'}})`),
    /returned code 401/,
  );
  h.drive.failNext({ method: 'GET', status: 503 });
  assert.equal(
    h.run(`UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/${done.id}', {headers: ${auth}, muteHttpExceptions: true}).getResponseCode()`),
    503,
  );
  assert.throws(() => h.run("UrlFetchApp.fetch('https://example.com/')"), /no network access/);
});

test('UrlFetchApp refuses to silently follow a Drive 308 (§8.1 needs followRedirects:false)', () => {
  const h = createHarness({ sources: tiny });
  h.run(`var uri = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', {
    method: 'post', headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Length': '300000'},
    payload: '{}'}).getHeaders().Location;
    var chunk = []; for (var i = 0; i < 262144; i++) chunk.push(1);`);
  assert.throws(
    () => h.run(`UrlFetchApp.fetch(uri, {method: 'put', payload: chunk, headers: {Authorization: 'Bearer ' +
      ScriptApp.getOAuthToken(), 'Content-Range': 'bytes 0-262143/300000'}})`),
    /followRedirects/,
  );
});

test('fake Drive (S1): session PUTs need no token, 308 carries Range, about reports storage, DELETE', () => {
  const h = createHarness({ sources: tiny });
  h.run(`var uri = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', {
    method: 'post', headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Length': '262154'},
    payload: '{}'}).getHeaders().Location;
    var chunk = []; for (var i = 0; i < 262144; i++) chunk.push(1);
    var r = UrlFetchApp.fetch(uri, {method: 'put', payload: chunk, followRedirects: false, muteHttpExceptions: true,
      headers: {'Content-Range': 'bytes 0-262143/262154'}});`);
  assert.equal(h.run('r.getResponseCode()'), 308);
  assert.equal(h.run('r.getHeaders().Range'), 'bytes=0-262143');
  assert.equal(h.drive.requests.at(-1).authorization, false, 'request log shows no Authorization header');
  const about = JSON.parse(
    h.run(`UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', {headers:
      {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}}).getContentText()`),
  );
  assert.equal(about.storageQuota.limit, String(15 * 1024 ** 3));
  h.drive.storage.limit = null;
  assert.equal(
    JSON.parse(h.run(`UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', {headers:
      {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}}).getContentText()`)).storageQuota.limit,
    undefined,
  );
  const id = h.drive.seedFile({ name: 'x' }, [1, 2, 3]);
  assert.equal(
    h.run(`UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/${id}', {method: 'delete', headers:
      {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}}).getResponseCode()`),
    204,
  );
  assert.equal(h.drive.view(id), null);
});

test('uiEdit fires installable on-edit triggers; apiWrite (Lead-style) does not (F11)', () => {
  const h = createHarness({
    sources: [{ name: 'zz.gs', code: 'var edits = []; function onOwnerEdit(e) { edits.push(e.range.getA1Notation() + "=" + e.value); }' }],
  });
  const s = h.ss.insertSheet('messages');
  s.appendRow(['ticket', 'author', 'body']);
  h.run("ScriptApp.newTrigger('onOwnerEdit').forSpreadsheet(SpreadsheetApp.getActiveSpreadsheet()).onEdit().create()");
  assert.equal(h.script.state.triggers[0].getEventType(), 'ON_EDIT');
  h.apiWrite('messages', 2, 'author', 'draft');
  assert.equal(h.run('edits.length'), 0);
  h.uiEdit('messages', 2, 'author', 'desk');
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(edits)')), ['B2=desk']);
  assert.equal(s.getRange(2, 2).getValue(), 'desk');
  const row = h.apiAppend('messages', { ticket: 1101, author: 'note', body: 'hi' });
  assert.equal(row, 3);
  assert.equal(h.run('edits.length'), 1);
});

test('ScriptApp triggers and ContentService', () => {
  const h = createHarness({ sources: tiny });
  h.run("ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create()");
  assert.throws(() => h.run("ScriptApp.newTrigger('x').timeBased().everyMinutes(7).create()"), /everyMinutes/);
  assert.equal(h.run('ScriptApp.getProjectTriggers()[0].getHandlerFunction()'), 'tick');
  const out = h.run("ContentService.createTextOutput('{}').setMimeType(ContentService.MimeType.JSON)");
  assert.equal(out.getMimeType(), 'application/json');
  assert.equal(h.run('Session.getEffectiveUser().getEmail()'), 'owner@example.com');
});

test('dumpState excludes Script Properties unless asked', () => {
  const h = createHarness({ sources: tiny, props: { PRINT_DESK_PIN: 'test-pin-000000' } });
  assert.ok(!h.dumpState().includes('test-pin-000000'));
  assert.ok(h.dumpState({ includeProperties: true }).includes('test-pin-000000'));
});
