// M1 review fixes: row identity (CR#1 / SEC#1), outbox exactly-once (CR#2 / SEC#2), lock proof (SEC#6), and the
// per-address daily cap (SEC#3, CR#8).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN } from './harness/load.mjs';
import { BASE_REQUEST, CHUNK, unlock, makeTicket, asciiStl, jpegBytes, startUpload, sendChunk, uploadFile } from './contract-lib.mjs';

function fresh() {
  const h = createHarness();
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

/** Reverses the data rows of a tab, like someone sorting it in the Sheets UI. */
function reverseRows(h, tab) {
  const sheet = h.sheet(tab);
  const last = sheet.getLastRow();
  if (last < 3) return;
  const range = sheet.getRange(2, 1, last - 1, sheet.getLastColumn());
  range.setValues(range.getValues().reverse());
}

/** Runs `fn` once, just before the first Drive request matching `match` reaches the fake Drive. */
function beforeDrive(h, match, fn) {
  const original = h.drive.request;
  let done = false;
  h.drive.request = (method, url, headers, payload) => {
    if (!done && match(method, url)) {
      done = true;
      fn();
    }
    return original.call(h.drive, method, url, headers, payload);
  };
}

const byTicket = (h, n) => h.rows('tickets').find((r) => Number(r.ticket) === n);
const byUpload = (h, id) => h.rows('uploads').find((u) => u.upload_id === id);

function submitAs(h, email, uploads = [], request = {}) {
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  return h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, email, ...request }, uploads });
}

// ---------------------------------------------------------------------------------------------- row identity

test('row identity: the tickets tab is sorted while submit makes the folder; folder and files land on the new ticket', () => {
  const h = fresh();
  makeTicket(h, { email: 'first@example.com' });
  const before = byTicket(h, 1009).sys_folder_id;
  beforeDrive(h, (m, u) => m === 'POST' && u.includes('/drive/v3/files?'), () => reverseRows(h, 'tickets'));
  const res = submitAs(h, 'second@example.com');
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(h.rows('tickets')[0].ticket, 1010, 'the sort happened mid-flow');
  assert.equal(byTicket(h, 1009).sys_folder_id, before, 'the other ticket is untouched');
  const t = byTicket(h, 1010);
  assert.equal(h.drive.view(t.sys_folder_id).name, '#1010 Dishwasher rack clip');
  assert.equal(t.folder_url, h.drive.view(t.sys_folder_id).webViewLink);
});

test('row identity: a ticket row deleted mid-flow gets no writes anywhere; ROW_MOVED is logged', () => {
  const h = fresh();
  makeTicket(h, { email: 'first@example.com' });
  const snapshot = JSON.stringify(byTicket(h, 1009));
  beforeDrive(h, (m, u) => m === 'POST' && u.includes('/drive/v3/files?'), () => h.sheet('tickets').deleteRows(3, 1));
  assert.equal(submitAs(h, 'second@example.com').ok, true);
  assert.equal(h.rows('tickets').length, 1);
  assert.equal(JSON.stringify(byTicket(h, 1009)), snapshot);
  assert.ok(h.rows('log').some((l) => l.code === 'ROW_MOVED' && l.ticket === 1010));
});

test('row identity: the uploads tab is sorted during a chunk PUT and during attach; each write lands on its own upload', () => {
  const h = fresh();
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  const photo = uploadFile(h, session, { role: 'photo', name: 'p.jpg', bytes: jpegBytes(2000) });
  const bytes = asciiStl(5000000);
  const model = startUpload(h, session, { size: bytes.length });
  const other = startUpload(h, session, { role: 'photo', name: 'q.jpg', size: 3000 });
  beforeDrive(h, (m) => m === 'PUT', () => reverseRows(h, 'uploads'));
  assert.equal(sendChunk(h, session, model, 0, bytes.subarray(0, CHUNK)).ok, true);
  assert.equal(byUpload(h, model).bytes_received, CHUNK);
  assert.equal(byUpload(h, other).bytes_received, 0);
  assert.equal(byUpload(h, photo).bytes_received, 2000);
  beforeDrive(h, (m) => m === 'PUT', () => reverseRows(h, 'uploads'));
  assert.deepEqual(sendChunk(h, session, model, CHUNK, bytes.subarray(CHUNK)).data, { received: 5000000, complete: true });
  assert.equal(byUpload(h, model).status, 'complete');
  assert.equal(byUpload(h, other).status, 'open');
  assert.equal(byUpload(h, other).drive_file_id, '');

  beforeDrive(h, (m) => m === 'PATCH', () => reverseRows(h, 'uploads'));
  const res = h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, modelLink: '' }, uploads: [photo, model] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual([byUpload(h, photo).status, byUpload(h, model).status, byUpload(h, other).status], ['attached', 'attached', 'open']);
  assert.equal(byUpload(h, other).ticket, '');
});

