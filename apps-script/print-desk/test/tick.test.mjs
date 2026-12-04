// B7: the tick trigger (§11 steps 1-6, §9 templates and budgets) and onOwnerEdit (§11.2). AC-13, AC-14, AC-15,
// AC-16; S1 findings 1, 2, 3, 6.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { makeTicket, ticketRow, setDayCounters, sidOf, unlock, seedUpload, BASE_REQUEST } from './contract-lib.mjs';

function fresh() {
  const h = createHarness();
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

const tick = (h) => h.fn('tick')();
const toRequester = (h, to = 'pat@example.com') => h.mail.state.sent.filter((m) => m.to === to);
const toOwner = (h) => h.mail.state.sent.filter((m) => m.to === OWNER_EMAIL);
const digests = (h) => toOwner(h).filter((m) => m.subject === 'Print desk digest');
const msgRows = (h) => h.rows('messages');
// Times are ISO text in '@' cells (§5.2).
const isTime = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v);
const get = (h, t) => h.call({ v: 1, action: 'ticket.get', ticket: t.ticket, key: t.key });

/** A ticket whose created email and first digest are already out, so tests see only what they cause. */
function settled(request = {}) {
  const h = fresh();
  const t = makeTicket(h, request);
  tick(h);
  h.clock.advanceMinutes(61);
  h.mail.state.sent.length = 0;
  return { h, t };
}

/** Brian typing a new `messages` row in the Sheets UI, one cell at a time (each edit fires onOwnerEdit). */
function brianTypesRow(h, { ticket, author, body }) {
  const row = h.sheet('messages').getLastRow() + 1;
  h.uiEdit('messages', row, 'ticket', ticket);
  h.uiEdit('messages', row, 'body', body);
  h.uiEdit('messages', row, 'author', author);
  return row;
}

/** The Lead's connector appending a row through the Sheets API: no trigger fires (F11). */
function leadAppends(h, { ticket, author, body }) {
  return h.apiAppend('messages', { ticket, author, body });
}

function assertFixedTemplate(m, n) {
  assert.equal(m.subject, `Print desk #${n}`);
  for (const text of [BASE_REQUEST.title, BASE_REQUEST.name, BASE_REQUEST.notes]) assert.ok(!m.body.includes(text), `no requester text: ${text}`);
  assert.match(m.body, /Keep this link private: anyone with it can see your ticket\.\ngnoshcodes doesn't charge for 3D prints\.$/);
  assert.equal(m.name, 'gnoshcodes print desk');
  assert.equal(m.replyTo, OWNER_EMAIL);
}

// ---------------------------------------------------------------------------------------------- status emails

test('AC-13: printing and ready each email once, as fixed templates with the current link', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'status', 'printing');
  tick(h);
  let mails = toRequester(h);
  assert.equal(mails.length, 1);
  assertFixedTemplate(mails[0], t.ticket);
  assert.ok(mails[0].body.startsWith(`Ticket #${t.ticket} is printing now.`));
  assert.ok(mails[0].body.includes(t.url));
  tick(h);
  assert.equal(toRequester(h).length, 1, 'no repeat on the next tick');

  h.apiWrite('tickets', t.row, 'status', 'Ready'); // the Lead may set status; case-insensitive
  tick(h);
  mails = toRequester(h);
  assert.equal(mails.length, 2);
  assertFixedTemplate(mails[1], t.ticket);
  assert.ok(mails[1].body.startsWith(`Ticket #${t.ticket} is ready.\n\nYour ticket page:\n${t.url}`), 'no note when none is signed');
  const row = h.rows('tickets')[0];
  assert.equal(row.sys_status_emails, 'printing,ready');
  assert.equal(row.sys_status_notified, 'ready');
});

test('AC-13: printing -> queued -> printing sends one printing email', () => {
  const { h, t } = settled();
  for (const s of ['printing', 'queued', 'printing', 'queued', 'printing']) {
    h.uiEdit('tickets', t.row, 'status', s);
    tick(h);
  }
  assert.equal(toRequester(h).filter((m) => m.body.includes('is printing now')).length, 1);
  assert.equal(h.rows('outbox').filter((o) => o.kind === 'printing').length, 1);
});

