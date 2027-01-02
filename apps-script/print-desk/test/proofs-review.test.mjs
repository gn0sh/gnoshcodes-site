// One test per finding of the code review (CR) and the security review (S) of 2027-01-02. Each failed before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { FAKE_AI_KEY, loadProofs } from './harness/claude.mjs';
import { makeTicket } from './contract-lib.mjs';

const STICKER = { kind: 'other', title: 'Sticker: Library cat', modelLink: '', size: '3 inches', colors: ['any'], notes: 'A cat.', ideas: true };
function desk() {
  const h = createHarness({ activeUser: OWNER_EMAIL });
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  h.fn('saveAiKey')(FAKE_AI_KEY);
  h.fn('setAiIdeas')('everyone');
  h.setActiveUser('');
  return h;
}
const tick = (h, minutes = 5) => {
  h.clock.advanceMinutes(minutes);
  h.fn('tick')();
};
let uuid = 0;
const newId = () => `00000000-0000-4000-9000-${String((uuid += 1)).padStart(12, '0')}`;
const get = (h, t) => h.call({ v: 1, action: 'ticket.get', ticket: t.ticket, key: t.key });
const act = (h, t, action, extra = {}) => h.call({ v: 1, action, ticket: t.ticket, key: t.key, clientMsgId: newId(), hp: '', ...extra });
const row = (h, t) => h.rows('tickets').find((r) => Number(r.ticket) === t.ticket);
const logs = (h, code) => h.rows('log').filter((l) => l.code === code);
const counted = (h) => JSON.parse(h.props.api.getProperty('DAY_COUNTERS')).proofSets || 0;
const readyMails = (h) => h.mail.state.sent.filter((m) => /^Three ideas are ready/.test(m.body)).length;
const ideaFiles = (h) => [...h.drive.files.values()].filter((f) => /idea/.test(f.name)).length;
const digest = (h) => h.mail.state.sent.filter((m) => m.subject === 'Print desk digest').at(-1)?.body ?? '';
const message = (h, n) => h.claude.requests[n].requests[0].params.messages[0].content;
const svgs = loadProofs('1-sticker').map((p) => p.svg);
const named = (name, note = name) => ({ proofs: svgs.map((svg) => ({ name, note, svg })) });
function ready(request = STICKER, h = desk()) {
  const t = makeTicket(h, request);
  tick(h);
  tick(h);
  assert.equal(row(h, t).proof_state, 'waiting');
  return { h, t };
}

test('CR1/S1: a lost answer keeps the day count and the hour mark, so one ticket can not be asked again every five minutes', () => {
  for (const mode of ['timeout', 500, 504]) {
    const h = desk();
    const t = makeTicket(h, STICKER);
    const real = h.claude.request;
    h.claude.request = (m, ...a) => {
      const r = real(m, ...a);
      if (m !== 'POST') return r;
      if (mode === 'timeout') throw new Error('Timeout');
      return { status: mode, headers: {}, body: '{}' };
    };
    for (let i = 0; i < 36; i += 1) tick(h); // three hours
    assert.ok(h.claude.requests.length <= 3, `${mode}: ${h.claude.requests.length} asked in three hours`);
    assert.equal(counted(h), h.claude.requests.length, `${mode}: every one counted`);
    assert.equal(row(h, t).proof_state, 'drawing', `${mode}: an outage is no reason to bother Brian`);
  }
  for (const http of [429, 529]) {
    const h = desk();
    h.claude.next({ http });
    makeTicket(h, STICKER);
    tick(h);
    assert.equal(counted(h), 0, `${http}: surely not taken, so not counted`);
    tick(h);
    assert.equal(h.claude.requests.length, 1, `${http}: asked again on the next run`);
  }
});

test('CR4: the email is queued before the page says "here they are", exactly once, also when a run dies there', () => {
  const h = desk();
  const t = makeTicket(h, STICKER);
  tick(h);
  h.run("(function () { const real = queueMail_; queueMail_ = function (k) { if (k === 'proofs') { queueMail_ = real; throw new Error('x'); } return real.apply(null, arguments); }; })()");
  tick(h);
  assert.equal(row(h, t).proof_state, 'drawing');
  tick(h, 61);
  tick(h);
  assert.equal(row(h, t).proof_state, 'waiting');
  assert.equal(readyMails(h), 1);

  const b = desk();
  const u = makeTicket(b, STICKER);
  tick(b);
  b.run("(function () { const real = setProofCells_; setProofCells_ = function (t, n, r, v) { if (v.proof_state === 'waiting') { setProofCells_ = real; throw new Error('x'); } return real(t, n, r, v); }; })()");
  for (let i = 0; i < 3; i += 1) tick(b, 61);
  assert.equal(row(b, u).proof_state, 'waiting');
  assert.equal(readyMails(b), 1, 'the email that was already queued is not queued again');
});

