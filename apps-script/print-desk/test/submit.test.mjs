// Submit, ticket counter, links and the created email (B5: §6.1 submit, §6.3, §9, §10; AC-4, AC-7, AC-8, AC-9,
// AC-13 created; S1 findings 3, 6, 9, 13).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { BASE_REQUEST, PKG_ROOT, unlock, sidOf, seedUpload, setDayCounters, makeTicket, ticketRow } from './contract-lib.mjs';

function fresh(opts = {}) {
  const h = createHarness(opts);
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

function readySession(h) {
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  return { session, sid: sidOf(h, session) };
}

function submit(h, session, request = {}, uploads = [], hp = '') {
  return h.call({ v: 1, action: 'submit', session, hp, request: { ...BASE_REQUEST, ...request }, uploads });
}

const fieldsOf = (res) => (res.ok ? {} : res.error.fields);

test('link key test vector (§10): value "<n>:<nonce>" first, LINK_SECRET second, first 16 bytes, base64url', () => {
  const h = fresh();
  h.props.api.setProperty('LINK_SECRET', '0123456789abcdef'.repeat(4));
  assert.equal(h.run("linkKey_(1101, '00112233445566778899aabbccddeeff')"), '_wP3ABVmThDnXL__9KbcVQ');
});

test('TICKET_PAGE_URL points at the desk folder that exists in this repo', () => {
  const h = fresh();
  const url = h.run('TICKET_PAGE_URL');
  const desks = readdirSync(join(PKG_ROOT, '..', '..')).filter((d) => /^desk-[a-z0-9]{10}$/.test(d));
  assert.equal(desks.length, 1);
  assert.equal(url, `https://gnoshcodes.com/${desks[0]}/ticket.html`);
});

test('AC-9: first ticket is #1101, then #1102; the URL carries the number and a 22-char key in the fragment', () => {
  const h = fresh();
  const a = makeTicket(h);
  const b = makeTicket(h, { email: 'sam@example.com' });
  assert.equal(a.ticket, 1101);
  assert.equal(b.ticket, 1102);
  const page = h.run('TICKET_PAGE_URL');
  assert.match(a.url, new RegExp(`^${page.replace(/[.]/g, '\\.')}#1101\\.[A-Za-z0-9_-]{22}$`));
  const nonce = h.rows('tickets')[0].sys_link_nonce;
  assert.match(nonce, /^[0-9a-f]{32}$/);
  assert.equal(a.key, h.run(`linkKey_(1101, '${nonce}')`));
  assert.equal(h.props.api.getProperty('NEXT_TICKET'), '1103');
});

test('the counter never reuses a number: a higher existing row or a higher NEXT_TICKET wins', () => {
  const low = fresh();
  low.apiAppend('tickets', { ticket: 1050, status: 'done', title: 'an artifact-desk number typed in by hand' });
  assert.equal(makeTicket(low).ticket, 1101, 'a lower row never pulls the counter below NEXT_TICKET');

  const h = fresh();
  h.apiAppend('tickets', { ticket: 1150, status: 'done', title: 'typed in by hand' });
  assert.equal(makeTicket(h).ticket, 1151);
  assert.equal(h.props.api.getProperty('NEXT_TICKET'), '1152');
  h.props.api.setProperty('NEXT_TICKET', '1300');
  assert.equal(makeTicket(h, { email: 'sam@example.com' }).ticket, 1300);
});

test('the ticket row: status new, signed email, session id, plain-text need_by, all cells as typed', () => {
  const h = fresh();
  const { session, sid } = readySession(h);
  const res = submit(h, session, { colors: ['white', 'blue'], needBy: '2026-12-20', quantity: 3 });
  assert.equal(res.ok, true);
  const row = h.rows('tickets')[0];
  assert.equal(row.ticket, 1101);
  assert.equal(row.status, 'new');
  assert.equal(row.sys_status_notified, 'new');
  assert.equal(row.kind, 'new print');
  assert.equal(row.colors, 'white, blue');
  assert.equal(row.need_by, '2026-12-20', 'stays text, not a Date');
  assert.equal(row.quantity, 3);
  assert.equal(row.sys_session_id, sid);
  assert.match(row.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'times are ISO text (§5.2)');
  assert.equal(row.created_at, row.last_activity_at);
  assert.equal(row.sys_email_sig, h.run(`sig_(['email', 1101, 'pat@example.com'])`));
  assert.equal(h.run('recipientVerified_(loadTicket_(1101))'), true);
});

test('replay: the same session again returns the same ticket and URL, writes nothing, sends nothing more', () => {
  const h = fresh();
  const { session, sid } = readySession(h);
  const up = seedUpload(h, { sid, role: 'model' });
  const first = submit(h, session, { modelLink: '' }, [up]);
  assert.equal(first.ok, true);
  const before = JSON.stringify(h.ss.snapshot());
  const again = submit(h, session, { modelLink: '' }, [up]);
  assert.deepEqual(again.data, { ...first.data, replayed: true });
  assert.equal(JSON.stringify(h.ss.snapshot()), before);
  assert.equal(h.mail.state.sent.length, 1);
  // Even a different body: the session's ticket is the answer.
  assert.equal(submit(h, session, { title: 'Something else', email: 'x@example.com' }).data.ticket, 1101);
});

test('AC-7: honeypot and the 15-second server-side fill time give BOT_CHECK', () => {
  const h = fresh();
  const session = unlock(h);
  h.clock.advanceSeconds(14);
  assert.equal(submit(h, session).error.code, 'BOT_CHECK');
  h.clock.advanceSeconds(1);
  assert.equal(submit(h, session, {}, [], 'https://spam.example').error.code, 'BOT_CHECK');
  assert.equal(submit(h, session).ok, true);
});

test('AC-1: submit needs a valid session; a session issued before a lockout still submits (S1 finding 5)', () => {
  const h = fresh();
  assert.equal(submit(h, 'stub:SESSION_INVALID').error.code, 'SESSION_INVALID');
  assert.equal(h.call({ v: 1, action: 'submit', hp: '', request: BASE_REQUEST }).error.code, 'SESSION_INVALID');
  const session = unlock(h);
  const gate = (pin) => h.call({ v: 1, action: 'gate.unlock', pin, hp: '' });
  for (let i = 0; i < 5; i += 1) gate('test-pin-999999');
  assert.equal(gate(TEST_PIN).error.code, 'GATE_LOCKED');
  h.clock.advanceSeconds(20);
  assert.equal(submit(h, session).ok, true);
});

test('§6.3 validation: each rule gives its field and reason', () => {
  const h = fresh();
  const cases = [
    [{ kind: 'bogus' }, { kind: 'invalid' }],
    [{ kind: '' }, { kind: 'required', modelLink: undefined }],
    [{ title: '   ' }, { title: 'required' }],
    [{ title: 'x'.repeat(121) }, { title: 'too_long' }],
    [{ modelLink: 'http://example.com/a' }, { modelLink: 'invalid' }],
    [{ modelLink: 'javascript:alert(1)' }, { modelLink: 'invalid' }],
    [{ modelLink: 'https://example.com/' + 'a'.repeat(490) }, { modelLink: 'too_long' }],
    [{ modelLink: '' }, { modelLink: 'required' }],
    [{ colors: [] }, { colors: 'required' }],
    [{ colors: ['any', 'red'] }, { colors: 'invalid' }],
    [{ colors: ['red', 'red'] }, { colors: 'invalid' }],
    [{ colors: ['mauve'] }, { colors: 'invalid' }],
    [{ colors: ['red', 'blue', 'green', 'black', 'white', 'gray', 'pink'] }, { colors: 'out_of_range' }],
    [{ colors: 'red' }, { colors: 'invalid' }],
    [{ colorNote: 'x'.repeat(201) }, { colorNote: 'too_long' }],
    [{ size: 'x'.repeat(101) }, { size: 'too_long' }],
    [{ quantity: 0 }, { quantity: 'out_of_range' }],
    [{ quantity: 21 }, { quantity: 'out_of_range' }],
    [{ quantity: 2.5 }, { quantity: 'invalid' }],
    [{ quantity: null }, { quantity: 'required' }],
    [{ needBy: '2026-12-02' }, { needBy: 'out_of_range' }],
    [{ needBy: '2027-12-04' }, { needBy: 'out_of_range' }],
    [{ needBy: '2026-02-30' }, { needBy: 'invalid' }],
    [{ needBy: '12/20/2026' }, { needBy: 'invalid' }],
    [{ notes: 'x'.repeat(2001) }, { notes: 'too_long' }],
    [{ name: '' }, { name: 'required' }],
    [{ name: 'x'.repeat(81) }, { name: 'too_long' }],
    [{ email: '' }, { email: 'required' }],
    [{ email: 'pat@example' }, { email: 'invalid' }],
    [{ email: 'pat@exa mple.com' }, { email: 'invalid' }],
    [{ email: 'pät@example.com' }, { email: 'invalid' }],
    [{ email: 'pat@example.com\nBcc: x@example.com' }, { email: 'invalid' }],
    [{ email: 'stub:VALIDATION', title: '', modelLink: '' }, { email: 'invalid', title: 'required', modelLink: 'required' }],
  ];
  for (const [change, want] of cases) {
    const { session } = readySession(h);
    const expected = Object.fromEntries(Object.entries(want).filter(([, v]) => v !== undefined));
    assert.deepEqual(fieldsOf(submit(h, session, change)), expected, JSON.stringify(change));
  }
  // Accepted edges.
  for (const change of [
    { needBy: '2026-12-03' },
    { needBy: '2027-12-03' },
    { needBy: '' },
    { colors: ['any'] },
    { kind: 'reprint', modelLink: '' },
    { quantity: 20 },
    { email: 'first.last+tag@sub.example.co' },
  ]) {
    const h2 = fresh();
    const { session } = readySession(h2);
    assert.equal(submit(h2, session, change).ok, true, JSON.stringify(change));
  }
});

test('Unicode format characters (zero-width, bidi) and control characters are stripped before checks and storage', () => {
  const h = fresh();
  const { session } = readySession(h);
  const res = submit(h, session, {
    title: '​Clip‍ for the ‮rack‬',
    email: 'pat​@example.com',
    name: 'Pat\u0007',
    notes: 'line one\r\nline two⁦',
  });
  assert.equal(res.ok, true);
  const row = h.rows('tickets')[0];
  assert.equal(row.title, 'Clip for the rack');
  assert.equal(row.requester_email, 'pat@example.com');
  assert.equal(row.requester_name, 'Pat');
  assert.equal(row.notes, 'line one\nline two');
});

test('upload counts: more than 1 model or 3 photos is VALIDATION on keys model / photos', () => {
  const h = fresh();
  const { session, sid } = readySession(h);
  const ids = [
    seedUpload(h, { sid, role: 'model' }),
    seedUpload(h, { sid, role: 'model' }),
    ...[1, 2, 3, 4].map(() => seedUpload(h, { sid, role: 'photo', name: 'photo.jpg' })),
  ];
  assert.deepEqual(fieldsOf(submit(h, session, {}, ids)), { model: 'out_of_range', photos: 'out_of_range' });
});

test('UPLOAD_INCOMPLETE lists ids that are open, unknown or another session\'s', () => {
  const h = fresh();
  const { session, sid } = readySession(h);
  const open = seedUpload(h, { sid, status: 'open', size: 10485760, received: 4194304 });
  const foreign = seedUpload(h, { sid: 'f'.repeat(32), role: 'photo', name: 'photo.jpg' });
  const unknown = 'a'.repeat(32);
  const res = submit(h, session, { modelLink: 'https://example.com/m' }, [open, foreign, unknown]);
  assert.equal(res.error.code, 'UPLOAD_INCOMPLETE');
  assert.deepEqual(res.error.uploadIds, [open, foreign, unknown]);
  assert.equal(h.rows('tickets').length, 0);
});

test('a model upload satisfies "new print"; uploads are claimed, the folder is made and the files cell filled', () => {
  const h = fresh();
  const { session, sid } = readySession(h);
  const model = seedUpload(h, { sid, role: 'model', name: 'clip.stl', size: 1258291 });
  const photo = seedUpload(h, { sid, role: 'photo', name: 'photo.jpg', size: 400000 });
  const res = submit(h, session, { modelLink: '', title: 'Rack: clip / "v2"?' }, [model, photo]);
  assert.equal(res.ok, true);
  const row = h.rows('tickets')[0];
  for (const u of h.rows('uploads')) {
    assert.equal(u.ticket, 1101);
    assert.equal(u.status, 'attached', 'moved into the ticket folder and renamed (B4)');
    assert.deepEqual(h.drive.view(u.drive_file_id).parents, [row.sys_folder_id]);
  }
  assert.deepEqual(
    h.rows('uploads').map((u) => h.drive.view(u.drive_file_id).name),
    ['model - clip.stl', 'photo 1.jpg'],
  );
  assert.equal(row.files, 'model: clip.stl (1.2 MB); photos: 1');
  const folder = h.drive.view(row.sys_folder_id);
  assert.equal(folder.name, '#1101 Rack clip v2');
  assert.deepEqual(folder.parents, [h.props.api.getProperty('ROOT_FOLDER_ID')]);
  assert.equal(row.folder_url, folder.webViewLink);
});

test('a Drive failure after the row is written still returns the ticket; the folder cells stay blank and it is logged', () => {
  const h = fresh();
  const { session } = readySession(h);
  h.drive.failNext({ method: 'POST', urlIncludes: '/drive/v3/files' });
  const res = submit(h, session);
  assert.equal(res.ok, true);
  assert.equal(h.rows('tickets')[0].sys_folder_id, '');
  assert.ok(h.rows('log').some((r) => r.code === 'FOLDER_FAILED' && r.ticket === 1101));
});

test('AC-8: the daily ticket cap gives RATE_LIMITED{scope:"day"}', () => {
  const h = fresh();
  setDayCounters(h, { tickets: 14 });
  assert.equal(makeTicket(h).ticket, 1101);
  const { session } = readySession(h);
  const res = submit(h, session, { email: 'sam@example.com' });
  assert.deepEqual(res.error, { scope: 'day', code: 'RATE_LIMITED', message: res.error.message });
  h.props.api.setProperty('LIMIT_TICKETS_PER_DAY', '20');
  assert.equal(submit(h, session, { email: 'sam@example.com' }).ok, true);
});

test('one ticket per email address per day (S1 finding 3), case-insensitive; the next day is fine', () => {
  const h = fresh();
  makeTicket(h);
  const { session } = readySession(h);
  assert.equal(submit(h, session, { email: 'PAT@Example.com' }).error.scope, 'email');
  h.clock.set(Date.UTC(2026, 11, 4, 6, 0, 30)); // just after midnight in Chicago
  const next = readySession(h);
  assert.equal(submit(h, next.session, { email: 'PAT@Example.com' }).ok, true);
});

test('lock busy: BUSY and nothing written', () => {
  const h = fresh();
  const { session } = readySession(h);
  h.lock.state.forceBusy = true;
  assert.equal(submit(h, session).error.code, 'BUSY');
  h.lock.state.forceBusy = false;
  assert.equal(h.rows('tickets').length, 0);
  assert.equal(submit(h, session).data.ticket, 1101);
});

test('AC-13 created email: subject "Print desk #<n>", fixed template with the link, no requester text', () => {
  const h = fresh();
  const { session } = readySession(h);
  const res = submit(h, session, {
    title: 'Click http://evil.example now',
    name: 'Totally Your Bank',
    notes: 'Visit evil.example to verify',
    colorNote: 'urgent',
  });
  assert.equal(res.data.emailed, true);
  assert.equal(h.mail.state.sent.length, 1);
  const m = h.mail.state.sent[0];
  assert.equal(m.to, 'pat@example.com');
  assert.equal(m.subject, 'Print desk #1101');
  assert.equal(m.name, 'gnoshcodes print desk');
  assert.equal(m.replyTo, OWNER_EMAIL);
  assert.equal(m.htmlBody, null);
  assert.equal(m.lockHeld, false, 'sent after the lock is released');
  assert.ok(m.body.includes(res.data.url));
  for (const text of ['Click', 'evil', 'Bank', 'Visit', 'urgent', 'Totally']) assert.ok(!m.body.includes(text), text);
  assert.match(m.body, /^Your print request is ticket #1101\./);
  assert.match(m.body, /Keep this link private: anyone with it can see your ticket\.\ngnoshcodes doesn't charge for 3D prints\.$/);
  const out = h.rows('outbox')[0];
  assert.deepEqual([out.kind, out.ticket, out.status, out.to], ['created', 1101, 'sent', 'pat@example.com']);
});

test('emailed:false when the quota is at the reserve or MailApp throws; the row stays queued', () => {
  const h = fresh({ mailQuota: 5 });
  const a = readySession(h);
  assert.equal(submit(h, a.session).data.emailed, false);
  assert.equal(h.rows('outbox')[0].status, 'pending');
  h.mail.state.quota = 100;
  h.mail.state.throwNext = 1;
  const b = readySession(h);
  assert.equal(submit(h, b.session, { email: 'sam@example.com' }).data.emailed, false);
  const row = h.rows('outbox')[1];
  assert.deepEqual([row.status, row.attempts, row.last_error], ['pending', 1, 'MAIL_ERROR']);
  // The replay reports what happened since.
  assert.equal(submit(h, a.session).data.emailed, false);
  assert.equal(h.run(`trySendOutboxRow_('${h.rows('outbox')[0].id}')`), true);
  assert.equal(submit(h, a.session).data.emailed, true);
});

test('recipient check: an email address edited in the Sheet gets nothing (EMAIL_SIG, S1 finding 6)', () => {
  const h = fresh({ mailQuota: 5 });
  const { ticket } = makeTicket(h);
  h.apiWrite('tickets', ticketRow(h, ticket), 'requester_email', 'victim@example.com');
  h.mail.state.quota = 100;
  const id = h.rows('outbox')[0].id;
  assert.equal(h.run(`trySendOutboxRow_('${id}')`), false);
  assert.equal(h.mail.state.sent.length, 0);
  const row = h.rows('outbox')[0];
  assert.deepEqual([row.status, row.last_error, row.to], ['failed', 'EMAIL_SIG', '']);
  assert.ok(h.rows('log').some((r) => r.code === 'EMAIL_SIG' && r.ticket === ticket));
  // A blank signature is the same.
  h.apiWrite('tickets', ticketRow(h, ticket), 'requester_email', 'pat@example.com');
  h.apiWrite('tickets', ticketRow(h, ticket), 'sys_email_sig', '');
  assert.equal(h.run('recipientVerified_(loadTicket_(1101))'), false);
});

test('formula-looking requester text reaches no cell unescaped and reads back exactly', () => {
  const h = fresh();
  const { session } = readySession(h);
  const tricky = { title: '=HYPERLINK("https://evil.example","x")', name: '+Pat', notes: '-1+1', colorNote: '@me', size: "'quoted" };
  assert.equal(submit(h, session, tricky).ok, true);
  assert.deepEqual(h.ss.unsafeWrites(), []);
  const rec = JSON.parse(h.run('JSON.stringify(loadTicket_(1101))'));
  assert.equal(rec.title, tricky.title);
  assert.equal(rec.requester_name, tricky.name);
  assert.equal(rec.notes, tricky.notes);
  assert.equal(rec.color_note, tricky.colorNote);
  assert.equal(rec.size, tricky.size);
  const folder = h.drive.view(rec.sys_folder_id);
  assert.equal(folder.name, '#1101 =HYPERLINK(httpsevil.example,x)');
});

test('malformed submit bodies are BAD_REQUEST', () => {
  const h = fresh();
  const { session } = readySession(h);
  assert.equal(h.call({ v: 1, action: 'submit', session, hp: '', request: 'x' }).error.code, 'BAD_REQUEST');
  assert.equal(h.call({ v: 1, action: 'submit', session, hp: '', request: BASE_REQUEST, uploads: 'x' }).error.code, 'BAD_REQUEST');
  assert.equal(h.call({ v: 1, action: 'submit', session, hp: '', request: BASE_REQUEST, uploads: [1] }).error.code, 'BAD_REQUEST');
});

test('no session, link key, link URL or email address in the log or console after submit flows', () => {
  const h = fresh({ mailQuota: 5 });
  const made = makeTicket(h);
  h.apiWrite('tickets', made.row, 'requester_email', 'victim@example.com');
  h.mail.state.quota = 100;
  h.run(`trySendOutboxRow_('${h.rows('outbox')[0].id}')`);
  h.drive.failNext({ method: 'POST', urlIncludes: '/drive/v3/files' });
  makeTicket(h, { email: 'sam@example.com' });
  const logAndConsole = JSON.stringify({ log: h.rows('log'), console: h.console });
  for (const s of [made.session, made.key, made.url, 'pat@example.com', 'victim@example.com', 'sam@example.com', TEST_PIN]) {
    assert.ok(!logAndConsole.includes(s), s);
  }
});