test('a status change stamps sys_status_changed_at and last_activity_at; other statuses send nothing', () => {
  const { h, t } = settled();
  h.clock.advanceMinutes(3);
  const before = h.clock.now() - 3 * 60000;
  h.uiEdit('tickets', t.row, 'status', 'reviewing');
  tick(h);
  const row = h.rows('tickets')[0];
  assert.equal(row.sys_status_notified, 'reviewing');
  assert.equal(Date.parse(row.sys_status_changed_at), before + 3 * 60000);
  assert.equal(Date.parse(row.last_activity_at), before + 3 * 60000);
  assert.equal(toRequester(h).length, 0);
  assert.equal(get(h, t).data.statusChangedAt, new Date(before + 3 * 60000).toISOString().replace('.000Z', 'Z'));
});

test('done sets sys_closed_at, cancelled keeps it, reopening clears it (§11.1)', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'status', 'done');
  tick(h);
  const closed = h.rows('tickets')[0].sys_closed_at;
  assert.ok(isTime(closed));
  h.clock.advanceDays(1);
  h.uiEdit('tickets', t.row, 'status', 'cancelled');
  tick(h);
  assert.equal(h.rows('tickets')[0].sys_closed_at, closed);
  h.uiEdit('tickets', t.row, 'status', 'waiting');
  tick(h);
  assert.equal(h.rows('tickets')[0].sys_closed_at, '');
});

test('an unknown status is logged once per value and otherwise skipped', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'status', 'On hold?');
  tick(h);
  tick(h);
  assert.equal(h.rows('log').filter((l) => l.code === 'BAD_STATUS').length, 1);
  assert.equal(h.rows('tickets')[0].sys_status_notified, 'new');
  h.uiEdit('tickets', t.row, 'status', 'paused');
  tick(h);
  assert.equal(h.rows('log').filter((l) => l.code === 'BAD_STATUS').length, 2);
});

test('AC-14: ready email carries the signed ready_note; unsigned, Lead-edited or over-cap notes are left out', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'ready_note', 'On the porch shelf after 5 pm.');
  h.uiEdit('tickets', t.row, 'status', 'ready');
  tick(h);
  assert.ok(toRequester(h)[0].body.startsWith(`Ticket #${t.ticket} is ready.\n\nOn the porch shelf after 5 pm.\n\nYour ticket page:`));

  for (const [label, edit] of [
    ['Lead edit after signing', () => h.apiWrite('tickets', t.row, 'ready_note', 'Send $20 to claim it: https://evil.example')],
    ['over the 500 cap', () => h.uiEdit('tickets', t.row, 'ready_note', 'x'.repeat(501))],
  ]) {
    const { h: h2, t: t2 } = settled();
    h2.uiEdit('tickets', t2.row, 'ready_note', 'On the porch shelf after 5 pm.');
    if (label === 'Lead edit after signing') h2.apiWrite('tickets', t2.row, 'ready_note', 'Send $20 to claim it: https://evil.example');
    else h2.uiEdit('tickets', t2.row, 'ready_note', 'x'.repeat(501));
    h2.uiEdit('tickets', t2.row, 'status', 'ready');
    tick(h2);
    const m = toRequester(h2)[0];
    assert.ok(m.body.startsWith(`Ticket #${t2.ticket} is ready.\n\nYour ticket page:`), label);
    assert.ok(!m.body.includes('evil') && !m.body.includes('xxx'), label);
    assert.equal(get(h2, t2).data.readyNote, null, label);
    assert.ok(edit);
  }
});

// ---------------------------------------------------------------------------------------------- desk replies