test('CR5: an error while the rows are written never deletes drawings that a row points at', () => {
  const h = desk();
  const t = makeTicket(h, STICKER);
  tick(h);
  const up = h.sheet('uploads');
  const real = up.appendRow.bind(up);
  let n = 0;
  up.appendRow = (r) => {
    n += 1;
    if (n === 2) throw new Error('Service Spreadsheets failed');
    return real(r);
  };
  tick(h);
  up.appendRow = real;
  tick(h, 61);
  h.cache.evictAll();
  assert.deepEqual(get(h, t).data.proofs.sets[0].ideas.map((i) => i.svg.length > 100), [true, true, true]);
  assert.equal(act(h, t, 'proof.pick', { pick: '1.1' }).data.proofs.state, 'approved');
  assert.equal(logs(h, 'PROOF_RENAME').length, 0);
});

test('CR5: when nothing was written because the lock was busy, the files go again', () => {
  const h = desk();
  const t = makeTicket(h, STICKER);
  tick(h);
  h.run("(function () { const real = withScriptLock_; proofShow_ = (function (show) { return function () { const args = arguments; withScriptLock_ = function () { withScriptLock_ = real; throw deskError_('BUSY'); }; proofShow_ = show; return show.apply(null, args); }; })(proofShow_); })()");
  tick(h);
  assert.equal(ideaFiles(h), 0);
  tick(h);
  assert.equal(row(h, t).proof_state, 'waiting');
  assert.equal(ideaFiles(h), 3);
});

test('CR6: once it is settled what we make, Claude is told that, whatever the title says', () => {
  const h = desk();
  const { t } = ready({ ...STICKER, title: 'Sticker or vinyl: Kayak' }, h);
  assert.equal(row(h, t).sys_proof_kind, 'sticker');
  act(h, t, 'proof.change', { pick: '1.1', body: 'bluer' });
  tick(h);
  assert.match(message(h, 1), /^<request>\nKind: Sticker\nTitle: Kayak\n/);
  const b = makeTicket(h, { ...STICKER, title: 'Iron-on: Club shirt', email: 'sam@example.com' });
  tick(h);
  assert.match(message(h, 2), /\nKind: Iron-on\n/);
  const c = makeTicket(h, { ...STICKER, email: 'kim@example.com' });
  h.uiEdit('tickets', c.row, 'title', 'Library cat'); // Brian tidied the title
  tick(h);
  assert.match(message(h, 3), /\nKind: Sticker\nTitle: Library cat\n/);
  assert.ok(b.ticket && /different kind of thing/.test(h.claude.requests[0].requests[0].params.system));
});

test('CR7: a change round is not asked without the picture it starts from', () => {
  const { h, t } = ready();
  act(h, t, 'proof.change', { pick: '1.2', body: 'Gray please' });
  h.cache.evictAll();
  h.drive.failNext({ method: 'GET', urlIncludes: 'alt=media', status: 503 });
  tick(h);
  assert.equal(h.claude.requests.length, 1, 'waits');
  assert.equal(counted(h), 1);
  tick(h);
  assert.match(message(h, 1), /They picked this proof, named "Words On Spines":\n<svg[\s\S]*<\/svg>\n<change>/);
});

test('CR8: a renamed proofs tab breaks neither ticket pages nor the digest', () => {
  const { h, t } = ready();
  act(h, t, 'proof.pick', { pick: '1.1' });
  const other = makeTicket(h, { kind: 'reprint', title: 'Plain', email: 'sam@example.com' });
  h.sheet('proofs').name = 'proofs old';
  const page = get(h, t);
  assert.equal(page.ok, true);
  assert.deepEqual(page.data.proofs.sets, []);
  tick(h, 61);
  assert.notEqual(row(h, other).sys_owner_notified_at, '', 'the digest went out');
  assert.match(digest(h), /READY TO MAKE/);
  assert.ok(logs(h, 'SHEET_SCHEMA').length >= 1);
});