test('row identity: setByKey uses a still-valid hint, re-finds a moved row, and refuses a vanished one', () => {
  const h = fresh();
  makeTicket(h, { email: 'a@example.com' });
  makeTicket(h, { email: 'b@example.com' });
  const write = (n, hint, value) => h.run(`requireTable_('tickets').setByKey('ticket', ${n}, ${hint}, { size: ${JSON.stringify(value)} })`);
  assert.equal(write(1009, 2, 'one'), 2);
  reverseRows(h, 'tickets');
  assert.equal(write(1009, 2, 'two'), 3, 'stale hint: re-found');
  assert.equal(byTicket(h, 1009).size, 'two');
  assert.equal(byTicket(h, 1010).size, 'as designed');
  assert.equal(write(1999, 2, 'x'), 0);
  assert.equal(byTicket(h, 1010).size, 'as designed');
  assert.equal(write(1010, 2, '=HYPERLINK("x")'), 2);
  assert.equal(h.sheet('tickets').getRange(2, 11).getValue(), `'=HYPERLINK("x")`, 'still escaped');
});

// ---------------------------------------------------------------------------------------------- outbox

test('outbox: a row claimed by another run (sending) is not sent again; a stale claim (≥ 10 min) is', () => {
  const h = fresh();
  h.mail.state.quota = 5; // created email stays pending
  makeTicket(h, { email: 'pat@example.com' });
  h.mail.state.quota = 100;
  const row = h.rows('outbox').findIndex((o) => o.kind === 'created') + 2;
  const id = h.rows('outbox')[row - 2].id;
  h.apiWrite('outbox', row, 'status', 'sending');
  h.apiWrite('outbox', row, 'sent_at', new Date(h.clock.now()));
  assert.equal(h.run(`trySendOutboxRow_(${JSON.stringify(id)})`), false);
  assert.equal(h.mail.state.sent.length, 0);
  h.clock.advanceMinutes(10);
  assert.equal(h.run(`trySendOutboxRow_(${JSON.stringify(id)})`), true);
  assert.equal(h.mail.state.sent.length, 1);
  assert.equal(h.run(`trySendOutboxRow_(${JSON.stringify(id)})`), true, 'already sent');
  assert.equal(h.mail.state.sent.length, 1);
});

test('outbox: a second sender arriving while the first is inside MailApp.sendEmail sends nothing', () => {
  const h = fresh();
  h.mail.state.quota = 5;
  makeTicket(h, { email: 'pat@example.com' });
  h.mail.state.quota = 100;
  const id = h.rows('outbox').find((o) => o.kind === 'created').id;
  const send = h.context.MailApp.sendEmail;
  let nested = null;
  h.context.MailApp.sendEmail = function (...args) {
    if (nested === null) {
      nested = h.run(`trySendOutboxRow_(${JSON.stringify(id)})`); // tick racing the inline send
      assert.equal(h.rows('outbox').find((o) => o.id === id).status, 'sending');
    }
    return send.apply(this, args);
  };
  assert.equal(h.run(`trySendOutboxRow_(${JSON.stringify(id)})`), true);
  assert.equal(nested, false);
  assert.equal(h.mail.state.sent.length, 1);
  const rec = h.rows('outbox').find((o) => o.id === id);
  assert.equal(rec.status, 'sent');
  assert.equal(rec.to, 'pat@example.com');
});