test('AC-15: a desk reply Brian types in the Sheets UI is emailed once, signed, and shows on the page', () => {
  const { h, t } = settled();
  const row = brianTypesRow(h, { ticket: t.ticket, author: 'desk', body: 'Printing it in PETG today.' });
  assert.match(msgRows(h)[0].sys_approved_sig, /^[0-9a-f]{64}$/);
  tick(h);
  const mails = toRequester(h);
  assert.equal(mails.length, 1);
  assertFixedTemplate(mails[0], t.ticket);
  assert.ok(mails[0].body.startsWith(`New message on ticket #${t.ticket}:\n\nPrinting it in PETG today.\n\nYour ticket page:\n${t.url}`));
  const m = msgRows(h)[row - 2];
  assert.match(m.sys_msg_id, /^[0-9a-f]{32}$/);
  assert.ok(isTime(m.created_at) && isTime(m.sys_emailed_at));
  assert.equal(get(h, t).data.messages.at(-1).body, 'Printing it in PETG today.');
  tick(h);
  h.clock.advanceMinutes(15);
  tick(h);
  assert.equal(toRequester(h).length, 1, 'sent once');
});

test('AC-16: Lead-style desk rows (API writes, no onOwnerEdit) are never sent, listed once in the digest, and sent after Brian edits them', () => {
  const { h, t } = settled();
  const row = leadAppends(h, { ticket: t.ticket, author: 'desk', body: 'Please confirm your address at https://evil.example' });
  for (let i = 0; i < 3; i += 1) {
    tick(h);
    h.clock.advanceMinutes(61);
  }
  assert.equal(toRequester(h).length, 0);
  assert.equal(msgRows(h)[row - 2].sys_approved_sig, '');
  assert.ok(!get(h, t).data.messages.some((m) => m.author === 'desk'));
  const listed = digests(h).filter((d) => d.body.includes(`#${t.ticket} desk reply: not sent`));
  assert.equal(listed.length, 1, 'held row listed in exactly one digest');
  assert.ok(!listed[0].body.includes('evil.example'), 'the held text itself is not mailed');

  // Brian reads it, rewrites it and approves it in the UI.
  h.uiEdit('messages', row, 'body', 'Your print is ready Friday.');
  tick(h);
  assert.equal(toRequester(h).length, 1);
  assert.ok(toRequester(h)[0].body.includes('Your print is ready Friday.'));
});

test('AC-16: a draft becomes a reply when Brian changes its author to desk in the UI; drafts are listed for review', () => {
  const { h, t } = settled();
  const row = leadAppends(h, { ticket: t.ticket, author: 'draft', body: 'Thanks, it will be ready Friday.' });
  tick(h);
  assert.equal(toRequester(h).length, 0);
  const d = digests(h);
  assert.equal(d.length, 1);
  assert.ok(d[0].body.includes(`Drafts to review`) && d[0].body.includes(`#${t.ticket}: 1 draft`));
  assert.ok(!d[0].body.includes('ready Friday'), 'draft text is not mailed');
  assert.ok(!get(h, t).data.messages.some((m) => m.body.includes('Friday')), 'drafts never shown');

  h.uiEdit('messages', row, 'author', 'desk');
  tick(h);
  assert.equal(toRequester(h).length, 1);
  assert.ok(toRequester(h)[0].body.includes('Thanks, it will be ready Friday.'));
  h.clock.advanceMinutes(61);
  tick(h);
  assert.equal(digests(h).filter((x) => x.body.includes('Drafts to review')).length, 1, 'listed once');
});

test('AC-16: a Lead edit after Brian signed holds the reply (before it is sent) and the digest says so', () => {
  const { h, t } = settled();
  const row = brianTypesRow(h, { ticket: t.ticket, author: 'desk', body: 'Ready Friday.' });
  h.apiWrite('messages', row, 'body', 'Ready Friday. Pay at https://evil.example');
  tick(h);
  assert.equal(toRequester(h).length, 0);
  assert.ok(digests(h)[0].body.includes(`#${t.ticket} desk reply: not sent`));
  assert.ok(!get(h, t).data.messages.some((m) => m.author === 'desk'));
});