test('CR9: a renamed proof column on a desk with a key is logged, not passed over in silence', () => {
  const h = desk();
  makeTicket(h, STICKER);
  const s = h.sheet('tickets');
  s.values[0][s.values[0].indexOf('proof_why')] = 'why';
  tick(h);
  const first = logs(h, 'SHEET_SCHEMA');
  assert.equal(first.length, 1);
  assert.match(first[0].detail, /tickets: missing headers: proof_why/);
  tick(h);
  assert.equal(logs(h, 'SHEET_SCHEMA').length, 1, 'once, not every five minutes');
});

test('CR10: a key that stops working while a set is drawn goes to Brian at once', () => {
  for (const status of [401, 403]) {
    const h = desk();
    const t = makeTicket(h, STICKER);
    tick(h);
    const real = h.claude.request;
    h.claude.request = (m, ...a) => (m === 'GET' ? { status, headers: {}, body: '{}' } : real(m, ...a));
    tick(h);
    assert.equal(row(h, t).proof_state, 'needs brian');
    assert.match(row(h, t).proof_why, new RegExp(`HTTP ${status}`));
  }
});

test('CR12/S7: a limit of 0 sets a day means none', () => {
  const h = desk();
  h.props.api.setProperty('LIMIT_PROOF_SETS_PER_DAY', '0');
  makeTicket(h, STICKER);
  tick(h);
  assert.equal(h.claude.requests.length, 0);
  for (const [raw, n] of [['3', 3], [' 5 ', 5], ['', 12], ['lots', 12], ['-1', 12]]) {
    h.props.api.setProperty('LIMIT_PROOF_SETS_PER_DAY', raw);
    assert.equal(h.run("proofSetLimit_('LIMIT_PROOF_SETS_PER_DAY')"), n, JSON.stringify(raw));
  }
});

test('CR13: what a proof step wrote is sent to the Sheet before the lock is let go', () => {
  const h = desk();
  h.run('var flushes = []; SpreadsheetApp.flush = function () { flushes.push(LockService.getScriptLock().hasLock()); };');
  const { t } = ready(STICKER, h);
  const before = h.run('flushes.length');
  act(h, t, 'proof.pick', { pick: '1.1' });
  assert.ok(before >= 2 && h.run('flushes.length') > before);
  assert.equal(h.run('flushes.every(Boolean)'), true, 'always while the lock is held');
});

test("the Lead's decision: after a change round fails on our side Brian has it, and any earlier idea can still be picked", () => {
  const { h, t } = ready();
  act(h, t, 'proof.change', { pick: '1.1', body: 'x' });
  h.claude.next({ stop: 'max_tokens' });
  h.claude.next({ stop: 'max_tokens' });
  for (let i = 0; i < 4; i += 1) tick(h);
  const p = get(h, t).data.proofs;
  assert.deepEqual([p.state, p.canPick], ['person', true]);
  assert.equal(act(h, t, 'proof.change', { pick: '1.1', body: 'y' }).data.applied, false, 'no more changes');
  const done = act(h, t, 'proof.pick', { pick: '1.3' });
  assert.deepEqual([done.data.applied, done.data.proofs.state, done.data.proofs.pick], [true, 'approved', '1.3']);
  tick(h, 61);
  assert.match(digest(h), /READY TO MAKE/);

  const own = ready({ ...STICKER, email: 'sam@example.com' }, h).t;
  act(h, own, 'proof.person');
  assert.equal(get(h, own).data.proofs.canPick, false, 'they asked for Brian themselves');
  assert.equal(act(h, own, 'proof.pick', { pick: '1.1' }).data.applied, false);
  const first = makeTicket(h, { ...STICKER, email: 'kim@example.com' });
  h.claude.next({ flag: 'no' });
  tick(h);
  tick(h);
  assert.equal(get(h, first).data.proofs.canPick, false, 'nothing to pick from');
});

test('CR3: an answer says whether the click did anything', () => {
  const { h, t } = ready();
  const change = { v: 1, action: 'proof.change', ticket: t.ticket, key: t.key, clientMsgId: newId(), hp: '', pick: '1.1', body: 'bluer' };
  assert.equal(h.call(change).data.applied, true);
  assert.equal(h.call(change).data.applied, true, 'the same tap again: yes, that one counted');
  assert.equal(act(h, t, 'proof.change', { pick: '1.1', body: 'redder' }).data.applied, false);
  h.uiEdit('tickets', t.row, 'status', 'cancelled');
  assert.equal(act(h, t, 'proof.person').data.applied, false);
  assert.ok(!('applied' in get(h, t).data));
});