test('outbox: a MailApp error puts the claim back to pending with one attempt counted', () => {
  const h = fresh();
  h.mail.state.quota = 5;
  makeTicket(h, { email: 'pat@example.com' });
  h.mail.state.quota = 100;
  const id = h.rows('outbox').find((o) => o.kind === 'created').id;
  h.context.MailApp.sendEmail = () => {
    throw new Error('Service invoked too many times');
  };
  assert.equal(h.run(`trySendOutboxRow_(${JSON.stringify(id)})`), false);
  const rec = h.rows('outbox').find((o) => o.id === id);
  assert.deepEqual([rec.status, rec.attempts, rec.last_error, rec.sent_at], ['pending', 1, 'MAIL_ERROR', '']);
});

// ---------------------------------------------------------------------------------------------- lock proof

test('lock proof (SEC#6): gate, counter and ticket-number properties are only written under the script lock', () => {
  const h = fresh();
  assert.deepEqual(h.props.state.unlockedWrites, [], 'setup too');
  h.run("setProp_('DAY_COUNTERS', '{}')");
  assert.deepEqual(h.props.state.unlockedWrites, ['DAY_COUNTERS'], 'the probe itself works');
  h.props.state.unlockedWrites.length = 0;

  for (let i = 0; i < 5; i += 1) h.call({ v: 1, action: 'gate.unlock', pin: 'wrong-pin-0000', hp: '' });
  h.fn('unlockGate')();
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  const id = uploadFile(h, session, { bytes: asciiStl(5000000) });
  const photo = uploadFile(h, session, { role: 'photo', name: 'p.jpg', bytes: jpegBytes(2000) });
  const res = h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, modelLink: '' }, uploads: [id, photo] });
  assert.equal(res.ok, true);
  const key = res.data.url.split('.').pop();
  assert.equal(h.call({ v: 1, action: 'ticket.reply', ticket: res.data.ticket, key, body: 'Thanks', clientMsgId: '3f2b8c1e-6a4d-4e2f-9b7a-1c0d2e3f4a5b', hp: '' }).ok, true);
  const counters = JSON.parse(h.props.api.getProperty('DAY_COUNTERS'));
  assert.equal(counters.uploadBytes, 5002000);
  assert.equal(counters.tickets, 1);
  assert.equal(counters.replies, 1);
  assert.deepEqual(h.props.state.unlockedWrites, []);
});

// ---------------------------------------------------------------------------------------------- one ticket per address

test('one ticket per address per day sees through +tags and Gmail dots (SEC#3); other addresses are fine', () => {
  const h = fresh();
  assert.equal(submitAs(h, 'pat@example.com').ok, true);
  for (const alias of ['Pat+print@example.com', 'PAT+x+y@EXAMPLE.com']) {
    const res = submitAs(h, alias);
    assert.equal(res.error.code, 'RATE_LIMITED', alias);
    assert.equal(res.error.scope, 'email');
  }
  assert.equal(submitAs(h, 'pat@example.org').ok, true);
  assert.equal(submitAs(h, 'p.a.t.s@gmail.com').ok, true);
  for (const alias of ['pats@gmail.com', 'P.ATS+desk@googlemail.com']) assert.equal(submitAs(h, alias).error?.scope, 'email', alias);
  assert.equal(submitAs(h, 'p.a.t.s@example.net').ok, true, 'dots only fold for gmail');
  // The ticket keeps the address as typed.
  assert.equal(byTicket(h, 1011).requester_email, 'p.a.t.s@gmail.com');
  assert.equal(h.run("addressKey_('a.b+c@googlemail.com')"), 'ab@gmail.com');
});

test('a same-address ticket from more than 36 h ago never blocks (old rows skipped before date formatting)', () => {
  const h = fresh();
  assert.equal(submitAs(h, 'pat@example.com').ok, true);
  h.clock.advanceMinutes(37 * 60);
  assert.equal(submitAs(h, 'pat@example.com').ok, true);
});