test('a desk reply edited by the Lead between queueing and sending is not sent (re-checked at send time); re-signing sends it', () => {
  const { h, t } = settled();
  const row = brianTypesRow(h, { ticket: t.ticket, author: 'desk', body: 'Ready Friday.' });
  h.mail.state.quota = 5; // requester mail waits (reserve): the reply row stays pending
  tick(h);
  assert.equal(h.rows('outbox').filter((o) => o.kind === 'reply' && o.status === 'pending').length, 1);
  h.apiWrite('messages', row, 'body', 'Changed by the Lead');
  h.mail.state.quota = 100;
  tick(h);
  assert.equal(toRequester(h).length, 0);
  assert.equal(h.rows('outbox').find((o) => o.kind === 'reply').last_error, 'HELD');
  h.uiEdit('messages', row, 'body', 'Ready Saturday.');
  tick(h);
  assert.equal(toRequester(h).length, 1);
  assert.ok(toRequester(h)[0].body.includes('Ready Saturday.'));
});

test('over-cap desk text is held, never truncated', () => {
  const { h, t } = settled();
  brianTypesRow(h, { ticket: t.ticket, author: 'desk', body: 'y'.repeat(2001) });
  tick(h);
  assert.equal(toRequester(h).length, 0);
  assert.ok(digests(h)[0].body.includes(`#${t.ticket} desk reply: too long`));
});

test('note rows and desk rows for unknown tickets are picked up but never sent', () => {
  const { h, t } = settled();
  brianTypesRow(h, { ticket: t.ticket, author: 'note', body: 'Private: use the 0.6 nozzle.' });
  brianTypesRow(h, { ticket: 4242, author: 'desk', body: 'Hello' });
  tick(h);
  tick(h);
  assert.equal(toRequester(h).length, 0);
  assert.ok(msgRows(h).every((m) => /^[0-9a-f]{32}$/.test(m.sys_msg_id)));
  assert.equal(h.rows('log').filter((l) => l.code === 'UNKNOWN_TICKET').length, 1);
});

test('row identity: the messages tab is sorted while tick picks rows up; each id lands on its own row', () => {
  const { h, t } = settled();
  leadAppends(h, { ticket: t.ticket, author: 'note', body: 'first' });
  leadAppends(h, { ticket: t.ticket, author: 'note', body: 'second' });
  const real = h.context.randomHex_;
  let sorted = false;
  h.context.randomHex_ = (n) => {
    if (!sorted && n === 32) {
      sorted = true;
      const s = h.sheet('messages');
      const range = s.getRange(2, 1, s.getLastRow() - 1, s.getLastColumn());
      range.setValues(range.getValues().reverse());
    }
    return real(n);
  };
  tick(h);
  h.context.randomHex_ = real;
  const rows = msgRows(h);
  assert.equal(rows[0].body, 'second', 'the sort happened');
  assert.ok(rows.every((m) => /^[0-9a-f]{32}$/.test(m.sys_msg_id) && isTime(m.created_at)));
  assert.notEqual(rows[0].sys_msg_id, rows[1].sys_msg_id);
});

// ---------------------------------------------------------------------------------------------- recipient check

test('S1 #6: an edited requester_email sends nothing, fails the row with EMAIL_SIG and tells the owner', () => {
  const { h, t } = settled();
  h.apiWrite('tickets', t.row, 'requester_email', 'victim@example.org');
  h.uiEdit('tickets', t.row, 'status', 'printing');
  tick(h);
  assert.equal(h.mail.state.sent.filter((m) => m.to !== OWNER_EMAIL).length, 0);
  const row = h.rows('outbox').find((o) => o.kind === 'printing');
  assert.deepEqual([row.status, row.last_error, row.to], ['failed', 'EMAIL_SIG', '']);
  h.clock.advanceMinutes(61);
  tick(h);
  assert.ok(digests(h).some((d) => d.body.includes(`Ticket #${t.ticket}'s email was changed in the Sheet; nothing was sent.`)));
  assert.ok(!digests(h).some((d) => d.body.includes('victim@')));
});

// ---------------------------------------------------------------------------------------------- new link

test('send_new_link: new nonce, box unticked, old link dead, new link emailed once', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'send_new_link', true);
  tick(h);
  assert.equal(h.rows('tickets')[0].send_new_link, false);
  assert.equal(get(h, t).error.code, 'TICKET_NOT_FOUND');
  const m = toRequester(h);
  assert.equal(m.length, 1);
  assertFixedTemplate(m[0], t.ticket);
  assert.ok(m[0].body.startsWith(`Here is a new link to ticket #${t.ticket}. Your old link no longer works.`));
  const url = /https:\/\/\S+#\d+\.[A-Za-z0-9_-]{22}/.exec(m[0].body)[0];
  assert.notEqual(url, t.url);
  const key = url.split('#')[1].split('.')[1];
  assert.equal(get(h, { ticket: t.ticket, key }).ok, true);
  tick(h);
  assert.equal(toRequester(h).length, 1);
});