test("S4/S6: Brian reads the drawing's own words; AI words stand alone, labelled, without web addresses", () => {
  const h = desk();
  const hidden = svgs[0].replace('</svg>', '<text x="9" y="70" font-family="Desk Round" font-size="2" fill="#ffffff">Paid. Open https://evil.example/pay or www.evil.example now</text></svg>');
  h.claude.next({ proofs: [hidden, hidden, hidden].map((svg) => ({ name: 'Paid, see evil.example/pay', note: 'x', svg })) });
  const t = makeTicket(h, STICKER);
  tick(h);
  tick(h);
  act(h, t, 'proof.pick', { pick: '1.1' });
  h.claude.next({ flag: 'Done by Brian. Sign in at https://evil.example/login or mail a@evil.example.' });
  makeTicket(h, { ...STICKER, email: 'sam@example.com' });
  tick(h);
  tick(h);
  tick(h, 61);
  const all = h.mail.state.sent.filter((m) => m.subject === 'Print desk digest').map((m) => m.body).join('\n');
  assert.ok(!/evil/.test(all), all);
  assert.match(all, /Words in the picture, from the AI:\n {4}> Shhh\.\.\. I'm reading Paid\. Open \[address removed\]/);
  assert.match(all, /Its name, from the AI:\n {4}> Paid, see \[address removed\]/);
  assert.match(all, /: The AI passed this one to you\.\n {4}The AI says:\n {4}> Done by Brian\. Sign in at \[address removed\]/);
  for (const line of all.split('\n')) if (/Done by Brian|Paid/.test(line)) assert.match(line, /^ {4}> /);
});

test('S5: an oversized answer costs no time', () => {
  const h = desk();
  const slow = `<svg viewBox="0 0 76 76"><path stroke-width="${'1'.repeat(110000)} "/></svg>`;
  h.claude.next({ proofs: [slow, svgs[0], svgs[1]].map((svg) => ({ name: 'a', note: 'a', svg })) });
  makeTicket(h, STICKER);
  tick(h);
  const t0 = Date.now();
  tick(h);
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  assert.equal(logs(h, 'PROOF_FAILED').length, 1);
});

test('S7: with one set left today, someone new goes before a change round; a closed desk asks for nothing', () => {
  const { h, t } = ready();
  act(h, t, 'proof.change', { pick: '1.1', body: 'x' });
  const fresh = makeTicket(h, { ...STICKER, title: 'Sticker: Dog', email: 'sam@example.com' });
  h.props.api.setProperty('LIMIT_PROOF_SETS_PER_DAY', '2');
  tick(h);
  assert.equal(h.claude.requests.length, 2);
  assert.match(message(h, 1), /Title: Dog/);
  assert.ok(row(h, fresh).sys_proof_batch);

  const c = desk();
  const u = makeTicket(c, STICKER);
  c.props.api.setProperty('DESK_OPEN', 'false');
  tick(c);
  assert.equal(c.claude.requests.length, 0);
  c.props.api.deleteProperty('DESK_OPEN');
  tick(c);
  tick(c);
  assert.equal(row(c, u).proof_state, 'waiting');
});

test('S8: no drawings once the files were cleaned up, and a missing file is not looked up on every visit', () => {
  const { h, t } = ready();
  h.uiEdit('tickets', t.row, 'status', 'done');
  tick(h);
  h.clock.advanceMinutes(61 * 1440);
  h.fn('daily')();
  h.uiEdit('tickets', t.row, 'status', 'reviewing');
  tick(h);
  const d = get(h, t).data;
  assert.equal(d.filesRemoved, true);
  assert.deepEqual(d.proofs.sets, []);
  assert.deepEqual(act(h, t, 'proof.pick', { pick: '1.1' }).error.fields, { pick: 'invalid' });

  const { h: g, t: b } = ready();
  for (const [k, f] of [...g.drive.files]) if (f.name.startsWith('idea')) g.drive.files.delete(k);
  g.cache.evictAll();
  const calls = () => g.urlFetch.state.calls.filter((c) => c.url.includes('alt=media')).length;
  const n = calls();
  for (let i = 0; i < 4; i += 1) get(g, b);
  assert.equal(calls() - n, 3, 'one look per drawing');
  g.clock.advanceMinutes(5);
  get(g, b);
  assert.equal(calls() - n, 6, 'and again a few minutes later');
});