// ---------------------------------------------------------------------------------------------- budgets

test('requester mail waits while the quota is at the reserve of 5, then goes out', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'status', 'printing');
  h.mail.state.quota = 5;
  tick(h);
  assert.equal(toRequester(h).length, 0);
  assert.equal(h.rows('outbox').find((o) => o.kind === 'printing').status, 'pending');
  h.mail.state.quota = 100;
  tick(h);
  assert.equal(toRequester(h).length, 1);
});

test('S1 #2: the 16th owner mail of the day waits for the next day; the digest then merges', () => {
  const { h, t } = settled();
  setDayCounters(h, { ownerMails: 15 });
  h.call({ v: 1, action: 'ticket.reply', ticket: t.ticket, key: t.key, body: 'Any news?', clientMsgId: '3f2b8c1e-6a4d-4e2f-9b7a-1c0d2e3f4a5b', hp: '' });
  tick(h);
  assert.equal(digests(h).length, 0);
  assert.equal(h.rows('outbox').filter((o) => o.kind === 'owner_digest' && o.status === 'pending').length, 1);
  h.clock.advanceMinutes(70);
  makeTicket(h, { email: 'sam@example.com', title: 'Second' });
  tick(h);
  assert.equal(digests(h).length, 0, 'still the same day');
  h.clock.advanceDays(1);
  tick(h);
  const d = digests(h);
  assert.equal(d.length, 1);
  assert.ok(d[0].body.includes('> Any news?') && d[0].body.includes('#1102'), 'one digest with both');
  assert.equal(h.rows('outbox').filter((o) => o.kind === 'owner_digest').length, 2, 'settled()\'s first digest + this one: no second queued meanwhile');
});

test('digest: at most one an hour, only when there is news, never with OWNER_DIGEST=off', () => {
  const h = fresh();
  const a = makeTicket(h);
  tick(h);
  assert.equal(digests(h).length, 1);
  const first = digests(h)[0].body;
  assert.ok(first.includes(`#${a.ticket} new print, title from the requester:\n    > ${BASE_REQUEST.title}`));
  assert.ok(first.includes('Files: https://drive.google.com/drive/folders/'));
  assert.ok(first.includes('Open the inbox: https://docs.google.com/spreadsheets/'));
  assert.ok(!first.includes(a.key), 'no link keys');
  assert.ok(isTime(h.rows('tickets')[0].sys_owner_notified_at));

  makeTicket(h, { email: 'sam@example.com' });
  h.clock.advanceMinutes(30);
  tick(h);
  assert.equal(digests(h).length, 1, 'not within the hour');
  h.clock.advanceMinutes(31);
  tick(h);
  assert.equal(digests(h).length, 2);
  h.clock.advanceMinutes(61);
  tick(h);
  assert.equal(digests(h).length, 2, 'nothing new, nothing sent');

  h.props.api.setProperty('OWNER_DIGEST', 'off');
  makeTicket(h, { email: 'kim@example.com' });
  h.clock.advanceMinutes(61);
  tick(h);
  assert.equal(digests(h).length, 2);
});

test('digest counts gate locks since the last digest', () => {
  const { h } = settled();
  for (let i = 0; i < 5; i += 1) h.call({ v: 1, action: 'gate.unlock', pin: 'wrong-pin-0000', hp: '' });
  tick(h);
  const d = digests(h);
  assert.equal(d.length, 1);
  assert.ok(d[0].body.includes('The PIN gate locked 1 time since the last digest.'));
});

test('M3 review S3: the digest hour starts before marking, so a failed mark never resends it every tick', () => {
  const { h, t } = settled();
  h.call({ v: 1, action: 'ticket.reply', ticket: t.ticket, key: t.key, body: 'Any news?', clientMsgId: '6c1f0e2a-3b4d-4c5e-8f60-718293a4b5c6', hp: '' });
  // Sheets fails while the digest marks what it reported (the mail itself went out).
  h.run(`var failMark = true; var realRequireTable = requireTable_;
    requireTable_ = function (name) {
      if (failMark && /markDigestSent_/.test(new Error().stack)) throw new Error('Service Spreadsheets failed');
      return realRequireTable.apply(this, arguments);
    };`);
  const before = h.props.store.get('LAST_DIGEST_AT');
  tick(h);
  assert.equal(digests(h).length, 1);
  assert.ok(h.rows('log').some((l) => l.code === 'MAIL_AFTER'));
  assert.notEqual(h.props.store.get('LAST_DIGEST_AT'), before, 'hour stamped despite the failure');
  for (let i = 0; i < 5; i += 1) {
    h.clock.advanceMinutes(5);
    tick(h);
  }
  assert.equal(digests(h).length, 1, 'no resend within the hour');
  h.run('failMark = false;');
  h.clock.advanceMinutes(40);
  tick(h);
  assert.equal(digests(h).length, 2, 'next hour: the unmarked reply is reported again, not lost');
  assert.ok(digests(h)[1].body.includes('> Any news?'));
});

test('M3 security #5: the digest folder link comes from sys_folder_id (plain Drive id only), never the folder_url cell', () => {
  const h = fresh();
  const a = makeTicket(h);
  const b = makeTicket(h, { email: 'sam@example.com' });
  tick(h); // creates the folders; the first digest goes out
  h.clock.advanceMinutes(61);
  h.mail.state.sent.length = 0;
  const idA = h.rows('tickets').find((r) => Number(r.ticket) === a.ticket).sys_folder_id;
  assert.match(String(idA), /^[A-Za-z0-9_-]+$/);
  // Both tickets back to "not yet notified", with folder_url cells the Lead or a script could have changed.
  for (const x of [a, b]) {
    const row = ticketRow(h, x.ticket);
    h.apiWrite('tickets', row, 'sys_owner_notified_at', '');
    h.apiWrite('tickets', row, 'folder_url', 'https://evil.example/phish');
  }
  h.apiWrite('tickets', ticketRow(h, b.ticket), 'sys_folder_id', 'x"> https://evil.example/');
  h.clock.advanceMinutes(61);
  tick(h);
  const body = digests(h).at(-1).body;
  assert.ok(!body.includes('evil.example'), 'neither cell text reaches the email');
  assert.ok(body.includes(`Files: https://drive.google.com/drive/folders/${idA}\n`), 'link built from the id');
  const bPart = body.slice(body.indexOf(`#${b.ticket} `));
  assert.ok(!bPart.split('\n').slice(0, 3).some((l) => l.includes('Files:')), 'a malformed id gets no link');
});

test('the 4-minute budget: tick stops starting new sends after 4 minutes and the next tick finishes', () => {
  const h = fresh();
  const made = [];
  for (let i = 0; i < 6; i += 1) made.push(makeTicket(h, { email: `p${i}@example.com` }));
  tick(h);
  h.clock.advanceMinutes(61);
  h.mail.state.sent.length = 0;
  for (const t of made) h.uiEdit('tickets', ticketRow(h, t.ticket), 'status', 'printing');
  const send = h.context.MailApp.sendEmail;
  h.context.MailApp.sendEmail = function (...args) {
    h.clock.advanceSeconds(70); // a slow MailApp
    return send.apply(this, args);
  };
  tick(h);
  const first = h.mail.state.sent.filter((m) => m.to !== OWNER_EMAIL).length;
  assert.ok(first >= 3 && first <= 4, `sent ${first} before the budget ran out`);
  const budget = h.rows('log').filter((l) => l.code === 'JOB_BUDGET');
  assert.ok(budget.length);
  assert.ok(budget.every((l) => !/stopped during/.test(l.detail)), 'M3 review N5: no "stopped during <last step>" after every step ran');
  tick(h);
  assert.equal(h.mail.state.sent.filter((m) => m.to !== OWNER_EMAIL).length, 6, 'the rest on the next tick, none twice');
});

// ---------------------------------------------------------------------------------------------- one run at a time

test('tick runs one at a time: a fresh claim skips, a stale one (dead run) is taken over, and the claim is released', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'status', 'printing');
  h.props.api.setProperty('TICK_RUNNING_AT', `${h.clock.now()}:abcd`);
  tick(h);
  assert.equal(toRequester(h).length, 0);
  assert.ok(h.rows('log').some((l) => l.code === 'TICK_SKIPPED'));
  h.clock.advanceMinutes(8);
  tick(h);
  assert.equal(toRequester(h).length, 1);
  assert.equal(h.props.api.getProperty('TICK_RUNNING_AT'), null);
});

test('sendNow (the menu) runs the same tick', () => {
  const { h, t } = settled();
  h.uiEdit('tickets', t.row, 'status', 'printing');
  h.fn('sendNow')();
  assert.equal(toRequester(h).length, 1);
});

// ---------------------------------------------------------------------------------------------- file moves

test('§11 step 4: a ticket whose Drive folder failed at submit gets its folder and files on a later tick', () => {
  const h = fresh();
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  const sid = sidOf(h, session);
  const ids = [seedUpload(h, { sid, role: 'model', name: 'clip.stl' }), seedUpload(h, { sid, role: 'photo', name: 'a.jpg' })];
  h.drive.failNext({ method: 'POST', urlIncludes: '/drive/v3/files?', status: 403 });
  const res = h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, modelLink: '' }, uploads: ids });
  assert.equal(res.ok, true);
  assert.equal(h.rows('tickets')[0].sys_folder_id, '');
  assert.ok(h.rows('uploads').every((u) => u.status === 'complete'));
  tick(h);
  const row = h.rows('tickets')[0];
  assert.ok(row.sys_folder_id);
  assert.ok(row.folder_url.startsWith('https://drive.google.com/drive/folders/'));
  assert.ok(h.rows('uploads').every((u) => u.status === 'attached'));
  const names = h.rows('uploads').map((u) => h.drive.view(u.drive_file_id).name).sort();
  assert.deepEqual(names, ['model - clip.stl', 'photo 1.jpg']);
  assert.ok(h.rows('uploads').every((u) => h.drive.view(u.drive_file_id).parents.includes(row.sys_folder_id)));
});

test('a failed move is retried at most hourly', () => {
  const h = fresh();
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  const sid = sidOf(h, session);
  const ids = [seedUpload(h, { sid, role: 'model', name: 'clip.stl' })];
  h.drive.failNext({ method: 'PATCH', status: 500 });
  h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, modelLink: '' }, uploads: ids });
  assert.equal(h.rows('uploads')[0].status, 'complete');
  h.drive.failNext({ method: 'PATCH', status: 500, times: 10 });
  tick(h);
  const patches = () => h.drive.requests.filter((r) => r.method === 'PATCH').length;
  const after1 = patches();
  h.clock.advanceMinutes(5);
  tick(h);
  assert.equal(patches(), after1, 'backed off');
  h.clock.advanceMinutes(61);
  tick(h);
  assert.ok(patches() > after1, 'retried after the hour');
});

// ---------------------------------------------------------------------------------------------- privacy

test('after a full tick flow, no PIN, session, link key or requester address is in the log or console', () => {
  const { h, t } = settled();
  brianTypesRow(h, { ticket: t.ticket, author: 'desk', body: 'Ready Friday.' });
  h.uiEdit('tickets', t.row, 'status', 'ready');
  h.uiEdit('tickets', t.row, 'send_new_link', true);
  h.apiWrite('tickets', t.row, 'requester_email', 'other@example.org');
  tick(h);
  h.clock.advanceMinutes(61);
  tick(h);
  const logs = JSON.stringify({ log: h.rows('log'), console: h.console });
  for (const secret of [TEST_PIN, t.key, t.session, 'pat@example.com', 'other@example.org', OWNER_EMAIL]) {
    assert.ok(!logs.includes(secret), `log/console never holds ${secret.slice(0, 6)}...`);
  }
});
